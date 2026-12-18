import { describe, expect, test } from 'bun:test';

import { getContractDefinition } from '../../src/data/economy/contracts';
import {
  RIVAL_MARKET_SAVE_VERSION,
  cargoTotalsFor,
  competeForContract,
  createRivalMarketState,
  defaultMarketRegions,
  loadRivalMarket,
  marketCargoName,
  marketLeaderFor,
  marketShareFor,
  marketShareView,
  recordMarketDelivery,
  recordMarketDeliveryAtTile,
  regionForTile,
  resolveContractAward,
  saveRivalMarket,
  type MarketCompany,
} from '../../src/sim/rivals/market';

const COMPANIES: MarketCompany[] = [
  { id: 1, name: 'Player Co', isPlayer: true },
  { id: 2, name: 'Rival North', isPlayer: false },
  { id: 3, name: 'Rival South', isPlayer: false },
];

describe('RIV-004 rival contracts and market share', () => {
  test('default regions split a 128 map into four quadrants', () => {
    const regions = defaultMarketRegions(128);
    expect(regions.map((region) => region.id)).toEqual(['nw', 'ne', 'sw', 'se']);
    expect(regionForTile(regions, { x: 0, y: 0 })?.id).toBe('nw');
    expect(regionForTile(regions, { x: 63, y: 63 })?.id).toBe('nw');
    expect(regionForTile(regions, { x: 64, y: 0 })?.id).toBe('ne');
    expect(regionForTile(regions, { x: 0, y: 64 })?.id).toBe('sw');
    expect(regionForTile(regions, { x: 127, y: 127 })?.id).toBe('se');
    expect(regionForTile(regions, { x: 200, y: 0 })).toBeNull();
    expect(() => defaultMarketRegions(1)).toThrow();
  });

  test('market share updates from delivered cargo by cargo and region', () => {
    let state = createRivalMarketState(COMPANIES, { mapSize: 128, day: 1 });

    state = recordMarketDelivery(state, {
      companyId: 1,
      cargoId: 'grain',
      regionId: 'nw',
      units: 30,
      day: 2,
    });
    expect(marketShareFor(state, 'grain', 'nw')).toEqual([
      {
        cargoId: 'grain',
        regionId: 'nw',
        companyId: 1,
        companyName: 'Player Co',
        isPlayer: true,
        units: 30,
        share: 1,
        sharePercent: 100,
      },
    ]);
    expect(state.day).toBe(2);

    // Rival gains ground: the player's share falls (loss).
    state = recordMarketDelivery(state, { companyId: 2, cargoId: 'grain', regionId: 'nw', units: 30 });
    let rows = marketShareFor(state, 'grain', 'nw');
    expect(rows.map((row) => [row.companyId, row.units, row.sharePercent])).toEqual([
      [1, 30, 50],
      [2, 30, 50],
    ]);
    expect(marketLeaderFor(state, 'grain', 'nw')).toBe(1);

    // The player delivers again and takes the lead back (win).
    state = recordMarketDelivery(state, { companyId: 1, cargoId: 'grain', regionId: 'nw', units: 40 });
    rows = marketShareFor(state, 'grain', 'nw');
    expect(rows[0]!.companyId).toBe(1);
    expect(rows[0]!.units).toBe(70);
    expect(rows[0]!.share).toBeCloseTo(70 / 100, 10);
    expect(rows[0]!.sharePercent).toBe(70);
    expect(rows[1]!.sharePercent).toBe(30);
    expect(marketLeaderFor(state, 'grain', 'nw')).toBe(1);

    // Rival 2 takes the lead in another region and cargo.
    state = recordMarketDeliveryAtTile(state, {
      companyId: 2,
      cargoId: 'grain',
      tile: { x: 100, y: 100 },
      units: 20,
    });
    expect(marketShareFor(state, 'grain', 'se')).toHaveLength(1);
    expect(marketLeaderFor(state, 'grain', 'se')).toBe(2);
    // Other cargo in the same region is separate.
    state = recordMarketDelivery(state, { companyId: 3, cargoId: 'fuel', regionId: 'se', units: 5 });
    expect(marketLeaderFor(state, 'fuel', 'se')).toBe(3);
    expect(marketLeaderFor(state, 'grain', 'se')).toBe(2);
    expect(marketLeaderFor(state, 'bread', 'nw')).toBeNull();
    expect(marketShareFor(state, 'bread', 'nw')).toEqual([]);
  });

  test('market share view exposes sorted UI rows and totals', () => {
    let state = createRivalMarketState(COMPANIES, { mapSize: 128, day: 3 });
    state = recordMarketDelivery(state, { companyId: 1, cargoId: 'grain', regionId: 'nw', units: 10 });
    state = recordMarketDelivery(state, { companyId: 2, cargoId: 'grain', regionId: 'nw', units: 15 });
    state = recordMarketDelivery(state, { companyId: 3, cargoId: 'grain', regionId: 'se', units: 5 });
    state = recordMarketDelivery(state, { companyId: 1, cargoId: 'fuel', regionId: 'nw', units: 7 });

    const view = marketShareView(state);
    expect(view.day).toBe(3);
    expect(view.cells.map((cell) => [cell.cargoId, cell.regionId, cell.totalUnits, cell.leaderCompanyId])).toEqual([
      ['fuel', 'nw', 7, 1],
      ['grain', 'nw', 25, 2],
      ['grain', 'se', 5, 3],
    ]);
    expect(view.rows.map((row) => `${row.cargoId}:${row.regionId}:${row.companyId}`)).toEqual([
      'fuel:nw:1',
      'grain:nw:2',
      'grain:nw:1',
      'grain:se:3',
    ]);
    expect(view.rows[1]!.sharePercent).toBe(60);
    expect(view.rows[2]!.sharePercent).toBe(40);

    expect(view.cargoTotals.map((row) => [row.cargoId, row.companyId, row.units, row.sharePercent])).toEqual([
      ['fuel', 1, 7, 100],
      ['grain', 2, 15, 50],
      ['grain', 1, 10, 33.33],
      ['grain', 3, 5, 16.67],
    ]);
    expect(view.regionTotals.map((row) => [row.cargoId, row.companyId, row.units, row.sharePercent])).toEqual([
      ['nw', 1, 17, 53.13],
      ['nw', 2, 15, 46.88],
      ['se', 3, 5, 100],
    ]);
    expect(cargoTotalsFor(state, 'grain').map((row) => row.companyId)).toEqual([2, 1, 3]);
    expect(marketCargoName('grain')).toBe('Grain');
    expect(marketCargoName('not_a_cargo')).toBe('not_a_cargo');
    expect(view.regions).toHaveLength(4);
  });

  test('market share rejects invalid deliveries and keeps state immutable', () => {
    const original = createRivalMarketState(COMPANIES, { day: 1 });
    const state = recordMarketDelivery(original, {
      companyId: 1,
      cargoId: 'grain',
      regionId: 'nw',
      units: 10,
    });
    expect(original.delivered).toEqual({});
    expect(original.day).toBe(1);
    expect(() =>
      recordMarketDelivery(state, { companyId: 9, cargoId: 'grain', regionId: 'nw', units: 1 }),
    ).toThrow();
    expect(() =>
      recordMarketDelivery(state, { companyId: 1, cargoId: 'nope', regionId: 'nw', units: 1 }),
    ).toThrow();
    expect(() =>
      recordMarketDelivery(state, { companyId: 1, cargoId: 'grain', regionId: 'nowhere', units: 1 }),
    ).toThrow();
    expect(() =>
      recordMarketDelivery(state, { companyId: 1, cargoId: 'grain', regionId: 'nw', units: 0 }),
    ).toThrow();
    expect(() =>
      recordMarketDeliveryAtTile(state, { companyId: 1, cargoId: 'grain', tile: { x: 500, y: 0 }, units: 1 }),
    ).toThrow();
    expect(() => createRivalMarketState([{ id: 1, name: 'A', isPlayer: true }, { id: 1, name: 'B', isPlayer: false }])).toThrow();
    expect(() => createRivalMarketState([])).toThrow();
  });

  test('rivals compete for contracts and the best bid wins', () => {
    const definition = getContractDefinition('starter_contract');
    let state = createRivalMarketState(COMPANIES, { day: 5 });
    const result = competeForContract(
      state,
      'starter_contract',
      [
        { companyId: 2, price: 2000, deliveryDays: 10 },
        { companyId: 3, price: 1500, deliveryDays: 12 },
      ],
      5,
    );
    expect(result.winner).toEqual({ companyId: 3, price: 1500, deliveryDays: 12 });
    expect(result.losers).toEqual([{ companyId: 2, price: 2000, deliveryDays: 10 }]);
    expect(result.award).toEqual({
      contractId: 'starter_contract',
      companyId: 3,
      price: 1500,
      deliveryDays: 12,
      awardedDay: 5,
      status: 'active',
      resolvedDay: null,
    });
    expect(result.state.awards).toHaveLength(1);
    expect(state.awards).toEqual([]);
    expect(result.award.price).toBeLessThanOrEqual(definition.reward);

    // The same contract cannot be contested while the award is active.
    expect(() =>
      competeForContract(result.state, 'starter_contract', [{ companyId: 2, price: 100, deliveryDays: 1 }], 6),
    ).toThrow();

    // Ties go to shorter delivery days, then lower company id.
    state = createRivalMarketState(COMPANIES, { day: 1 });
    const tieDays = competeForContract(
      state,
      'fuel_run',
      [
        { companyId: 2, price: 3000, deliveryDays: 15 },
        { companyId: 3, price: 3000, deliveryDays: 10 },
      ],
      1,
    );
    expect(tieDays.winner.companyId).toBe(3);

    const tieBoth = competeForContract(
      state,
      'chem_run',
      [
        { companyId: 3, price: 4000, deliveryDays: 10 },
        { companyId: 2, price: 4000, deliveryDays: 10 },
      ],
      1,
    );
    expect(tieBoth.winner.companyId).toBe(2);
  });

  test('award completion blocks the contract, a failed award can be retried', () => {
    const base = createRivalMarketState(COMPANIES, { day: 1 });
    const awarded = competeForContract(
      base,
      'starter_contract',
      [{ companyId: 2, price: 1800, deliveryDays: 8 }],
      1,
    );

    // Rival 2 fails: rival 3 can win the retry.
    const failed = resolveContractAward(awarded.state, 'starter_contract', 'failed', 16);
    expect(failed.award.status).toBe('failed');
    expect(failed.award.resolvedDay).toBe(16);
    expect(failed.award.companyId).toBe(2);
    expect(failed.state.day).toBe(16);

    const retried = competeForContract(
      failed.state,
      'starter_contract',
      [
        { companyId: 2, price: 1200, deliveryDays: 9 },
        { companyId: 3, price: 1100, deliveryDays: 9 },
      ],
      17,
    );
    expect(retried.winner.companyId).toBe(3);
    expect(retried.state.awards).toHaveLength(2);
    expect(retried.state.awards[0]!.status).toBe('failed');
    expect(retried.state.awards[1]!.status).toBe('active');

    const completed = resolveContractAward(retried.state, 'starter_contract', 'completed', 20);
    expect(completed.award.status).toBe('completed');
    expect(completed.award.resolvedDay).toBe(20);
    expect(() =>
      competeForContract(completed.state, 'starter_contract', [{ companyId: 2, price: 100, deliveryDays: 1 }], 21),
    ).toThrow();
    expect(() => resolveContractAward(completed.state, 'starter_contract', 'failed', 22)).toThrow();
    expect(() => resolveContractAward(awarded.state, 'starter_contract', 'failed', 0)).toThrow();
  });

  test('contract competition validates bids and companies', () => {
    const state = createRivalMarketState(COMPANIES, { day: 1 });
    const reward = getContractDefinition('starter_contract').reward;
    expect(() =>
      competeForContract(state, 'starter_contract', [{ companyId: 2, price: reward + 1, deliveryDays: 5 }], 1),
    ).toThrow();
    expect(() =>
      competeForContract(state, 'starter_contract', [{ companyId: 2, price: 100, deliveryDays: 0 }], 1),
    ).toThrow();
    expect(() =>
      competeForContract(state, 'starter_contract', [{ companyId: 2, price: 100, deliveryDays: 16 }], 1),
    ).toThrow();
    expect(() =>
      competeForContract(
        state,
        'starter_contract',
        [
          { companyId: 2, price: 100, deliveryDays: 5 },
          { companyId: 2, price: 200, deliveryDays: 5 },
        ],
        1,
      ),
    ).toThrow();
    expect(() =>
      competeForContract(state, 'starter_contract', [{ companyId: 9, price: 100, deliveryDays: 5 }], 1),
    ).toThrow();
    expect(() => competeForContract(state, 'starter_contract', [], 1)).toThrow();
    expect(() => competeForContract(state, 'not_a_contract', [{ companyId: 2, price: 1, deliveryDays: 1 }], 1)).toThrow();
    expect(() =>
      competeForContract(state, 'starter_contract', [{ companyId: 2, price: 100, deliveryDays: 5 }], -1),
    ).toThrow();
  });

  test('save and load round-trip preserves deliveries, awards and view', () => {
    let state = createRivalMarketState(COMPANIES, { mapSize: 128, day: 2 });
    state = recordMarketDelivery(state, { companyId: 1, cargoId: 'grain', regionId: 'nw', units: 12 });
    const awarded = competeForContract(
      state,
      'starter_contract',
      [{ companyId: 2, price: 2000, deliveryDays: 10 }],
      3,
    );
    state = awarded.state;
    const saved = saveRivalMarket(state);
    expect(saved.version).toBe(RIVAL_MARKET_SAVE_VERSION);
    const loaded = loadRivalMarket(JSON.parse(JSON.stringify(saved)));
    expect(loaded).toEqual(state);
    expect(marketShareView(loaded)).toEqual(marketShareView(state));
    expect(() => loadRivalMarket({ ...saved, version: 99 })).toThrow();
    expect(() => loadRivalMarket({ ...saved, delivered: { grain: { nw: { 1: 100 } }, nope: {} } })).toThrow();
    expect(() => loadRivalMarket({ ...saved, awards: [{ ...saved.awards[0], companyId: 99 }] })).toThrow();
    expect(() => loadRivalMarket('not a save')).toThrow();
  });
});
