import { afterEach, describe, expect, test } from 'bun:test';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import type { GameState } from '../../src/sim/types';
import type { BuyVehicleRequest } from '../../src/sim/fleet/actions';
import type { RefitVehicleRequest } from '../../src/sim/fleet/refit';
import type { ServiceVehicleRequest } from '../../src/sim/fleet/service';
import { DOCK_KIND_DEFS, listDocks, type DockKind } from '../../src/sim/water/docks';
import {
  DockBuildTool,
  createDockBuildActions,
  createDockBuildTool,
  getDockBuildGhost,
  type DockBuildActions,
} from '../../src/ui/tools/dockBuild';
import {
  SHIP_DEALER_REGISTRY,
  ShipDealerPanel,
  boatyardFleet,
  createShipDealerPanel,
  getShipDealerInfo,
  listShipDealerShips,
  shipDealerStats,
  type ShipDealerActions,
} from '../../src/ui/panels/shipDealer';

function makeState(
  size: number,
  fill: number,
  points: ReadonlyArray<readonly [number, number, number]> = [],
  money = 200_000,
): GameState {
  const heights = new Array<number>(size * size).fill(fill);
  for (const [x, y, height] of points) heights[y * size + x] = height;
  return {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// 12x12 land with a 7x7 lake at x=3..9, y=3..9.
function lakeState(money = 200_000): GameState {
  const points: [number, number, number][] = [];
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) points.push([x, y, 0]);
  }
  return makeState(12, 1, points, money);
}

function tile(x: number, y: number): { x: number; y: number } {
  return { x, y };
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

describe('UI-017 dock build tool', () => {
  test('ghost previews footprint, water access and depth for every dock kind', () => {
    const state = lakeState();
    const cases: Array<{ kind: DockKind; at: { x: number; y: number } }> = [
      { kind: 'river_dock', at: tile(10, 9) },
      { kind: 'cargo_harbour', at: tile(1, 3) },
      { kind: 'deep_port', at: tile(0, 7) },
      { kind: 'boatyard', at: tile(3, 1) },
    ];
    for (const entry of cases) {
      const def = DOCK_KIND_DEFS[entry.kind];
      const ghost = getDockBuildGhost(state, entry.kind, entry.at);
      expect(ghost.valid).toBe(true);
      expect(ghost.reason).toBeNull();
      expect(ghost.kind).toBe(entry.kind);
      expect(ghost.label).toBe(def.label);
      expect(ghost.cost).toBe(def.baseCost);
      expect(ghost.footprint).toHaveLength(def.footprintTiles);
      expect(ghost.tiles).toEqual(ghost.footprint);
      expect(ghost.bays).toBe(def.bays);
      expect(ghost.berthDepth).toBe(def.berthDepth);
      expect(ghost.maxDraft).toBe(def.maxDraft);
      expect(ghost.entry).not.toBeNull();
      expect(ghost.accessTiles.length).toBeGreaterThan(0);
      expect(ghost.accessDepth).toBeGreaterThanOrEqual(def.berthDepth);
      expect(ghost.footprint).toContainEqual(entry.at);
    }
    const cargo = getDockBuildGhost(state, 'cargo_harbour', tile(1, 3));
    expect(cargo.cost).toBe(14_000);
    expect(cargo.footprint).toHaveLength(4);
    expect(cargo.entry?.x).toBeGreaterThanOrEqual(3);
    expect(cargo.accessDepth).toBeGreaterThanOrEqual(1);
    const deep = getDockBuildGhost(state, 'deep_port', tile(0, 7));
    expect(deep.cost).toBe(40_000);
    expect(deep.footprint).toHaveLength(9);
    expect(deep.accessDepth).toBe(2);
    expect(deep.bays).toBe(4);
    const river = getDockBuildGhost(state, 'river_dock', tile(10, 9));
    expect(river.footprint).toEqual([tile(10, 9)]);
    expect(river.bays).toBe(1);
  });

  test('ghost shows errors for bad kinds, water, no access, occupied and missing tiles', () => {
    const state = lakeState();
    expect(getDockBuildGhost(state, 'pier' as DockKind, tile(10, 9)).reason).toBe(
      'Unknown dock kind: pier.',
    );
    expect(getDockBuildGhost(state, 'river_dock', null).reason).toBe('Choose a tile on the map.');
    const onWater = getDockBuildGhost(state, 'river_dock', tile(5, 5));
    expect(onWater.valid).toBe(false);
    expect(onWater.reason).toBe('Cannot build on water.');
    expect(onWater.cost).toBe(0);
    // Inland tile with no water next to it.
    const inland = getDockBuildGhost(state, 'river_dock', tile(0, 0));
    expect(inland.valid).toBe(false);
    expect(inland.reason).toBe('River Dock needs water access next to it.');
    // Too shallow for deep port on the shore ring.
    const tooShallow = getDockBuildGhost(state, 'deep_port', tile(0, 1));
    expect(tooShallow.valid).toBe(false);
    expect(tooShallow.reason).toContain('needs depth 2 water access');

    // Occupied footprint after a real dock is built.
    const built = createDockBuildTool(createDockBuildActions(state), 'river_dock');
    built.setTile(tile(10, 9));
    expect(built.commit(state).ok).toBe(true);
    expect(state.money).toBe(200_000 - DOCK_KIND_DEFS.river_dock.baseCost);
    const again = getDockBuildGhost(state, 'river_dock', tile(10, 9));
    expect(again.valid).toBe(false);
    expect(again.reason).toBe('This tile is already in use.');
  });

  test('tool commits docks through real actions and uses the actions host only', () => {
    const state = lakeState();
    const tool = createDockBuildTool(createDockBuildActions(state), 'river_dock');
    tool.setTile(tile(10, 9));
    tool.setLabel('Wharf One');
    const ghost = tool.getGhost(state);
    expect(ghost.valid).toBe(true);
    const built = tool.commit(state);
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(3000);
    expect(built.footprint).toEqual([tile(10, 9)]);
    expect(tool.getError()).toBeNull();
    const docks = listDocks(state);
    expect(docks).toHaveLength(1);
    expect(docks[0]?.name).toBe('Wharf One');
    expect(docks[0]?.kind).toBe('river_dock');

    tool.setKind('cargo_harbour');
    tool.setTile(tile(1, 3));
    tool.setLabel(undefined);
    const harbour = tool.commit(state);
    expect(harbour.ok).toBe(true);
    expect(harbour.cost).toBe(14_000);
    expect(listDocks(state)).toHaveLength(2);

    // Boatyard fleet helper exposes only boatyards to actions.
    const yardState = lakeState();
    const yardTool = createDockBuildTool(createDockBuildActions(yardState), 'boatyard');
    yardTool.setTile(tile(3, 1));
    expect(yardTool.commit(yardState).ok).toBe(true);
    const fleet = boatyardFleet(yardState);
    expect(fleet).toHaveLength(1);
    expect(fleet[0]?.kind).toBe('boatyard');

    // Scripted actions: commit calls the callback once with kind, tile and label.
    const calls: Array<{ kind: string; tile: unknown; name?: string }> = [];
    let failNext = true;
    const actions: DockBuildActions = {
      buildDock(kind, at, name) {
        calls.push({ kind, tile: at, name });
        return failNext ? { ok: false, error: 'Not enough money.' } : { ok: true, cost: 12_345 };
      },
    };
    const scripted = new DockBuildTool(actions, 'deep_port');
    scripted.setTile(tile(0, 7));
    scripted.setLabel('Harbour X');
    const before = JSON.stringify(state.docks);
    const failed = scripted.commit(state);
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe('Not enough money.');
    expect(scripted.getError()).toBe('Not enough money.');
    expect(state.money).toBe(200_000 - 3000 - 14_000);
    expect(JSON.stringify(state.docks)).toBe(before);
    expect(calls).toEqual([{ kind: 'deep_port', tile: tile(0, 7), name: 'Harbour X' }]);

    failNext = false;
    const ok = scripted.commit(state);
    expect(ok.ok).toBe(true);
    expect(ok.cost).toBe(12_345);
    expect(scripted.getError()).toBeNull();

    // Invalid ghost never calls actions.
    const noTile = new DockBuildTool(actions, 'river_dock');
    expect(noTile.commit(state).error).toBe('Choose a tile on the map.');
    expect(noTile.getError()).toBe('Choose a tile on the map.');
    expect(calls).toHaveLength(2);
  });
});

describe('UI-017 boatyard panel', () => {
  function fakeActions() {
    const buys: BuyVehicleRequest[] = [];
    const refits: RefitVehicleRequest[] = [];
    const services: ServiceVehicleRequest[] = [];
    let mode: 'ok' | 'fail' = 'ok';
    const actions: ShipDealerActions = {
      buyShip(request) {
        buys.push(request);
        return mode === 'ok'
          ? { ok: true, cost: 12_000 }
          : { ok: false, error: 'Not enough money for a boat.' };
      },
      refitShip(request) {
        refits.push(request);
        return mode === 'ok'
          ? { ok: true, cost: 2_500, quote: { cost: 2_500 } }
          : { ok: false, error: 'Ship must be idle in the boatyard.' };
      },
      serviceShip(request) {
        services.push(request);
        return mode === 'ok'
          ? { ok: true, cost: 600 }
          : { ok: false, error: 'Boatyard service refused.' };
      },
    };
    return { actions, buys, refits, services, setMode: (next: 'ok' | 'fail') => (mode = next) };
  }

  test('lists all 16 ships and shows draft, capacity, speed and price stats', () => {
    const ships = listShipDealerShips();
    expect(ships).toHaveLength(16);
    expect(ships.map((ship) => ship.id)).toEqual(SHIP_VEHICLE_TYPES.map((type) => type.id));
    for (const ship of ships) {
      const info = getShipDealerInfo(ship.id);
      expect(info).not.toBeNull();
      expect(SHIP_DEALER_REGISTRY.byId.get(ship.id)?.transport).toBe('boat');
      const stats = shipDealerStats(ship);
      expect(stats.map((stat) => stat.key)).toEqual(['draft', 'capacity', 'speed', 'price']);
      expect(stats[0]?.value).toBe(String(ship.draft));
      expect(stats[1]?.value).toBe(`${ship.capacity} units`);
      expect(stats[2]?.value).toBe(`${ship.speed.toFixed(1)} tiles/s`);
      expect(stats[3]?.value).toBe(
        `$${ship.price.toLocaleString('en-US')}`,
      );
    }
    const fake = fakeActions();
    const panel = new ShipDealerPanel({ actions: fake.actions, depotId: 3 });
    const view = panel.getView();
    expect(view.selectedShipId).toBe('river_barge');
    expect(view.selectedShip?.name).toBe('River Barge');
    expect(view.stats.map((stat) => stat.key)).toEqual(['draft', 'capacity', 'speed', 'price']);
    expect(view.stats.find((stat) => stat.key === 'capacity')?.value).toBe('30 units');
    expect(view.stats.find((stat) => stat.key === 'price')?.value).toBe('$9,000');
    expect(panel.selectShip('harbour_tanker')).toBe(true);
    expect(panel.getView().selectedShip?.draft).toBe(1);
    expect(panel.getView().stats.find((stat) => stat.key === 'price')?.value).toBe('$30,000');
    expect(panel.selectShip('not_a_ship')).toBe(false);
    expect(panel.getError()).toBe('Unknown ship type: not_a_ship.');
    expect(panel.getView().selectedShipId).toBe('harbour_tanker');
  });

  test('buy refit and service call actions only and show errors', () => {
    const fake = fakeActions();
    const panel = createShipDealerPanel({
      actions: fake.actions,
      depotId: 5,
      vehicles: [
        { id: 11, name: 'Barge 1', typeId: 'river_barge', condition: 0.6 },
        { id: 12, name: 'Coaster 1', typeId: 'coastal_coaster', condition: 1 },
      ],
    });
    expect(panel.getView().vehicles.map((vehicle) => vehicle.id)).toEqual([11, 12]);
    expect(panel.getView().selectedVehicleId).toBe(11);
    expect(panel.selectShip('river_barge')).toBe(true);
    expect(panel.buy().ok).toBe(true);
    expect(fake.buys).toEqual([{ transport: 'boat', typeId: 'river_barge', depotId: 5 }]);
    expect(panel.getError()).toBeNull();
    expect(panel.getMessage()).toContain('Bought River Barge for $12,000.');
    expect(panel.getView().message).toContain('Bought River Barge');

    // Refit target required and sent to the refit action.
    expect(panel.refit().ok).toBe(false);
    expect(panel.getError()).toBe('Choose a refit target ship type.');
    expect(fake.refits).toHaveLength(0);
    expect(panel.setRefitTarget('harbour_tanker')).toBe(true);
    expect(panel.refit().ok).toBe(true);
    expect(fake.refits).toEqual([
      { vehicleId: 11, depotId: 5, targetTypeId: 'harbour_tanker' },
    ]);
    expect(panel.getMessage()).toContain('Started Harbour Tanker refit for $2,500.');
    expect(panel.setRefitTarget('nope')).toBe(false);
    expect(panel.getError()).toBe('Unknown ship type: nope.');
    expect(panel.getView().refitTargetId).toBe('harbour_tanker');

    // Selecting another ship and servicing it.
    panel.setSelectedVehicle(12);
    expect(panel.getView().selectedVehicleId).toBe(12);
    expect(panel.service().ok).toBe(true);
    expect(fake.services).toEqual([{ vehicleId: 12, depotId: 5 }]);
    expect(panel.getMessage()).toBe('Serviced ship for $600.');
    panel.setSelectedVehicle(999);
    expect(panel.getError()).toBe('Unknown ship vehicle: 999.');
    expect(panel.getView().selectedVehicleId).toBe(12);

    // Action failures show exact errors and clear the success message.
    fake.setMode('fail');
    expect(panel.buy().ok).toBe(false);
    expect(panel.getError()).toBe('Not enough money for a boat.');
    expect(panel.getMessage()).toBeNull();
    expect(panel.refit().ok).toBe(false);
    expect(panel.getError()).toBe('Ship must be idle in the boatyard.');
    expect(panel.service().ok).toBe(false);
    expect(panel.getError()).toBe('Boatyard service refused.');
    expect(panel.getMessage()).toBeNull();

    // Missing depot and missing vehicle never call actions.
    const counts = [fake.buys.length, fake.refits.length, fake.services.length];
    panel.setDepotId(null);
    expect(panel.buy().ok).toBe(false);
    expect(panel.getError()).toBe('Choose a boatyard before buying a ship.');
    expect(panel.refit().ok).toBe(false);
    expect(panel.getError()).toBe('Choose a boatyard before refitting a ship.');
    expect(panel.service().ok).toBe(false);
    expect(panel.getError()).toBe('Choose a boatyard before servicing a ship.');
    fake.setMode('ok');
    const empty = new ShipDealerPanel({ actions: fake.actions, depotId: 5 });
    expect(empty.buy().ok).toBe(true); // has selected ship, error only from action
    const noVehicle = new ShipDealerPanel({ actions: fake.actions, depotId: 5 });
    noVehicle.setRefitTarget('harbour_tanker');
    expect(noVehicle.refit().ok).toBe(false);
    expect(noVehicle.getError()).toBe('Choose a ship to refit.');
    expect(noVehicle.service().ok).toBe(false);
    expect(noVehicle.getError()).toBe('Choose a ship to service.');
    expect([fake.buys.length, fake.refits.length, fake.services.length]).toEqual([
      counts[0] + 1,
      counts[1],
      counts[2],
    ]);

    // Throwing actions are caught and shown.
    const throwing = new ShipDealerPanel({
      actions: {
        buyShip() {
          throw new Error('Boatyard closed.');
        },
        refitShip() {
          throw new Error('Refit locked.');
        },
        serviceShip() {
          throw new Error('Service locked.');
        },
      },
      depotId: 1,
      vehicles: [{ id: 1, name: 'Ship', typeId: 'river_barge', condition: 0.5 }],
    });
    expect(throwing.buy().ok).toBe(false);
    expect(throwing.getError()).toBe('Boatyard closed.');
    throwing.setRefitTarget('harbour_tanker');
    expect(throwing.refit().ok).toBe(false);
    expect(throwing.getError()).toBe('Refit locked.');
    expect(throwing.service().ok).toBe(false);
    expect(throwing.getError()).toBe('Service locked.');
  });

  test('mounted boatyard panel renders stats, refit and service buttons and error styling', () => {
    installFakeDocument();
    const root = new FakeElement('div');
    const fake = fakeActions();
    const panel = createShipDealerPanel({
      actions: fake.actions,
      depotId: 9,
      vehicles: [{ id: 4, name: 'Tug 4', typeId: 'river_barge', condition: 0.4 }],
    });
    panel.setRefitTarget('harbour_tanker');
    panel.mount(root as unknown as HTMLElement);
    expect(root.findByClass('ship-dealer-panel')).not.toBeNull();
    const typeSelect = root.findByClass('ship-dealer-type');
    expect(typeSelect?.children.length).toBe(16);

    const stats = root.findAllByClass('ship-dealer-stat');
    expect(stats.map((row) => row.dataset.stat)).toEqual(['draft', 'capacity', 'speed', 'price']);
    expect(stats[0]?.children.map((child) => child.textContent)).toEqual(['Draft', '0']);
    expect(stats[3]?.children[1]?.textContent).toBe('$9,000');

    const buy = root.findByClass('ship-dealer-buy');
    const refit = root.findByClass('ship-dealer-refit');
    const service = root.findByClass('ship-dealer-service');
    expect(buy).not.toBeNull();
    expect(refit).not.toBeNull();
    expect(service).not.toBeNull();
    expect(buy?.disabled).toBe(false);
    expect(refit?.disabled).toBe(false);
    expect(service?.disabled).toBe(false);

    buy?.click();
    refit?.click();
    service?.click();
    expect(fake.buys).toHaveLength(1);
    expect(fake.refits).toHaveLength(1);
    expect(fake.services).toHaveLength(1);
    expect(fake.buys[0]?.typeId).toBe('river_barge');
    expect(fake.refits[0]).toEqual({ vehicleId: 4, depotId: 9, targetTypeId: 'harbour_tanker' });
    expect(fake.services[0]).toEqual({ vehicleId: 4, depotId: 9 });

    // Refit target change updates the panel state; buy error shows alert role.
    fake.setMode('fail');
    buy?.click();
    const message = root.findByClass('ship-dealer-message');
    expect(message?.textContent).toBe('Not enough money for a boat.');
    expect(message?.attributes.role).toBe('alert');
    expect(message?.className).toContain('ship-dealer-error');

    const targetSelect = root.findByClass('ship-dealer-refit-target') as unknown as FakeElement;
    targetSelect.value = 'deep_port' !== targetSelect.value ? 'container_coaster' : 'harbour_tanker';
    for (const listener of targetSelect.listeners.change ?? []) listener();
    expect(panel.getView().refitTargetId).toBe('container_coaster');

    // Selector change for vehicle updates selected vehicle.
    const vehicleSelect = root.findByClass('ship-dealer-vehicle') as unknown as FakeElement;
    vehicleSelect.value = '4';
    for (const listener of vehicleSelect.listeners.change ?? []) listener();
    expect(panel.getView().selectedVehicleId).toBe(4);

    panel.unmount();
    expect(root.children).toEqual([]);
  });
});
