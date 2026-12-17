import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { RouteDraft, RouteOrderDraft } from '../../../src/sim/fleet/draftTypes';
import { STOP_KIND_FOR_TRANSPORT } from '../../../src/sim/fleet/drafts';
import type { TransportKind } from '../../../src/sim/fleet/types';
import {
  CARGO_FILTER_RULES,
  addStopCall,
  isValidStopCall,
  moveStopCall,
  removeStopCall,
  updateOrderLoad,
  updateStopCall,
  validateStopCall,
} from '../../../src/sim/routes/draftEdits';

function call(overrides: Partial<RouteOrderDraft> = {}): RouteOrderDraft {
  return {
    stopId: 10,
    tile: { x: 10, y: 20 },
    load: 'full',
    waitTicks: 0,
    cargoId: null,
    ...overrides,
  };
}

function routeDraft(transport: TransportKind, orders?: RouteOrderDraft[]): RouteDraft {
  const base: Record<TransportKind, RouteOrderDraft[]> = {
    truck: [
      call({ stopId: 10, tile: { x: 10, y: 20 }, load: 'full' }),
      call({ stopId: 14, tile: { x: 14, y: 20 }, load: 'wait', waitTicks: 25 }),
      call({ stopId: 15, tile: { x: 15, y: 20 }, load: 'transfer', cargoId: 'grain' }),
    ],
    train: [
      call({ stopId: 21, tile: { x: 21, y: 30 }, load: 'load', cargoId: 'coal' }),
      call({ stopId: 22, tile: { x: 22, y: 30 }, load: 'wait', waitTicks: 40 }),
    ],
    plane: [
      call({ stopId: 31, tile: { x: 31, y: 40 }, load: 'noLoad' }),
      call({ stopId: 32, tile: { x: 32, y: 40 }, load: 'load', cargoId: 'mail' }),
    ],
    boat: [
      call({ stopId: 41, tile: { x: 41, y: 50 }, load: 'transfer', cargoId: 'fish' }),
      call({ stopId: 42, tile: { x: 42, y: 50 }, load: 'skip' }),
    ],
  };
  const name: Record<TransportKind, string> = {
    truck: 'Farm to mill',
    train: 'Rail link',
    plane: 'Air mail',
    boat: 'River run',
  };
  return {
    name: name[transport],
    transport,
    orders: orders ?? base[transport].map((o) => ({ ...o, tile: { ...o.tile } })),
    groupId: null,
  };
}

const ALL_TRANSPORTS: TransportKind[] = ['truck', 'train', 'plane', 'boat'];

function expectOk(result: ReturnType<typeof addStopCall>): RouteDraft {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.draft;
}

function expectFail(result: { ok: boolean; errors?: string[] }, text: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors.join(' ')).toContain(text);
  }
}

describe('FLT-020 route draft editing helpers', () => {
  test('add stop call appends or inserts for truck, train, plane and boat drafts without changing the input', () => {
    for (const transport of ALL_TRANSPORTS) {
      const draft = routeDraft(transport);
      const snapshot = JSON.stringify(draft);
      const added = call({ stopId: 99, tile: { x: 99, y: 7 }, load: 'load', cargoId: 'grain' });

      const appended = expectOk(addStopCall(draft, added));
      expect(appended.transport).toBe(transport);
      expect(appended.name).toBe(draft.name);
      expect(appended.orders.map((o) => o.stopId)).toEqual([
        ...draft.orders.map((o) => o.stopId),
        99,
      ]);
      expect(appended.orders[appended.orders.length - 1]).toEqual(added);
      expect(appended.orders.length).toBe(draft.orders.length + 1);

      const inserted = expectOk(addStopCall(draft, added, 0));
      expect(inserted.orders[0]).toEqual(added);
      expect(inserted.orders.map((o) => o.stopId).slice(1)).toEqual(draft.orders.map((o) => o.stopId));

      const middle = expectOk(addStopCall(draft, added, 1));
      expect(middle.orders.map((o) => o.stopId)).toEqual([
        draft.orders[0].stopId,
        99,
        ...draft.orders.slice(1).map((o) => o.stopId),
      ]);

      // The insert at the end works with an explicit index too.
      const end = expectOk(addStopCall(draft, added, draft.orders.length));
      expect(end).toEqual(appended);

      // Deterministic: a second run gives the same result.
      expect(expectOk(addStopCall(draft, added, 1))).toEqual(middle);
      // Input and its nested objects are unchanged, and results do not share order objects.
      expect(JSON.stringify(draft)).toBe(snapshot);
      expect(middle.orders[1]).not.toBe(added);
      expect(middle.orders[1].tile).not.toBe(added.tile);
      (middle.orders[1].tile as { x: number; y: number }).x = 500;
      expect(added.tile.x).toBe(99);
      expect(draft.orders[0]).not.toBe(middle.orders[0]);
    }
  });

  test('remove stop call removes the chosen call for all four transports and rejects bad indexes', () => {
    for (const transport of ALL_TRANSPORTS) {
      const draft = routeDraft(transport);
      const snapshot = JSON.stringify(draft);
      const originalIds = draft.orders.map((o) => o.stopId);

      const removed = expectOk(removeStopCall(draft, 0));
      expect(removed.orders.map((o) => o.stopId)).toEqual(originalIds.slice(1));
      const removedLast = expectOk(removeStopCall(draft, draft.orders.length - 1));
      expect(removedLast.orders.map((o) => o.stopId)).toEqual(originalIds.slice(0, -1));

      // Removing everything leaves an empty orders list, which is a valid incomplete draft.
      let emptied: RouteDraft = draft;
      for (let i = draft.orders.length - 1; i >= 0; i--) emptied = expectOk(removeStopCall(emptied, 0));
      expect(emptied.orders).toEqual([]);
      expect(emptied.transport).toBe(transport);

      for (const bad of [-1, draft.orders.length, 1.5, Number.NaN]) {
        expectFail(removeStopCall(draft, bad), 'out of range');
      }
      expectFail(removeStopCall(draft, '0' as unknown as number), 'out of range');
      expect(JSON.stringify(draft)).toBe(snapshot);
    }
  });

  test('move stop call reorders calls deterministically and rejects out-of-range indexes', () => {
    for (const transport of ALL_TRANSPORTS) {
      const draft = routeDraft(transport);
      const snapshot = JSON.stringify(draft);
      const ids = draft.orders.map((o) => o.stopId);
      const last = draft.orders.length - 1;

      expect(expectOk(moveStopCall(draft, 0, last)).orders.map((o) => o.stopId)).toEqual([
        ...ids.slice(1),
        ids[0],
      ]);
      expect(expectOk(moveStopCall(draft, last, 0)).orders.map((o) => o.stopId)).toEqual([
        ids[last],
        ...ids.slice(0, last),
      ]);
      if (draft.orders.length > 2) {
        const middle = expectOk(moveStopCall(draft, 0, 1));
        expect(middle.orders.map((o) => o.stopId)).toEqual([ids[1], ids[0], ...ids.slice(2)]);
        expect(expectOk(moveStopCall(draft, 0, 1))).toEqual(middle);
        expect(middle.orders[0].tile).not.toBe(draft.orders[0].tile);
      }
      // Moving to the same index keeps the order and still copies the draft.
      const same = expectOk(moveStopCall(draft, 1, 1));
      expect(same).toEqual(draft);
      expect(same).not.toBe(draft);
      expect(same.orders).not.toBe(draft.orders);

      for (const [from, to] of [
        [-1, 0],
        [0, -1],
        [draft.orders.length, 0],
        [0, draft.orders.length],
        [0.5, 0],
        [0, 1.5],
      ]) {
        expectFail(moveStopCall(draft, from, to), 'out of range');
      }
      expect(JSON.stringify(draft)).toBe(snapshot);
    }
  });

  test('load updates enforce waitTicks and cargoId rules for every load rule', () => {
    expect(CARGO_FILTER_RULES).toEqual(['load', 'transfer']);

    for (const transport of ALL_TRANSPORTS) {
      const draft = routeDraft(transport, [call({ stopId: 60, tile: { x: 6, y: 6 }, load: 'full' })]);
      const snapshot = JSON.stringify(draft);

      // full -> wait needs positive ticks and clears the cargo filter.
      const wait = expectOk(updateOrderLoad(draft, 0, { load: 'wait', waitTicks: 15 }));
      expect(wait.orders[0]).toEqual(
        call({ stopId: 60, tile: { x: 6, y: 6 }, load: 'wait', waitTicks: 15, cargoId: null }),
      );
      // wait -> load with zero ticks, then add a cargo filter.
      const load = expectOk(updateOrderLoad(wait, 0, { load: 'load', waitTicks: 0, cargoId: 'grain' }));
      expect(load.orders[0].load).toBe('load');
      expect(load.orders[0].cargoId).toBe('grain');
      expect(load.orders[0].waitTicks).toBe(0);
      // transfer allows a cargo filter; full and noLoad do not.
      const transfer = expectOk(updateOrderLoad(load, 0, { load: 'transfer' }));
      expect(transfer.orders[0]).toEqual(
        call({ stopId: 60, tile: { x: 6, y: 6 }, load: 'transfer', waitTicks: 0, cargoId: 'grain' }),
      );
      const noCargo = expectOk(updateOrderLoad(transfer, 0, { cargoId: null }));
      expect(noCargo.orders[0].cargoId).toBeNull();

      // Bad load updates leave the input untouched.
      expectFail(updateOrderLoad(draft, 0, { load: 'wait', waitTicks: 0 }), 'positive waitTicks');
      expectFail(updateOrderLoad(draft, 0, { load: 'wait' }), 'positive waitTicks');
      expectFail(updateOrderLoad(draft, 0, { load: 'wait', waitTicks: -3 }), 'non-negative integer');
      expectFail(updateOrderLoad(draft, 0, { load: 'skip', cargoId: 'grain' }), 'only allowed on load or transfer');
      expectFail(updateOrderLoad(draft, 0, { load: 'noLoad', cargoId: 'grain' }), 'only allowed on load or transfer');
      expectFail(updateOrderLoad(draft, 0, { load: 'full', cargoId: 'grain' }), 'only allowed on load or transfer');
      expectFail(updateOrderLoad(draft, 0, { load: 'wait', waitTicks: 5, cargoId: 'grain' }), 'only allowed on load or transfer');
      expectFail(updateOrderLoad(draft, 0, { cargoId: 'grain' }), 'only allowed on load or transfer');
      expectFail(updateOrderLoad(draft, 0, { cargoId: '' }), 'non-empty string');
      expectFail(updateOrderLoad(draft, 0, { cargoId: '   ' }), 'non-empty string');
      expectFail(updateOrderLoad(draft, 0, { load: 'fly' }), 'unknown load rule');
      expectFail(updateOrderLoad(draft, 0, { waitTicks: 1.5 }), 'non-negative integer');
      expectFail(updateOrderLoad(draft, 1, { load: 'load', waitTicks: 0 }), 'out of range');
      expectFail(updateOrderLoad(draft, -1, { load: 'load' }), 'out of range');
      expectFail(updateOrderLoad(draft, 0, {}), 'at least one field');
      expectFail(updateOrderLoad(draft, 0, { stopId: 5 }), 'unknown field stopId');
      expectFail(updateOrderLoad(draft, 0, null), 'must be an object');

      expect(JSON.stringify(draft)).toBe(snapshot);
    }
  });

  test('update stop call patches stop and tile too, and rejects bad drafts and patches', () => {
    for (const transport of ALL_TRANSPORTS) {
      const draft = routeDraft(transport);
      const snapshot = JSON.stringify(draft);
      const updated = expectOk(
        updateStopCall(draft, draft.orders.length - 1, {
          stopId: 77,
          tile: { x: 77, y: 88 },
        }),
      );
      expect(updated.orders[draft.orders.length - 1]).toEqual({
        ...draft.orders[draft.orders.length - 1],
        stopId: 77,
        tile: { x: 77, y: 88 },
      });
      expect(updated.orders[draft.orders.length - 1].tile).not.toBe(draft.orders[draft.orders.length - 1].tile);

      // Invalid patches and indexes.
      expectFail(updateStopCall(draft, 0, { stopId: 0 }), 'positive integer');
      expectFail(updateStopCall(draft, 0, { tile: { x: 1.5, y: 2 } }), 'integer x and y');
      expectFail(updateStopCall(draft, 0, { load: 'wait', waitTicks: 0 }), 'positive waitTicks');
      expectFail(updateStopCall(draft, 0, { load: 'nope' }), 'unknown load rule');
      expectFail(updateStopCall(draft, 0, { waitTicks: 3 }), 'unless load is wait');
      const noFilterIndex = draft.orders.findIndex((o) => o.load !== 'load' && o.load !== 'transfer');
      expect(noFilterIndex).toBeGreaterThanOrEqual(0);
      expectFail(updateStopCall(draft, noFilterIndex, { cargoId: 'grain' }), 'only allowed on load or transfer');
      expectFail(updateStopCall(draft, 0, { extra: true }), 'unknown field extra');
      expectFail(updateStopCall(draft, 99, { stopId: 5 }), 'out of range');
      expectFail(updateStopCall(draft, 0, []), 'must be an object');

      // Updating a load field through updateStopCall gives the same result as updateOrderLoad.
      const viaStop = expectOk(updateStopCall(draft, 0, { load: 'wait', waitTicks: 10, cargoId: null }));
      const viaLoad = expectOk(updateOrderLoad(draft, 0, { load: 'wait', waitTicks: 10, cargoId: null }));
      expect(viaStop).toEqual(viaLoad);

      expect(JSON.stringify(draft)).toBe(snapshot);
    }

    // Bad drafts are rejected by every helper.
    const badDrafts: unknown[] = [
      null,
      { ...routeDraft('truck'), name: '  ' },
      { ...routeDraft('truck'), transport: 'spaceship' },
      { ...routeDraft('truck'), orders: 'none' },
      { ...routeDraft('truck'), groupId: 0 },
    ];
    for (const bad of badDrafts) {
      for (const result of [
        addStopCall(bad, call()),
        removeStopCall(bad, 0),
        moveStopCall(bad, 0, 0),
        updateStopCall(bad, 0, { stopId: 1 }),
        updateOrderLoad(bad, 0, { load: 'skip' }),
      ]) {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
      }
    }
  });

  test('stop call validation covers each load rule and transport stop kinds stay available', () => {
    expect(isValidStopCall(call())).toBe(true);
    expect(validateStopCall(call({ load: 'wait', waitTicks: 5 }))).toEqual({ ok: true, errors: [] });
    expect(validateStopCall(call({ load: 'load', cargoId: 'grain' })).ok).toBe(true);
    expect(validateStopCall(call({ load: 'transfer', cargoId: 'grain' })).ok).toBe(true);
    expect(validateStopCall(call({ load: 'noLoad' })).ok).toBe(true);
    expect(validateStopCall(call({ load: 'skip' })).ok).toBe(true);

    expect(validateStopCall(null).ok).toBe(false);
    expect(validateStopCall(call({ stopId: 0 })).ok).toBe(false);
    expect(validateStopCall(call({ tile: { x: 0.5, y: 1 } })).ok).toBe(false);
    expect(validateStopCall(call({ load: 'wait', waitTicks: 0 })).ok).toBe(false);
    expect(validateStopCall(call({ waitTicks: 1 })).ok).toBe(false);
    expect(validateStopCall(call({ cargoId: 'grain' })).ok).toBe(false);
    expect(validateStopCall(call({ load: 'wat' })).ok).toBe(false);

    // Every transport maps to its stop kind; edits keep the transport and groupId.
    for (const transport of ALL_TRANSPORTS) {
      expect(STOP_KIND_FOR_TRANSPORT[transport]).toBeTruthy();
      const draft = { ...routeDraft(transport), groupId: 40 };
      const edited = expectOk(addStopCall(draft, call({ load: 'noLoad' })));
      expect(edited.transport).toBe(transport);
      expect(edited.groupId).toBe(40);
    }
  });

  test('draft edit source is plain TypeScript with no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../../..');
    const source = readFileSync(path.join(root, 'src/sim/routes/draftEdits.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
  });
});
