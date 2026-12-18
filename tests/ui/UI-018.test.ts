import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  AIRPORT_KIND_DEFS,
  buildAirport,
  listAirports,
  type AirportKind,
} from '../../src/sim/air/airports';
import type { GameState, TileCoord } from '../../src/sim/types';
import type { BuyVehicleRequest } from '../../src/sim/fleet/actions';
import type { RefitVehicleRequest } from '../../src/sim/fleet/refit';
import type { ServiceVehicleRequest } from '../../src/sim/fleet/service';
import {
  AIRPORT_BUILD_INFO,
  AIRPORT_BUILD_MODES,
  AirportBuildTool,
  createAirportBuildActions,
  createAirportBuildTool,
  getAirportBuildGhost,
  isAirportBuildMode,
  type AirportBuildActions,
} from '../../src/ui/tools/airportBuild';
import {
  AIRCRAFT_DEALER_REGISTRY,
  AIRCRAFT_MIN_AIRPORT_LABELS,
  AircraftDealerPanel,
  buildAircraftDealerView,
  createAircraftDealerActions,
  createAircraftDealerPanel,
  getAircraftRangeWarnings,
  hangarFleet,
  listAircraftDealerTypes,
  type AircraftDealerActions,
} from '../../src/ui/panels/aircraftDealer';

function tile(x: number, y: number): TileCoord {
  return { x, y };
}

function makeState(
  options: {
    size?: number;
    fill?: number;
    heights?: ReadonlyArray<readonly [number, number, number]>;
    money?: number;
    routes?: unknown[];
  } = {},
): GameState {
  const size = options.size ?? 12;
  const heights = new Array<number>(size * size).fill(options.fill ?? 1);
  for (const [x, y, height] of options.heights ?? []) heights[y * size + x] = height;
  const state = {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money: options.money ?? 100_000,
    buildSpend: 0,
    nextId: 1,
    vehicles: [],
    routes: options.routes ?? [],
    groups: [],
    stations: [],
    depots: [],
    industries: [],
    towns: [],
    ledger: [],
    day: 0,
    tickInDay: 0,
    truck: null,
  } as unknown as GameState;
  return state;
}

function hangarState(money = 100_000): GameState {
  const state = makeState({ money: 100_000 });
  const built = buildAirport(state, 'hangar', tile(1, 1), { name: 'Main Hangar' });
  if (!built.ok) throw new Error(`hangar setup failed: ${built.error}`);
  state.money = money;
  return state;
}

class FakeElement {
  tagName: string;
  className = '';
  textContent = '';
  value = '';
  title = '';
  disabled = false;
  type = '';
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  listeners: Record<string, Array<() => void>> = {};

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [];
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  addEventListener(type: string, listener: () => void): void {
    (this.listeners[type] ??= []).push(listener);
  }

  click(): void {
    if (this.disabled) return;
    for (const listener of this.listeners.click ?? []) listener();
  }

  change(value: string): void {
    this.value = value;
    for (const listener of this.listeners.change ?? []) listener();
  }

  findByClass(className: string): FakeElement | null {
    if (this.className.split(/\s+/).includes(className)) return this;
    for (const child of this.children) {
      const found = child.findByClass(className);
      if (found) return found;
    }
    return null;
  }

  findAllByClass(className: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.className.split(/\s+/).includes(className)) out.push(this);
    for (const child of this.children) out.push(...child.findAllByClass(className));
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('.')) return this.findByClass(selector.slice(1));
    return null;
  }
}

const originalDocument = globalThis.document;

function installFakeDocument(): void {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeElement(tag),
  };
}

afterEach(() => {
  (globalThis as unknown as { document: unknown }).document = originalDocument;
});

describe('UI-018 airport build tool', () => {
  test('mode info covers airstrip, regional, international and hangar', () => {
    expect(AIRPORT_BUILD_MODES).toEqual(['airstrip', 'regional', 'international', 'hangar']);
    for (const kind of AIRPORT_BUILD_MODES) {
      expect(AIRPORT_BUILD_INFO[kind].kind).toBe(kind);
      expect(AIRPORT_BUILD_INFO[kind].label.length).toBeGreaterThan(0);
      expect(AIRPORT_BUILD_INFO[kind].hint.length).toBeGreaterThan(0);
      expect(isAirportBuildMode(kind)).toBe(true);
    }
    expect(isAirportBuildMode('runway')).toBe(false);
    expect(isAirportBuildMode(null)).toBe(false);
  });

  test('ghost previews footprint, bays, class and cost for each airport type', () => {
    const state = makeState();
    for (const kind of AIRPORT_BUILD_MODES) {
      const def = AIRPORT_KIND_DEFS[kind];
      const ghost = getAirportBuildGhost(state, { kind, tile: tile(1, 1) });
      expect(ghost.valid).toBe(true);
      expect(ghost.reason).toBeNull();
      expect(ghost.kind).toBe(kind);
      expect(ghost.cost).toBe(def.baseCost);
      expect(ghost.costLabel).toBe(`$${def.baseCost.toLocaleString('en-US')}`);
      expect(ghost.footprint).toHaveLength(def.footprintTiles);
      expect(ghost.tiles).toEqual(ghost.footprint);
      expect(ghost.bays).toBe(def.bays);
      expect(ghost.maxAircraftClass).toBe(def.maxAircraftClass);
      expect(ghost.label).toBe(def.label);
      expect(ghost.footprint[0]).toEqual(tile(1, 1));
      expect(ghost.footprint[ghost.footprint.length - 1]).toEqual(
        tile(1 + def.footprintSize - 1, 1 + def.footprintSize - 1),
      );
    }
    expect(getAirportBuildGhost(state, { kind: 'airstrip', tile: tile(1, 1) }).cost).toBe(6000);
    expect(getAirportBuildGhost(state, { kind: 'regional', tile: tile(1, 1) }).cost).toBe(18000);
    expect(getAirportBuildGhost(state, { kind: 'international', tile: tile(1, 1) }).cost).toBe(45000);
    expect(getAirportBuildGhost(state, { kind: 'hangar', tile: tile(1, 1) }).cost).toBe(2000);
  });

  test('ghost rejects water, uneven land, roads, occupied tiles and bad input', () => {
    const water = makeState({ heights: [[2, 2, 0]] });
    const onWater = getAirportBuildGhost(water, { kind: 'airstrip', tile: tile(1, 1) });
    expect(onWater.valid).toBe(false);
    expect(onWater.cost).toBe(0);
    expect(onWater.reason).toBe('Cannot build on water.');
    expect(onWater.footprint).toHaveLength(9);

    const uneven = makeState({ heights: [[2, 2, 3]] });
    const onUneven = getAirportBuildGhost(uneven, { kind: 'airstrip', tile: tile(1, 1) });
    expect(onUneven.valid).toBe(false);
    expect(onUneven.reason).toBe('Airport footprint must be nearly flat (height difference at most 1).');
    expect(onUneven.footprint).toHaveLength(9);

    const gentle = makeState({ heights: [[2, 2, 2]] });
    expect(getAirportBuildGhost(gentle, { kind: 'airstrip', tile: tile(1, 1) }).valid).toBe(true);

    const roadState = makeState();
    roadState.roads[2 * 12 + 2] = true;
    const onRoad = getAirportBuildGhost(roadState, { kind: 'airstrip', tile: tile(1, 1) });
    expect(onRoad.valid).toBe(false);
    expect(onRoad.reason).toBe('Cannot build an airport on a road.');

    const occupied = makeState();
    expect(buildAirport(occupied, 'hangar', tile(1, 1)).ok).toBe(true);
    const onHangar = getAirportBuildGhost(occupied, { kind: 'airstrip', tile: tile(1, 1) });
    expect(onHangar.valid).toBe(false);
    expect(onHangar.reason).toBe('This tile is already in use.');

    const edge = getAirportBuildGhost(makeState(), { kind: 'regional', tile: tile(10, 10) });
    expect(edge.valid).toBe(false);
    expect(edge.reason).toBe('Airport footprint is outside the map.');

    expect(getAirportBuildGhost(makeState(), { kind: 'airstrip', tile: null }).reason).toBe(
      'Choose a tile on the map.',
    );
    expect(
      getAirportBuildGhost(makeState(), { kind: 'airstrip', tile: { x: 1.5, y: 2 } }).reason,
    ).toBe('Airport anchor must be a whole tile coordinate.');
    expect(
      getAirportBuildGhost(makeState(), { kind: 'runway' as AirportKind, tile: tile(1, 1) }).reason,
    ).toBe('Unknown airport build mode.');
  });

  test('tool commits through the real build action and reports failures', () => {
    const state = makeState();
    const tool = createAirportBuildTool(createAirportBuildActions(state), { kind: 'airstrip' });
    expect(tool.getKind()).toBe('airstrip');
    expect(tool.getTile()).toBeNull();
    expect(tool.getError()).toBeNull();
    let changes = 0;
    tool.onChange(() => {
      changes++;
    });
    tool.setTile(tile(1, 1));
    tool.setName('North Field');
    expect(changes).toBe(2);
    const ghost = tool.getGhost(state);
    expect(ghost.valid).toBe(true);
    expect(tool.getLastGhost()).toEqual(ghost);
    const built = tool.commit(state);
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(6000);
    expect(built.tiles).toHaveLength(9);
    expect(built.airport?.kind).toBe('airstrip');
    expect(built.airport?.name).toBe('North Field');
    expect(state.money).toBe(94_000);
    expect(state.buildSpend).toBe(6000);
    expect(tool.getError()).toBeNull();
    expect(listAirports(state)).toHaveLength(1);

    // Invalid tile: no money change and error kept.
    tool.setKind('hangar');
    tool.setTile(tile(1, 1));
    const overlap = tool.commit(state);
    expect(overlap.ok).toBe(false);
    expect(overlap.error).toBe('This tile is already in use.');
    expect(tool.getError()).toBe('This tile is already in use.');
    expect(state.money).toBe(94_000);

    // Not enough money from the real action.
    const poor = makeState({ money: 100 });
    const poorTool = new AirportBuildTool(createAirportBuildActions(poor), { kind: 'hangar' });
    poorTool.setTile(tile(1, 1));
    const failed = poorTool.commit(poor);
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe('Not enough money.');
    expect(poor.money).toBe(100);
    expect(listAirports(poor)).toHaveLength(0);

    // Throwing actions host is caught.
    const throwing: AirportBuildActions = {
      buildAirport: () => {
        throw new Error('boom');
      },
    };
    const throwingTool = createAirportBuildTool(throwing, { kind: 'hangar' });
    throwingTool.setTile(tile(1, 1));
    const thrown = throwingTool.commit(makeState());
    expect(thrown.ok).toBe(false);
    expect(thrown.error).toBe('boom');
  });
});

describe('UI-018 aircraft dealer view and range warnings', () => {
  test('lists all aircraft with class, range, speed, capacity and minimum airport', () => {
    const types = listAircraftDealerTypes();
    expect(types).toHaveLength(16);
    expect(types.map((type) => type.id)).toContain('sky_hopper');
    const hopper = types.find((type) => type.id === 'sky_hopper');
    expect(hopper).toBeDefined();
    expect(hopper?.vehicleClass).toBe('feeder');
    expect(hopper?.capacity).toBe(12);
    expect(hopper?.speedTilesPerSec).toBe(3.5);
    expect(hopper?.range).toBe(32);
    expect(hopper?.minAirport).toBe('airstrip');
    expect(hopper?.purchaseCost).toBe(12_000);
    const twin = types.find((type) => type.id === 'cargo_twin');
    expect(twin?.minAirport).toBe('regional');
    expect(twin?.range).toBe(64);
    const jet = types.find((type) => type.id === 'freight_jet');
    expect(jet?.minAirport).toBe('international');
    expect(jet?.range).toBe(120);
    expect(AIRCRAFT_DEALER_REGISTRY.types).toHaveLength(16);
    expect(AIRCRAFT_MIN_AIRPORT_LABELS.airstrip).toBe('Airstrip');
    expect(AIRCRAFT_MIN_AIRPORT_LABELS.regional).toBe('Regional Airport');
    expect(AIRCRAFT_MIN_AIRPORT_LABELS.international).toBe('International Airport');
  });

  test('view shows capacity, speed, range, minimum airport and price stats', () => {
    const view = buildAircraftDealerView('sky_hopper');
    expect(view).not.toBeNull();
    expect(view?.name).toBe('Sky Hopper');
    expect(view?.capacity).toBe(12);
    expect(view?.speedLabel).toBe('3.5 tiles/s');
    expect(view?.rangeLabel).toBe('32 tiles');
    expect(view?.minAirportLabel).toBe('Airstrip');
    expect(view?.priceLabel).toBe('$12,000');
    expect(view?.stats.map((stat) => stat.key)).toEqual([
      'capacity',
      'speed',
      'range',
      'minAirport',
      'price',
    ]);
    expect(view?.stats.find((stat) => stat.key === 'capacity')?.value).toBe('12 units');
    expect(view?.stats.find((stat) => stat.key === 'speed')?.value).toBe('3.5 tiles/s');
    expect(view?.stats.find((stat) => stat.key === 'range')?.value).toBe('32 tiles');
    expect(view?.stats.find((stat) => stat.key === 'minAirport')?.value).toBe('Airstrip');
    expect(view?.stats.find((stat) => stat.key === 'price')?.value).toBe('$12,000');
    expect(buildAircraftDealerView('freight_jet')?.minAirportLabel).toBe('International Airport');
    expect(buildAircraftDealerView('nope')).toBeNull();
    expect(buildAircraftDealerView(null)).toBeNull();
    expect(buildAircraftDealerView('')).toBeNull();
  });

  test('range warnings flag legs longer than the aircraft range', () => {
    const longRoute = {
      id: 5,
      name: 'North Run',
      transport: 'plane',
      orders: [
        { id: 1, stopId: 1, tile: tile(0, 0), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
        { id: 2, stopId: 2, tile: tile(80, 0), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
      ],
      groupId: null,
    };
    const state = makeState({ routes: [longRoute] });
    const hopper = getAircraftRangeWarnings(state, 'sky_hopper', 5);
    expect(hopper).toHaveLength(2);
    expect(hopper[0]?.distance).toBe(80);
    expect(hopper[0]?.range).toBe(32);
    expect(hopper[0]?.from).toEqual(tile(0, 0));
    expect(hopper[0]?.to).toEqual(tile(80, 0));
    expect(hopper[0]?.message).toContain('Range warning');
    expect(hopper[0]?.message).toContain('Sky Hopper');
    expect(hopper[0]?.message).toContain('80-tile leg');
    expect(hopper[0]?.message).toContain('North Run');
    expect(getAircraftRangeWarnings(state, 'cargo_twin', 5)).toHaveLength(2);
    expect(getAircraftRangeWarnings(state, 'freight_jet', 5)).toEqual([]);

    const triangle = {
      id: 6,
      name: 'Triangle',
      transport: 'plane',
      orders: [
        { id: 1, stopId: 1, tile: tile(0, 0), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
        { id: 2, stopId: 2, tile: tile(30, 0), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
        { id: 3, stopId: 3, tile: tile(0, 60), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
      ],
      groupId: null,
    };
    const triState = makeState({ routes: [triangle] });
    const warnings = getAircraftRangeWarnings(triState, 'sky_hopper', 6);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.fromIndex).toBe(1);
    expect(warnings[0]?.toIndex).toBe(2);
    expect(warnings[0]?.distance).toBe(67.08);
    expect(warnings[1]?.fromIndex).toBe(2);
    expect(warnings[1]?.toIndex).toBe(0);
    expect(warnings[1]?.distance).toBe(60);

    const truckRoute = { id: 7, name: 'Road', transport: 'truck', orders: [], groupId: null };
    expect(getAircraftRangeWarnings(makeState({ routes: [truckRoute] }), 'sky_hopper', 7)).toEqual([]);
    expect(getAircraftRangeWarnings(state, 'sky_hopper', 99)).toEqual([]);
    expect(getAircraftRangeWarnings(state, 'sky_hopper', null)).toEqual([]);
    expect(getAircraftRangeWarnings(null, 'sky_hopper', 5)).toEqual([]);
  });
});

describe('UI-018 aircraft dealer actions', () => {
  test('hangarFleet maps only hangars to fleet depots', () => {
    const state = makeState();
    expect(buildAirport(state, 'airstrip', tile(1, 1)).ok).toBe(true);
    expect(buildAirport(state, 'hangar', tile(5, 5), { name: 'Main Hangar' }).ok).toBe(true);
    const fleet = hangarFleet(state);
    expect(fleet).toHaveLength(1);
    expect(fleet[0]?.kind).toBe('hangar');
    expect(fleet[0]?.tile).toEqual(tile(5, 5));
    expect(fleet[0]?.tiles).toHaveLength(4);
    expect(fleet[0]?.orientation).toBe(0);
  });

  test('buys, refits and services aircraft through real fleet actions', () => {
    const state = hangarState();
    const actions = createAircraftDealerActions(state);
    const bought = actions.buyAircraft({ transport: 'plane', typeId: 'sky_hopper', depotId: 1 });
    expect(bought.ok).toBe(true);
    expect(bought.cost).toBe(12_000);
    expect(state.money).toBe(88_000);
    const vehicle = state.vehicles[0]!;
    expect(vehicle.transport).toBe('plane');
    expect(vehicle.typeId).toBe('sky_hopper');
    expect(vehicle.tile).toEqual(tile(1, 0));

    const refit = actions.refitAircraft({
      vehicleId: vehicle.id,
      depotId: 1,
      targetTypeId: 'cargo_twin',
    });
    expect(refit.ok).toBe(true);
    expect(refit.cost).toBe(600 + (26_000 - 12_000));
    expect(refit.job?.changes[0]?.toTypeId).toBe('cargo_twin');
    expect(state.money).toBe(88_000 - 14_600);
    expect(vehicle.status).toBe('servicing');

    const second = actions.buyAircraft({ transport: 'plane', typeId: 'sky_hopper', depotId: 1 });
    expect(second.ok).toBe(true);
    const plane = state.vehicles[1]!;
    plane.units[0]!.condition = 0.5;
    const before = state.money;
    const serviced = actions.serviceAircraft({ vehicleId: plane.id, depotId: 1 });
    expect(serviced.ok).toBe(true);
    expect(serviced.cost).toBeGreaterThan(0);
    expect(plane.units[0]!.condition).toBe(1);
    expect(state.money).toBe(before - (serviced.cost ?? 0));
  });

  test('reports buy, refit and service errors without changing state', () => {
    const poor = hangarState(100);
    const poorActions = createAircraftDealerActions(poor);
    const noMoney = poorActions.buyAircraft({ transport: 'plane', typeId: 'sky_hopper', depotId: 1 });
    expect(noMoney.ok).toBe(false);
    expect(noMoney.error).toBe('Not enough money for a plane.');
    expect(poor.money).toBe(100);
    expect(poor.vehicles).toHaveLength(0);

    const state = hangarState();
    const actions = createAircraftDealerActions(state);
    const unknownDepot = actions.buyAircraft({ transport: 'plane', typeId: 'sky_hopper', depotId: 99 });
    expect(unknownDepot.ok).toBe(false);
    expect(unknownDepot.error).toBe('Unknown depot: 99.');
    const unknownType = actions.buyAircraft({ transport: 'plane', typeId: 'nope', depotId: 1 });
    expect(unknownType.ok).toBe(false);
    expect(unknownType.error).toContain('Unknown vehicle type');
    expect(state.vehicles).toHaveLength(0);
    const missingVehicle = actions.serviceAircraft({ vehicleId: 999, depotId: 1 });
    expect(missingVehicle.ok).toBe(false);
    expect(missingVehicle.error).toBe('Unknown vehicle: 999.');
    const noTarget = actions.refitAircraft({ vehicleId: 999, depotId: 1, targetTypeId: 'cargo_twin' });
    expect(noTarget.ok).toBe(false);
  });
});

function fakeActions(overrides: Partial<AircraftDealerActions> = {}): {
  actions: AircraftDealerActions;
  buys: BuyVehicleRequest[];
  refits: RefitVehicleRequest[];
  services: ServiceVehicleRequest[];
} {
  const buys: BuyVehicleRequest[] = [];
  const refits: RefitVehicleRequest[] = [];
  const services: ServiceVehicleRequest[] = [];
  const actions: AircraftDealerActions = {
    buyAircraft(request) {
      buys.push(request);
      return overrides.buyAircraft ? overrides.buyAircraft(request) : { ok: true, cost: 12_000 };
    },
    refitAircraft(request) {
      refits.push(request);
      return overrides.refitAircraft ? overrides.refitAircraft(request) : { ok: true, cost: 14_600 };
    },
    serviceAircraft(request) {
      services.push(request);
      return overrides.serviceAircraft ? overrides.serviceAircraft(request) : { ok: true, cost: 3_000 };
    },
  };
  return { actions, buys, refits, services };
}

describe('UI-018 aircraft dealer panel', () => {
  test('mounts stats, range warnings and calls actions only', () => {
    installFakeDocument();
    const route = {
      id: 5,
      name: 'North Run',
      transport: 'plane',
      orders: [
        { id: 1, stopId: 1, tile: tile(0, 0), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
        { id: 2, stopId: 2, tile: tile(80, 0), load: 'full', status: 'valid', ghostTicks: 0, waitTicks: 0, cargoId: null },
      ],
      groupId: null,
    };
    const state = hangarState();
    (state as unknown as { routes: unknown[] }).routes = [route];
    const fake = fakeActions();
    const panel = createAircraftDealerPanel({ actions: fake.actions, state, hangarId: 1 });
    const root = new FakeElement('div');
    panel.mount(root);
    expect(root.findByClass('aircraft-dealer-panel')).not.toBeNull();
    expect(root.findByClass('aircraft-dealer-hangar')?.children.map((o) => o.value)).toEqual(['', '1']);
    expect(root.findByClass('aircraft-dealer-route')?.children.map((o) => o.value)).toEqual(['', '5']);
    expect(root.findByClass('aircraft-dealer-type')?.children.length).toBe(17);
    expect(root.findByClass('aircraft-dealer-buy')?.disabled).toBe(true);

    const typeSelect = root.findByClass('aircraft-dealer-type')!;
    typeSelect.change('sky_hopper');
    expect(panel.getView()?.name).toBe('Sky Hopper');
    const stats = root.findAllByClass('aircraft-dealer-stat');
    expect(stats.map((row) => row.dataset.stat)).toEqual([
      'capacity',
      'speed',
      'range',
      'minAirport',
      'price',
    ]);
    expect(stats[0]?.children[1]?.textContent).toBe('12 units');
    expect(stats[1]?.children[1]?.textContent).toBe('3.5 tiles/s');
    expect(stats[2]?.children[1]?.textContent).toBe('32 tiles');
    expect(stats[3]?.children[1]?.textContent).toBe('Airstrip');
    expect(stats[4]?.children[1]?.textContent).toBe('$12,000');
    expect(root.findByClass('aircraft-dealer-buy')?.disabled).toBe(false);

    root.findByClass('aircraft-dealer-route')!.change('5');
    const warnings = root.findAllByClass('aircraft-dealer-warning');
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.textContent).toContain('Range warning');
    expect(warnings[0]?.textContent).toContain('Sky Hopper');
    expect(warnings[0]?.attributes.role).toBe('alert');

    const moneyBefore = state.money;
    root.findByClass('aircraft-dealer-buy')!.click();
    expect(fake.buys).toEqual([
      { transport: 'plane', typeId: 'sky_hopper', depotId: 1, routeId: 5 },
    ]);
    expect(state.money).toBe(moneyBefore);
    expect(state.vehicles).toHaveLength(0);
    expect(panel.getMessage()).toBe('Bought Sky Hopper for $12,000.');
    expect(panel.getError()).toBeNull();
    expect(root.findByClass('aircraft-dealer-message')?.textContent).toBe(
      'Bought Sky Hopper for $12,000.',
    );
  });

  test('shows buy errors and validates refit and service inputs', () => {
    installFakeDocument();
    const state = hangarState();
    const fake = fakeActions({
      buyAircraft: () => ({ ok: false, error: 'Not enough money for a plane.' }),
    });
    const panel = createAircraftDealerPanel({ actions: fake.actions, state, hangarId: 1 });
    const root = new FakeElement('div');
    panel.mount(root);
    expect(panel.buy().ok).toBe(false);
    expect(panel.getError()).toBe('Choose an aircraft before buying.');
    expect(panel.setType('nope')).toBe(false);
    expect(panel.getError()).toBe('Unknown aircraft type: nope.');
    expect(panel.setType('sky_hopper')).toBe(true);
    expect(panel.getError()).toBeNull();
    const failed = panel.buy();
    expect(failed.ok).toBe(false);
    expect(panel.getError()).toBe('Not enough money for a plane.');
    expect(panel.getMessage()).toBeNull();
    const message = root.findByClass('aircraft-dealer-message')!;
    expect(message.textContent).toBe('Not enough money for a plane.');
    expect(message.attributes.role).toBe('alert');
    expect(root.findByClass('aircraft-dealer-buy')?.disabled).toBe(false);

    expect(panel.refit().ok).toBe(false);
    expect(panel.getError()).toBe('Choose an aircraft to refit.');
    expect(panel.service().ok).toBe(false);
    expect(panel.getError()).toBe('Choose an aircraft to service.');
    panel.setVehicle(7);
    expect(panel.refit().ok).toBe(false);
    expect(panel.getError()).toBe('Choose a refit target type.');
    panel.setRefitTarget('cargo_twin');
    const refit = panel.refit();
    expect(refit.ok).toBe(true);
    expect(fake.refits).toEqual([{ vehicleId: 7, depotId: 1, targetTypeId: 'cargo_twin' }]);
    expect(panel.getMessage()).toBe('Refit started for $14,600.');
    const service = panel.service();
    expect(service.ok).toBe(true);
    expect(fake.services).toEqual([{ vehicleId: 7, depotId: 1 }]);
    expect(panel.getMessage()).toBe('Serviced aircraft for $3,000.');
    expect(state.vehicles).toHaveLength(0);
    expect(state.money).toBe(100_000); // Panel actions are fakes; state is unchanged.

    const noHangar = createAircraftDealerPanel({ actions: fake.actions, state });
    noHangar.setType('sky_hopper');
    expect(noHangar.buy().ok).toBe(false);
    expect(noHangar.getError()).toBe('Choose a hangar before buying an aircraft.');
    expect(noHangar.refit().ok).toBe(false);
    expect(noHangar.getError()).toBe('Choose a hangar before refitting an aircraft.');
    expect(noHangar.service().ok).toBe(false);
    expect(noHangar.getError()).toBe('Choose a hangar before servicing an aircraft.');

    const throwing = createAircraftDealerPanel({
      actions: {
        buyAircraft: () => {
          throw new Error('boom');
        },
        refitAircraft: () => {
          throw new Error('boom');
        },
        serviceAircraft: () => {
          throw new Error('boom');
        },
      },
      state,
      hangarId: 1,
    });
    throwing.setType('sky_hopper');
    expect(throwing.buy().ok).toBe(false);
    expect(throwing.getError()).toBe('boom');
    throwing.setVehicle(7);
    throwing.setRefitTarget('cargo_twin');
    expect(throwing.refit().ok).toBe(false);
    expect(throwing.getError()).toBe('boom');
    expect(throwing.service().ok).toBe(false);
    expect(throwing.getError()).toBe('boom');
    throwing.unmount();
    expect(root.children.length).toBeGreaterThan(0);
  });
});

describe('UI-018 source purity', () => {
  test('files stay plain TypeScript without Three.js or unseeded random', () => {
    for (const path of ['src/ui/tools/airportBuild.ts', 'src/ui/panels/aircraftDealer.ts']) {
      const source = readFileSync(path, 'utf8');
      expect(source).not.toContain("from 'three'");
      expect(source).not.toContain('Math.random');
      expect(source).not.toContain('TODO');
    }
    const toolSource = readFileSync('src/ui/tools/airportBuild.ts', 'utf8');
    expect(toolSource).not.toContain('document.');
  });

  test('panel lists owned aircraft after a real hangar purchase', () => {
    installFakeDocument();
    const state = hangarState();
    const actions = createAircraftDealerActions(state);
    const bought = actions.buyAircraft({ transport: 'plane', typeId: 'sky_hopper', depotId: 1 });
    expect(bought.ok).toBe(true);
    const panel = new AircraftDealerPanel({ actions, state, hangarId: 1 });
    const root = new FakeElement('div');
    panel.mount(root);
    const vehicleSelect = root.findByClass('aircraft-dealer-vehicle')!;
    expect(vehicleSelect.children.map((o) => o.value)).toEqual(['', String(state.vehicles[0]!.id)]);
    expect(vehicleSelect.children[1]?.textContent).toContain('Sky Hopper');
    expect(root.findByClass('aircraft-dealer-refit')?.disabled).toBe(true);
    expect(root.findByClass('aircraft-dealer-service')?.disabled).toBe(true);
    vehicleSelect.change(String(state.vehicles[0]!.id));
    expect(root.findByClass('aircraft-dealer-service')?.disabled).toBe(false);
    expect(root.findByClass('aircraft-dealer-refit')?.disabled).toBe(true);
    root.findByClass('aircraft-dealer-refit-target')!.change('cargo_twin');
    expect(root.findByClass('aircraft-dealer-refit')?.disabled).toBe(false);
    state.vehicles[0]!.units[0]!.condition = 0.5;
    root.findByClass('aircraft-dealer-service')!.click();
    expect(panel.getError()).toBeNull();
    expect(panel.getMessage()).toContain('Serviced aircraft for');
    panel.unmount();
    expect(root.children).toHaveLength(0);
  });
});
