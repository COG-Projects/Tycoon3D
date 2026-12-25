import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { GameState, TileCoord } from '../../src/sim/types';
import { buildRailLine } from '../../src/sim/rail/graph';
import { buildRailDepot, listRailDepots } from '../../src/sim/rail/depots';
import { buildDock, listDocks } from '../../src/sim/water/docks';
import { buildAirport, listAirports } from '../../src/sim/air/airports';
import {
  createRailBuildActions,
  createRailBuildTool,
} from '../../src/ui/tools/railBuild';
import {
  DOCK_KIND_DEFS,
  createDockBuildActions,
  createDockBuildTool,
} from '../../src/ui/tools/dockBuild';
import {
  createAirportBuildActions,
  createAirportBuildTool,
} from '../../src/ui/tools/airportBuild';
import {
  TOOL_IDS,
  createLiveDealerPanelForDepot,
  dealerPanelKindForDepot,
} from '../../src/ui/hud';
import { collectFleetDepots } from '../../src/ui/panels/buyVehicle';
import { TrainDepotPanel } from '../../src/ui/panels/trainDepot';
import { ShipDealerPanel, boatyardFleet } from '../../src/ui/panels/shipDealer';
import { AircraftDealerPanel, hangarFleet } from '../../src/ui/panels/aircraftDealer';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');
const tile = (x: number, y: number): TileCoord => ({ x, y });

function makeState(
  size = 12,
  water: ReadonlyArray<readonly [number, number]> = [],
  money = 200_000,
): GameState {
  const heights = new Array<number>(size * size).fill(1);
  for (const [x, y] of water) heights[y * size + x] = 0;
  return {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money,
    buildSpend: 0,
    nextId: 1,
    seed: 1,
    day: 0,
    tickInDay: 0,
    company: { id: 1, name: 'Test Co', cash: 0, debt: 0, stats: {}, livery: 'company_red' },
    truck: null,
    vehicles: [],
    routes: [],
    groups: [],
    stops: [],
    stations: [],
    depots: [],
    cargoLots: [],
    industries: [],
    towns: [],
    ledger: [],
    unlocks: { unlockedTypeIds: [], milestones: {}, completedContracts: [] },
  } as unknown as GameState;
}

function lakeState(money = 200_000): GameState {
  const water: Array<[number, number]> = [];
  for (let y = 3; y <= 9; y++) for (let x = 3; x <= 9; x++) water.push([x, y]);
  return makeState(12, water, money);
}

describe('UI-029 tool types, markup and main wiring', () => {
  test('Tool covers rail, dock and airport and maps matching depots to dealer panels', () => {
    expect(TOOL_IDS).toEqual([
      'view',
      'road',
      'bulldoze',
      'depot',
      'station',
      'buytruck',
      'orders',
      'rail',
      'dock',
      'airport',
    ]);
    expect(new Set(TOOL_IDS).size).toBe(TOOL_IDS.length);
    expect(dealerPanelKindForDepot('rail_depot')).toBe('train');
    expect(dealerPanelKindForDepot('boatyard')).toBe('ship');
    expect(dealerPanelKindForDepot('hangar')).toBe('aircraft');
    expect(dealerPanelKindForDepot('road_depot')).toBeNull();
    expect(dealerPanelKindForDepot(null)).toBeNull();
    expect(dealerPanelKindForDepot(undefined)).toBeNull();
  });

  test('HUD markup exposes the three build tools, mode controls and help shortcuts', () => {
    const html = read('../../index.html');
    expect(html).toContain('id="transport-toolbar"');
    for (const tool of ['rail', 'dock', 'airport']) {
      expect(html).toContain(`data-tool="${tool}"`);
    }
    expect(html).toContain('data-rail-mode="track"');
    expect(html).toContain('data-rail-mode="bridge"');
    expect(html).toContain('data-rail-mode="tunnel"');
    expect(html).toContain('data-rail-mode="station"');
    expect(html).toContain('data-rail-mode="depot"');
    for (const kind of ['river_dock', 'cargo_harbour', 'deep_port', 'boatyard']) {
      expect(html).toContain(`data-dock-kind="${kind}"`);
    }
    for (const kind of ['airstrip', 'regional', 'international', 'hangar']) {
      expect(html).toContain(`data-airport-kind="${kind}"`);
    }
    expect(html).toContain('id="rail-panel"');
    expect(html).toContain('id="dock-panel"');
    expect(html).toContain('id="airport-panel"');
    expect(html).toContain('8: rail. 9: dock. 0: airport.');
    // The original seven-button toolbar stays intact for the existing tools and tests.
    const toolbar = html.match(/<nav id="toolbar"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect([...toolbar.matchAll(/<button\b/g)]).toHaveLength(7);
  });

  test('main wires the live tools, ghost preview, commits, toasts and dealer panel host', () => {
    const main = readMainWithWiring();
    expect(main).toContain("from '../../ui/tools/railBuild'");
    expect(main).toContain("from '../../ui/tools/dockBuild'");
    expect(main).toContain("from '../../ui/tools/airportBuild'");
    expect(main).toContain('createRailBuildActions(deps.sim.state)');
    expect(main).toContain('createDockBuildActions(deps.sim.state)');
    expect(main).toContain('createAirportBuildActions(deps.sim.state)');
    expect(main).toContain('createRailBuildTool(');
    expect(main).toContain('createDockBuildTool(');
    expect(main).toContain('createAirportBuildTool(');
    expect(main).toContain('railTool.getGhost(sim.state)');
    expect(main).toContain('dockTool.getGhost(sim.state)');
    expect(main).toContain('airportTool.getGhost(sim.state)');
    expect(main).toContain('railTool.commit(sim.state)');
    expect(main).toContain('dockTool.commit(sim.state)');
    expect(main).toContain('airportTool.commit(sim.state)');
    expect(main).toContain('renderer.setPlacementGhost(ghostKind, ghostKind ? hoverTile : null, orientation, sim);');
    expect(main).toContain('renderer.setBuildPreview(');
    expect(main).toContain("Cannot build on water.");
    expect(main).toContain('hud.toast(ghost.reason');
    expect(main).toContain('function setRailMode(mode: RailBuildMode): void');
    expect(main).toContain('function setDockKind(kind: DockKind): void');
    expect(main).toContain('function setAirportKind(kind: AirportKind): void');
    expect(main).toContain("case 'Digit8':\n      setTool('rail');");
    expect(main).toContain("case 'Digit9':\n      setTool('dock');");
    expect(main).toContain("case 'Digit0':\n      setTool('airport');");
    expect(main).toContain('} else if (railAnchor) {\n    clearBuildToolTransient();');
    expect(main).toContain('function clearBuildToolTransient(): void');
    expect(main).toContain('createLiveDealerPanelForDepot(sim.state, depot)');
    expect(main).toContain('dealerPanelKindForDepot(depot.kind)');
    expect(main).toContain('findAnyDepotAtTile(deps.sim.state, tile)');
    expect(main).toContain("hudShell.registerPanel('buy'");
    expect(main).toContain('dealer.panel.mount(body)');
    expect(main).toContain('buyVehicle.mountPicker(body, sim.state)');
    expect(main).toContain('createBuildToolsForState();');
    expect(main).toContain('bindBuildToolUi();');
    expect(main).toContain('syncBuildToolUi();');
    // No direct state mutation by the new tools; they commit through the action hosts.
    expect(main).not.toContain('sim.buildRail');
    expect(main).not.toContain('sim.buildDock');
    expect(main).not.toContain('sim.buildAirport');
    // Do not reintroduce the documented P2-A11Y-02 gap before UI-031 fixes it.
    expect(main).not.toContain('aria-pressed');
    expect(read('../../src/ui/hud.ts')).toContain('createLiveDealerPanelForDepot');
    expect(read('../../src/ui/hud.ts')).toContain('dealerPanelKindForDepot');
  });
});

describe('UI-029 live build tool flow', () => {
  test('rail tool previews footprint and cost, commits track and depot, and never commits an invalid ghost', () => {
    const state = makeState();
    const tool = createRailBuildTool(createRailBuildActions(state), { mode: 'track' });
    tool.setSpan(tile(1, 1), tile(4, 1));
    const ghost = tool.getGhost(state);
    expect(ghost.valid).toBe(true);
    expect(ghost.cost).toBeGreaterThan(0);
    expect(ghost.costLabel).toContain('$');
    expect(ghost.footprint).toHaveLength(4);
    expect(ghost.footprint[0]).toEqual(tile(1, 1));
    const moneyBefore = state.money;
    const built = tool.commit(state);
    expect(built.ok).toBe(true);
    expect(state.money).toBe(moneyBefore - (built.cost ?? ghost.cost));
    expect((state as unknown as { rail: { tiles: unknown[] } }).rail.tiles.length).toBe(4);

    // The same span is now invalid and must not change money or the rail network.
    tool.setSpan(tile(1, 1), tile(4, 1));
    const invalid = tool.getGhost(state);
    expect(invalid.valid).toBe(false);
    expect(invalid.reason).toBeTruthy();
    const moneyAfterTrack = state.money;
    expect(tool.commit(state).ok).toBe(false);
    expect(state.money).toBe(moneyAfterTrack);

    // Depot mode commits a 2x2 depot beside the built track.
    tool.setMode('depot');
    tool.setTile(tile(2, 6));
    const depotGhost = tool.getGhost(state);
    expect(depotGhost.valid).toBe(false);
    tool.setTile(tile(2, 2));
    const besideGhost = tool.getGhost(state);
    expect(besideGhost.valid).toBe(true);
    expect(besideGhost.footprint).toHaveLength(4);
    expect(tool.commit(state).ok).toBe(true);
    expect(listRailDepots(state)).toHaveLength(1);
  });

  test('dock and airport tools preview, commit real structures and reject water or occupied tiles', () => {
    const waterState = lakeState();
    const dockTool = createDockBuildTool(createDockBuildActions(waterState), 'river_dock');
    dockTool.setTile(tile(10, 9));
    const dockGhost = dockTool.getGhost(waterState);
    expect(dockGhost.valid).toBe(true);
    expect(dockGhost.cost).toBe(DOCK_KIND_DEFS.river_dock.baseCost);
    expect(dockGhost.costLabel).toBe('$3,000');
    expect(dockGhost.footprint).toEqual([tile(10, 9)]);
    const dockMoney = waterState.money;
    expect(dockTool.commit(waterState).ok).toBe(true);
    expect(waterState.money).toBe(dockMoney - DOCK_KIND_DEFS.river_dock.baseCost);
    expect(listDocks(waterState)).toHaveLength(1);

    dockTool.setKind('boatyard');
    dockTool.setTile(tile(3, 1));
    const yardGhost = dockTool.getGhost(waterState);
    expect(yardGhost.valid).toBe(true);
    expect(yardGhost.footprint).toHaveLength(4);
    expect(dockTool.commit(waterState).ok).toBe(true);
    expect(listDocks(waterState)).toHaveLength(2);

    // Water is invalid and never commits.
    const moneyAfterDocks = waterState.money;
    dockTool.setKind('river_dock');
    dockTool.setTile(tile(5, 5));
    const onWater = dockTool.getGhost(waterState);
    expect(onWater.valid).toBe(false);
    expect(onWater.reason).toContain('water');
    expect(dockTool.commit(waterState).ok).toBe(false);
    expect(waterState.money).toBe(moneyAfterDocks);

    const landState = makeState(14);
    const airportTool = createAirportBuildTool(createAirportBuildActions(landState), { kind: 'airstrip' });
    airportTool.setTile(tile(1, 1));
    const stripGhost = airportTool.getGhost(landState);
    expect(stripGhost.valid).toBe(true);
    expect(stripGhost.cost).toBe(6000);
    expect(stripGhost.costLabel).toBe('$6,000');
    expect(stripGhost.footprint).toHaveLength(9);
    const landMoney = landState.money;
    expect(airportTool.commit(landState).ok).toBe(true);
    expect(landState.money).toBe(landMoney - 6000);
    expect(listAirports(landState)).toHaveLength(1);

    airportTool.setKind('hangar');
    airportTool.setTile(tile(6, 1));
    const hangarGhost = airportTool.getGhost(landState);
    expect(hangarGhost.valid).toBe(true);
    expect(hangarGhost.footprint).toHaveLength(4);
    expect(airportTool.commit(landState).ok).toBe(true);
    expect(listAirports(landState)).toHaveLength(2);

    // Occupied footprint is invalid and never commits.
    const moneyAfterAirports = landState.money;
    airportTool.setKind('airstrip');
    airportTool.setTile(tile(1, 1));
    const occupied = airportTool.getGhost(landState);
    expect(occupied.valid).toBe(false);
    expect(airportTool.commit(landState).ok).toBe(false);
    expect(landState.money).toBe(moneyAfterAirports);
  });
});

describe('UI-029 live dealer panel flow', () => {
  test('matching rail depot, boatyard and hangar create panels that buy vehicles through real actions', () => {
    // Rail depot beside a short track.
    const railState = makeState();
    expect(buildRailLine(railState, tile(1, 1), tile(1, 1)).ok).toBe(true);
    expect(buildRailDepot(railState, { tile: tile(2, 1) }).ok).toBe(true);
    const railDepot = collectFleetDepots(railState).find((depot) => depot.kind === 'rail_depot');
    expect(railDepot).toBeDefined();
    const trainBundle = createLiveDealerPanelForDepot(railState, railDepot!);
    expect(trainBundle?.kind).toBe('train');
    expect(trainBundle?.title).toBe('Train depot');
    expect(trainBundle?.panel).toBeInstanceOf(TrainDepotPanel);
    const trainPanel = trainBundle!.panel as TrainDepotPanel;
    expect(trainPanel.getDepotId()).toBe(railDepot!.id);
    expect(trainPanel.setLoco('yard_shunter')).toBe(true);
    const railMoney = railState.money;
    const boughtTrain = trainPanel.buy();
    expect(boughtTrain.ok).toBe(true);
    expect(railState.money).toBeLessThan(railMoney);
    expect(railState.vehicles.some((vehicle) => vehicle.transport === 'train')).toBe(true);

    // Boatyard on a lake shore.
    const shipState = lakeState();
    expect(buildDock(shipState, 'boatyard', tile(3, 1)).ok).toBe(true);
    const boatyard = boatyardFleet(shipState)[0];
    expect(boatyard).toBeDefined();
    const shipBundle = createLiveDealerPanelForDepot(shipState, boatyard!);
    expect(shipBundle?.kind).toBe('ship');
    expect(shipBundle?.title).toBe('Boatyard');
    expect(shipBundle?.panel).toBeInstanceOf(ShipDealerPanel);
    const shipPanel = shipBundle!.panel as ShipDealerPanel;
    expect(shipPanel.getDepotId()).toBe(boatyard!.id);
    expect(shipPanel.selectShip('river_barge')).toBe(true);
    const shipMoney = shipState.money;
    const boughtShip = shipPanel.buy();
    expect(boughtShip.ok).toBe(true);
    expect(shipState.money).toBeLessThan(shipMoney);
    expect(shipState.vehicles.some((vehicle) => vehicle.transport === 'boat')).toBe(true);

    // Hangar on flat land.
    const airState = makeState();
    expect(buildAirport(airState, 'hangar', tile(1, 1), { name: 'Main Hangar' }).ok).toBe(true);
    const hangar = hangarFleet(airState)[0];
    expect(hangar).toBeDefined();
    const planeBundle = createLiveDealerPanelForDepot(airState, hangar!);
    expect(planeBundle?.kind).toBe('aircraft');
    expect(planeBundle?.title).toBe('Aircraft dealer');
    expect(planeBundle?.panel).toBeInstanceOf(AircraftDealerPanel);
    const planePanel = planeBundle!.panel as AircraftDealerPanel;
    expect(planePanel.getHangarId()).toBe(hangar!.id);
    expect(planePanel.setType('sky_hopper')).toBe(true);
    const airMoney = airState.money;
    const boughtPlane = planePanel.buy();
    expect(boughtPlane.ok).toBe(true);
    expect(airState.money).toBeLessThan(airMoney);
    expect(airState.vehicles.some((vehicle) => vehicle.transport === 'plane')).toBe(true);

    // A road depot has no dedicated dealer panel; the road truck flow stays in charge.
    const roadDepot = {
      id: 99,
      kind: 'road_depot' as const,
      tile: tile(0, 0),
      orientation: 0 as const,
      tiles: [tile(0, 0)],
    };
    expect(createLiveDealerPanelForDepot(railState, roadDepot)).toBeNull();
  });
});
