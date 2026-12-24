import { describe, expect, test } from 'bun:test';
import { DEFAULT_ROAD_SURFACE, ROAD_SURFACE_IDS } from '../../../src/data/roads';
import {
  INFRASTRUCTURE_KINDS,
  ROAD_COST_RULES,
  calculateInfrastructureMaintenance,
  calculateRoadMaintenanceCost,
  createRoadSurfaceCounts,
  getInfrastructureMaintenanceRate,
  getNextRoadUpgrade,
  getRoadMaintenanceCost,
  getRoadMaintenancePerTilePerDay,
  getRoadSurfaceName,
  getRoadUpgradeCost,
  getRoadUpgradeCostPerTile,
  isInfrastructureKind,
  type InfrastructureAsset,
} from '../../../src/sim/economy/roadCosts';
import { ledgerTotals, reconcileCash } from '../../../src/sim/economy/ledger';
import {
  chargeRoadMaintenance,
  createRoadUpkeepState,
  ensureRoadUpkeepState,
  getRoadMaintenanceQuote,
  getRoadSurface,
  getRoadSurfaceCounts,
  getRoadUpgradeQuote,
  isRoadUpkeepState,
  processRoadMaintenance,
  pruneRoadUpkeepState,
  readRoadUpkeepState,
  setRoadUpkeepState,
  upgradeRoadTile,
  upgradeRoadTiles,
} from '../../../src/sim/roads/maintenance';
import type { GameState, TileCoord } from '../../../src/sim/types';

function makeState(size = 5, money = 50_000): GameState {
  const count = size * size;
  return {
    mapSize: size,
    heights: new Array<number>(count).fill(1),
    roads: new Array<boolean>(count).fill(false),
    money,
    day: 0,
    nextId: 1,
    ledger: [],
  } as unknown as GameState;
}

function addRoads(state: GameState, tiles: readonly TileCoord[]): void {
  for (const tile of tiles) {
    state.roads[tile.y * state.mapSize + tile.x] = true;
  }
}

function buildFourTiles(state: GameState): TileCoord[] {
  const tiles = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0 },
    { x: 3, y: 0 },
  ];
  addRoads(state, tiles);
  return tiles;
}

function roadFlags(state: GameState): boolean[] {
  return [...state.roads];
}

describe('RD-014 road maintenance and upgrade costs', () => {
  test('road cost rules use RD-006 surface tables and cover all infrastructure kinds', () => {
    expect(ROAD_COST_RULES.maintenancePeriodDays).toBe(30);
    expect(ROAD_COST_RULES.defaultSurface).toBe(DEFAULT_ROAD_SURFACE);
    expect(ROAD_COST_RULES.upgradeTiers).toEqual(ROAD_SURFACE_IDS);
    expect(Object.isFrozen(ROAD_COST_RULES)).toBe(true);
    expect(Object.isFrozen(ROAD_COST_RULES.upgradeTiers)).toBe(true);

    for (const surface of ROAD_SURFACE_IDS) {
      expect(getRoadSurfaceName(surface).length).toBeGreaterThan(0);
      expect(getRoadMaintenancePerTilePerDay(surface)).toBeGreaterThan(0);
      expect(getNextRoadUpgrade(surface)).toBe(surface === 'dirt' ? 'paved' : surface === 'paved' ? 'highway' : null);
    }
    expect(getRoadMaintenancePerTilePerDay()).toBe(0.05);
    expect(getRoadMaintenanceCost('dirt', 10, 30)).toBe(15);
    expect(getRoadMaintenanceCost('paved', 10, 30)).toBe(36);
    expect(getRoadMaintenanceCost('highway', 10, 30)).toBe(75);
    expect(() => getRoadMaintenancePerTilePerDay('gravel' as never)).toThrow('Unknown road surface');
    expect(() => getRoadMaintenanceCost('gravel' as never, 1, 1)).toThrow('Unknown road surface');

    expect(getRoadUpgradeCost('dirt', 'paved', 2)).toBe(500);
    expect(getRoadUpgradeCost('paved', 'highway', 2)).toBe(900);
    expect(getRoadUpgradeCost('dirt', 'highway', 2)).toBe(1400);
    expect(getRoadUpgradeCostPerTile('dirt', 'highway')).toBe(700);
    expect(getRoadUpgradeCost('dirt', 'dirt', 5)).toBe(0);
    expect(() => getRoadUpgradeCost('paved', 'dirt', 1)).toThrow('downgrade');
    expect(() => getRoadUpgradeCostPerTile('dirt', 'gravel' as never)).toThrow('Unknown road surface');

    expect(calculateRoadMaintenanceCost({ dirt: 10, paved: 10, highway: 10 }, 30)).toBe(15 + 36 + 75);
    expect(calculateRoadMaintenanceCost({ paved: 2.9, highway: 1 }, 30)).toBe(7.2 + 7.5);
    expect(calculateRoadMaintenanceCost({ dirt: 0 }, 30)).toBe(0);
    expect(calculateRoadMaintenanceCost({}, 30)).toBe(0);
    expect(createRoadSurfaceCounts()).toEqual({ dirt: 0, paved: 0, highway: 0 });
    expect(Object.isFrozen(createRoadSurfaceCounts())).toBe(true);

    // All infrastructure kinds share the same maintenance report; roads use live surfaces
    // and future mode assets supply their own per-tile daily rate (or zero until added).
    expect(INFRASTRUCTURE_KINDS).toEqual([
      'road',
      'track',
      'station',
      'depot',
      'bridge',
      'tunnel',
      'dock',
      'airport',
    ]);
    expect(isInfrastructureKind('road')).toBe(true);
    expect(isInfrastructureKind('track')).toBe(true);
    expect(isInfrastructureKind('magic')).toBe(false);
    const assets: InfrastructureAsset[] = [
      { kind: 'road', tiles: 10, surface: 'paved' },
      { kind: 'track', tiles: 20, maintenancePerTilePerDay: 0.6 },
      { kind: 'station', tiles: 2, maintenancePerTilePerDay: 5 },
      { kind: 'depot', tiles: 1, maintenancePerTilePerDay: 3 },
      { kind: 'bridge', tiles: 4, maintenancePerTilePerDay: 1.5 },
      { kind: 'tunnel', tiles: 3, maintenancePerTilePerDay: 2 },
      { kind: 'dock', tiles: 2, maintenancePerTilePerDay: 4 },
      { kind: 'airport', tiles: 6, maintenancePerTilePerDay: 7 },
      { kind: 'bridge', tiles: 2 },
    ];
    expect(getInfrastructureMaintenanceRate(assets[0]!)).toBe(0.12);
    expect(getInfrastructureMaintenanceRate(assets[1]!)).toBe(0.6);
    expect(getInfrastructureMaintenanceRate(assets[8]!)).toBe(0);
    const report = calculateInfrastructureMaintenance(assets, 30);
    expect(report.days).toBe(30);
    expect(report.lines).toHaveLength(assets.length);
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.lines)).toBe(true);
    expect(report.lines.map((line) => line.kind)).toEqual(assets.map((asset) => asset.kind));
    expect(report.lines[0]).toEqual({
      kind: 'road',
      tiles: 10,
      maintenancePerTilePerDay: 0.12,
      cost: 36,
    });
    expect(report.lines[8]!.cost).toBe(0);
    expect(report.total).toBe(
      Math.round(
        (36 + 360 + 300 + 90 + 180 + 180 + 240 + 1260) * 100,
      ) / 100,
    );
    expect(() => calculateInfrastructureMaintenance(assets, -1)).toThrow('non-negative');
    expect(() => calculateInfrastructureMaintenance('bad' as never)).toThrow('list');
    expect(() => getInfrastructureMaintenanceRate({ kind: 'track', tiles: 2, maintenancePerTilePerDay: -1 })).toThrow(
      'non-negative',
    );
    expect(() => getInfrastructureMaintenanceRate({ kind: 'track', tiles: 2, maintenancePerTilePerDay: Number.NaN })).toThrow(
      'non-negative',
    );
    expect(() => getInfrastructureMaintenanceRate({ kind: 'magic' as never, tiles: 1 })).toThrow(
      'Unknown infrastructure kind',
    );
  });

  test('upkeep state initializes, sanitizes, prunes and serializes as plain JSON', () => {
    const state = makeState();
    buildFourTiles(state);
    expect(readRoadUpkeepState(state)).toBeNull();
    expect(ensureRoadUpkeepState(state)).toEqual({ version: 1, surfaces: [], lastMaintenanceDay: 0 });
    expect(state.roadUpkeep).toEqual(createRoadUpkeepState());
    expect(isRoadUpkeepState(state.roadUpkeep, 5, state.roads)).toBe(true);
    expect(isRoadUpkeepState({ version: 2, surfaces: [], lastMaintenanceDay: 0 })).toBe(false);
    expect(isRoadUpkeepState({ version: 1, surfaces: [{ x: 9, y: 0, surface: 'paved' }], lastMaintenanceDay: 0 }, 5)).toBe(false);
    expect(isRoadUpkeepState({ version: 1, surfaces: [{ x: 4, y: 4, surface: 'paved' }], lastMaintenanceDay: 0 }, 5, state.roads)).toBe(false);
    expect(isRoadUpkeepState({ version: 1, surfaces: [], lastMaintenanceDay: -1 })).toBe(false);

    // Sanitize drops non-road/out-of-bounds entries, dirt overrides and duplicates.
    state.day = 20;
    state.roadUpkeep = {
      version: 1,
      lastMaintenanceDay: 12,
      surfaces: [
        { x: 0, y: 0, surface: 'paved' },
        { x: 0, y: 0, surface: 'highway' },
        { x: 3, y: 0, surface: 'dirt' },
        { x: 4, y: 4, surface: 'paved' },
        { x: 2, y: 0, surface: 'paved' },
      ],
    };
    const clean = ensureRoadUpkeepState(state);
    expect(clean.surfaces).toEqual([
      { x: 0, y: 0, surface: 'highway' },
      { x: 2, y: 0, surface: 'paved' },
    ]);
    expect(clean.lastMaintenanceDay).toBe(12);
    expect(getRoadSurface(state, 0, 0)).toBe('highway');
    expect(getRoadSurface(state, 2, 0)).toBe('paved');
    expect(getRoadSurface(state, 1, 0)).toBe('dirt');
    expect(getRoadSurface(state, 4, 4)).toBeNull();
    expect(getRoadSurface(state, 9, 9)).toBeNull();
    expect(getRoadSurfaceCounts(state)).toEqual({ dirt: 2, paved: 1, highway: 1 });

    expect(setRoadUpkeepState(state, { version: 1, surfaces: 'bad' })).toEqual({
      ok: false,
      error: 'Invalid road upkeep state.',
    });
    expect(setRoadUpkeepState(state, { version: 1, surfaces: [{ x: 1, y: 0, surface: 'paved' }], lastMaintenanceDay: 5 })).toEqual({
      ok: true,
    });
    expect(getRoadSurface(state, 1, 0)).toBe('paved');
    // lastMaintenanceDay clamps to the current day on set.
    expect(setRoadUpkeepState(state, { version: 1, surfaces: [], lastMaintenanceDay: 99 })).toEqual({ ok: true });
    expect(readRoadUpkeepState(state)!.lastMaintenanceDay).toBe(20);

    // Removing a road and pruning drops its override while keeping billing progress.
    setRoadUpkeepState(state, {
      version: 1,
      surfaces: [
        { x: 0, y: 0, surface: 'paved' },
        { x: 1, y: 0, surface: 'highway' },
      ],
      lastMaintenanceDay: 0,
    });
    state.roads[0] = false;
    expect(pruneRoadUpkeepState(state)).toEqual({ ok: true });
    expect(state.roadUpkeep!.surfaces).toEqual([{ x: 1, y: 0, surface: 'highway' }]);
    expect(getRoadSurface(state, 0, 0)).toBeNull();
    expect(pruneRoadUpkeepState(state)).toEqual({ ok: true });

    // Corrupt state is reset by ensure and snapshot is JSON-safe.
    state.roadUpkeep = { version: 9, surfaces: 'bad' } as unknown as typeof state.roadUpkeep;
    expect(readRoadUpkeepState(state)).toBeNull();
    expect(ensureRoadUpkeepState(state)).toEqual({ version: 1, surfaces: [], lastMaintenanceDay: 0 });
    const parsed = JSON.parse(JSON.stringify(state)) as GameState;
    expect(parsed.roadUpkeep).toEqual({ version: 1, surfaces: [], lastMaintenanceDay: 0 });
    expect(readRoadUpkeepState(parsed)).toEqual({ version: 1, surfaces: [], lastMaintenanceDay: 0 });
  });

  test('road tiles upgrade for cost, record upgrade ledger entries and reject invalid upgrades', () => {
    const state = makeState();
    buildFourTiles(state);
    const opening = state.money;

    const quote = getRoadUpgradeQuote(state, [{ x: 0, y: 0 }, { x: 1, y: 0 }], 'paved');
    expect(quote.ok).toBe(true);
    expect(quote.totalCost).toBe(500);
    expect(quote.tiles).toEqual([
      { x: 0, y: 0, from: 'dirt', to: 'paved', cost: 250 },
      { x: 1, y: 0, from: 'dirt', to: 'paved', cost: 250 },
    ]);
    expect(quote.surfaceCounts).toEqual({ dirt: 4, paved: 0, highway: 0 });

    const upgraded = upgradeRoadTiles(state, [{ x: 0, y: 0 }, { x: 1, y: 0 }], 'paved');
    expect(upgraded.ok).toBe(true);
    expect(upgraded.cost).toBe(500);
    expect(upgraded.upgraded).toBe(2);
    expect(upgraded.targetSurface).toBe('paved');
    expect(state.money).toBe(opening - 500);
    expect(state.ledger).toHaveLength(1);
    expect(state.ledger[0]).toMatchObject({
      day: 0,
      category: 'upgrade',
      amount: -500,
      refId: null,
    });
    expect(state.ledger[0]!.note).toContain('Paved');
    expect(upgraded.entry).toEqual(state.ledger[0]);
    expect(state.nextId).toBe(2);
    expect(getRoadSurface(state, 0, 0)).toBe('paved');
    expect(getRoadSurface(state, 1, 0)).toBe('paved');
    expect(getRoadSurface(state, 2, 0)).toBe('dirt');
    expect(getRoadSurfaceCounts(state)).toEqual({ dirt: 2, paved: 2, highway: 0 });
    expect(state.roadUpkeep).toEqual({
      version: 1,
      surfaces: [
        { x: 0, y: 0, surface: 'paved' },
        { x: 1, y: 0, surface: 'paved' },
      ],
      lastMaintenanceDay: 0,
    });

    // Dirt -> highway pays both upgrade tiers in one entry.
    const jumped = upgradeRoadTiles(state, [{ x: 2, y: 0 }], 'highway', { note: 'Express corridor' });
    expect(jumped.ok).toBe(true);
    expect(jumped.cost).toBe(700);
    expect(jumped.entry!.note).toBe('Express corridor');
    expect(getRoadSurface(state, 2, 0)).toBe('highway');

    // Single-tile default target upgrades one tier at a time.
    const nextQuote = getRoadUpgradeQuote(state, [{ x: 3, y: 0 }], 'paved');
    expect(nextQuote.totalCost).toBe(250);
    const one = upgradeRoadTile(state, 3, 0);
    expect(one.ok).toBe(true);
    expect(one.cost).toBe(250);
    expect(getRoadSurface(state, 3, 0)).toBe('paved');
    expect(upgradeRoadTile(state, 3, 0).ok).toBe(true);
    expect(getRoadSurface(state, 3, 0)).toBe('highway');
    const atTop = upgradeRoadTile(state, 3, 0);
    expect(atTop.ok).toBe(false);
    expect(atTop.error).toContain('highest surface');

    const beforeFailures = {
      money: state.money,
      ledger: state.ledger.length,
      nextId: state.nextId,
      upkeep: JSON.stringify(state.roadUpkeep),
      surfaces: getRoadSurfaceCounts(state),
    };
    const failures = [
      () => upgradeRoadTile(state, 4, 4, 'paved'),
      () => upgradeRoadTile(state, 9, 9, 'paved'),
      () => upgradeRoadTile(state, 0, 0, 'paved'),
      () => upgradeRoadTile(state, 2, 0, 'paved'),
      () => upgradeRoadTile(state, 0, 0, 'gravel' as never),
      () => upgradeRoadTiles(state, [], 'paved'),
      () => upgradeRoadTiles(state, [{ x: 0, y: 0 }, { x: 0, y: 0 }], 'highway'),
      () => upgradeRoadTiles(state, [{ x: -1, y: 0 }], 'paved'),
      () => upgradeRoadTiles(state, [{ x: 0.5, y: 0 }], 'paved'),
    ];
    for (const attempt of failures) {
      const result = attempt();
      expect(result.ok).toBe(false);
      expect(result.error).toBeTruthy();
    }
    expect(state.money).toBe(beforeFailures.money);
    expect(state.ledger).toHaveLength(beforeFailures.ledger);
    expect(state.nextId).toBe(beforeFailures.nextId);
    expect(JSON.stringify(state.roadUpkeep)).toBe(beforeFailures.upkeep);
    expect(getRoadSurfaceCounts(state)).toEqual(beforeFailures.surfaces);

    // Note validation and low cash reject atomically without touching roads or ledger.
    const longNote = upgradeRoadTiles(state, [{ x: 0, y: 0 }], 'highway', { note: 'x'.repeat(201) });
    expect(longNote.ok).toBe(false);
    expect(longNote.error).toContain('200 characters');
    expect(upgradeRoadTiles(state, [{ x: 0, y: 0 }], 'highway', { note: 42 as never }).ok).toBe(false);

    const poor = makeState(5, 100);
    buildFourTiles(poor);
    const flags = roadFlags(poor);
    const rejected = upgradeRoadTiles(poor, [{ x: 0, y: 0 }], 'highway');
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain('Not enough cash');
    expect(poor.money).toBe(100);
    expect(poor.ledger).toHaveLength(0);
    expect(poor.nextId).toBe(1);
    expect(poor.roadUpkeep).toBeUndefined();
    expect(poor.roads).toEqual(flags);
    expect(getRoadSurface(poor, 0, 0)).toBe('dirt');
    expect(getRoadUpgradeQuote(poor, [{ x: 0, y: 0 }], 'paved')).toMatchObject({ ok: true, totalCost: 250 });
    expect(getRoadUpgradeQuote(poor, [{ x: 0, y: 0 }], 'paved').surfaceCounts).toEqual({
      dirt: 4,
      paved: 0,
      highway: 0,
    });
  });

  test('periodic maintenance charges every 30 days, records ledger and tracks surface upgrades', () => {
    const state = makeState();
    buildFourTiles(state);
    const opening = state.money;
    upgradeRoadTiles(state, [{ x: 0, y: 0 }, { x: 1, y: 0 }], 'paved');

    state.day = 29;
    const before = getRoadMaintenanceQuote(state);
    expect(before.periodsDue).toBe(0);
    expect(before.daysDue).toBe(0);
    expect(before.amount).toBe(0);
    expect(before.nextDueDay).toBe(30);
    const nothing = chargeRoadMaintenance(state);
    expect(nothing).toMatchObject({ ok: true, charged: 0, periods: 0, days: 0 });
    expect(nothing.entry).toBeUndefined();
    expect(state.ledger).toHaveLength(1);
    expect(state.roadUpkeep!.lastMaintenanceDay).toBe(0);

    // Day 30: 2 dirt * 0.05 + 2 paved * 0.12 = 0.34/day * 30 days = 10.2.
    state.day = 30;
    const quote = getRoadMaintenanceQuote(state);
    expect(quote).toMatchObject({
      periodDays: 30,
      periodsDue: 1,
      daysDue: 30,
      amount: 10.2,
      lastMaintenanceDay: 0,
      billedThroughDay: 30,
      nextDueDay: 60,
      roadTiles: 4,
    });
    expect(quote.surfaceCounts).toEqual({ dirt: 2, paved: 2, highway: 0 });
    const charged = chargeRoadMaintenance(state);
    expect(charged.ok).toBe(true);
    expect(charged.charged).toBe(10.2);
    expect(charged.periods).toBe(1);
    expect(charged.days).toBe(30);
    expect(charged.skipped).toBe(false);
    expect(charged.surfaceCounts).toEqual({ dirt: 2, paved: 2, highway: 0 });
    expect(charged.quote).toEqual(quote);
    expect(charged.entry).toMatchObject({
      day: 30,
      category: 'maintenance',
      amount: -10.2,
      refId: null,
    });
    expect(charged.entry!.note).toContain('Road maintenance');
    expect(state.ledger).toHaveLength(2);
    expect(state.ledger[1]).toEqual(charged.entry);
    expect(state.roadUpkeep!.lastMaintenanceDay).toBe(30);
    const cents = (value: number): number => Math.round(value * 100) / 100;
    expect(cents(state.money)).toBe(cents(opening - 500 - 10.2));
    expect(state.nextId).toBe(3);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(ledgerTotals(state.ledger)).toMatchObject({ count: 2, income: 0, expenses: 510.2, net: -510.2 });

    // No double charge in the same period; the next period bills again at day 60.
    expect(chargeRoadMaintenance(state)).toMatchObject({ ok: true, charged: 0, periods: 0 });
    state.day = 60;
    const second = chargeRoadMaintenance(state);
    expect(second.ok).toBe(true);
    expect(second.charged).toBe(10.2);
    expect(second.entry!.day).toBe(60);
    expect(state.ledger).toHaveLength(3);
    expect(state.roadUpkeep!.lastMaintenanceDay).toBe(60);
    expect(cents(state.money)).toBe(cents(opening - 500 - 20.4));
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);

    // Catch up on several missed periods in one charge; upgrades raise the rate.
    upgradeRoadTiles(state, [{ x: 2, y: 0 }, { x: 3, y: 0 }], 'highway'); // +1400
    const moneyBeforeCatchUp = state.money;
    state.day = 60 + 30 * 3 + 5; // day 155: 3 full periods (90 days) due, 5 days carry
    const catchUpQuote = getRoadMaintenanceQuote(state);
    expect(catchUpQuote.periodsDue).toBe(3);
    expect(catchUpQuote.daysDue).toBe(90);
    // 2 paved * 0.12 + 2 highway * 0.25 = 0.74/day * 90 = 66.6.
    expect(catchUpQuote.amount).toBe(66.6);
    expect(catchUpQuote.nextDueDay).toBe(180);
    const catchUp = chargeRoadMaintenance(state, { note: 'Quarterly catch-up' });
    expect(catchUp.ok).toBe(true);
    expect(catchUp.charged).toBe(66.6);
    expect(catchUp.periods).toBe(3);
    expect(catchUp.days).toBe(90);
    expect(catchUp.entry!.note).toBe('Quarterly catch-up');
    expect(state.roadUpkeep!.lastMaintenanceDay).toBe(150);
    expect(cents(state.money)).toBe(cents(moneyBeforeCatchUp - 66.6));
    expect(state.day).toBe(155);
    expect(getRoadMaintenanceQuote(state).periodsDue).toBe(0);
    expect(getRoadMaintenanceQuote(state).nextDueDay).toBe(180);

    // processRoadMaintenance is the day-by-day alias and advances only complete periods.
    state.day = 180;
    const alias = processRoadMaintenance(state);
    expect(alias.ok).toBe(true);
    expect(alias.charged).toBe(22.2); // 0.74/day * 30 = 22.2
    expect(state.roadUpkeep!.lastMaintenanceDay).toBe(180);
    expect(state.roads.every((value, index) => value === state.roads[index])).toBe(true);
    expect(state.roads.filter(Boolean)).toHaveLength(4);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
  });

  test('low cash never deletes roads; overdraft is opt-in and records the ledger entry', () => {
    const state = makeState(5, 2);
    buildFourTiles(state);
    const flags = roadFlags(state);
    state.day = 30;

    const quote = getRoadMaintenanceQuote(state);
    expect(quote.amount).toBe(6);
    const skipped = chargeRoadMaintenance(state);
    expect(skipped.ok).toBe(false);
    expect(skipped.error).toBe('Not enough cash for road maintenance.');
    expect(skipped.skipped).toBe(true);
    expect(skipped.charged).toBe(0);
    expect(skipped.periods).toBe(1);
    expect(skipped.days).toBe(30);
    expect(skipped.quote).toEqual(quote);
    expect(skipped.surfaceCounts).toEqual({ dirt: 4, paved: 0, highway: 0 });
    expect(skipped.entry).toBeUndefined();
    // Nothing changed: roads, cash, ledger and billing day all stay intact.
    expect(state.roads).toEqual(flags);
    expect(state.money).toBe(2);
    expect(state.ledger).toHaveLength(0);
    expect(state.nextId).toBe(1);
    expect(state.roadUpkeep).toBeUndefined();
    expect(getRoadSurfaceCounts(state)).toEqual({ dirt: 4, paved: 0, highway: 0 });
    expect(getRoadMaintenanceQuote(state).periodsDue).toBe(1);

    // Once cash is added, the same due period is charged normally.
    state.money = 100;
    const paid = chargeRoadMaintenance(state);
    expect(paid.ok).toBe(true);
    expect(paid.charged).toBe(6);
    expect(paid.entry).toMatchObject({ category: 'maintenance', amount: -6 });
    expect(state.money).toBe(94);
    expect(state.roads).toEqual(flags);
    expect(state.ledger).toHaveLength(1);
    expect(state.roadUpkeep!.lastMaintenanceDay).toBe(30);
    expect(reconcileCash(state.ledger, 100, state.money).balanced).toBe(true);

    // Explicit overdraft charges even with low cash and still keeps every road.
    const poor = makeState(5, 2);
    buildFourTiles(poor);
    const poorFlags = roadFlags(poor);
    poor.day = 30;
    const overdraft = chargeRoadMaintenance(poor, { allowOverdraft: true });
    expect(overdraft.ok).toBe(true);
    expect(overdraft.charged).toBe(6);
    expect(overdraft.entry).toMatchObject({ category: 'maintenance', amount: -6 });
    expect(poor.money).toBe(-4);
    expect(poor.roads).toEqual(poorFlags);
    expect(poor.roadUpkeep!.lastMaintenanceDay).toBe(30);
    expect(reconcileCash(poor.ledger, 2, poor.money).balanced).toBe(true);
    expect(chargeRoadMaintenance(poor, { allowOverdraft: false, note: 'x'.repeat(201) }).ok).toBe(false);
    expect(chargeRoadMaintenance(poor, { allowOverdraft: 'yes' as never }).ok).toBe(false);

    // An empty road network has no maintenance cost but still advances billing periods.
    const empty = makeState();
    empty.day = 60;
    const emptyResult = chargeRoadMaintenance(empty);
    expect(emptyResult.ok).toBe(true);
    expect(emptyResult.charged).toBe(0);
    expect(emptyResult.roadTiles).toBe(0);
    expect(emptyResult.entry).toBeUndefined();
    expect(empty.ledger).toHaveLength(0);
    expect(empty.money).toBe(50_000);
    expect(empty.roadUpkeep!.lastMaintenanceDay).toBe(60);
    expect(getRoadMaintenanceQuote(empty).nextDueDay).toBe(90);

    // Invalid state returns an error instead of touching roads.
    const bad = { mapSize: 5, roads: [] } as unknown as GameState;
    const badResult = chargeRoadMaintenance(bad);
    expect(badResult.ok).toBe(false);
    expect(badResult.error).toContain('Invalid road network state');
    expect(readRoadUpkeepState(bad)).toBeNull();
    expect(() => getRoadMaintenanceQuote(bad)).toThrow('Invalid road network state');
  });

  test('upgraded road state and ledger survive JSON save round-trips', () => {
    const state = makeState();
    buildFourTiles(state);
    upgradeRoadTiles(state, [{ x: 0, y: 0 }], 'paved');
    state.day = 30;
    chargeRoadMaintenance(state);
    const opening = 50_000;
    expect(state.roadUpkeep).toBeDefined();
    const saved = JSON.parse(JSON.stringify(state)) as GameState;
    expect(saved.roadUpkeep).toEqual(state.roadUpkeep);
    expect(saved.ledger).toEqual(state.ledger);
    expect(saved.money).toBe(state.money);
    expect(saved.nextId).toBe(state.nextId);
    expect(readRoadUpkeepState(saved)).toEqual(readRoadUpkeepState(state));
    expect(getRoadSurface(saved, 0, 0)).toBe('paved');
    expect(getRoadSurface(saved, 1, 0)).toBe('dirt');
    expect(getRoadSurfaceCounts(saved)).toEqual({ dirt: 3, paved: 1, highway: 0 });
    expect(getRoadMaintenanceQuote(saved).lastMaintenanceDay).toBe(30);
    expect(getRoadMaintenanceQuote(saved).nextDueDay).toBe(60);
    expect(reconcileCash(saved.ledger, opening, saved.money).balanced).toBe(true);

    // A parsed save continues to charge maintenance on its upgraded network.
    saved.day = 60;
    const next = chargeRoadMaintenance(saved);
    expect(next.ok).toBe(true);
    // 3 dirt * 0.05 + 1 paved * 0.12 = 0.27/day * 30 = 8.1.
    expect(next.charged).toBe(8.1);
    expect(saved.ledger).toHaveLength(3);
    expect(saved.roads.filter(Boolean)).toHaveLength(4);
  });
});
