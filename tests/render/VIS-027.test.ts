import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getCargoType } from '../../src/data/cargoTypes';
import { getIndustryType } from '../../src/data/industries';
import { createCompanyLivery } from '../../src/data/vehicles/liveries';
import type { TransportKind } from '../../src/data/vehicles/types';
import { buildAirport } from '../../src/sim/air/airports';
import type { VehicleState, VehicleUnit } from '../../src/sim/fleet/types';
import { buildRailTile } from '../../src/sim/rail/graph';
import { buildBridge } from '../../src/sim/roads/bridges';
import { buildTunnel } from '../../src/sim/roads/tunnels';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord, TruckState } from '../../src/sim/types';
import { buildDock } from '../../src/sim/water/docks';
import { RendererPerfProbe } from '../../src/render/core/perf';
import {
  FleetVehicleRenderer,
  createFallbackVehicleModel,
  createFleetVehicleModel,
  readFleetVehicleColors,
} from '../../src/render/fleetVehicles';
import { INSTANCED_TRUCK_THRESHOLD, Renderer } from '../../src/render/renderer';

const SEED = 12345;
const SIZE = 16;

function idx(x: number, y: number): number {
  return y * SIZE + x;
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(SEED);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(2);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.money = 5_000_000;
  sim.state.truck = null;
  sim.state.vehicles = [];
  sim.state.routes = [];
  sim.state.groups = [];
  sim.state.depots = [];
  sim.state.stations = [];
  sim.state.industries = [];
  sim.state.towns = [];
  return sim;
}

function makeUnit(id: number, typeId: string, cargo: VehicleUnit['cargo'] = null): VehicleUnit {
  return { id, typeId, condition: 1, mileage: 0, ageTicks: 0, cargo };
}

function makeVehicle(
  id: number,
  transport: TransportKind,
  typeId: string,
  tile: TileCoord,
  overrides: Partial<VehicleState> = {},
): VehicleState {
  return {
    id,
    name: `Vehicle ${id}`,
    transport,
    typeId,
    units: [makeUnit(id * 10 + 1, typeId)],
    routeId: null,
    groupId: null,
    tile: { x: tile.x, y: tile.y },
    lastDir: { dx: 1, dy: 0 },
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
    ...overrides,
  };
}

function makeLegacyTruck(): TruckState {
  return {
    id: 900,
    name: 'Legacy Truck',
    typeId: 'box_truck',
    tile: { x: 2, y: 2 },
    lastDir: { dx: 1, dy: 0 },
    orders: [],
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    cargo: null,
    tripDistance: 0,
    tripTicks: 0,
    alert: null,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
}

// World with one of every accepted layer: bridge + tunnel, rail tiles, airport, dock,
// depot, town, industry state overlay, and a live train, plane and boat.
function makeWorld(): Simulation {
  const sim = makeSim();
  const state = sim.state;

  // Lake for the dock (7 x 7 water) and a channel row for the road bridge.
  for (let y = 1; y <= 7; y++) {
    for (let x = 3; x <= 9; x++) state.heights[idx(x, y)] = 0;
  }
  for (const x of [5, 6, 7]) state.heights[idx(x, 8)] = 0;
  state.roads[idx(4, 8)] = true;
  state.roads[idx(8, 8)] = true;
  expect(buildBridge(state, { x: 4, y: 8 }, { x: 8, y: 8 }).ok).toBe(true);

  // Hill column for the road tunnel.
  state.heights[idx(14, 8)] = 4;
  state.heights[idx(14, 9)] = 4;
  state.roads[idx(14, 7)] = true;
  state.roads[idx(14, 10)] = true;
  expect(buildTunnel(state, { x: 14, y: 7 }, { x: 14, y: 10 }).ok).toBe(true);

  for (const x of [11, 12, 13]) expect(buildRailTile(state, x, 10).ok).toBe(true);
  expect(buildAirport(state, 'airstrip', { x: 1, y: 10 }).ok).toBe(true);
  expect(buildDock(state, 'river_dock', { x: 10, y: 4 }).ok).toBe(true);

  state.industries = [
    {
      id: 501,
      typeId: 'farm',
      tile: { x: 13, y: 13 },
      rotation: 0,
      tiles: [{ x: 13, y: 13 }],
      stock: 5,
      inputStock: 0,
    },
  ];
  state.towns = [
    {
      id: 601,
      name: 'Testville',
      kind: 'town',
      tile: { x: 14, y: 14 },
      buildings: [{ tile: { x: 14, y: 14 }, variant: 0, floors: 1, rotation: 0 }],
    },
  ];
  state.depots = [{ id: 701, tile: { x: 12, y: 12 }, orientation: 0 }];

  const train = makeVehicle(801, 'train', 'freight_hauler', { x: 12, y: 10 }, {
    status: 'driving',
    path: [
      { x: 11, y: 10 },
      { x: 12, y: 10 },
      { x: 13, y: 10 },
    ],
    pathIndex: 1,
    progress: 0.4,
    units: [
      makeUnit(8011, 'freight_hauler'),
      makeUnit(8012, 'open_wagon', { typeId: 'grain', amount: 5 }),
    ],
  });
  const plane = makeVehicle(802, 'plane', 'sky_hopper', { x: 6, y: 10 }, {
    status: 'driving',
    path: [
      { x: 6, y: 10 },
      { x: 7, y: 10 },
    ],
    progress: 0.5,
    units: [makeUnit(8021, 'sky_hopper', { typeId: 'grain', amount: 3 })],
  });
  const boat = makeVehicle(803, 'boat', 'river_barge', { x: 6, y: 4 }, {
    status: 'driving',
    path: [
      { x: 5, y: 4 },
      { x: 6, y: 4 },
      { x: 7, y: 4 },
    ],
    pathIndex: 1,
    progress: 0.5,
    units: [makeUnit(8031, 'river_barge', { typeId: 'grain', amount: 5 })],
  });
  state.vehicles = [train, plane, boat];
  return sim;
}

interface FakeWebgl {
  renders: number;
  setPixelRatio: () => void;
  setSize: () => void;
  render: () => void;
  info?: {
    render: { calls: number; triangles: number; lines: number; points: number };
    memory: { geometries: number; textures: number };
  };
}

function makeFakeWebgl(): FakeWebgl {
  const fake: FakeWebgl = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders++;
    },
  };
  return fake;
}

function makeRenderer(fake: FakeWebgl = makeFakeWebgl()): {
  renderer: Renderer;
  fake: FakeWebgl;
} {
  const renderer = new Renderer({} as HTMLCanvasElement, fake as unknown as THREE.WebGLRenderer);
  return { renderer, fake };
}

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
  removeEventListener: (type: string, listener: unknown) => void;
  keydownListenerCount: () => number;
}

let installedWindowStub: WindowStub | null = null;

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const listeners = new Map<string, Set<unknown>>();
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: (type, listener) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
    keydownListenerCount: () => listeners.get('keydown')?.size ?? 0,
  };
  installedWindowStub = stub;
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    if (installedWindowStub === stub) installedWindowStub = null;
    (globalThis as { window?: unknown }).window = previous;
  };
}

function colorOf(mesh: THREE.Mesh): number {
  return (mesh.material as THREE.MeshLambertMaterial).color.getHex();
}

describe('VIS-027 live Renderer layer wiring', () => {
  test('mounts, syncs and resets every accepted visual layer from sim state', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeWorld();
      const { renderer } = makeRenderer();

      // Mount: every accepted layer group is in the live scene under the world group.
      const mounted = [
        ['bridge-tunnel-layer', renderer.bridgeTunnelLayer.group],
        ['rail-infrastructure-layer', renderer.railInfrastructureLayer.group],
        ['airport-model-layer', renderer.airportModelLayer.group],
        ['docks', renderer.dockRenderer.group],
        ['depot-terminal-layer', renderer.depotTerminalLayer.group],
        ['town-state-layer', renderer.townStateLayer.group],
        ['rail-trains', renderer.trainLayer.group],
        ['aircraft-layer', renderer.aircraftLayer.group],
        ['ships', renderer.shipRenderer.group],
        ['instanced-fleet', renderer.instancedTrucks.group],
      ] as const;
      for (const [name, group] of mounted) {
        expect(group.name).toBe(name);
        expect(renderer.scene.getObjectByName(name)).toBe(group);
      }

      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      // Bridge and tunnel meshes (VIS-012).
      const spans = renderer.bridgeTunnelLayer.getContent();
      expect(spans).not.toBeNull();
      expect(spans!.userData.bridgeCount).toBe(1);
      expect(spans!.userData.tunnelCount).toBe(1);

      // Rail infrastructure (VIS-021).
      expect(renderer.railInfrastructureLayer.getContent()).not.toBeNull();
      expect(renderer.railInfrastructureLayer.getCounts()?.railTiles).toBe(3);

      // Airports (VIS-023) and docks (VIS-022).
      expect(renderer.airportModelLayer.getContent()).not.toBeNull();
      expect(renderer.airportModelLayer.getCounts()?.airports).toBe(1);
      expect(renderer.dockRenderer.getCount()).toBe(1);

      // Depots and terminals (VIS-013).
      const depotRoot = renderer.depotTerminalLayer.getContent();
      expect(depotRoot).not.toBeNull();
      expect(depotRoot!.getObjectByName('depot-terminal-701')).toBeDefined();

      // Town state layer (VIS-007) draws the town and its state marker.
      expect(renderer.townStateLayer.getStates().length).toBe(1);
      const townGroup = renderer.townStateLayer.getTownGroup(601);
      expect(townGroup).toBeDefined();
      expect(townGroup!.getObjectByName('town-state-marker')).toBeDefined();

      // Industry state overlay (VIS-006) mounts on the industry model and updates live.
      const overlay = renderer.scene.getObjectByName('industry-state') as THREE.Group | undefined;
      expect(overlay).toBeDefined();
      expect(overlay!.visible).toBe(true);
      const farm = getIndustryType('farm');
      const before = overlay!.userData.output as { fraction: number };
      expect(before.fraction).toBeCloseTo(5 / farm.maxStock, 6);
      sim.state.industries[0]!.stock = farm.maxStock;
      renderer.sync(sim, 10.1);
      const after = overlay!.userData.output as { fraction: number };
      expect(after.fraction).toBeCloseTo(1, 6);

      // Parametric train, aircraft and ship layers (VIS-021/022/023) draw the live vehicles.
      expect(renderer.trainLayer.trainCount).toBe(1);
      expect(renderer.trainLayer.getTrainObject(801)).toBeDefined();
      expect(renderer.trainLayer.getLodCounts().hidden).toBe(0);
      renderer.sync(sim, 10.3);
      expect(renderer.trainLayer.elapsedTime).toBeGreaterThan(0);
      expect(renderer.aircraftLayer.aircraftCount).toBe(1);
      expect(renderer.aircraftLayer.getAircraftObject(802)).toBeDefined();
      expect(renderer.shipRenderer.getCount()).toBe(1);
      expect(renderer.shipRenderer.getShipGroup(803)).not.toBeNull();

      // FleetVehicleRenderer keeps position proxies only; no duplicate non-truck models.
      const fleet = renderer.getFleetVehicleRenderer();
      expect(fleet.vehicleCount).toBe(3);
      for (const id of [801, 802, 803]) {
        const object = fleet.getVehicleObject(id)!;
        expect(object).toBeDefined();
        expect(object.userData.proxy).toBe(true);
        expect(object.getObjectByName('fleet-model')).toBeUndefined();
      }
      renderer.setSelectedVehicle(801);
      expect(fleet.getVehicleObject(801)!.userData.selected).toBe(true);
      expect(renderer.getSelectedVehicleId()).toBe(801);
      renderer.setSelectedVehicle(null);

      // Loading a world resets every layer before the next sync rebuilds it.
      renderer.rebuildWorld(sim);
      expect(renderer.bridgeTunnelLayer.getContent()).toBeNull();
      expect(renderer.railInfrastructureLayer.getContent()).toBeNull();
      expect(renderer.airportModelLayer.getContent()).toBeNull();
      expect(renderer.dockRenderer.getCount()).toBe(0);
      expect(renderer.depotTerminalLayer.getContent()).toBeNull();
      expect(renderer.townStateLayer.getStates().length).toBe(0);
      expect(renderer.trainLayer.trainCount).toBe(0);
      expect(renderer.aircraftLayer.aircraftCount).toBe(0);
      expect(renderer.shipRenderer.getCount()).toBe(0);
      renderer.sync(sim, 11);
      expect(renderer.trainLayer.trainCount).toBe(1);
      expect(renderer.aircraftLayer.aircraftCount).toBe(1);
      expect(renderer.shipRenderer.getCount()).toBe(1);

      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });

  test('disposes every layer, overlay and the perf probe and detaches the layer groups', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeWorld();
      // Add a small high plateau so the highland layer has meshes to dispose.
      for (let y = 0; y <= 2; y++) {
        for (let x = 0; x <= 2; x++) sim.state.heights[idx(x, y)] = 8;
      }
      sim.state.truck = makeLegacyTruck();
      const { renderer } = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);
      renderer.setHover({ x: 2, y: 2 }, 'good', sim);
      renderer.setBuildPreview([{ x: 2, y: 2 }], true, sim);
      renderer.setPlacementGhost('depot', { x: 2, y: 2 }, 0, sim);
      renderer.setSelectedVehicle(801);
      const fleet = renderer.getFleetVehicleRenderer();

      // Track one rail mesh geometry and one dock mesh geometry for disposal.
      let railGeometry: THREE.BufferGeometry | null = null;
      renderer.railInfrastructureLayer.group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!railGeometry && mesh.isMesh) railGeometry = mesh.geometry;
      });
      expect(railGeometry).not.toBeNull();
      let railDisposed = false;
      railGeometry!.addEventListener('dispose', () => {
        railDisposed = true;
      });
      const dockGroup = renderer.dockRenderer.getDockGroup(1) ?? renderer.dockRenderer.group.children[0];
      expect(dockGroup).toBeDefined();
      const dockMesh = (dockGroup as THREE.Group).getObjectByName('dock-platform') as THREE.Mesh | undefined;
      expect(dockMesh).toBeDefined();
      let dockDisposed = false;
      dockMesh!.geometry.addEventListener('dispose', () => {
        dockDisposed = true;
      });

      const internals = renderer as unknown as {
        worldGroup: THREE.Group;
        overlayGroup: THREE.Group;
        terrainMesh: THREE.Mesh | null;
        terrainDetails: THREE.Group | null;
        forestMesh: THREE.Group | null;
        highlandMesh: THREE.Group | null;
        waterEffectsMesh: THREE.Mesh | null;
        gridMesh: THREE.LineSegments | null;
        waterMesh: THREE.Mesh;
        roadsMesh: THREE.Mesh | null;
        truckMesh: THREE.Group | null;
        hoverMesh: THREE.Mesh;
        previewMesh: THREE.Mesh | null;
        ghostMesh: THREE.Group | null;
      };
      const firstMeshGeometry = (root: THREE.Object3D | null): THREE.BufferGeometry | undefined => {
        let geometry: THREE.BufferGeometry | undefined;
        root?.traverse((object) => {
          if (geometry) return;
          const mesh = object as THREE.Mesh;
          if (mesh.isMesh && mesh.geometry) geometry = mesh.geometry;
        });
        return geometry;
      };
      const trackDispose = (geometry: THREE.BufferGeometry | undefined): { disposed: boolean } => {
        const state = { disposed: false };
        geometry?.addEventListener('dispose', () => {
          state.disposed = true;
        });
        return state;
      };

      // The renderer owns every resource below before dispose (including the legacy truck,
      // hover square, preview overlay, placement ghost and fleet selection marker).
      expect(internals.terrainMesh).not.toBeNull();
      expect(internals.terrainDetails).not.toBeNull();
      expect(internals.forestMesh).not.toBeNull();
      expect(internals.highlandMesh).not.toBeNull();
      expect(internals.highlandMesh!.children.length).toBeGreaterThan(0);
      expect(internals.waterEffectsMesh).not.toBeNull();
      expect(internals.roadsMesh).not.toBeNull();
      expect(internals.truckMesh).not.toBeNull();
      expect(internals.previewMesh).not.toBeNull();
      expect(internals.ghostMesh).not.toBeNull();
      expect(fleet.vehicleCount).toBe(3);
      expect(installedWindowStub?.keydownListenerCount()).toBe(1);
      const marker = fleet.group.getObjectByName('fleet-selection-marker');
      expect(marker).toBeDefined();
      const tracked = {
        terrain: trackDispose(internals.terrainMesh?.geometry),
        terrainDetails: trackDispose(firstMeshGeometry(internals.terrainDetails)),
        forest: trackDispose(firstMeshGeometry(internals.forestMesh)),
        highland: trackDispose(firstMeshGeometry(internals.highlandMesh)),
        waterEffects: trackDispose(internals.waterEffectsMesh?.geometry),
        grid: trackDispose(internals.gridMesh?.geometry),
        water: trackDispose(internals.waterMesh.geometry),
        roads: trackDispose(internals.roadsMesh?.geometry),
        truck: trackDispose(firstMeshGeometry(internals.truckMesh)),
        hover: trackDispose(internals.hoverMesh.geometry),
        preview: trackDispose(internals.previewMesh?.geometry),
        ghost: trackDispose(firstMeshGeometry(internals.ghostMesh)),
        marker: trackDispose(firstMeshGeometry(marker ?? null)),
      };

      renderer.render();
      renderer.render();
      expect(renderer.perfProbe.report.frames.frames).toBeGreaterThan(0);

      renderer.dispose();

      expect(railDisposed).toBe(true);
      expect(dockDisposed).toBe(true);
      expect(renderer.bridgeTunnelLayer.getContent()).toBeNull();
      expect(renderer.railInfrastructureLayer.getContent()).toBeNull();
      expect(renderer.airportModelLayer.getContent()).toBeNull();
      expect(renderer.depotTerminalLayer.getContent()).toBeNull();
      expect(renderer.townStateLayer.getStates().length).toBe(0);
      expect(renderer.trainLayer.trainCount).toBe(0);
      expect(renderer.aircraftLayer.aircraftCount).toBe(0);
      expect(renderer.shipRenderer.getCount()).toBe(0);
      expect(renderer.dockRenderer.getCount()).toBe(0);
      expect(renderer.instancedTrucks.drawCalls).toBe(0);
      for (const layer of [
        renderer.bridgeTunnelLayer,
        renderer.railInfrastructureLayer,
        renderer.airportModelLayer,
        renderer.depotTerminalLayer,
        renderer.townStateLayer,
        renderer.trainLayer,
        renderer.aircraftLayer,
      ]) {
        expect(layer.group.parent).toBeNull();
      }
      expect(renderer.dockRenderer.group.parent).toBeNull();
      expect(renderer.shipRenderer.group.parent).toBeNull();
      expect(renderer.instancedTrucks.group.parent).toBeNull();
      expect(renderer.scene.getObjectByName('industry-state')).toBeUndefined();
      expect(renderer.perfProbe.report.frames.frames).toBe(0);

      // Everything else the renderer owns is freed and detached from the scene.
      for (const name of Object.keys(tracked) as (keyof typeof tracked)[]) {
        expect({ name, disposed: tracked[name].disposed }).toEqual({ name, disposed: true });
      }
      expect(internals.terrainMesh).toBeNull();
      expect(internals.terrainDetails).toBeNull();
      expect(internals.forestMesh).toBeNull();
      expect(internals.highlandMesh).toBeNull();
      expect(internals.waterEffectsMesh).toBeNull();
      expect(internals.gridMesh).toBeNull();
      expect(internals.roadsMesh).toBeNull();
      expect(internals.truckMesh).toBeNull();
      expect(internals.previewMesh).toBeNull();
      expect(internals.ghostMesh).toBeNull();
      expect(internals.worldGroup.parent).toBeNull();
      expect(internals.overlayGroup.parent).toBeNull();
      expect(renderer.networkOverlays.group.parent).toBeNull();
      expect(fleet.vehicleCount).toBe(0);
      expect(fleet.selectedId).toBeNull();
      expect(fleet.group.parent).toBeNull();
      expect(fleet.group.getObjectByName('fleet-selection-marker')).toBeUndefined();
      expect(installedWindowStub?.keydownListenerCount()).toBe(0);
      expect(() => renderer.dispose()).not.toThrow();
    } finally {
      restoreWindow();
    }
  });
});

describe('VIS-027 FleetVehicleRenderer parametric models and fallback removal', () => {
  test('draws valid trains, planes and boats with parametric models, cargo fill and animation', () => {
    const sim = makeSim();
    const train = makeVehicle(1, 'train', 'freight_hauler', { x: 2, y: 2 }, {
      status: 'driving',
      path: [
        { x: 2, y: 2 },
        { x: 4, y: 2 },
      ],
      progress: 0.5,
      tripDistance: 2,
      units: [
        makeUnit(11, 'yard_shunter'),
        makeUnit(12, 'open_wagon', { typeId: 'grain', amount: 6 }),
      ],
    });
    const plane = makeVehicle(2, 'plane', 'sky_hopper', { x: 4, y: 4 }, {
      status: 'driving',
      path: [
        { x: 4, y: 4 },
        { x: 5, y: 4 },
      ],
      progress: 0.5,
      units: [makeUnit(21, 'sky_hopper', { typeId: 'grain', amount: 3 })],
    });
    const boat = makeVehicle(3, 'boat', 'river_barge', { x: 6, y: 6 }, {
      status: 'driving',
      path: [
        { x: 6, y: 6 },
        { x: 7, y: 6 },
      ],
      progress: 0.5,
      units: [makeUnit(31, 'river_barge', { typeId: 'grain', amount: 5 })],
    });
    sim.state.vehicles = [train, plane, boat];

    const parent = new THREE.Group();
    const fleet = new FleetVehicleRenderer(parent);
    fleet.sync(sim, undefined, 1.5);
    expect(fleet.vehicleCount).toBe(3);
    const grainColor = getCargoType('grain').color;

    // Train: loco + wagon parametric model, cargo fill, wheel spin and wagon sway.
    const trainGroup = fleet.getVehicleObject(1)!;
    const trainModel = trainGroup.getObjectByName('fleet-model') as THREE.Group;
    expect(trainModel).toBeDefined();
    expect(trainGroup.getObjectByName('train-unit-0')).toBeDefined();
    expect(trainGroup.getObjectByName('train-unit-1')).toBeDefined();
    const wagonFill = trainGroup.getObjectByName('cargo-fill') as THREE.Mesh;
    expect(wagonFill).toBeDefined();
    expect(wagonFill.visible).toBe(true);
    expect(colorOf(wagonFill)).toBe(grainColor);
    expect(wagonFill.scale.y).toBeGreaterThan(0);
    let wheel: THREE.Object3D | null = null;
    trainGroup.traverse((object) => {
      if (!wheel && object.userData && object.userData.wheel === true) wheel = object;
    });
    expect(wheel).not.toBeNull();
    expect((wheel as THREE.Object3D).rotation.x).toBeGreaterThan(0);
    const unit0 = trainGroup.getObjectByName('train-unit-0')!;
    const swayA = unit0.rotation.z;
    fleet.sync(sim, undefined, 2.5);
    expect(unit0.rotation.z).not.toBeCloseTo(swayA, 9);

    // Plane: parametric aircraft model, cargo fill and propeller spin.
    const planeGroup = fleet.getVehicleObject(2)!;
    expect(planeGroup.getObjectByName('fleet-model')).toBeDefined();
    expect(planeGroup.getObjectByName('aircraft-fuselage')).toBeDefined();
    expect(planeGroup.getObjectByName('aircraft-wing')).toBeDefined();
    const planeFill = planeGroup.getObjectByName('cargo-fill') as THREE.Mesh;
    expect(planeFill).toBeDefined();
    expect(planeFill.visible).toBe(true);
    expect(colorOf(planeFill)).toBe(grainColor);
    const prop = planeGroup.getObjectByName('aircraft-prop')!;
    expect(prop).toBeDefined();
    const propAtTwo = prop.rotation.z;
    fleet.sync(sim, undefined, 3);
    expect(prop.rotation.z).toBeCloseTo(3 * 22, 6);
    expect(prop.rotation.z).not.toBe(propAtTwo);

    // Boat: parametric ship model, cargo fill and wake while moving.
    const boatGroup = fleet.getVehicleObject(3)!;
    expect(boatGroup.getObjectByName('fleet-model')).toBeDefined();
    expect(boatGroup.getObjectByName('hull')).toBeDefined();
    expect(boatGroup.getObjectByName('deck')).toBeDefined();
    const shipFill = boatGroup.getObjectByName('cargo-fill') as THREE.Mesh;
    expect(shipFill).toBeDefined();
    expect(shipFill.visible).toBe(true);
    expect(colorOf(shipFill)).toBe(grainColor);
    const wake = boatGroup.getObjectByName('wake') as THREE.Object3D;
    expect(wake).toBeDefined();
    expect(wake.visible).toBe(true);

    // None of the valid non-truck vehicles use the fallback cab, cargo or alert parts.
    for (const id of [1, 2, 3]) {
      const group = fleet.getVehicleObject(id)!;
      expect(group.getObjectByName('cab')).toBeUndefined();
      expect(group.getObjectByName('cargo')).toBeUndefined();
      expect(group.getObjectByName('alert')).toBeUndefined();
    }

    // Selection still marks a non-truck vehicle through the shared selection marker.
    fleet.setSelectedVehicle(2);
    expect(planeGroup.userData.selected).toBe(true);
    expect(trainGroup.userData.selected).toBe(false);
    const marker = fleet.group.getObjectByName('fleet-selection-marker') as THREE.Group;
    expect(marker.visible).toBe(true);

    // The procedural fallback stays exported and is used only for unknown type ids.
    const livery = createCompanyLivery();
    const colors = readFleetVehicleColors(
      makeVehicle(99, 'truck', 'box_truck', { x: 0, y: 0 }),
      livery,
    );
    const fallback = createFallbackVehicleModel('train', colors);
    expect(fallback.getObjectByName('cab')).toBeDefined();
    expect(fallback.getObjectByName('alert')).toBeDefined();
    const unknown = makeVehicle(98, 'plane', 'missing_aircraft', { x: 0, y: 0 });
    const unknownModel = createFleetVehicleModel(unknown, readFleetVehicleColors(unknown, livery), livery);
    expect(unknownModel.getObjectByName('alert')).toBeDefined();
  });

  test('rebuilds a standalone train model when a non-lead unit is refitted', () => {
    const sim = makeSim();
    const train = makeVehicle(7, 'train', 'freight_hauler', { x: 2, y: 2 }, {
      status: 'driving',
      path: [
        { x: 2, y: 2 },
        { x: 3, y: 2 },
      ],
      progress: 0.4,
      units: [makeUnit(71, 'yard_shunter'), makeUnit(72, 'open_wagon')],
    });
    sim.state.vehicles = [train];
    const parent = new THREE.Group();
    const fleet = new FleetVehicleRenderer(parent);
    fleet.sync(sim, undefined, 1);
    const original = fleet.getVehicleObject(7)!;
    const originalModel = original.getObjectByName('fleet-model')!;
    expect(original.getObjectByName('train-unit-1')!.userData.typeId).toBe('open_wagon');

    // No change keeps the same vehicle group and model object.
    fleet.sync(sim, undefined, 2);
    expect(fleet.getVehicleObject(7)).toBe(original);
    expect(fleet.getVehicleObject(7)!.getObjectByName('fleet-model')).toBe(originalModel);

    // A refit of the non-lead unit changes the visual key and rebuilds the train model.
    train.units[1] = makeUnit(72, 'van_wagon');
    fleet.sync(sim, undefined, 3);
    const rebuilt = fleet.getVehicleObject(7)!;
    expect(rebuilt).not.toBe(original);
    expect(rebuilt.getObjectByName('fleet-model')).not.toBe(originalModel);
    expect(rebuilt.getObjectByName('train-unit-1')!.userData.typeId).toBe('van_wagon');

    fleet.dispose();
    expect(fleet.group.parent).toBeNull();
    expect(parent.children).not.toContain(fleet.group);
  });
});

describe('VIS-027 instancing, performance probe and budget report', () => {
  test('uses the accepted instanced LOD renderer for large truck fleets and full models below the threshold', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      const count = INSTANCED_TRUCK_THRESHOLD + 6;
      const trucks: VehicleState[] = [];
      for (let i = 0; i < count; i++) {
        trucks.push(makeVehicle(100 + i, 'truck', 'box_truck', { x: 1 + (i % 14), y: 1 + Math.floor(i / 14) }));
      }
      sim.state.vehicles = trucks;
      const { renderer } = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      const stats = renderer.getInstancedTruckStats();
      expect(renderer.instancedTrucks.instanceCount).toBe(count);
      expect(stats.visible).toBe(count);
      expect(stats.drawCalls).toBeGreaterThan(0);
      expect(stats.drawCalls).toBeLessThan(stats.naiveDrawCalls);
      expect(renderer.instancedTrucks.group.children.length).toBeGreaterThan(0);
      // Trucks are drawn by the instanced renderer only, not twice by the fleet renderer.
      expect(renderer.getFleetVehicleRenderer().vehicleCount).toBe(0);

      // Dropping below the threshold returns to full fleet truck models and clears instances.
      sim.state.vehicles = trucks.slice(0, 2);
      renderer.sync(sim, 11);
      expect(renderer.instancedTrucks.drawCalls).toBe(0);
      expect(renderer.instancedTrucks.instanceCount).toBe(0);
      expect(renderer.getInstancedTruckStats().visible).toBe(0);
      const fleet = renderer.getFleetVehicleRenderer();
      expect(fleet.vehicleCount).toBe(2);
      expect(fleet.getVehicleObject(trucks[0]!.id)!.getObjectByName('fleet-model')).toBeDefined();
      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });

  test('exposes frame time, draw calls and the VIS-014 budget report on the live Renderer', async () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = makeSim();
      const fake = makeFakeWebgl();
      fake.info = {
        render: { calls: 9, triangles: 4321, lines: 0, points: 0 },
        memory: { geometries: 5, textures: 3 },
      };
      const { renderer } = makeRenderer(fake);
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);
      expect(renderer.perfProbe instanceof RendererPerfProbe).toBe(true);

      renderer.render();
      expect(fake.renders).toBe(1);
      fake.info.render.calls = 14;
      // A frame delta above the monitor's maxDeltaMs (250 ms) is dropped, so one busy stall
      // between two renders must not fail the test. Keep rendering until a frame is recorded.
      for (let attempt = 0; attempt < 50 && renderer.getPerformanceReport().frames.frames === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        renderer.render();
      }
      expect(fake.renders).toBeGreaterThanOrEqual(2);

      const report = renderer.getPerformanceReport();
      expect(report.stats.drawCalls).toBe(14);
      expect(report.drawCalls).toBe(14);
      expect(report.stats.triangles).toBe(4321);
      expect(report.frames.frames).toBeGreaterThan(0);
      expect(report.frameTimeMs).toBeGreaterThan(0);
      expect(renderer.getDrawCallCount()).toBe(14);
      expect(renderer.getFrameTimeMs()).toBe(report.frameTimeMs);

      const budget = renderer.getBudgetReport();
      expect(budget.metrics.drawCalls).toBe(14);
      expect(budget.metrics.triangles).toBe(4321);
      expect(budget.budget.targetFps).toBe(60);
      expect(typeof budget.summary).toBe('string');
      expect(budget.summary.length).toBeGreaterThan(0);
      renderer.dispose();
    } finally {
      restoreWindow();
    }
  });
});
