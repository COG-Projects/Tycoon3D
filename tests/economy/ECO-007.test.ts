import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_AWARDS,
  applyAwards,
  awardProgress,
  createAwardState,
  evaluateAwards,
  hasAward,
  listAwarded,
  normalizeAwardState,
  parseAwardState,
  saveAwardState,
  serializeAwardState,
  type AwardState,
} from '../../src/sim/economy/awards';

describe('ECO-007 awards and milestones', () => {
  test('triggers awards from company stats and emits one event per new award', () => {
    const stats = { deliveries: 10, routes: 1, vehiclesOwned: 3, companyValue: 100_000 };
    const state = createAwardState();
    const result = evaluateAwards(stats, state, DEFAULT_AWARDS, 42);

    expect(result.newlyAwarded.map((award) => award.id)).toEqual([
      'first_delivery',
      'ten_deliveries',
      'first_route',
      'fleet_starter',
      'company_value_100k',
    ]);
    expect(result.events).toHaveLength(5);
    expect(result.events[0]).toMatchObject({
      type: 'award',
      awardId: 'first_delivery',
      reward: 100,
      day: 42,
      current: 10,
      threshold: 1,
    });
    expect(result.state.awarded).toEqual(result.newlyAwarded.map((award) => award.id));
    expect(result.state.rewardsPaid).toBe(100 + 500 + 150 + 300 + 1_000);
    expect(hasAward(result.state, 'first_delivery')).toBe(true);
    expect(listAwarded(result.state)).toHaveLength(5);

    // Re-running with the same stats does not duplicate awards or events.
    const second = evaluateAwards(stats, result.state, DEFAULT_AWARDS, 43);
    expect(second.newlyAwarded).toEqual([]);
    expect(second.events).toEqual([]);
    expect(second.state.awarded).toEqual(result.state.awarded);
    expect(second.state.rewardsPaid).toBe(result.state.rewardsPaid);

    // A higher stat threshold can trigger later.
    const later = evaluateAwards({ deliveries: 11 }, result.state, DEFAULT_AWARDS, 50);
    expect(later.newlyAwarded).toEqual([]);
    expect(later.state.awarded).toEqual(result.state.awarded);
  });

  test('tracks progress and supports custom awards and milestones', () => {
    const custom = [
      { id: 'a', name: 'A', description: 'A award', stat: 'deliveries', threshold: 5, reward: 10 },
      { id: 'b', name: 'B', description: 'B award', stat: 'routes', threshold: 2, milestoneKey: 'route_goal' },
    ];
    const stats = { deliveries: 3, routes: 1 };
    const state = createAwardState();
    const result = evaluateAwards(stats, state, custom, null);
    expect(result.newlyAwarded).toEqual([]);
    expect(result.events).toEqual([]);
    expect(result.progress).toEqual([
      { awardId: 'a', stat: 'deliveries', current: 3, threshold: 5, remaining: 2, met: false, granted: false },
      { awardId: 'b', stat: 'routes', current: 1, threshold: 2, remaining: 1, met: false, granted: false },
    ]);
    expect(result.state.progress.a).toMatchObject({ remaining: 2, met: false });

    // Progress helper works without mutating state.
    const progress = awardProgress(state, custom, stats);
    expect(progress[0].remaining).toBe(2);
    expect(state.awarded).toEqual([]);

    // Triggering one award leaves the other in progress.
    const triggered = evaluateAwards({ deliveries: 5, routes: 1 }, state, custom, 7);
    expect(triggered.newlyAwarded.map((award) => award.id)).toEqual(['a']);
    expect(triggered.state.awarded).toEqual(['a']);
    expect(triggered.state.rewardsPaid).toBe(10);
    const remaining = awardProgress(triggered.state, custom, { deliveries: 5, routes: 1 });
    expect(remaining.find((item) => item.awardId === 'a')?.granted).toBe(true);
    expect(remaining.find((item) => item.awardId === 'b')?.granted).toBe(false);
    expect(remaining.find((item) => item.awardId === 'b')?.remaining).toBe(1);
  });

  test('saves, normalizes and round-trips award state', () => {
    const state: AwardState = {
      version: 1,
      awarded: ['a', 'a', 'b'],
      progress: {
        a: { awardId: 'a', stat: 'deliveries', current: 5, threshold: 5, remaining: 0, met: true, granted: true },
      },
      rewardsPaid: 10,
    };
    const normalized = normalizeAwardState(state);
    expect(normalized.awarded).toEqual(['a', 'b']);
    expect(normalized.rewardsPaid).toBe(10);

    const saved = saveAwardState(normalized);
    const parsed = parseAwardState(saved);
    expect(parsed).toEqual(normalized);
    const serialized = serializeAwardState(parsed);
    expect(serialized).toEqual(parsed);
    expect(JSON.parse(JSON.stringify(serialized))).toEqual(serialized);

    // Bad or missing state becomes an empty award state.
    expect(normalizeAwardState(null)).toEqual(createAwardState());
    expect(normalizeAwardState({ awarded: 'nope', rewardsPaid: -5 })).toEqual(createAwardState());
    expect(normalizeAwardState({ awarded: ['x'], rewardsPaid: 3.5 })).toMatchObject({ awarded: ['x'], rewardsPaid: 3.5 });

    // applyAwards is an alias for evaluateAwards.
    const stats = { deliveries: 1 };
    const applied = applyAwards(stats, createAwardState(), DEFAULT_AWARDS, 9);
    const evaluated = evaluateAwards(stats, createAwardState(), DEFAULT_AWARDS, 9);
    expect(applied).toEqual(evaluated);
  });

  test('does not duplicate awards across repeated evaluations', () => {
    const stats = { deliveries: 100 };
    let state = createAwardState();
    for (let i = 0; i < 5; i++) {
      const result = evaluateAwards(stats, state, DEFAULT_AWARDS, i);
      state = result.state;
      if (i === 0) expect(result.events).toHaveLength(2);
      else expect(result.events).toHaveLength(0);
    }
    expect(state.awarded.filter((id) => id === 'first_delivery')).toHaveLength(1);
    expect(state.awarded.filter((id) => id === 'ten_deliveries')).toHaveLength(1);
    expect(state.rewardsPaid).toBe(100 + 500);
  });
});
