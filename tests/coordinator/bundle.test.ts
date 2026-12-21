import { describe, expect, test } from 'bun:test';
import { validateBundle } from '../../packages/coordinator/bundle';
import { BUNDLE_MAX_BYTES } from '../../packages/coordinator/contract';
import {
  WORKER,
  WORKER2,
  cardBundle,
  expectCoordinatorError,
  getBundleFixture,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 bundle validation (C2)', () => {
  test('valid bundle validates: head, base, changed files, size', () => {
    const fx = getBundleFixture();
    const result = validateBundle({ bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha, baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.headSha).toBe(fx.headSha);
      expect(result.baseSha).toBe(fx.baseSha);
      expect(result.files).toEqual(['src/a.ts']);
      expect(result.bytes).toBe(fx.bundle.byteLength);
      expect(result.changed[0]!.mode).toBe('100644');
      expect(result.bytes).toBeLessThan(BUNDLE_MAX_BYTES);
    }
    expect(BUNDLE_MAX_BYTES).toBe(25 * 1024 * 1024);
  });

  test('bad SHA: wrong head and wrong base are rejected', () => {
    const fx = getBundleFixture();
    const wrongHead = validateBundle({ bundle: fx.bundle, baseSha: fx.baseSha, headSha: '0'.repeat(40), baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(wrongHead.ok).toBe(false);
    if (!wrongHead.ok) {
      expect(wrongHead.code).toBe('HEAD_MISMATCH');
      expect(wrongHead.message).toMatch(/head/i);
    }
    const badFormat = validateBundle({ bundle: fx.bundle, baseSha: fx.baseSha, headSha: 'xyz', baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(badFormat.ok).toBe(false);
    const wrongBase = validateBundle({ bundle: fx.bundle, baseSha: '1'.repeat(40), headSha: fx.headSha, baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(wrongBase.ok).toBe(false);
    if (!wrongBase.ok) expect(wrongBase.code).toBe('BUNDLE_REJECTED');
    const garbage = validateBundle({
      bundle: new TextEncoder().encode('this is not a git bundle'),
      baseSha: fx.baseSha,
      headSha: fx.headSha,
      baseRepoDir: fx.repoDir,
      scope: ['src/a.ts'],
    });
    expect(garbage.ok).toBe(false);
    if (!garbage.ok) expect(garbage.code).toBe('BUNDLE_REJECTED');
  });

  test('out-of-scope and base-not-ancestor bundles are rejected', () => {
    const fx = getBundleFixture();
    const outOfScope = validateBundle({ bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha, baseRepoDir: fx.repoDir, scope: ['src/other.ts'] });
    expect(outOfScope.ok).toBe(false);
    if (!outOfScope.ok) {
      expect(outOfScope.code).toBe('SCOPE_VIOLATION');
      expect(outOfScope.message).toContain('src/a.ts');
    }
    // Divergent head built from the base: valid from base, but not a fast-forward from fx.headSha.
    const divergent = fx.fx.commitWithEntries(fx.baseSha, [{ path: 'src/a.ts', mode: '100644', content: 'export const a = 2;\n' }], 'diverged');
    const divergentBundle = fx.fx.bundle(fx.baseSha, divergent);
    const notDescendant = validateBundle({ bundle: divergentBundle, baseSha: fx.headSha, headSha: divergent, baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(notDescendant.ok).toBe(false);
    if (!notDescendant.ok) {
      expect(notDescendant.code).toBe('BUNDLE_REJECTED');
      expect(notDescendant.message).toMatch(/does not descend/);
    }
    const fromBase = validateBundle({ bundle: divergentBundle, baseSha: fx.baseSha, headSha: divergent, baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(fromBase.ok).toBe(true);
    const nonFf = validateBundle({
      bundle: divergentBundle,
      baseSha: fx.baseSha,
      headSha: divergent,
      baseRepoDir: fx.repoDir,
      scope: ['src/a.ts'],
      remoteHead: fx.headSha,
    });
    expect(nonFf.ok).toBe(false);
    if (!nonFf.ok) {
      expect(nonFf.code).toBe('BUNDLE_REJECTED');
      expect(nonFf.message).toMatch(/non-fast-forward/);
    }
    const notDescending = validateBundle({ bundle: divergentBundle, baseSha: fx.headSha, headSha: divergent, baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(notDescending.ok).toBe(false);
    if (!notDescending.ok) expect(notDescending.message).toMatch(/does not descend/);
  });

  test('oversize bundles are rejected by the 25 MiB cap before git runs', () => {
    const fx = getBundleFixture();
    const capped = validateBundle({ bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha, baseRepoDir: fx.repoDir, scope: ['src/a.ts'], maxBytes: 100 });
    expect(capped.ok).toBe(false);
    if (!capped.ok) {
      expect(capped.code).toBe('BUNDLE_REJECTED');
      expect(capped.message).toContain('above the 100 byte limit');
    }
    const huge = new Uint8Array(BUNDLE_MAX_BYTES + 1);
    const tooBig = validateBundle({ bundle: huge, baseSha: fx.baseSha, headSha: fx.headSha, baseRepoDir: fx.repoDir, scope: ['src/a.ts'] });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.message).toContain(String(BUNDLE_MAX_BYTES));
  });

  test('symlink and submodule entries are rejected', () => {
    const fx = getBundleFixture();
    const symlink = fx.fx.commitWithEntries(fx.baseSha, [{ path: 'link.txt', mode: '120000', content: 'src/a.ts' }], 'symlink');
    const symlinkBundle = fx.fx.bundle(fx.baseSha, symlink);
    const symResult = validateBundle({ bundle: symlinkBundle, baseSha: fx.baseSha, headSha: symlink, baseRepoDir: fx.repoDir, scope: ['link.txt', 'src/a.ts'] });
    expect(symResult.ok).toBe(false);
    if (!symResult.ok) {
      expect(symResult.code).toBe('BUNDLE_REJECTED');
      expect(symResult.message).toMatch(/symlink/);
    }
    const submodule = fx.fx.commitWithEntries(fx.baseSha, [{ path: 'vendor/sub', mode: '160000', sha: fx.baseSha }], 'submodule');
    const subBundle = fx.fx.bundle(fx.baseSha, submodule);
    const subResult = validateBundle({ bundle: subBundle, baseSha: fx.baseSha, headSha: submodule, baseRepoDir: fx.repoDir, scope: ['vendor/sub', 'src/a.ts'] });
    expect(subResult.ok).toBe(false);
    if (!subResult.ok) {
      expect(subResult.code).toBe('BUNDLE_REJECTED');
      expect(subResult.message).toMatch(/submodule/);
    }
  });

  test('protected gate paths in a bundle are rejected with GATE_PATH_PROTECTED', () => {
    const fx = getBundleFixture();
    const head = fx.fx.commitFile('package.json', '{"name":"changed"}\n', 'touch gate input');
    const bundle = fx.fx.bundle(fx.baseSha, head);
    const result = validateBundle({
      bundle,
      baseSha: fx.baseSha,
      headSha: head,
      baseRepoDir: fx.repoDir,
      scope: ['src/a.ts', 'package.json'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('GATE_PATH_PROTECTED');
      expect(result.message).toContain('package.json');
    }
  });

  test('core push endpoint rejects non-fast-forward, keeps dedupe idempotency, and blocks submit before push ends', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const fx = getBundleFixture();
    env.c.addCard({ id: 'BD-1', scope: ['src/a.ts'] });
    const claim = env.c.claimCard(WORKER, 'BD-1');
    expectCoordinatorError(() => env.c.pushBundle(WORKER, claim.claim_id, { bundle: fx.bundle, baseSha: fx.baseSha, headSha: '0'.repeat(40) }), 'HEAD_MISMATCH');
    const first = env.c.pushBundle(WORKER, claim.claim_id, { bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha });
    expect(first.dedupe).toBe(false);
    expect(first.branch).toBe('card/BD-1-agent-a1');
    const dup = env.c.pushBundle(WORKER, claim.claim_id, { bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha });
    expect(dup.dedupe).toBe(true);
    expect(dup.outbox_id).toBe(first.outbox_id);
    expect(env.c.listOutbox().filter((row) => row.action === 'push_branch').length).toBe(1);
    // Submit before the push call ends is refused.
    expectCoordinatorError(() => env.c.submitClaim(WORKER, claim.claim_id, { headSha: fx.headSha, title: 'BD-1' }), 'CARD_STATE');
    await env.c.dispatchOutbox();
    expect(env.fake.totalCalls('push_branch')).toBe(1);
    expect(env.c.claimView(claim.claim_id).pushed_head_sha).toBe(fx.headSha);
    const after = env.c.pushBundle(WORKER, claim.claim_id, { bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha });
    expect(after.dedupe).toBe(true);
    expect(env.fake.totalCalls('push_branch')).toBe(1);

    // A divergent bundle is a non-fast-forward against the pushed head.
    const divergent = fx.fx.commitWithEntries(fx.baseSha, [{ path: 'src/a.ts', mode: '100644', content: 'export const a = 3;\n' }], 'diverged 2');
    const divergentBundle = fx.fx.bundle(fx.baseSha, divergent);
    const nf = expectCoordinatorError(
      () => env.c.pushBundle(WORKER, claim.claim_id, { bundle: divergentBundle, baseSha: fx.baseSha, headSha: divergent }),
      'BUNDLE_REJECTED',
    );
    expect(nf.message).toMatch(/non-fast-forward/);
    // Wrong owner cannot push.
    expectCoordinatorError(() => env.c.pushBundle(WORKER2, claim.claim_id, { bundle: fx.bundle, baseSha: fx.baseSha, headSha: fx.headSha }), 'NOT_OWNER');
    // Submit with another head after the push is refused.
    expectCoordinatorError(() => env.c.submitClaim(WORKER, claim.claim_id, { headSha: divergent, title: 'BD-1' }), 'HEAD_MISMATCH');
    env.close();
  });

  test('per-card bundle helper: a bundle that changes another card file violates scope', () => {
    const cb = cardBundle('SCOPE-A');
    const fx = getBundleFixture();
    const result = validateBundle({
      bundle: cb.bundle,
      baseSha: fx.baseSha,
      headSha: cb.headSha,
      baseRepoDir: fx.repoDir,
      scope: cardBundle('SCOPE-B').scope,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('SCOPE_VIOLATION');
  });
});
