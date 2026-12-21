import { describe, expect, test } from 'bun:test';
import { MAX_IN_FLIGHT, isCoordinatorError } from '../../packages/coordinator/contract';
import {
  MAX_OPEN_PER_PC,
  defaultRosterConfig,
  parseRosterConfig,
  rosterSlots,
  validateRosterConfig,
  type PcConfig,
  type RosterConfig,
} from '../../packages/coordinator/roster';
import { cardBranchName } from '../../packages/coordinator/worktrees';
import { driveToInReview, expectCoordinatorError, latestSeq, makeEnv, seedManifest } from './helpers';

function pcEntry(n: number, overrides: Partial<PcConfig> = {}): PcConfig {
  const letter = String.fromCharCode(96 + n);
  return {
    id: `pc${n}`,
    account: letter,
    host: n === 1 ? '127.0.0.1' : `192.168.10.${n}`,
    coordinator: n === 1,
    workers: [1, 2, 3, 4].map((i) => `agent-${letter}${i}`),
    reviewers: [`taskmaster-${letter}1`],
    ...overrides,
  };
}

function fivePcConfig(): RosterConfig {
  return { pcs: [1, 2, 3, 4, 5].map((n) => pcEntry(n)) };
}

describe('v5 PC roster config and load/deadlock simulation (C6)', () => {
  test('roster: config-only growth from 1 to 5 PCs (25 slots: 20 workers + 5 reviewers), invalid configs rejected', () => {
    const one = defaultRosterConfig();
    expect(validateRosterConfig(one)).toEqual([]);
    expect(rosterSlots(one).length).toBe(5);
    expect(rosterSlots(one).filter((slot) => slot.role === 'worker').length).toBe(4);
    expect(rosterSlots(one).filter((slot) => slot.role === 'reviewer').map((slot) => slot.id)).toEqual(['taskmaster-a1']);
    expect(MAX_OPEN_PER_PC).toBe(5);

    const five = fivePcConfig();
    expect(validateRosterConfig(five)).toEqual([]);
    const slots = rosterSlots(five);
    expect(slots.length).toBe(25);
    expect(slots.filter((slot) => slot.role === 'worker').length).toBe(20);
    expect(slots.filter((slot) => slot.role === 'reviewer').length).toBe(5);
    for (const pc of five.pcs) {
      const onPc = slots.filter((slot) => slot.pc === pc.id);
      expect(onPc.length).toBe(5);
      expect(onPc.length).toBeLessThanOrEqual(pc.max_open ?? MAX_OPEN_PER_PC);
      expect(onPc.filter((slot) => slot.role === 'reviewer').length).toBe(1);
    }
    expect(slots.map((slot) => slot.id)).toContain('agent-e4');
    expect(slots.map((slot) => slot.id)).toContain('taskmaster-e1');
    // Growth: only the JSON changes; the same parser and validator accept 5 PCs.
    expect(validateRosterConfig(parseRosterConfig(JSON.stringify(five)))).toEqual([]);
    expect(() => parseRosterConfig('{}')).toThrow('pcs');

    const tooManyOpen = { pcs: [pcEntry(1, { workers: ['agent-a1', 'agent-a2', 'agent-a3', 'agent-a4', 'agent-a5'] })] };
    expect(validateRosterConfig(tooManyOpen).some((error) => error.includes('exceed max_open 5'))).toBe(true);
    const badMax = { pcs: [pcEntry(1, { max_open: 6 })] };
    expect(validateRosterConfig(badMax).some((error) => error.includes('max_open must be 1..5'))).toBe(true);
    const duplicateSlot = { pcs: [pcEntry(1), pcEntry(2, { workers: ['agent-a1'] })] };
    expect(validateRosterConfig(duplicateSlot).some((error) => error.includes('duplicate slot id: agent-a1'))).toBe(true);
    const duplicatePc = { pcs: [pcEntry(1), pcEntry(2, { id: 'pc1' })] };
    expect(validateRosterConfig(duplicatePc).some((error) => error.includes('duplicate pc id: pc1'))).toBe(true);
    const twoCoordinators = { pcs: [pcEntry(1), pcEntry(2, { coordinator: true })] };
    expect(validateRosterConfig(twoCoordinators).some((error) => error.includes('at most one PC'))).toBe(true);
    const unsafeSlot = { pcs: [pcEntry(1, { workers: ['../agent'] })] };
    expect(validateRosterConfig(unsafeSlot).some((error) => error.includes('unsafe characters'))).toBe(true);
    const noWorkers = { pcs: [pcEntry(1, { workers: [] })] };
    expect(validateRosterConfig(noWorkers).some((error) => error.includes('at least one worker'))).toBe(true);
    expect(validateRosterConfig({ pcs: [] })).toEqual(['roster needs at least one PC']);
  });

  test('25 chats, 12 queued items: all claimed, unique locks, locks freed, 20-claim cap respected and measured', () => {
    const config = fivePcConfig();
    const slots = rosterSlots(config);
    const workers = slots.filter((slot) => slot.role === 'worker').map((slot) => slot.id);
    expect(workers.length).toBe(20);

    const env = makeEnv();
    seedManifest(env.c);
    for (const slot of slots) env.c.addSlot({ id: slot.id, role: slot.role, pc: slot.pc, account: slot.account });

    // 12 queued items with disjoint scopes: 25 chats online, at most 14 active claims today.
    const twelve = Array.from({ length: 12 }, (_, i) => `LD-${String(i + 1).padStart(2, '0')}`);
    for (const [i, cardId] of twelve.entries()) env.c.addCard({ id: cardId, scope: [`src/load/item-${i + 1}.ts`], title: cardId });
    const active: Array<{ cardId: string; slot: string; claimId: number }> = [];
    for (const [i, cardId] of twelve.entries()) {
      const slot = workers[i]!;
      const claim = env.c.claimCard(slot, cardId);
      expect(claim.branch).toBe(cardBranchName({ cardId, slotId: slot, epoch: claim.epoch }));
      active.push({ cardId, slot, claimId: claim.claim_id });
    }
    expect(active.length).toBe(12);
    expect(active.length).toBeLessThanOrEqual(14);
    expect(active.length).toBeLessThanOrEqual(MAX_IN_FLIGHT);

    const heldKeys = new Set<string>();
    for (const item of active) {
      const view = env.c.cardView(item.cardId);
      expect(view.status).toBe('claimed');
      expect(view.locks.length).toBe(1);
      for (const lock of view.locks as any[]) {
        const key = String(lock.folded_key ?? lock.path ?? JSON.stringify(lock));
        expect(heldKeys.has(key)).toBe(false);
        heldKeys.add(key);
      }
    }
    expect(heldKeys.size).toBe(12);
    for (const item of active) {
      expect(env.c.releaseClaim(item.slot, item.claimId).released).toBe(true);
      expect(env.c.cardView(item.cardId).status).toBe('ready');
      expect(env.c.cardView(item.cardId).locks.length).toBe(0);
    }

    // Fixture with 21 independent cards: 20 active claims (the cap), the 21st waits with AT_CAPACITY.
    const capCards = Array.from({ length: 21 }, (_, i) => `CAP-${String(i + 1).padStart(2, '0')}`);
    for (const [i, cardId] of capCards.entries()) env.c.addCard({ id: cardId, scope: [`src/cap/item-${i + 1}.ts`] });
    const capClaims: Array<{ cardId: string; slot: string; claimId: number }> = [];
    let capAttempts = 0;
    let atCapacity = 0;
    for (let i = 0; i < 20; i += 1) {
      capAttempts += 1;
      const claim = env.c.claimCard(workers[i]!, capCards[i]!);
      capClaims.push({ cardId: capCards[i]!, slot: workers[i]!, claimId: claim.claim_id });
    }
    expect(capClaims.length).toBe(MAX_IN_FLIGHT);
    capAttempts += 1;
    const full = expectCoordinatorError(() => env.c.claimCard(workers[0]!, capCards[20]!), 'AT_CAPACITY');
    atCapacity += 1;
    expect(full.details.cap).toBe(20);
    expect(atCapacity / capAttempts).toBeLessThan(0.1);

    const freed = capClaims.shift()!;
    expect(env.c.releaseClaim(freed.slot, freed.claimId).released).toBe(true);
    const nextClaim = env.c.claimCard(freed.slot, capCards[20]!);
    for (const item of capClaims) expect(env.c.releaseClaim(item.slot, item.claimId).released).toBe(true);
    expect(env.c.releaseClaim(freed.slot, nextClaim.claim_id).released).toBe(true);
    for (const cardId of capCards) expect(env.c.cardView(cardId).locks.length).toBe(0);
    env.close();
  });

  test('contention: 12 cards in 3 shared-file groups, 20 workers, no deadlock, no starvation, locks freed once', () => {
    const slots = rosterSlots(fivePcConfig());
    const workers = slots.filter((slot) => slot.role === 'worker').map((slot) => slot.id);
    const env = makeEnv();
    seedManifest(env.c);
    for (const slot of slots) env.c.addSlot({ id: slot.id, role: slot.role, pc: slot.pc, account: slot.account });
    const cards = Array.from({ length: 12 }, (_, i) => `CT-${String(i + 1).padStart(2, '0')}`);
    for (const [i, cardId] of cards.entries()) env.c.addCard({ id: cardId, scope: [`src/shared/group-${(i % 3) + 1}.ts`], title: cardId });

    const completed = new Set<string>();
    const active = new Map<string, { slot: string; claimId: number }>();
    let claims = 0;
    let conflicts = 0;
    let rounds = 0;
    let overlapViolations = 0;
    for (; rounds < 50 && completed.size < cards.length; rounds += 1) {
      // Each holder finishes after one round and releases its claim (locks freed).
      for (const [cardId, holder] of [...active.entries()]) {
        const released = env.c.releaseClaim(holder.slot, holder.claimId);
        expect(released.released).toBe(true);
        active.delete(cardId);
        completed.add(cardId);
      }
      for (const cardId of cards) {
        if (completed.has(cardId) || active.has(cardId)) continue;
        const used = new Set([...active.values()].map((holder) => holder.slot));
        const start = claims % workers.length;
        const order = [...workers.slice(start), ...workers.slice(0, start)];
        for (const worker of order) {
          if (used.has(worker)) continue;
          try {
            const claim = env.c.claimCard(worker, cardId);
            active.set(cardId, { slot: worker, claimId: claim.claim_id });
            claims += 1;
            break;
          } catch (error) {
            if (isCoordinatorError(error) && error.code === 'SCOPE_CONFLICT') {
              conflicts += 1;
              break;
            }
            throw error;
          }
        }
      }
      // Invariant: no two active cards hold the same folded lock key.
      const keys = new Set<string>();
      for (const cardId of active.keys()) {
        for (const lock of env.c.cardView(cardId).locks as any[]) {
          const key = String(lock.folded_key ?? lock.path ?? JSON.stringify(lock));
          if (keys.has(key)) overlapViolations += 1;
          keys.add(key);
        }
      }
    }
    expect(overlapViolations).toBe(0);
    expect(completed.size).toBe(12);
    expect(active.size).toBe(0);
    expect(conflicts).toBeGreaterThan(0);
    expect(claims).toBe(12);
    expect(rounds).toBeLessThan(10);
    for (const cardId of cards) {
      expect(env.c.cardView(cardId).status).toBe('ready');
      expect(env.c.cardView(cardId).locks.length).toBe(0);
    }
    env.close();
  });

  test('wake goes to the oldest eligible waiter only, not to every waiter', async () => {
    const slots = rosterSlots(fivePcConfig());
    const workers = slots.filter((slot) => slot.role === 'worker').map((slot) => slot.id);
    const reviewers = slots.filter((slot) => slot.role === 'reviewer').map((slot) => slot.id);
    const env = makeEnv();
    seedManifest(env.c);
    for (const slot of slots) env.c.addSlot({ id: slot.id, role: slot.role, pc: slot.pc, account: slot.account });
    await driveToInReview(env, 'LD-WAKE', { worker: workers[0]! });
    const review = env.c.claimReview(reviewers[0]!, 'LD-WAKE');
    const cursor = latestSeq(env.c);
    const oldest = env.c.wait(workers[1]!, { cursor, timeoutMs: 800 });
    const second = env.c.wait(workers[2]!, { cursor, timeoutMs: 250 });
    env.c.requestChangesReview(reviewers[0]!, review.review_id, { note: 'fix' });
    const [first, other] = await Promise.all([oldest, second]);
    const claimable = first.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable).toBeTruthy();
    expect(claimable.payload.card_id).toBe('LD-WAKE');
    expect(claimable.payload.exclusive).toBe(false);
    expect(first.timed_out).toBeUndefined();
    expect(other.events).toEqual([]);
    expect(other.timed_out).toBe(true);
    env.close();
  });
});
