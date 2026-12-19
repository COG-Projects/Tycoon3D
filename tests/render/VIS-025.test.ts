import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getCargoType } from '../../src/data/cargoTypes';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { RAIL_VEHICLE_TYPES } from '../../src/data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import {
  createCompanyLivery,
  getTruckLiveryColors,
  getVehicleLiveryColors,
} from '../../src/data/vehicles/liveries';
import type { TransportKind } from '../../src/data/vehicles/types';
import { WATER_LEVEL } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  FleetVehicleRenderer,
  fleetVehicleVisualKey,
  readFleetVehicleColors,
  readFleetVehiclePose,
} from '../../src/render/fleetVehicles';
import { Renderer } from '../../src/render/renderer';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 12345;
const SIZE = 8;
const FLAT_HEIGHT = 2;

function idx(x: number, y: number): number {
  return y * SIZE + x;
}

function makeSim(flat = true): Simulation {
  const sim = Simulation.newGame(11);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(flat ? FLAT_HEIGHT : 0);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.truck = null;
  sim.state.vehicles = [];
  sim.state.routes = [];
  sim.state.groups = [];
  return sim;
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
    units: [{ id: id + 1000, typeId, condition: 1, mileage: 0, ageTicks: 0, cargo: null }],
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

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
}

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    (globalThis as { window?: unknown }).window = previous;
  };
}

function makeRenderer(): Renderer {
  const fake = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders++;
    },
  };
  return new Renderer({} as HTMLCanvasElement, fake as unknown as THREE.WebGLRenderer);
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeLand(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free land tile found.');
}

function colorOf(mesh: THREE.Mesh): number {
  return (mesh.material as THREE.MeshLambertMaterial).color.getHex();
}

describe('VIS-025 fleet vehicle model helpers', () => {
  test('readFleetVehiclePose interpolates driving legs, stands stopped vehicles and rejects bad tiles', () => {
    const sim = makeSim();
    sim.state.heights[idx(4, 6)] = 4;

    const driving = makeVehicle(1, 'truck', 'box_truck', { x: 4, y: 4 }, {
      status: 'driving',
      path: [
        { x: 4, y: 4 },
        { x: 4, y: 6 },
      ],
      pathIndex: 0,
      progress: 0.25,
    });
    const pose = readFleetVehiclePose(driving, sim.state)!;
    expect(pose).not.toBeNull();
    expect(pose.worldX).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(pose.worldZ).toBeCloseTo(tileCenterZ(4.5, SIZE), 6);
    expect(pose.worldY).toBeCloseTo(tileTopY(2) + (tileTopY(4) - tileTopY(2)) * 0.25, 6);
    expect(pose.yaw).toBeCloseTo(0, 6);
    expect(pose.moving).toBe(true);

    // A driving vehicle facing +X turns its front toward +X.
    const east = makeVehicle(2, 'truck', 'box_truck', { x: 1, y: 1 }, {
      status: 'driving',
      path: [
        { x: 1, y: 1 },
        { x: 3, y: 1 },
      ],
      pathIndex: 0,
      progress: 0.5,
    });
    const eastPose = readFleetVehiclePose(east, sim.state)!;
    expect(eastPose.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(eastPose.worldX).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(eastPose.worldY).toBeCloseTo(tileTopY(FLAT_HEIGHT), 6);

    // A stopped vehicle stands on its tile and uses lastDir for its heading.
    const parked = makeVehicle(3, 'truck', 'box_truck', { x: 2, y: 3 }, {
      lastDir: { dx: 0, dy: -1 },
    });
    const parkedPose = readFleetVehiclePose(parked, sim.state)!;
    expect(parkedPose.worldX).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(parkedPose.worldZ).toBeCloseTo(tileCenterZ(3, SIZE), 6);
    expect(parkedPose.worldY).toBeCloseTo(tileTopY(FLAT_HEIGHT), 6);
    expect(parkedPose.yaw).toBeCloseTo(Math.PI, 6);
    expect(parkedPose.moving).toBe(false);

    // A dormant driving state with a bad path falls back to the tile.
    const dormant = makeVehicle(4, 'truck', 'box_truck', { x: 2, y: 3 }, {
      status: 'driving',
      path: [{ x: 2, y: 3 }],
      pathIndex: 0,
      progress: 0.4,
    });
    expect(readFleetVehiclePose(dormant, sim.state)!.worldX).toBeCloseTo(tileCenterX(2, SIZE), 6);

    // A water tile sits at the water level.
    const waterSim = makeSim(false);
    const boat = makeVehicle(5, 'boat', 'river_barge', { x: 1, y: 1 });
    expect(readFleetVehiclePose(boat, waterSim.state)!.worldY).toBeCloseTo(WATER_LEVEL, 6);

    // Tiles outside the map give null instead of an invalid mesh position.
    expect(readFleetVehiclePose(makeVehicle(6, 'truck', 'box_truck', { x: SIZE, y: 0 }), sim.state)).toBeNull();
    expect(readFleetVehiclePose(makeVehicle(7, 'truck', 'box_truck', { x: -1, y: 0 }), sim.state)).toBeNull();
  });

  test('readFleetVehicleColors uses company livery for trucks and the type accent for other modes', () => {
    const blue = createCompanyLivery('ocean_blue');
    const boxType = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'box_truck')!;
    const truck = makeVehicle(1, 'truck', 'box_truck', { x: 0, y: 0 });
    const truckColors = readFleetVehicleColors(truck, blue);
    expect(truckColors).toEqual(getTruckLiveryColors(blue, boxType));

    const locoType = RAIL_VEHICLE_TYPES.find((type) => type.id === 'yard_shunter')!;
    const train = makeVehicle(2, 'train', 'yard_shunter', { x: 0, y: 0 });
    const loco = getVehicleLiveryColors(blue, locoType);
    expect(readFleetVehicleColors(train, blue)).toEqual({
      cabColor: loco.primaryColor,
      boxColor: loco.secondaryColor,
      pattern: loco.pattern,
    });

    const shipType = SHIP_VEHICLE_TYPES.find((type) => type.id === 'river_barge')!;
    const boat = makeVehicle(3, 'boat', 'river_barge', { x: 0, y: 0 });
    const ship = getVehicleLiveryColors(blue, shipType);
    expect(readFleetVehicleColors(boat, blue)).toEqual({
      cabColor: ship.primaryColor,
      boxColor: ship.secondaryColor,
      pattern: ship.pattern,
    });

    // Unknown type ids still get valid colors from the company livery.
    const unknown = makeVehicle(4, 'plane', 'unknown_aircraft', { x: 0, y: 0 });
    expect(readFleetVehicleColors(unknown, blue)).toEqual({
      cabColor: blue.primaryColor,
      boxColor: blue.secondaryColor,
      pattern: blue.pattern,
    });

    // The visual key changes with type, colors and pattern, so a change rebuilds the mesh.
    const key = fleetVehicleVisualKey(truck, truckColors);
    expect(fleetVehicleVisualKey({ ...truck, typeId: 'city_van' }, truckColors)).not.toBe(key);
    expect(fleetVehicleVisualKey(truck, { ...truckColors, boxColor: 0x010203 })).not.toBe(key);
    expect(fleetVehicleVisualKey(truck, { ...truckColors, pattern: 'band' })).not.toBe(key);
  });
});

describe('VIS-025 FleetVehicleRenderer', () => {
  test('draws every live fleet vehicle with type model, livery and cargo state', () => {
    const sim = makeSim();
    const red = createCompanyLivery();
    const boxType = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'box_truck')!;
    const boxColors = getTruckLiveryColors(red, boxType);
    const truckA = makeVehicle(101, 'truck', 'box_truck', { x: 1, y: 1 });
    const truckB = makeVehicle(102, 'truck', 'city_van', { x: 2, y: 2 }, {
      status: 'driving',
      path: [
        { x: 2, y: 2 },
        { x: 4, y: 2 },
      ],
      pathIndex: 0,
      progress: 0.5,
      units: [
        {
          id: 1102,
          typeId: 'city_van',
          condition: 1,
          mileage: 0,
          ageTicks: 0,
          cargo: { typeId: 'grain', amount: 4 },
        },
      ],
      alert: 'No route',
    });
    const train = makeVehicle(103, 'train', 'yard_shunter', { x: 3, y: 3 });
    const plane = makeVehicle(104, 'plane', 'sky_hopper', { x: 4, y: 4 });
    const boat = makeVehicle(105, 'boat', 'river_barge', { x: 5, y: 5 });
    sim.state.vehicles = [truckA, truckB, train, plane, boat];

    const parent = new THREE.Group();
    const fleet = new FleetVehicleRenderer(parent);
    expect(fleet.group.name).toBe('fleet-vehicles');
    expect(parent.children).toContain(fleet.group);
    fleet.sync(sim);
    expect(fleet.vehicleCount).toBe(5);
    expect(fleet.group.children.map((child) => child.name)).toEqual(
      expect.arrayContaining([
        'fleet-vehicle:101',
        'fleet-vehicle:102',
        'fleet-vehicle:103',
        'fleet-vehicle:104',
        'fleet-vehicle:105',
        'fleet-selection-marker',
      ]),
    );

    // Truck A uses the accepted box_truck type model with the company livery colors.
    const groupA = fleet.getVehicleObject(101)!;
    expect(groupA).toBeDefined();
    expect(groupA.userData.vehicleId).toBe(101);
    expect(groupA.position.x).toBeCloseTo(tileCenterX(1, SIZE), 6);
    expect(groupA.position.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(groupA.position.y).toBeCloseTo(tileTopY(FLAT_HEIGHT), 6);
    const modelA = groupA.getObjectByName('fleet-model') as THREE.Group;
    expect(modelA).toBeDefined();
    expect(modelA.userData.modelId).toBe('box_truck');
    expect(colorOf(groupA.getObjectByName('cab') as THREE.Mesh)).toBe(boxColors.cabColor);
    expect(colorOf(groupA.getObjectByName('cargo') as THREE.Mesh)).toBe(boxColors.boxColor);
    expect(groupA.getObjectByName('alert')).toBeDefined();
    expect((groupA.getObjectByName('alert') as THREE.Object3D).visible).toBe(false);

    // Truck B is interpolated while driving, shows its cargo color and its alert marker.
    const groupB = fleet.getVehicleObject(102)!;
    expect(groupB.position.x).toBeCloseTo(tileCenterX(3, SIZE), 6);
    expect(groupB.position.z).toBeCloseTo(tileCenterZ(2, SIZE), 6);
    expect(groupB.rotation.y).toBeCloseTo(Math.PI / 2, 6);
    expect((groupB.getObjectByName('cargo') as THREE.Mesh).material).toBeInstanceOf(
      THREE.MeshLambertMaterial,
    );
    expect(colorOf(groupB.getObjectByName('cargo') as THREE.Mesh)).toBe(getCargoType('grain').color);
    expect((groupB.getObjectByName('alert') as THREE.Object3D).visible).toBe(true);

    // Non-truck vehicles use their accepted parametric train, ship and aircraft models.
    const parametricParts: Record<string, string[]> = {
      train: ['train-unit-0', 'loco-model'],
      plane: ['aircraft-fuselage', 'aircraft-wing'],
      boat: ['hull', 'deck', 'wake'],
    };
    for (const [id, transport] of [
      [103, 'train'],
      [104, 'plane'],
      [105, 'boat'],
    ] as const) {
      const group = fleet.getVehicleObject(id)!;
      expect(group.userData.transport).toBe(transport);
      expect(group.getObjectByName('fleet-model')).toBeDefined();
      for (const part of parametricParts[transport]!) {
        expect(group.getObjectByName(part)).toBeDefined();
      }
      // The fallback cab, cargo and alert parts are no longer used for live non-trucks.
      expect(group.getObjectByName('cab')).toBeUndefined();
      expect(group.getObjectByName('cargo')).toBeUndefined();
      expect(group.getObjectByName('alert')).toBeUndefined();
    }

    // An empty cargo hold keeps the livery box color and does not rebuild the mesh.
    truckB.units[0].cargo = null;
    fleet.sync(sim);
    expect(fleet.getVehicleObject(102)).toBe(groupB);
    expect(colorOf(groupB.getObjectByName('cargo') as THREE.Mesh)).toBe(
      getTruckLiveryColors(red, STAGE1_VEHICLE_TYPES.find((type) => type.id === 'city_van')!).boxColor,
    );

    // A second sync with no changes reuses every mesh.
    const before = [1, 2, 3, 4, 5].map((offset) => fleet.getVehicleObject(100 + offset));
    fleet.sync(sim);
    expect([1, 2, 3, 4, 5].map((offset) => fleet.getVehicleObject(100 + offset))).toEqual(before);

    // A livery change rebuilds the meshes and disposes the old geometry.
    let disposed = false;
    (groupA.getObjectByName('cab') as THREE.Mesh).geometry.addEventListener('dispose', () => {
      disposed = true;
    });
    sim.state.company.livery = createCompanyLivery('ocean_blue');
    fleet.sync(sim);
    const rebuiltA = fleet.getVehicleObject(101)!;
    expect(rebuiltA).not.toBe(groupA);
    expect(disposed).toBe(true);
    expect(groupA.parent).toBeNull();
    expect(colorOf(rebuiltA.getObjectByName('cab') as THREE.Mesh)).toBe(
      getTruckLiveryColors(createCompanyLivery('ocean_blue'), boxType).cabColor,
    );

    // A type change rebuilds only that vehicle with its new type model.
    truckA.typeId = 'city_van';
    truckA.units[0].typeId = 'city_van';
    const otherBefore = fleet.getVehicleObject(102);
    fleet.sync(sim);
    const changedA = fleet.getVehicleObject(101)!;
    expect(changedA).not.toBe(rebuiltA);
    expect((changedA.getObjectByName('fleet-model') as THREE.Group).userData.modelId).toBe(
      'city_van',
    );
    expect(fleet.getVehicleObject(102)).toBe(otherBefore);

    // A vehicle that leaves the fleet is removed and disposed.
    const removed = changedA;
    let removedDisposed = false;
    (removed.getObjectByName('cab') as THREE.Mesh).geometry.addEventListener('dispose', () => {
      removedDisposed = true;
    });
    sim.state.vehicles = sim.state.vehicles.filter((vehicle) => vehicle.id !== 101);
    fleet.sync(sim);
    expect(fleet.vehicleCount).toBe(4);
    expect(fleet.getVehicleObject(101)).toBeUndefined();
    expect(removed.parent).toBeNull();
    expect(removedDisposed).toBe(true);
  });

  test('selection marker follows the selected vehicle and clears when it is gone', () => {
    const sim = makeSim();
    const a = makeVehicle(201, 'truck', 'small_truck', { x: 1, y: 1 });
    const b = makeVehicle(202, 'truck', 'small_truck', { x: 4, y: 4 });
    sim.state.vehicles = [a, b];
    const fleet = new FleetVehicleRenderer(new THREE.Group());
    fleet.sync(sim);

    const marker = fleet.group.getObjectByName('fleet-selection-marker') as THREE.Group;
    expect(marker).toBeDefined();
    expect(marker.visible).toBe(false);
    expect(marker.getObjectByName('fleet-selection-ring')).toBeDefined();
    expect(marker.getObjectByName('fleet-selection-beacon')).toBeDefined();
    expect(fleet.selectedId).toBeNull();
    expect(fleet.getVehicleObject(201)!.userData.selected).toBe(false);

    // Selecting a vehicle shows the marker at that vehicle and flags only that vehicle.
    fleet.setSelectedVehicle(201);
    expect(fleet.selectedId).toBe(201);
    expect(marker.visible).toBe(true);
    expect(marker.position.x).toBeCloseTo(tileCenterX(1, SIZE), 6);
    expect(marker.position.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(fleet.getVehicleObject(201)!.userData.selected).toBe(true);
    expect(fleet.getVehicleObject(202)!.userData.selected).toBe(false);

    // The marker follows the vehicle when it moves.
    a.tile = { x: 6, y: 2 };
    fleet.sync(sim);
    expect(marker.position.x).toBeCloseTo(tileCenterX(6, SIZE), 6);
    expect(marker.position.z).toBeCloseTo(tileCenterZ(2, SIZE), 6);

    // Switching selection moves the marker.
    fleet.setSelectedVehicle(202);
    fleet.sync(sim);
    expect(marker.position.x).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(marker.position.z).toBeCloseTo(tileCenterZ(4, SIZE), 6);
    expect(fleet.getVehicleObject(201)!.userData.selected).toBe(false);
    expect(fleet.getVehicleObject(202)!.userData.selected).toBe(true);

    // Selecting before the vehicle exists shows no marker; it appears after the next sync.
    fleet.setSelectedVehicle(203);
    expect(marker.visible).toBe(false);
    sim.state.vehicles.push(makeVehicle(203, 'train', 'yard_shunter', { x: 0, y: 0 }));
    fleet.sync(sim);
    expect(marker.visible).toBe(true);
    expect(marker.position.x).toBeCloseTo(tileCenterX(0, SIZE), 6);

    // Clearing hides the marker and removes every selected flag.
    fleet.setSelectedVehicle(null);
    expect(fleet.selectedId).toBeNull();
    expect(marker.visible).toBe(false);
    expect(
      sim.state.vehicles.every((vehicle) => fleet.getVehicleObject(vehicle.id)!.userData.selected === false),
    ).toBe(true);

    // Invalid ids clear the selection instead of marking a random vehicle.
    fleet.setSelectedVehicle(202);
    expect(marker.visible).toBe(true);
    for (const invalid of [0, -3, 1.5, Number.NaN]) {
      fleet.setSelectedVehicle(invalid);
      expect(fleet.selectedId).toBeNull();
      expect(marker.visible).toBe(false);
    }

    // A selected vehicle that is sold hides the marker on the next sync.
    fleet.setSelectedVehicle(202);
    fleet.sync(sim);
    expect(marker.visible).toBe(true);
    sim.state.vehicles = sim.state.vehicles.filter((vehicle) => vehicle.id !== 202);
    fleet.sync(sim);
    expect(marker.visible).toBe(false);
    expect(fleet.vehicleCount).toBe(2);

    fleet.reset();
    expect(fleet.vehicleCount).toBe(0);
    expect(fleet.group.children.map((child) => child.name)).toEqual(['fleet-selection-marker']);
  });
});

describe('VIS-025 Renderer live wiring', () => {
  test('Renderer draws fleet vehicles alongside the legacy truck and exposes the selection marker', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = Simulation.newGame(SEED);
      const tile = findFreeLand(sim);
      expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
      expect(sim.buyTruck(tile.x, tile.y, 'box_truck').ok).toBe(true);
      if (!sim.state.truck) throw new Error('Truck was not bought.');
      const mirror = sim.state.vehicles[0];
      expect(mirror).toBeDefined();
      sim.state.truck.cargo = { typeId: 'grain', amount: 3 };

      const fleetTruck = makeVehicle(301, 'truck', 'city_van', { x: 2, y: 2 });
      const fleetTrain = makeVehicle(302, 'train', 'yard_shunter', { x: 3, y: 3 });
      sim.state.vehicles.push(fleetTruck, fleetTrain);

      const renderer = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      // The legacy truck keeps its own mesh and the mirror vehicle is not drawn twice.
      const legacy = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(legacy).toBeDefined();
      const fleet = renderer.getFleetVehicleRenderer();
      expect(fleet.vehicleCount).toBe(2);
      expect(fleet.getVehicleObject(mirror.id)).toBeUndefined();
      expect(fleet.getVehicleObject(301)).toBeDefined();
      expect(fleet.getVehicleObject(302)).toBeDefined();
      const fleetGroup = renderer.scene.getObjectByName('fleet-vehicles') as THREE.Group | undefined;
      expect(fleetGroup).toBeDefined();
      expect(fleet.getVehicleObject(301)!.parent).toBe(fleetGroup!);
      expect(fleet.getVehicleObject(301)!.getObjectByName('fleet-model')).toBeDefined();

      // The live fleet truck stands on its tile while the legacy truck keeps its own pose.
      const group = fleet.getVehicleObject(301)!;
      expect(group.position.x).toBeCloseTo(tileCenterX(2, sim.state.mapSize), 6);
      expect(group.position.z).toBeCloseTo(tileCenterZ(2, sim.state.mapSize), 6);
      expect(legacy!.position.x).toBeCloseTo(tileCenterX(tile.x, sim.state.mapSize), 6);
      expect(legacy!.position.z).toBeCloseTo(tileCenterZ(tile.y, sim.state.mapSize), 6);

      // Selection goes through the Renderer API and marks the chosen fleet vehicle.
      renderer.setSelectedVehicle(301);
      expect(renderer.getSelectedVehicleId()).toBe(301);
      const marker = fleetGroup!.getObjectByName('fleet-selection-marker') as THREE.Group;
      expect(marker.visible).toBe(true);
      expect(marker.position.x).toBeCloseTo(group.position.x, 6);
      expect(group.userData.selected).toBe(true);
      renderer.setSelectedVehicle(302);
      expect(fleet.getVehicleObject(302)!.userData.selected).toBe(true);
      expect(group.userData.selected).toBe(false);
      renderer.setSelectedVehicle(null);
      expect(renderer.getSelectedVehicleId()).toBeNull();
      expect(marker.visible).toBe(false);

      // Loading a world resets the fleet meshes and the next sync rebuilds them.
      const oldGroup = fleet.getVehicleObject(301)!;
      renderer.rebuildWorld(sim);
      expect(fleet.vehicleCount).toBe(0);
      expect(oldGroup.parent).toBeNull();
      renderer.sync(sim, 11);
      expect(fleet.vehicleCount).toBe(2);
      expect(fleet.getVehicleObject(301)).toBeDefined();
      renderer.render();
    } finally {
      restoreWindow();
    }
  });
});
