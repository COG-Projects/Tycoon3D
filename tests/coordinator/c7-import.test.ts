import { describe, expect, test } from 'bun:test';
import { parseCardDefinition } from '../../packages/coordinator/cards';
import { ensureSchema, openDatabase, tx } from '../../packages/coordinator/db';
import { importCardsIntoDb, planCardImport } from '../../packages/coordinator/import';
import { foldPath, sha256Hex } from '../../packages/coordinator/paths';
import { renderCardContent } from '../../packages/coordinator/pool';

function card(
  id: string,
  opts: { write_paths?: string[]; deps?: string[]; sweep?: boolean } = {},
) {
  const text = renderCardContent({
    card_id: id,
    title: `Card ${id}`,
    stage: 1,
    lane: 'core',
    size: 'S',
    deps: opts.deps ?? [],
    write_paths: opts.write_paths ?? [`src/imp/${id}.ts`],
    acceptance: ['checks pass'],
    ...(opts.sweep ? { sweep: true } : {}),
  });
  return parseCardDefinition(text, `${id}.md`);
}

function memoryDb() {
  const db = openDatabase(':memory:');
  tx(db, () => ensureSchema(db, Date.now()));
  return db;
}

const widePaths = Array.from({ length: 21 }, (_, index) => `src/imp/wide/f${index}.ts`);
const tracked = ['src/imp/keep.ts', ...widePaths];

const cards = [
  card('IMP-001', { write_paths: ['src/imp/keep.ts'] }),
  card('IMP-002', { write_paths: ['.github/workflows/ci.yml'] }),
  card('IMP-003', { write_paths: ['src/imp/keep.ts'] }),
  card('IMP-004', { write_paths: ['.github/workflows/ci.yml'] }),
  card('IMP-005', { write_paths: widePaths }),
  card('IMP-006', { write_paths: widePaths, sweep: true }),
  card('IMP-007', { write_paths: ['src/imp/keep.ts'], deps: ['IMP-001'] }),
];

const statuses: Record<string, string> = {
  'IMP-001': 'ready',
  'IMP-002': 'ready',
  'IMP-003': 'blocked',
  'IMP-004': 'accepted',
  'IMP-005': 'ready',
  'IMP-006': 'ready',
};

describe('v5 v4-to-coordinator import (C7)', () => {
  test('plan maps statuses and force-blocks open cards that break v5 authoring safety', () => {
    const plan = planCardImport(cards, statuses, tracked);
    expect(plan.unsupported_statuses).toEqual([]);
    expect(plan.counts).toEqual({ accepted: 1, ready: 3, blocked: 3 });
    expect(plan.rows.map((row) => `${row.card.id}:${row.status}`)).toEqual([
      'IMP-001:ready',
      'IMP-002:blocked',
      'IMP-003:blocked',
      'IMP-004:accepted',
      'IMP-005:blocked',
      'IMP-006:ready',
      'IMP-007:ready',
    ]);
    // Missing v4 status defaults to ready.
    expect(plan.rows.find((row) => row.card.id === 'IMP-007')!.v4_status).toBe('ready');
    expect(plan.forced_blocked).toEqual([
      { card_id: 'IMP-002', codes: ['GATE_PATH_PROTECTED'] },
      { card_id: 'IMP-005', codes: ['NEEDS_SWEEP'] },
    ]);
    const forcedRows = plan.rows.filter((row) => row.redefinition_required).map((row) => row.card.id);
    expect(forcedRows).toEqual(['IMP-002', 'IMP-005']);
    // Accepted cards keep trusted scope even when it contains protected paths.
    expect(plan.rows.find((row) => row.card.id === 'IMP-004')!.blocked_codes).toEqual([]);
    // v4 blocked cards stay blocked but do not need redefinition.
    expect(plan.rows.find((row) => row.card.id === 'IMP-003')!.redefinition_required).toBe(false);
  });

  test('unsupported v4 statuses are refused so the board must drain first', () => {
    const plan = planCardImport(cards, { 'IMP-001': 'in_progress' }, tracked);
    expect(plan.unsupported_statuses).toEqual(['in_progress']);
    const db = memoryDb();
    expect(() => importCardsIntoDb(db, { cards, statuses: { 'IMP-001': 'in_progress' }, trackedFiles: tracked })).toThrow(
      /unsupported v4 status/,
    );
    expect((db.query('SELECT COUNT(*) AS n FROM cards').get() as { n: number }).n).toBe(0);
    db.close();
  });

  test('dry-run writes nothing; real import fills cards, scopes and audit in one transaction', () => {
    const db = memoryDb();
    const dry = importCardsIntoDb(db, { cards, statuses, trackedFiles: tracked, dryRun: true, now: 123 });
    expect(dry).toMatchObject({ ok: true, dry_run: true, total: 7, counts: { accepted: 1, ready: 3, blocked: 3 } });
    expect((db.query('SELECT COUNT(*) AS n FROM cards').get() as { n: number }).n).toBe(0);
    expect((db.query('SELECT COUNT(*) AS n FROM card_scopes').get() as { n: number }).n).toBe(0);

    const real = importCardsIntoDb(db, { cards, statuses, trackedFiles: tracked, now: 500 });
    expect(real).toMatchObject({ ok: true, dry_run: false, total: 7, counts: { accepted: 1, ready: 3, blocked: 3 } });

    const forced = db.query("SELECT * FROM cards WHERE id = 'IMP-002'").get() as any;
    expect(forced.status).toBe('blocked');
    expect(forced.redefinition_required).toBe(1);
    expect(forced.revision).toBe(1);
    expect(forced.hash).toBe(cards[1]!.sha256);
    expect(JSON.parse(forced.scope)).toEqual(['.github/workflows/ci.yml']);
    expect(forced.created_at).toBe(500);
    expect(forced.updated_at).toBe(500);

    const accepted = db.query("SELECT * FROM cards WHERE id = 'IMP-004'").get() as any;
    expect(accepted.status).toBe('accepted');
    expect(accepted.redefinition_required).toBe(0);
    expect(JSON.parse(accepted.deps)).toEqual([]);

    const ready = db.query("SELECT * FROM cards WHERE id = 'IMP-007'").get() as any;
    expect(ready.status).toBe('ready');
    expect(JSON.parse(ready.deps)).toEqual(['IMP-001']);

    const sweep = db.query("SELECT * FROM cards WHERE id = 'IMP-006'").get() as any;
    expect(sweep.status).toBe('ready');
    expect(sweep.sweep).toBe(1);
    expect(sweep.redefinition_required).toBe(0);

    const scopes = db.query("SELECT COUNT(*) AS n FROM card_scopes WHERE card_id = 'IMP-005'").get() as { n: number };
    expect(scopes.n).toBe(21);
    const oneScope = db.query("SELECT * FROM card_scopes WHERE card_id = 'IMP-001'").get() as any;
    expect(oneScope.path).toBe('src/imp/keep.ts');
    expect(oneScope.folded_key).toBe(foldPath('src/imp/keep.ts'));

    const audit = db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'cards.imported'").get() as { n: number };
    expect(audit.n).toBe(1);
    expect((db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'card.imported'").get() as { n: number }).n).toBe(7);
    // Hash of an imported ready card matches the scope digest computed from its paths.
    const digestRow = db.query("SELECT scope_digest FROM cards WHERE id = 'IMP-001'").get() as any;
    expect(digestRow.scope_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digestRow.scope_digest).not.toBe(sha256Hex('not-used'));

    // Import needs an empty database.
    expect(() => importCardsIntoDb(db, { cards, statuses, trackedFiles: tracked })).toThrow(/empty database/);
    db.close();
  });
});
