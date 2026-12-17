import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { COSTS } from '../../src/data/costs';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
} from '../../src/data/economy/difficulty';
import {
  RIVAL_CATCH_UP_RULES,
  RIVAL_DIFFICULTY_PROFILES,
  type RivalDifficultyProfileDef,
} from '../../src/data/rivals/difficulty';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { getRivalStartingCash, getRivalStrength } from '../../src/sim/economy/difficulty';
import { LOAN_RULES } from '../../src/sim/economy/loans';
import { createRivalCompany, validateRivalCompany } from '../../src/sim/rivals/company';
import {
  catchUpBonus,
  catchUpGap,
  createScaledRival,
  getRivalDifficultyProfile,
  listRivalDifficultyProfiles,
  rivalBasePaceMultiplier,
  rivalCatchUpStandings,
  rivalExpansionIntervalDays,
  rivalPaceWithCatchUp,
  rivalStartingCapital,
  validateRivalDifficultyData,
} from '../../src/sim/rivals/difficulty';

describe('RIV-009 rival difficulty and catch-up rules', () => {
  test('difficulty profiles cover easy, normal and hard and match ECO-009', () => {
    expect(DIFFICULTY_LEVELS).toEqual(['easy', 'normal', 'hard']);
    expect(DEFAULT_DIFFICULTY).toBe('normal');
    expect(validateRivalDifficultyData()).toEqual([]);

    expect(RIVAL_DIFFICULTY_PROFILES.easy).toEqual({
      level: 'easy',
      startingCapitalMultiplier: 0.75,
      expansionPaceMultiplier: 0.75,
    });
    expect(RIVAL_DIFFICULTY_PROFILES.normal).toEqual({
      level: 'normal',
      startingCapitalMultiplier: 1,
      expansionPaceMultiplier: 1,
    });
    expect(RIVAL_DIFFICULTY_PROFILES.hard).toEqual({
      level: 'hard',
      startingCapitalMultiplier: 1.25,
      expansionPaceMultiplier: 1.25,
    });
    for (const level of DIFFICULTY_LEVELS) {
      const profile = getRivalDifficultyProfile(level);
      expect(profile.level).toBe(level);
      expect(profile.startingCapitalMultiplier).toBe(getRivalStrength(level));
      expect(profile.expansionPaceMultiplier).toBe(getRivalStrength(level));
    }
    expect(getRivalDifficultyProfile()).toEqual(RIVAL_DIFFICULTY_PROFILES.normal);
    expect(listRivalDifficultyProfiles()).toEqual([
      RIVAL_DIFFICULTY_PROFILES.easy,
      RIVAL_DIFFICULTY_PROFILES.normal,
      RIVAL_DIFFICULTY_PROFILES.hard,
    ]);

    // Catch-up rules: starts at a 10% gap, full at 60%, at most +30% pace.
    expect(RIVAL_CATCH_UP_RULES).toEqual({
      baseExpansionDays: 10,
      gapThreshold: 0.1,
      fullBonusGap: 0.6,
      maxBonus: 0.3,
    });

    // Returned profiles are fresh copies: changing them cannot change data.
    const profile = getRivalDifficultyProfile('easy');
    profile.startingCapitalMultiplier = 99;
    profile.expansionPaceMultiplier = 99;
    expect(getRivalDifficultyProfile('easy')).toEqual(RIVAL_DIFFICULTY_PROFILES.easy);
    const list = listRivalDifficultyProfiles();
    list[0].expansionPaceMultiplier = 1;
    expect(listRivalDifficultyProfiles()[0]).toEqual(RIVAL_DIFFICULTY_PROFILES.easy);

    // Unknown levels are refused.
    for (const bad of ['nightmare', '', null, 3]) {
      expect(() => getRivalDifficultyProfile(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => rivalStartingCapital(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => rivalBasePaceMultiplier(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => rivalExpansionIntervalDays(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() =>
        rivalCatchUpStandings(bad, [{ id: 1, value: 100 }]),
      ).toThrow(`Unknown difficulty: ${String(bad)}.`);
    }
  });

  test('difficulty changes rival starting capital and expansion pace, not rules or costs', () => {
    const costsBefore = JSON.stringify(COSTS);
    const vehiclesBefore = JSON.stringify(STAGE1_VEHICLE_TYPES);
    const settingsBefore = JSON.stringify(SETTINGS);
    const loanRulesBefore = JSON.stringify(LOAN_RULES);

    // Starting capital follows the shared ECO-009 scaling and rounding.
    expect(rivalStartingCapital('easy')).toBe(37_500);
    expect(rivalStartingCapital('normal')).toBe(50_000);
    expect(rivalStartingCapital('hard')).toBe(62_500);
    expect(rivalStartingCapital()).toBe(50_000);
    expect(rivalStartingCapital('easy')).toBeLessThan(rivalStartingCapital('normal'));
    expect(rivalStartingCapital('normal')).toBeLessThan(rivalStartingCapital('hard'));
    for (const level of DIFFICULTY_LEVELS) {
      for (const base of [0, 10_001, 40_000, SETTINGS.startingMoney]) {
        expect(rivalStartingCapital(level, base)).toBe(getRivalStartingCash(level, base));
        expect(Number.isInteger(rivalStartingCapital(level, base))).toBe(true);
      }
    }
    expect(rivalStartingCapital('easy', 40_000)).toBe(30_000);
    expect(rivalStartingCapital('hard', 40_000)).toBe(50_000);
    expect(rivalStartingCapital('hard', 10_001)).toBe(12_501);
    expect(() => rivalStartingCapital('easy', -1)).toThrow(
      'Rival base cash must be a non-negative finite number.',
    );
    expect(() => rivalStartingCapital('easy', Number.NaN)).toThrow(
      'Rival base cash must be a non-negative finite number.',
    );

    // Expansion pace: lower on easy, normal on normal and higher on hard.
    expect(rivalBasePaceMultiplier('easy')).toBe(0.75);
    expect(rivalBasePaceMultiplier('normal')).toBe(1);
    expect(rivalBasePaceMultiplier('hard')).toBe(1.25);
    expect(rivalBasePaceMultiplier()).toBe(1);

    // Days between expansion steps: base 10 days becomes 13.33, 10 and 8 days.
    expect(rivalExpansionIntervalDays('easy')).toBeCloseTo(10 / 0.75, 10);
    expect(rivalExpansionIntervalDays('normal')).toBe(10);
    expect(rivalExpansionIntervalDays('hard')).toBe(8);
    expect(rivalExpansionIntervalDays('hard', 20)).toBe(16);
    expect(rivalExpansionIntervalDays('normal', 20)).toBe(20);
    expect(rivalExpansionIntervalDays('easy')).toBeGreaterThan(rivalExpansionIntervalDays('normal'));
    expect(rivalExpansionIntervalDays('normal')).toBeGreaterThan(rivalExpansionIntervalDays('hard'));
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => rivalExpansionIntervalDays('normal', bad)).toThrow(
        'Rival expansion base days must be a positive finite number.',
      );
    }

    // Scaled rivals use the RIV-001 company factory with only the cash scaled.
    const scaled = DIFFICULTY_LEVELS.map((level) => createScaledRival(level, { id: 2, name: 'Rival' }));
    expect(scaled.map((company) => company.cash)).toEqual([37_500, 50_000, 62_500]);
    expect(scaled[0]).toEqual(
      createRivalCompany({ id: 2, name: 'Rival', startingCash: 37_500 }),
    );
    expect(scaled[2]).toEqual(
      createRivalCompany({ id: 2, name: 'Rival', startingCash: 62_500 }),
    );
    for (const company of scaled) {
      expect(validateRivalCompany(company)).toEqual([]);
      expect(company.debt).toBe(0);
      expect(company.vehicles).toEqual([]);
      expect(company.routes).toEqual([]);
      expect(company.ledger).toEqual([]);
    }
    const withDebt = createScaledRival('hard', {
      id: 5,
      name: 'Debt Rival',
      baseCash: 40_000,
      startingDebt: 7_000,
    });
    expect(withDebt.cash).toBe(50_000);
    expect(withDebt.debt).toBe(7_000);
    expect(validateRivalCompany(withDebt)).toEqual([]);
    const scaledDefault = createScaledRival('normal', { id: 3, name: 'Default Cash' });
    expect(scaledDefault.cash).toBe(SETTINGS.startingMoney);
    expect(() => createScaledRival('normal', null as never)).toThrow('input');

    // Nothing in the rules, costs, vehicle stats or loan rules changes.
    expect(JSON.stringify(COSTS)).toBe(costsBefore);
    expect(JSON.stringify(STAGE1_VEHICLE_TYPES)).toBe(vehiclesBefore);
    expect(JSON.stringify(SETTINGS)).toBe(settingsBefore);
    expect(JSON.stringify(LOAN_RULES)).toBe(loanRulesBefore);
  });

  test('catch-up gap and bonus scale from the threshold to the cap and never help the leader', () => {
    // Relative gap behind a 100,000 leader.
    expect(catchUpGap(100_000, 100_000)).toBe(0);
    expect(catchUpGap(120_000, 100_000)).toBe(0); // above the leader is not a gap
    expect(catchUpGap(90_000, 100_000)).toBeCloseTo(0.1, 10);
    expect(catchUpGap(65_000, 100_000)).toBeCloseTo(0.35, 10);
    expect(catchUpGap(40_000, 100_000)).toBeCloseTo(0.6, 10);
    expect(catchUpGap(10_000, 100_000)).toBeCloseTo(0.9, 10);
    expect(catchUpGap(0, 100_000)).toBe(1);
    expect(catchUpGap(-5_000, 100_000)).toBe(1); // clamped
    // Zero or negative leader value: tied is 0, trailing counts as the full gap.
    expect(catchUpGap(0, 0)).toBe(0);
    expect(catchUpGap(-100, 0)).toBe(1);
    expect(catchUpGap(50, 0)).toBe(0);

    // Bonus: 0 up to 10% gap, straight line to 30% at 60% gap, capped at 30%.
    expect(catchUpBonus(100_000, 100_000)).toBe(0); // leader
    expect(catchUpBonus(120_000, 100_000)).toBe(0); // above leader
    expect(catchUpBonus(95_000, 100_000)).toBe(0); // 5% gap
    expect(catchUpBonus(90_000, 100_000)).toBe(0); // 10% gap at threshold
    expect(catchUpBonus(80_000, 100_000)).toBe(0.06); // 20% gap: 20% of bonus
    expect(catchUpBonus(65_000, 100_000)).toBe(0.15); // 35% gap: half of bonus
    expect(catchUpBonus(50_000, 100_000)).toBe(0.24); // 50% gap: 80% of bonus
    expect(catchUpBonus(40_000, 100_000)).toBe(0.3); // 60% gap at cap
    expect(catchUpBonus(10_000, 100_000)).toBe(0.3); // 90% gap capped
    expect(catchUpBonus(0, 100_000)).toBe(0.3);
    expect(catchUpBonus(-100, 0)).toBe(0.3);
    expect(catchUpBonus(0, 0)).toBe(0);

    // The leader never gets catch-up pace: base pace only at each difficulty.
    expect(rivalPaceWithCatchUp('easy', 100_000, 100_000)).toBe(0.75);
    expect(rivalPaceWithCatchUp('normal', 100_000, 100_000)).toBe(1);
    expect(rivalPaceWithCatchUp('hard', 100_000, 100_000)).toBe(1.25);
    // Trailing companies get the bonus on top of the level's base pace.
    expect(rivalPaceWithCatchUp('easy', 40_000, 100_000)).toBe(0.975);
    expect(rivalPaceWithCatchUp('normal', 40_000, 100_000)).toBe(1.3);
    expect(rivalPaceWithCatchUp('hard', 40_000, 100_000)).toBe(1.625);
    expect(rivalPaceWithCatchUp('normal', 65_000, 100_000)).toBe(1.15);
    expect(rivalPaceWithCatchUp('normal', 90_000, 100_000)).toBe(1);
    expect(rivalPaceWithCatchUp('normal', -100, 0)).toBe(1.3);

    expect(() => catchUpGap(Number.NaN, 1)).toThrow('Company value must be a finite number.');
    expect(() => catchUpGap(1, Number.POSITIVE_INFINITY)).toThrow(
      'Leader value must be a finite number.',
    );
    expect(() => catchUpBonus(Number.NaN, 1)).toThrow('Company value must be a finite number.');
  });

  test('catch-up standings help trailing companies, keep every leader unhelped and keep input order', () => {
    const standings = [
      { id: 1, value: 100_000 },
      { id: 2, value: 65_000 },
      { id: 3, value: 10_000 },
    ];
    const normal = rivalCatchUpStandings('normal', standings);
    expect(normal.level).toBe('normal');
    expect(normal.leaderValue).toBe(100_000);
    expect(normal.leaderIds).toEqual([1]);
    expect(normal.baseExpansionDays).toBe(10);
    expect(normal.entries.map((entry) => entry.id)).toEqual([1, 2, 3]);

    const [leader, mid, tail] = normal.entries;
    // Leader: no bonus, base pace, base interval. Leader is never slowed down.
    expect(leader).toEqual({
      id: 1,
      value: 100_000,
      gap: 0,
      catchUpBonus: 0,
      paceMultiplier: 1,
      expansionIntervalDays: 10,
    });
    // Mid (35% gap): +15% pace, so expansion comes sooner than the leader's 10 days.
    expect(mid).toEqual({
      id: 2,
      value: 65_000,
      gap: 0.35,
      catchUpBonus: 0.15,
      paceMultiplier: 1.15,
      expansionIntervalDays: 10 / 1.15,
    });
    expect(mid.expansionIntervalDays).toBeLessThan(leader.expansionIntervalDays);
    // Tail (90% gap): capped +30% pace.
    expect(tail).toEqual({
      id: 3,
      value: 10_000,
      gap: 0.9,
      catchUpBonus: 0.3,
      paceMultiplier: 1.3,
      expansionIntervalDays: 10 / 1.3,
    });
    expect(tail.expansionIntervalDays).toBeLessThan(mid.expansionIntervalDays);

    // Tied leaders all get 0 bonus and base pace; only trailing companies are helped.
    const tie = rivalCatchUpStandings('normal', [
      { id: 1, value: 100_000 },
      { id: 2, value: 100_000 },
      { id: 3, value: 50_000 },
    ]);
    expect(tie.leaderValue).toBe(100_000);
    expect(tie.leaderIds).toEqual([1, 2]);
    expect(tie.entries[0]).toMatchObject({ id: 1, gap: 0, catchUpBonus: 0, paceMultiplier: 1 });
    expect(tie.entries[1]).toMatchObject({ id: 2, gap: 0, catchUpBonus: 0, paceMultiplier: 1 });
    expect(tie.entries[2]).toMatchObject({
      id: 3,
      gap: 0.5,
      catchUpBonus: 0.24,
      paceMultiplier: 1.24,
    });

    // When every company is level, nobody is behind and nobody gets a bonus.
    const level = rivalCatchUpStandings('hard', [
      { id: 4, value: 30_000 },
      { id: 5, value: 30_000 },
    ]);
    expect(level.leaderIds).toEqual([4, 5]);
    expect(level.entries.every((entry) => entry.catchUpBonus === 0)).toBe(true);
    expect(level.entries.every((entry) => entry.paceMultiplier === 1.25)).toBe(true);
    expect(level.entries.every((entry) => entry.expansionIntervalDays === 8)).toBe(true);

    // Same standings at easy and hard: difficulty scales the base pace, catch-up is the
    // same bonus on top, and the leader stays at the level's base pace.
    const easy = rivalCatchUpStandings('easy', standings);
    const hard = rivalCatchUpStandings('hard', standings);
    expect(easy.entries[0].paceMultiplier).toBe(0.75);
    expect(easy.entries[2].catchUpBonus).toBe(0.3);
    expect(easy.entries[2].paceMultiplier).toBe(0.975);
    expect(easy.entries[2].expansionIntervalDays).toBeCloseTo(10 / 0.975, 10);
    expect(hard.entries[0].paceMultiplier).toBe(1.25);
    expect(hard.entries[0].expansionIntervalDays).toBe(8);
    expect(hard.entries[2].catchUpBonus).toBe(0.3);
    expect(hard.entries[2].paceMultiplier).toBe(1.625);
    expect(hard.entries[2].expansionIntervalDays).toBeCloseTo(10 / 1.625, 10);
    for (const result of [easy, normal, hard, tie, level]) {
      for (const entry of result.entries) {
        expect(entry.catchUpBonus).toBeGreaterThanOrEqual(0);
        expect(entry.catchUpBonus).toBeLessThanOrEqual(RIVAL_CATCH_UP_RULES.maxBonus);
        if (result.leaderIds.includes(entry.id)) {
          expect(entry.catchUpBonus).toBe(0);
          expect(entry.paceMultiplier).toBe(
            getRivalDifficultyProfile(result.level).expansionPaceMultiplier,
          );
        }
      }
    }

    // Custom base days scale every interval proportionally.
    const custom = rivalCatchUpStandings('normal', standings, { baseDays: 20 });
    expect(custom.baseExpansionDays).toBe(20);
    expect(custom.entries[0].expansionIntervalDays).toBe(20);
    expect(custom.entries[2].expansionIntervalDays).toBe(20 / 1.3);

    // Negative company values behind a zero leader still count as trailing.
    const broke = rivalCatchUpStandings('normal', [
      { id: 1, value: 0 },
      { id: 2, value: -5_000 },
    ]);
    expect(broke.leaderIds).toEqual([1]);
    expect(broke.entries[0].catchUpBonus).toBe(0);
    expect(broke.entries[1]).toMatchObject({ gap: 1, catchUpBonus: 0.3, paceMultiplier: 1.3 });

    // Input validation: bad standings, ids, values and options are refused.
    expect(() => rivalCatchUpStandings('normal', [])).toThrow('non-empty list');
    expect(() => rivalCatchUpStandings('normal', null as never)).toThrow('non-empty list');
    expect(() => rivalCatchUpStandings('normal', ['x' as never])).toThrow('standing 0');
    expect(() =>
      rivalCatchUpStandings('normal', [
        { id: 1, value: 100 },
        { id: 1, value: 50 },
      ]),
    ).toThrow('repeated');
    expect(() => rivalCatchUpStandings('normal', [{ id: 0, value: 100 }])).toThrow('id');
    expect(() => rivalCatchUpStandings('normal', [{ id: 1.5, value: 100 }])).toThrow('id');
    expect(() => rivalCatchUpStandings('normal', [{ id: 1, value: Number.NaN }])).toThrow(
      'finite number',
    );
    expect(() =>
      rivalCatchUpStandings('normal', [{ id: 1, value: 100 }], { baseDays: 0 }),
    ).toThrow('base days');
    expect(() =>
      rivalCatchUpStandings('normal', [{ id: 1, value: 100 }], null as never),
    ).toThrow('options');

    // Standings calls do not change the inputs.
    const before = JSON.stringify(standings);
    rivalCatchUpStandings('hard', standings);
    expect(JSON.stringify(standings)).toBe(before);
  });

  test('rival difficulty modules are plain TypeScript with no Three.js or unseeded random', () => {
    const root = path.resolve(import.meta.dir, '../..');
    for (const relative of ['src/sim/rivals/difficulty.ts', 'src/data/rivals/difficulty.ts']) {
      const source = readFileSync(path.join(root, relative), 'utf8');
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/\bMath\.random\b/);
      expect(source).not.toMatch(/\bMath\.random\b/);
      expect(source).not.toMatch(/\bDate\.now\b/);
      expect(source).not.toMatch(
        /\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/,
      );
      expect(source).not.toMatch(
        /\b(?:from|import)\s*\(?\s*['"][^'"]*(?:render\/|ui\/|audio\/)['"]/,
      );
    }

    // Data constants are frozen so callers cannot change the balance tables by accident.
    expect(Object.isFrozen(RIVAL_DIFFICULTY_PROFILES)).toBe(true);
    expect(Object.isFrozen(RIVAL_DIFFICULTY_PROFILES.easy)).toBe(true);
    expect(Object.isFrozen(RIVAL_CATCH_UP_RULES)).toBe(true);
    // The profile type only carries the two pace/capital multipliers and the level.
    const profileKeys = Object.keys(RIVAL_DIFFICULTY_PROFILES.normal) as (keyof RivalDifficultyProfileDef)[];
    expect(profileKeys.sort()).toEqual([
      'expansionPaceMultiplier',
      'level',
      'startingCapitalMultiplier',
    ]);
  });
});
