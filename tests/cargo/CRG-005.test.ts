import { describe, expect, test } from 'bun:test';
import { CARGO_BY_ID } from '../../src/data/cargo/catalog';
import {
  getIndustry,
  getRecipe,
  INDUSTRY_BY_ID,
} from '../../src/data/industries/catalog';
import {
  getProductionChain,
  PRODUCTION_CHAIN_BY_ID,
  PRODUCTION_CHAIN_IDS,
  PRODUCTION_CHAINS,
  type ProductionChainDef,
} from '../../src/data/industries/chains';
import { SETTINGS } from '../../src/data/settings';
import type { TruckVehicleType } from '../../src/data/vehicles/types';
import { calculatePayment } from '../../src/sim/cargo/payments';
import {
  chainFlows,
  chainLinkFlow,
  deriveChainRoles,
  ensureChainIndustriesOnMap,
  estimateTruckRouteProfit,
  findProfitableChainRoutes,
  simulateProductionChain,
  validateProductionChain,
  validateProductionChains,
} from '../../src/sim/cargo/chains';
import { createNewGameState } from '../../src/sim/core/state';
import { FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';

function sumCounts(counts: Record<string, number> | undefined): number {
  if (!counts) return 0;
  let total = 0;
  for (const amount of Object.values(counts)) total += amount;
  return total;
}

function flowSummary(chain: ProductionChainDef): Array<{
  cargoId: string;
  produced: number;
  consumed: number;
  maxFlow: number;
}> {
  return chainFlows(chain).map((flow) => ({
    cargoId: flow.cargoId,
    produced: flow.producedPerDay,
    consumed: flow.consumedPerDay,
    maxFlow: flow.maxFlowPerDay,
  }));
}

describe('CRG-005 five production chains', () => {
  test('five chains connect producers, processors and consumers through catalog recipes', () => {
    expect(PRODUCTION_CHAIN_IDS).toEqual([
      'food',
      'timber',
      'manufacturing',
      'fuel',
      'medicine',
    ]);
    expect(PRODUCTION_CHAINS.map((chain) => chain.id)).toEqual([...PRODUCTION_CHAIN_IDS]);
    expect(validateProductionChains()).toEqual([]);

    for (const id of PRODUCTION_CHAIN_IDS) {
      const chain = getProductionChain(id);
      expect(PRODUCTION_CHAIN_BY_ID.get(id)).toBe(chain);
      expect(validateProductionChain(chain)).toEqual([]);
      expect(chain.links.length).toBeGreaterThanOrEqual(3);
      expect(chain.producers.length).toBeGreaterThanOrEqual(1);
      expect(chain.processors.length).toBeGreaterThanOrEqual(1);
      expect(chain.consumers.length).toBeGreaterThanOrEqual(1);
      const roles = deriveChainRoles(chain);
      expect([...roles.producers].sort()).toEqual([...chain.producers].sort());
      expect([...roles.processors].sort()).toEqual([...chain.processors].sort());
      expect([...roles.consumers].sort()).toEqual([...chain.consumers].sort());

      for (const producerId of chain.producers) {
        expect(getIndustry(producerId).kind).toBe('producer');
        expect(chain.links.some((link) => link.from === producerId)).toBe(true);
      }
      for (const processorId of chain.processors) {
        expect(getIndustry(processorId).kind).toBe('processor');
        expect(chain.links.some((link) => link.to === processorId)).toBe(true);
        expect(chain.links.some((link) => link.from === processorId)).toBe(true);
      }
      for (const consumerId of chain.consumers) {
        expect(getIndustry(consumerId).kind).toBe('consumer');
        expect(chain.links.some((link) => link.to === consumerId)).toBe(true);
      }
      for (const link of chain.links) {
        expect(INDUSTRY_BY_ID.has(link.from)).toBe(true);
        expect(INDUSTRY_BY_ID.has(link.to)).toBe(true);
        expect(CARGO_BY_ID.has(link.cargoId)).toBe(true);
        const flow = chainLinkFlow(link);
        expect(flow.producedPerDay).toBeGreaterThan(0);
        expect(flow.consumedPerDay).toBeGreaterThan(0);
        expect(flow.maxFlowPerDay).toBe(
          Math.min(flow.producedPerDay, flow.consumedPerDay),
        );
      }
    }
  });

  test('chain link flows match recipe inputs and outputs for each link', () => {
    expect(flowSummary(getProductionChain('food'))).toEqual([
      { cargoId: 'grain', produced: 1.5, consumed: 1.4, maxFlow: 1.4 },
      { cargoId: 'flour', produced: 1.4, consumed: 1.3, maxFlow: 1.3 },
      { cargoId: 'bread', produced: 1.3, consumed: 2, maxFlow: 1.3 },
    ]);
    expect(flowSummary(getProductionChain('timber'))).toEqual([
      { cargoId: 'logs', produced: 1.5, consumed: 1.4, maxFlow: 1.4 },
      { cargoId: 'planks', produced: 1.4, consumed: 1.3, maxFlow: 1.3 },
      { cargoId: 'furniture', produced: 1.3, consumed: 1.5, maxFlow: 1.3 },
    ]);
    expect(flowSummary(getProductionChain('manufacturing'))).toEqual([
      { cargoId: 'stone', produced: 1.5, consumed: 1.5, maxFlow: 1.5 },
      { cargoId: 'iron_ore', produced: 1.5, consumed: 1.5, maxFlow: 1.5 },
      { cargoId: 'steel', produced: 1.5, consumed: 0.8, maxFlow: 0.8 },
      { cargoId: 'machinery', produced: 0.8, consumed: 0.9, maxFlow: 0.8 },
    ]);
    expect(flowSummary(getProductionChain('fuel'))).toEqual([
      { cargoId: 'crude_oil', produced: 1.5, consumed: 1.5, maxFlow: 1.5 },
      { cargoId: 'fuel', produced: 0.75, consumed: 1, maxFlow: 0.75 },
      { cargoId: 'fuel', produced: 0.75, consumed: 0.5, maxFlow: 0.5 },
      { cargoId: 'coal', produced: 1.5, consumed: 1.5, maxFlow: 1.5 },
    ]);
    expect(flowSummary(getProductionChain('medicine'))).toEqual([
      { cargoId: 'crude_oil', produced: 1.5, consumed: 1.5, maxFlow: 1.5 },
      { cargoId: 'chemicals', produced: 0.75, consumed: 0.75, maxFlow: 0.75 },
      { cargoId: 'medicine', produced: 0.75, consumed: 1, maxFlow: 0.75 },
    ]);

    // The crude oil link feeds the refinery at its full two-units-per-batch input rate.
    const crude = chainLinkFlow({ from: 'oil_well', to: 'refinery', cargoId: 'crude_oil' });
    expect(crude.fromRecipeIds).toEqual(['pump_oil']);
    expect(crude.toRecipeIds).toEqual(['refine_oil']);
    expect(getRecipe('refine_oil').inputs).toEqual([{ cargoId: 'crude_oil', amount: 2 }]);
    expect(getRecipe('refine_oil').byproducts).toEqual([{ cargoId: 'chemicals', amount: 1 }]);
  });

  test('chain simulation produces outputs, moves inputs and delivers to consumers', () => {
    for (const chain of PRODUCTION_CHAINS) {
      const result = simulateProductionChain(chain, 14);
      expect(result.chainId).toBe(chain.id);
      expect(result.days).toBe(14);

      for (const producerId of chain.producers) {
        expect(sumCounts(result.produced[producerId])).toBeGreaterThan(0);
      }
      for (const processorId of chain.processors) {
        expect(sumCounts(result.produced[processorId])).toBeGreaterThan(0);
      }
      expect(Object.values(result.moved).reduce((sum, amount) => sum + amount, 0)).toBeGreaterThan(0);

      const lastLink = chain.links[chain.links.length - 1];
      expect(result.accepted[lastLink.cargoId] ?? 0).toBeGreaterThan(0);
      for (const typeId of new Set(chain.links.flatMap((link) => [link.from, link.to]))) {
        expect(result.stocks[typeId]).toBeDefined();
      }
      expect(validateProductionChain(chain)).toEqual([]);
    }

    const food = simulateProductionChain(getProductionChain('food'), 12);
    expect(food.moved.grain ?? 0).toBeGreaterThan(0);
    expect(food.moved.flour ?? 0).toBeGreaterThan(0);
    expect(food.moved.bread ?? 0).toBeGreaterThan(0);
    expect(food.produced.mill?.flour ?? 0).toBeGreaterThan(0);
    expect(food.produced.bakery?.bread ?? 0).toBeGreaterThan(0);
    expect(food.accepted.bread ?? 0).toBeGreaterThan(0);
    expect(food.rejected.bread ?? 0).toBeGreaterThanOrEqual(0);

    const medicine = simulateProductionChain(getProductionChain('medicine'), 14);
    expect(medicine.produced.refinery?.chemicals ?? 0).toBeGreaterThan(0);
    expect(medicine.moved.chemicals ?? 0).toBeGreaterThan(0);
    expect(medicine.produced.chemical_plant?.medicine ?? 0).toBeGreaterThan(0);
    expect(medicine.accepted.medicine ?? 0).toBeGreaterThan(0);

    const again = simulateProductionChain(getProductionChain('food'), 12);
    expect(again).toEqual(food);
  });

  test('validation reports broken links, missing roles and unreachable consumers', () => {
    const food = getProductionChain('food');
    const brokenLinks = {
      ...food,
      links: food.links.slice(0, 2),
      consumers: [],
    } as ProductionChainDef;
    const linkErrors = validateProductionChain(brokenLinks);
    expect(linkErrors.some((error) => error.includes('needs at least one consumer'))).toBe(true);

    const mismatchedRoles = {
      ...food,
      consumers: ['farm'],
    } as ProductionChainDef;
    const mismatchErrors = validateProductionChain(mismatchedRoles);
    expect(mismatchErrors.some((error) => error.includes('consumers must match'))).toBe(true);

    const badLink = {
      ...food,
      links: [
        { from: 'market', to: 'farm', cargoId: 'bread' },
        ...food.links.slice(1),
      ],
    } as ProductionChainDef;
    const badErrors = validateProductionChain(badLink);
    expect(badErrors.some((error) => error.includes('consumer market cannot ship'))).toBe(true);
    expect(badErrors.some((error) => error.includes('producer farm cannot receive'))).toBe(true);

    const fourChains = validateProductionChains(PRODUCTION_CHAINS.slice(0, 4));
    expect(fourChains.some((error) => error.includes('Expected 5 production chains'))).toBe(true);
    expect(fourChains.some((error) => error.includes('Missing production chain: medicine'))).toBe(true);
  });

  test('each chain has at least one profitable route on a generated map', () => {
    const state = createNewGameState(2024);
    expect(state.mapSize).toBe(128);
    expect(state.industries.length).toBeGreaterThan(0);
    expect(state.towns.length).toBeGreaterThan(0);

    for (const chain of PRODUCTION_CHAINS) {
      expect(ensureChainIndustriesOnMap(state, chain)).toEqual([]);
      for (const typeId of [...chain.producers, ...chain.processors, ...chain.consumers]) {
        expect(state.industries.some((industry) => industry.typeId === typeId)).toBe(true);
      }
    }

    // Remove one chain consumer to check that the placement helper adds it back only on a
    // free flat lowland footprint that does not touch other industries, towns or roads.
    const pharmacyIndex = state.industries.findIndex((industry) => industry.typeId === 'pharmacy');
    expect(pharmacyIndex).toBeGreaterThanOrEqual(0);
    const pharmacy = state.industries[pharmacyIndex];
    state.industries.splice(pharmacyIndex, 1);
    const occupied = new Set<string>();
    for (const industry of state.industries) {
      for (const tile of industry.tiles) occupied.add(`${tile.x},${tile.y}`);
    }
    for (const town of state.towns) {
      for (const building of town.buildings) occupied.add(`${building.tile.x},${building.tile.y}`);
    }
    const nextIdBefore = state.nextId;
    const added = ensureChainIndustriesOnMap(state, getProductionChain('medicine'));
    expect(added).toHaveLength(1);
    expect(added[0].typeId).toBe('pharmacy');
    expect(added[0].id).toBe(nextIdBefore);
    expect(state.nextId).toBe(nextIdBefore + 1);
    expect(added[0].rotation).toBe(0);
    expect(added[0].stock).toBe(0);
    expect(added[0].inputStock).toBe(0);
    expect(added[0].tiles.length).toBe(getIndustry('pharmacy').footprint.length);
    expect(added[0].id).not.toBe(pharmacy.id);
    for (const tile of added[0].tiles) {
      const index = tile.y * state.mapSize + tile.x;
      expect(state.heights[index]).toBe(1);
      expect(state.roads[index]).toBe(false);
      expect(occupied.has(`${tile.x},${tile.y}`)).toBe(false);
    }
    expect(ensureChainIndustriesOnMap(state, getProductionChain('medicine'))).toEqual([]);

    const reports = findProfitableChainRoutes(state);
    expect(reports.map((report) => report.chainId)).toEqual([...PRODUCTION_CHAIN_IDS]);
    for (let index = 0; index < reports.length; index++) {
      const report = reports[index];
      const chain = PRODUCTION_CHAINS[index];
      expect(report.name).toBe(chain.name);
      expect(report.routes.length).toBe(chain.links.length);
      expect(report.bestProfitable).not.toBeNull();
      const best = report.bestProfitable;
      if (!best) return;
      expect(best.profitable).toBe(true);
      expect(best.profitPerDay).toBeGreaterThan(0);
      expect(best.chainId).toBe(chain.id);

      const truck = FLEET_VEHICLE_REGISTRY.byId.get(best.truckTypeId) as
        | TruckVehicleType
        | undefined;
      expect(truck).toBeDefined();
      expect(truck?.transport).toBe('truck');
      if (!truck) return;
      const payment = calculatePayment({
        cargoId: best.cargoId,
        amount: best.loadPerTrip,
        distanceTiles: best.distanceTiles,
        tripTicks: best.tripTicks,
        vehicle: { transport: 'truck', unitTypes: [truck] },
      });
      expect(best.paymentPerTrip).toBe(payment.payment);
      expect(best.loadPerTrip).toBe(
        Math.max(1, Math.min(Math.floor(truck.capacity), Math.floor(SETTINGS.stopCargoCap))),
      );
      expect(best.roundTripTicks).toBe(
        2 * (best.tripTicks + SETTINGS.stationDwellTicks),
      );
      expect(best.runningCostPerDay).toBe(truck.runningCostPerDay);
      expect(best.profitPerDay).toBeCloseTo(
        best.revenuePerDay - best.runningCostPerDay,
        2,
      );
      expect(best.revenuePerDay).toBeCloseTo(
        Math.round(best.paymentPerTrip * best.tripsPerDay * 100) / 100,
        2,
      );
      expect(best.tripsPerDay).toBeLessThanOrEqual(
        best.supplyUnitsPerDay / best.loadPerTrip + 1e-6,
      );
      expect(best.tripsPerDay).toBeLessThanOrEqual(
        SETTINGS.ticksPerDay / best.roundTripTicks + 1e-6,
      );
      const flow = chainLinkFlow(chain.links[best.linkIndex]);
      expect(best.supplyUnitsPerDay).toBe(flow.maxFlowPerDay);
      expect(best.fromIndustry).toBe(chain.links[best.linkIndex].from);
      expect(best.toIndustry).toBe(chain.links[best.linkIndex].to);
      for (const route of report.routes) {
        expect(route.distanceTiles).toBeGreaterThanOrEqual(1);
        expect(route.paymentPerTrip).toBeGreaterThan(0);
      }
    }

    const medicineReport = reports.find((report) => report.chainId === 'medicine');
    expect(medicineReport?.routes.map((route) => route.cargoId)).toEqual([
      'crude_oil',
      'chemicals',
      'medicine',
    ]);

    const grain = estimateTruckRouteProfit('grain', 10, 1.4, 'small_truck');
    const smallTruck = FLEET_VEHICLE_REGISTRY.byId.get('small_truck') as TruckVehicleType;
    const grainPayment = calculatePayment({
      cargoId: 'grain',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 46,
      vehicle: { transport: 'truck', unitTypes: [smallTruck] },
    });
    expect(grain.truckTypeId).toBe('small_truck');
    expect(grain.loadPerTrip).toBe(10);
    expect(grain.tripTicks).toBe(46);
    expect(grain.roundTripTicks).toBe(100);
    expect(grain.paymentPerTrip).toBe(grainPayment.payment);
    expect(grain.tripsPerDay).toBe(0.14);
    expect(grain.revenuePerDay).toBe(Math.round(grainPayment.payment * 0.14 * 100) / 100);
    expect(grain.profitPerDay).toBe(grain.revenuePerDay - 2);
    expect(grain.profitable).toBe(true);

    const autoTruck = estimateTruckRouteProfit('grain', 10, 1.4);
    expect(autoTruck.profitable).toBe(true);
    expect(autoTruck.profitPerDay).toBeGreaterThan(0);
    expect(autoTruck.truckTypeId.length).toBeGreaterThan(0);
  });

  test('chain data stays frozen and deterministic across repeated simulation', () => {
    expect(PRODUCTION_CHAINS.every((chain) => Object.isFrozen(chain))).toBe(true);
    expect(PRODUCTION_CHAINS.every((chain) => Object.isFrozen(chain.links))).toBe(true);
    expect(
      PRODUCTION_CHAIN_IDS.every((id) => PRODUCTION_CHAIN_BY_ID.get(id) === getProductionChain(id)),
    ).toBe(true);
    expect(validateProductionChains()).toEqual([]);
    expect(validateProductionChains()).toEqual(validateProductionChains());
    for (const chain of PRODUCTION_CHAINS) {
      expect(flowSummary(getProductionChain(chain.id))).toEqual(flowSummary(chain));
      // Repeating the simulation gives the same values: no clock or unseeded random input.
      const first = simulateProductionChain(chain, 3);
      const second = simulateProductionChain(getProductionChain(chain.id), 3);
      expect(second).toEqual(first);
    }
  });
});
