import { afterEach, describe, expect, test } from 'bun:test';
import { RAIL_RULES, buildRailLine } from '../../src/sim/rail/graph';
import { RAIL_DEPOT_RULES } from '../../src/sim/rail/depots';
import { RAIL_STATION_RULES } from '../../src/sim/rail/stations';
import type { ActionResult, GameState, TileCoord } from '../../src/sim/types';
import type { BuyVehicleRequest } from '../../src/sim/fleet/actions';
import {
  RAIL_BUILD_INFO,
  RAIL_BUILD_MODES,
  RailBuildTool,
  createRailBuildActions,
  createRailBuildTool,
  getRailBuildGhost,
  type RailBuildActions,
} from '../../src/ui/tools/railBuild';
import {
  TRAIN_RANGE_LABEL,
  TrainDepotPanel,
  buildTrainDepotView,
  createTrainDepotPanel,
  listTrainDepotLocos,
  listTrainDepotWagons,
} from '../../src/ui/panels/trainDepot';

function makeState(
  options: {
    size?: number;
    fill?: number;
    heights?: ReadonlyArray<readonly [number, number, number]>;
    rail?: ReadonlyArray<readonly [number, number]>;
    money?: number;
  } = {},
): GameState {
  const size = options.size ?? 9;
  const fill = options.fill ?? 1;
  const heights = new Array<number>(size * size).fill(fill);
  for (const [x, y, height] of options.heights ?? []) heights[y * size + x] = height;
  const state = {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money: options.money ?? 100_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
  for (const [x, y] of options.rail ?? []) {
    const built = buildRailLine(state, { x, y }, { x, y });
    if (!built.ok) throw new Error(`rail setup failed at ${x},${y}: ${built.error}`);
  }
  if (options.money !== undefined) state.money = options.money;
  state.buildSpend = 0;
  return state;
}

function railBridgeState(): GameState {
  return makeState({
    heights: [
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
    ],
    rail: [
      [2, 4],
      [6, 4],
    ],
  });
}

function railTunnelState(): GameState {
  return makeState({
    heights: [
      [3, 4, 3],
      [4, 4, 3],
      [5, 4, 3],
    ],
    rail: [
      [2, 4],
      [6, 4],
    ],
  });
}

function trackState(): GameState {
  const state = makeState();
  const line = buildRailLine(state, { x: 1, y: 4 }, { x: 7, y: 4 });
  if (!line.ok) throw new Error('track setup failed');
  return state;
}

function tile(x: number, y: number): TileCoord {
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

describe('UI-016 rail build tool', () => {
  test('mode info covers track, bridge, tunnel, station and depot', () => {
    expect(RAIL_BUILD_MODES).toEqual(['track', 'bridge', 'tunnel', 'station', 'depot']);
    for (const mode of RAIL_BUILD_MODES) {
      expect(RAIL_BUILD_INFO[mode].mode).toBe(mode);
      expect(RAIL_BUILD_INFO[mode].label.length).toBeGreaterThan(0);
      expect(RAIL_BUILD_INFO[mode].hint.length).toBeGreaterThan(0);
    }
    expect(RAIL_BUILD_INFO.track.usesSpan).toBe(true);
    expect(RAIL_BUILD_INFO.station.usesSpan).toBe(false);
    expect(RAIL_BUILD_INFO.depot.usesSpan).toBe(false);
  });

  test('ghost for a track line shows cost, footprint and invalid reasons', () => {
    const state = makeState();
    const ghost = getRailBuildGhost(state, { mode: 'track', tile: tile(1, 2), end: tile(4, 2) });
    expect(ghost.valid).toBe(true);
    expect(ghost.reason).toBeNull();
    expect(ghost.cost).toBe(4 * RAIL_RULES.baseCost);
    expect(ghost.costLabel).toBe('$320');
    expect(ghost.footprint).toEqual([tile(1, 2), tile(2, 2), tile(3, 2), tile(4, 2)]);
    expect(ghost.tiles).toEqual(ghost.footprint);

    // Water tile.
    const water = makeState({ heights: [[2, 2, 0]] });
    const bad = getRailBuildGhost(water, { mode: 'track', tile: tile(1, 2), end: tile(3, 2) });
    expect(bad.valid).toBe(false);
    expect(bad.cost).toBe(0);
    expect(bad.reason).toBe('Cannot build rail on water.');
    expect(bad.footprint).toHaveLength(3);

    // Diagonal line, repeated tile and missing tile.
    const diagonal = getRailBuildGhost(state, { mode: 'track', tile: tile(1, 2), end: tile(3, 4) });
    expect(diagonal.valid).toBe(false);
    expect(diagonal.reason).toContain('straight line');
    expect(getRailBuildGhost(state, { mode: 'track', tile: null }).reason).toBe(
      'Choose a tile on the map.',
    );
    expect(getRailBuildGhost(state, { mode: 'track', tile: tile(1, 2), end: tile(1, 2) }).cost).toBe(
      RAIL_RULES.baseCost,
    );
  });

  test('ghost for bridges, tunnels, stations and depots matches sim quotes', () => {
    const bridge = getRailBuildGhost(railBridgeState(), {
      mode: 'bridge',
      tile: tile(2, 4),
      end: tile(6, 4),
    });
    expect(bridge.valid).toBe(true);
    expect(bridge.cost).toBe(660);
    expect(bridge.footprint).toEqual([tile(2, 4), tile(3, 4), tile(4, 4), tile(5, 4), tile(6, 4)]);

    const badBridge = getRailBuildGhost(makeState(), {
      mode: 'bridge',
      tile: tile(2, 4),
      end: tile(6, 4),
    });
    expect(badBridge.valid).toBe(false);
    expect(badBridge.reason).toBeTruthy();

    const tunnel = getRailBuildGhost(railTunnelState(), {
      mode: 'tunnel',
      tile: tile(2, 4),
      end: tile(6, 4),
    });
    expect(tunnel.valid).toBe(true);
    expect(tunnel.cost).toBeGreaterThan(0);
    expect(tunnel.footprint[0]).toEqual(tile(2, 4));
    expect(tunnel.footprint[tunnel.footprint.length - 1]).toEqual(tile(6, 4));

    const track = trackState();
    const station = getRailBuildGhost(track, {
      mode: 'station',
      tile: tile(2, 3),
      orientation: 2,
      bays: 2,
    });
    expect(station.valid).toBe(true);
    expect(station.cost).toBe(RAIL_STATION_RULES.baseCost + RAIL_STATION_RULES.extraBayCost);
    expect(station.footprint).toHaveLength(3);

    const depot = getRailBuildGhost(track, { mode: 'depot', tile: tile(2, 2) });
    expect(depot.valid).toBe(true);
    expect(depot.cost).toBe(RAIL_DEPOT_RULES.baseCost);
    expect(depot.footprint).toHaveLength(4);
    expect(depot.tiles).toEqual(depot.footprint);

    const badStation = getRailBuildGhost(makeState(), { mode: 'station', tile: tile(2, 3) });
    expect(badStation.valid).toBe(false);
    expect(badStation.reason).toBeTruthy();
    const badDepot = getRailBuildGhost(makeState(), { mode: 'depot', tile: tile(2, 2) });
    expect(badDepot.valid).toBe(false);
    expect(badDepot.reason).toBeTruthy();
  });

  test('tool commits track, bridge, tunnel, station and depot through the real rail actions', () => {
    const flat = makeState();
    const trackTool = createRailBuildTool(createRailBuildActions(flat), { mode: 'track' });
    trackTool.setSpan(tile(1, 4), tile(4, 4));
    const trackGhost = trackTool.getGhost(flat);
    expect(trackGhost.valid).toBe(true);
    const builtTrack = trackTool.commit(flat);
    expect(builtTrack.ok).toBe(true);
    expect(builtTrack.cost).toBe(4 * RAIL_RULES.baseCost);
    expect(builtTrack.tiles).toHaveLength(4);
    expect(flat.money).toBe(100_000 - 4 * RAIL_RULES.baseCost);
    expect(trackTool.getError()).toBeNull();

    const bridgeState = railBridgeState();
    const bridgeMoney = bridgeState.money;
    const bridgeTool = createRailBuildTool(createRailBuildActions(bridgeState), {
      mode: 'bridge',
    });
    bridgeTool.setSpan(tile(2, 4), tile(6, 4));
    const builtBridge = bridgeTool.commit(bridgeState);
    expect(builtBridge.ok).toBe(true);
    expect(builtBridge.cost).toBe(660);
    expect(bridgeState.money).toBe(bridgeMoney - 660);
    expect(builtBridge.tiles).toEqual([
      tile(2, 4),
      tile(3, 4),
      tile(4, 4),
      tile(5, 4),
      tile(6, 4),
    ]);

    const tunnelState = railTunnelState();
    const tunnelMoney = tunnelState.money;
    const tunnelTool = new RailBuildTool(createRailBuildActions(tunnelState), {
      mode: 'tunnel',
    });
    tunnelTool.setSpan(tile(2, 4), tile(6, 4));
    const builtTunnel = tunnelTool.commit(tunnelState);
    expect(builtTunnel.ok).toBe(true);
    expect(builtTunnel.cost).toBeGreaterThan(0);
    expect(tunnelState.money).toBe(tunnelMoney - (builtTunnel.cost as number));

    const stationState = trackState();
    const stationTool = new RailBuildTool(createRailBuildActions(stationState), {
      mode: 'station',
      orientation: 2,
      bays: 2,
    });
    stationTool.setTile(tile(2, 3));
    expect(stationTool.getGhost(stationState).cost).toBe(3000);
    const builtStation = stationTool.commit(stationState);
    expect(builtStation.ok).toBe(true);
    expect(builtStation.cost).toBe(3000);
    expect(stationState.railStations?.stations).toHaveLength(1);
    expect(stationState.railStations?.stations[0]?.bays).toBe(2);

    const depotState = trackState();
    const depotTool = new RailBuildTool(createRailBuildActions(depotState), { mode: 'depot' });
    depotTool.setTile(tile(2, 2));
    const builtDepot = depotTool.commit(depotState);
    expect(builtDepot.ok).toBe(true);
    expect(builtDepot.cost).toBe(2500);
    expect(depotState.railDepots?.depots).toHaveLength(1);
    expect(depotState.railDepots?.depots[0]?.tiles).toHaveLength(4);
  });

  test('tool calls the actions host only and shows action errors', () => {
    const state = makeState();
    expect(buildRailLine(state, tile(1, 4), tile(7, 4)).ok).toBe(true);
    const calls: Array<{ kind: string; args: unknown[] }> = [];
    let failNext = true;
    const actions: RailBuildActions = {
      buildTrack: (...args) => {
        calls.push({ kind: 'track', args });
        return failNext ? { ok: false, error: 'Not enough money.' } : { ok: true, cost: 900 };
      },
      buildBridge: (...args) => {
        calls.push({ kind: 'bridge', args });
        return { ok: true, cost: 660 };
      },
      buildTunnel: (...args) => {
        calls.push({ kind: 'tunnel', args });
        return { ok: true, cost: 700 };
      },
      buildStation: (input) => {
        calls.push({ kind: 'station', args: [input] });
        return { ok: true, cost: 1800 };
      },
      buildDepot: (input) => {
        calls.push({ kind: 'depot', args: [input] });
        return { ok: true, cost: 2500 };
      },
    };
    const tool = new RailBuildTool(actions, { mode: 'track' });
    tool.setSpan(tile(1, 2), tile(3, 2));
    const moneyBefore = state.money;
    const failed = tool.commit(state);
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe('Not enough money.');
    expect(tool.getError()).toBe('Not enough money.');
    expect(state.money).toBe(moneyBefore);
    expect(calls).toEqual([{ kind: 'track', args: [tile(1, 2), tile(3, 2)] }]);

    failNext = false;
    tool.setMode('station');
    tool.setOrientation(2);
    tool.setBays(2);
    tool.setTile(tile(2, 3));
    const stationResult = tool.commit(state);
    expect(stationResult.ok).toBe(true);
    expect(calls[1]).toEqual({
      kind: 'station',
      args: [{ tile: tile(2, 3), orientation: 2, bays: 2 }],
    });
    expect(tool.getError()).toBeNull();

    // Invalid ghost never reaches the actions host.
    const invalid = createRailBuildTool(actions, { mode: 'track' });
    invalid.setSpan(tile(1, 2), null);
    invalid.setTile(null);
    const rejected = invalid.commit(state);
    expect(rejected.ok).toBe(false);
    expect(calls).toHaveLength(2);
    expect(state.money).toBe(moneyBefore);
  });
});

describe('UI-016 train depot panel', () => {
  test('lists rail locos and wagons and builds a consist view with live stats', () => {
    const locos = listTrainDepotLocos();
    const wagons = listTrainDepotWagons();
    expect(locos.some((loco) => loco.id === 'yard_shunter')).toBe(true);
    expect(locos.every((loco) => !('capacity' in loco))).toBe(true);
    expect(wagons.some((wagon) => wagon.id === 'van_wagon')).toBe(true);
    expect(wagons.some((wagon) => wagon.id === 'tank_wagon')).toBe(true);

    const panel = new TrainDepotPanel({
      actions: { buyTrain: () => ({ ok: false, error: 'not used' }) },
      depotId: 3,
    });
    expect(panel.getView()).toBeNull();
    expect(panel.setLoco('yard_shunter')).toBe(true);
    expect(panel.addWagon('van_wagon')).toBe(true);
    expect(panel.addWagon('van_wagon')).toBe(true);
    const view = panel.getView();
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.locoTypeId).toBe('yard_shunter');
    expect(view.locoName).toBe('Yard Shunter');
    expect(view.wagonTypeIds).toEqual(['van_wagon', 'van_wagon']);
    expect(view.wagonCount).toBe(2);
    expect(view.maxWagons).toBe(3);
    expect(view.capacity).toBe(68);
    expect(view.capacityByCargoClass.heavy).toBe(68);
    expect(view.capacityByCargoClass.general).toBe(68);
    expect(view.capacityByCargoClass.liquid).toBe(0);
    expect(view.speed).toBe(2.8);
    expect(view.hill).toBe(2);
    expect(view.hillEmpty).toBe(2);
    expect(view.range).toBe(TRAIN_RANGE_LABEL);
    expect(view.purchaseCost).toBe(12_800);
    expect(view.runningCostPerDay).toBe(6.4);
    expect(view.stats.map((stat) => stat.key)).toEqual([
      'capacity',
      'speed',
      'hill',
      'range',
      'price',
    ]);
    expect(view.stats.find((stat) => stat.key === 'capacity')?.value).toBe('68 units');
    expect(view.stats.find((stat) => stat.key === 'speed')?.value).toBe('2.8 tiles/s');
    expect(view.stats.find((stat) => stat.key === 'range')?.value).toBe(TRAIN_RANGE_LABEL);
    expect(view.stats.find((stat) => stat.key === 'price')?.value).toBe('$12,800');

    // Adding a tank wagon changes capacity, class split, price and speed limit.
    expect(panel.addWagon('tank_wagon')).toBe(true);
    const mixed = buildTrainDepotView(panel.getConsist());
    expect(mixed?.capacity).toBe(104);
    expect(mixed?.capacityByCargoClass.liquid).toBe(36);
    expect(mixed?.purchaseCost).toBe(15_400);
    expect(mixed?.speed).toBe(2.8);
    expect(mixed?.canAddWagon).toBe(false);

    // Wagon limit is enforced.
    expect(panel.addWagon('flat_wagon')).toBe(false);
    expect(panel.getError()).toBe('Locomotive yard_shunter can pull at most 3 wagons.');
    expect(panel.getConsist().wagonTypeIds).toHaveLength(3);

    // Removing a wagon updates the view; removing a bad index shows an error.
    expect(panel.removeWagon(0)).toBe(true);
    const afterRemove = panel.getView();
    expect(afterRemove?.wagonTypeIds).toEqual(['van_wagon', 'tank_wagon']);
    expect(afterRemove?.capacity).toBe(70);
    expect(afterRemove?.purchaseCost).toBe(13_000);
    expect(panel.removeWagon(9)).toBe(false);
    expect(panel.getError()).toBe('Wagon index 9 is out of range.');
    expect(panel.addWagon('van_wagon')).toBe(true);
    expect(panel.getError()).toBeNull();
    panel.clearWagons();
    expect(panel.getView()?.wagonCount).toBe(0);
    expect(panel.getView()?.capacity).toBe(0);
    expect(panel.getView()?.purchaseCost).toBe(8000);
  });

  test('rejects bad locos and wagons and keeps the consist unchanged', () => {
    const panel = new TrainDepotPanel({
      actions: { buyTrain: () => ({ ok: false, error: 'not used' }) },
      depotId: 1,
    });
    expect(panel.setLoco('van_wagon')).toBe(false);
    expect(panel.getError()).toBe('Type van_wagon is not a locomotive.');
    expect(panel.getConsist().locoTypeId).toBeNull();
    expect(panel.addWagon('van_wagon')).toBe(false);
    expect(panel.getConsist().wagonTypeIds).toEqual([]);

    expect(panel.setLoco('yard_shunter')).toBe(true);
    expect(panel.setLoco('no_such_loco')).toBe(false);
    expect(panel.getConsist().locoTypeId).toBe('yard_shunter');
    expect(panel.addWagon('yard_shunter')).toBe(false);
    expect(panel.getError()).toBe('Type yard_shunter is not a wagon.');
    expect(panel.getConsist().wagonTypeIds).toEqual([]);
  });

  test('buy sends one train request to actions and shows action errors', () => {
    const requests: BuyVehicleRequest[] = [];
    let reply: ActionResult & { cost?: number } = { ok: true, cost: 12_800 };
    const panel = createTrainDepotPanel({
      depotId: 7,
      actions: {
        buyTrain(request) {
          requests.push(request);
          return reply;
        },
      },
    });
    expect(panel.setLoco('yard_shunter')).toBe(true);
    expect(panel.addWagon('van_wagon')).toBe(true);
    expect(panel.addWagon('van_wagon')).toBe(true);
    expect(panel.buy().ok).toBe(true);
    expect(JSON.parse(JSON.stringify(requests[0]))).toEqual({
      transport: 'train',
      depotId: 7,
      typeId: 'yard_shunter',
      wagonTypeIds: ['van_wagon', 'van_wagon'],
    });
    expect(panel.getError()).toBeNull();
    expect(panel.getMessage()).toContain('Bought Yard Shunter with 2 wagons for $12,800.');

    // Action failure shows the exact action error and clears the success message.
    reply = { ok: false, error: 'Not enough money for a train.' };
    const failed = panel.buy();
    expect(failed.ok).toBe(false);
    expect(panel.getError()).toBe('Not enough money for a train.');
    expect(panel.getMessage()).toBeNull();
    expect(requests[1]).toEqual(requests[0]);

    // Missing depot and missing locomotive never call actions.
    const count = requests.length;
    panel.setDepotId(null);
    expect(panel.buy().ok).toBe(false);
    expect(panel.getError()).toBe('Choose a rail depot before buying a train.');
    panel.setDepotId(7);
    panel.clearWagons();
    const emptyPanel = createTrainDepotPanel({
      depotId: 7,
      actions: {
        buyTrain(request) {
          requests.push(request);
          return { ok: true };
        },
      },
    });
    const noLoco = emptyPanel.buy();
    expect(noLoco.ok).toBe(false);
    expect(emptyPanel.getError()).toBe('Choose a locomotive before buying a train.');
    expect(requests.length).toBe(count);

    // Throwing action is caught and shown.
    const throwing = new TrainDepotPanel({
      depotId: 2,
      actions: {
        buyTrain() {
          throw new Error('Rail depot is closed.');
        },
      },
    });
    throwing.setLoco('yard_shunter');
    expect(throwing.buy().ok).toBe(false);
    expect(throwing.getError()).toBe('Rail depot is closed.');
  });

  test('mounted panel renders controls, stats, errors and buy button state', () => {
    installFakeDocument();
    const root = new FakeElement('div');
    const requests: BuyVehicleRequest[] = [];
    const panel = createTrainDepotPanel({
      depotId: 4,
      actions: {
        buyTrain(request) {
          requests.push(request);
          return { ok: false, error: 'Depot queue is full.' };
        },
      },
    });
    panel.mount(root as unknown as HTMLElement);
    expect(root.findByClass('train-depot-panel')).not.toBeNull();
    const locoSelect = root.findByClass('train-depot-loco') as unknown as FakeElement;
    expect(locoSelect.children.length).toBeGreaterThan(1);
    expect(root.findByClass('train-depot-message')?.textContent).toBe('');

    locoSelect.value = 'yard_shunter';
    for (const listener of locoSelect.listeners.change ?? []) listener();
    expect(panel.getConsist().locoTypeId).toBe('yard_shunter');

    const addButton = root
      .findAllByClass('train-depot-add-wagon')
      .find((button) => button.dataset.wagonType === 'van_wagon');
    expect(addButton).toBeDefined();
    addButton?.click();
    expect(panel.getConsist().wagonTypeIds).toEqual(['van_wagon']);

    const stats = root.findAllByClass('train-depot-stat');
    expect(stats.map((row) => row.dataset.stat)).toEqual([
      'capacity',
      'speed',
      'hill',
      'range',
      'price',
    ]);
    expect(stats[0]?.children.map((child) => child.textContent)).toEqual(['Capacity', '34 units']);
    expect(stats[3]?.children[1]?.textContent).toBe(TRAIN_RANGE_LABEL);
    expect(stats[4]?.children[1]?.textContent).toBe('$10,400');
    expect(root.findAllByClass('train-depot-wagon-row')).toHaveLength(1);

    const removeButton = root.findByClass('train-depot-remove-wagon');
    removeButton?.click();
    expect(panel.getConsist().wagonTypeIds).toEqual([]);
    expect(root.findByClass('train-depot-count')?.textContent).toBe('0 of 3 wagons');

    const buyButton = root.findByClass('train-depot-buy') as unknown as FakeElement;
    expect(buyButton.disabled).toBe(false);
    buyButton.click();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.transport).toBe('train');
    expect(requests[0]?.depotId).toBe(4);
    const message = root.findByClass('train-depot-message');
    expect(message?.textContent).toBe('Depot queue is full.');
    expect(message?.attributes.role).toBe('alert');
    expect(message?.className).toContain('train-depot-error');

    panel.unmount();
    expect(root.children).toEqual([]);
  });
});
