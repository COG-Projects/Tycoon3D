import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import type { BoatVehicleType } from '../../src/data/vehicles/types';
import { createCompanyLivery } from '../../src/data/vehicles/liveries';
import type { VehicleState } from '../../src/sim/fleet/types';
import type { GameState, TileCoord } from '../../src/sim/types';
import { buildDock, listDocks } from '../../src/sim/water/docks';
import { WATER_LEVEL } from '../../src/render/constants';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import {
  DockRenderer,
  createDockMesh,
  createDocksFromState,
  dockMeshWaterOffset,
  readDockVisuals,
} from '../../src/render/docks';
import {
  SHIP_CLASS_DIMENSIONS,
  SHIP_LOD_HIGH_DISTANCE,
  SHIP_MAX_HIGH_DETAIL,
  ShipRenderer,
  createShipModel,
  getShipColors,
  getShipTypeById,
  planShipWaterPath,
  readShipPose,
  selectShipLods,
  shipDimensionsFor,
  updateShipModelCargo,
  updateShipWake,
} from '../../src/render/models/ship';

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
    vehicles: [],
    company: { livery: createCompanyLivery('company_red') },
  } as unknown as GameState;
}

// 12x12 land with a 7x7 lake (depths like the RD-019 tests).
function lakeState(money = 200_000): GameState {
  const points: [number, number, number][] = [];
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) points.push([x, y, 0]);
  }
  return makeState(12, 1, points, money);
}

function dockState(): GameState {
  const state = lakeState();
  expect(buildDock(state, 'river_dock', { x: 10, y: 9 }).ok).toBe(true);
  expect(buildDock(state, 'cargo_harbour', { x: 1, y: 3 }).ok).toBe(true);
  expect(buildDock(state, 'deep_port', { x: 0, y: 7 }).ok).toBe(true);
  expect(buildDock(state, 'boatyard', { x: 3, y: 1 }).ok).toBe(true);
  return state;
}

function tile(x: number, y: number): TileCoord {
  return { x, y };
}

function boat(
  id: number,
  typeId: string,
  path: TileCoord[],
  progress = 0,
  options: { pathIndex?: number; status?: 'driving' | 'loading'; cargo?: { typeId: string; amount: number }; lastDir?: { dx: number; dy: number } } = {},
): VehicleState {
  const first = path[0] ?? tile(0, 0);
  return {
    id,
    name: `Ship ${id}`,
    transport: 'boat',
    typeId,
    units: [
      {
        typeId,
        condition: 1,
        cargo: options.cargo ? { typeId: options.cargo.typeId, amount: options.cargo.amount } : null,
      },
    ],
    routeId: null,
    groupId: null,
    tile: { x: first.x, y: first.y },
    lastDir: options.lastDir ?? { dx: 1, dy: 0 },
    currentOrder: 0,
    path: path.map((entry) => ({ x: entry.x, y: entry.y })),
    pathIndex: options.pathIndex ?? 0,
    progress,
    status: options.status ?? 'driving',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  } as unknown as VehicleState;
}

function meshesOf(group: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) out.push(mesh);
  });
  return out;
}

function trianglesOf(group: THREE.Object3D): number {
  let total = 0;
  for (const mesh of meshesOf(group)) {
    const geometry = mesh.geometry;
    total += geometry.index
      ? geometry.index.count / 3
      : (geometry.attributes.position?.count ?? 0) / 3;
  }
  return total;
}

function colorOf(group: THREE.Object3D, name: string): number {
  const mesh = group.getObjectByName(name) as THREE.Mesh | undefined;
  expect(mesh).toBeDefined();
  const material = mesh?.material as THREE.MeshLambertMaterial;
  return material.color.getHex();
}

const WATER_MAP: GameState = makeState(20, 0);

describe('VIS-022 docks and boatyard models', () => {
  test('reads all four dock kinds from sim state with footprint, position and berth yaw', () => {
    const state = dockState();
    const records = listDocks(state);
    expect(records).toHaveLength(4);
    const visuals = readDockVisuals(state);
    expect(visuals.map((spec) => spec.kind).sort()).toEqual([
      'boatyard',
      'cargo_harbour',
      'deep_port',
      'river_dock',
    ]);
    const byKind = new Map(visuals.map((spec) => [spec.kind, spec]));
    const harbour = byKind.get('cargo_harbour');
    expect(harbour).toBeDefined();
    expect(harbour?.label).toBe('Cargo Harbour');
    expect(harbour?.name).toContain('Harbour');
    expect(harbour?.tiles.length).toBe(4);
    expect(harbour?.width).toBe(2);
    expect(harbour?.depth).toBe(2);
    expect(harbour?.bays).toBe(2);
    expect(harbour?.footprintSize).toBe(2);
    expect(Number.isFinite(harbour?.worldX)).toBe(true);
    expect(Number.isFinite(harbour?.worldZ)).toBe(true);
    expect(Number.isFinite(harbour?.yaw)).toBe(true);
    const deep = byKind.get('deep_port');
    expect(deep?.tiles.length).toBe(9);
    expect(deep?.width).toBe(3);
    expect(deep?.depth).toBe(3);
    expect(deep?.bays).toBe(4);
    const river = byKind.get('river_dock');
    expect(river?.tiles.length).toBe(1);
    expect(river?.width).toBe(1);
    const yard = byKind.get('boatyard');
    expect(yard?.label).toBe('Boatyard');
    expect(yard?.bays).toBe(0);
    expect(dockMeshWaterOffset()).toBe(WATER_LEVEL);

    // Records must be valid sim records with matching ids.
    expect(visuals.map((spec) => spec.id)).toEqual(records.map((record) => record.id).sort((a, b) => a - b));
    // Malformed state is ignored.
    expect(readDockVisuals({ mapSize: 0, heights: [], docks: { version: 1, docks: [] } } as unknown as GameState)).toEqual([]);
    expect(readDockVisuals({ mapSize: 8, heights: [], docks: { version: 1, docks: [{ id: 1 }] } } as unknown as GameState)).toEqual([]);
  });

  test('each dock kind builds a distinct low-poly model with berth features', () => {
    const river = createDockMesh('river_dock', { width: 1, depth: 1, bays: 1 });
    expect(river.name).toBe('dock-river_dock');
    expect(river.getObjectByName('dock-pier')).toBeDefined();
    expect(river.getObjectByName('dock-lamp')).toBeDefined();
    expect(river.userData.dockKind).toBe('river_dock');

    const harbour = createDockMesh('cargo_harbour', { width: 2, depth: 2, bays: 2 });
    expect(harbour.name).toBe('dock-cargo_harbour');
    expect(harbour.getObjectByName('dock-warehouse')).toBeDefined();
    expect(harbour.getObjectByName('dock-crane-post')).toBeDefined();
    expect(harbour.getObjectByName('dock-container-0-0')).toBeDefined();
    expect(harbour.userData.bays).toBe(2);

    const deep = createDockMesh('deep_port', { width: 3, depth: 3, bays: 4 });
    expect(deep.name).toBe('dock-deep_port');
    expect(deep.getObjectByName('dock-control-tower')).toBeDefined();
    expect(deep.getObjectByName('dock-crane-north-post')).toBeDefined();
    expect(deep.getObjectByName('dock-crane-south-post')).toBeDefined();
    expect(deep.getObjectByName('dock-beacon')).toBeDefined();
    expect(meshesOf(deep).length).toBeGreaterThan(meshesOf(harbour).length);

    const yard = createDockMesh('boatyard', { width: 2, depth: 2, bays: 0 });
    expect(yard.name).toBe('dock-boatyard');
    expect(yard.getObjectByName('dock-slipway')).toBeDefined();
    expect(yard.getObjectByName('dock-boat-hull')).toBeDefined();
    expect(yard.getObjectByName('dock-shed')).toBeDefined();

    for (const group of [river, harbour, deep, yard]) {
      for (const mesh of meshesOf(group)) {
        expect(mesh.geometry).toBeInstanceOf(THREE.BufferGeometry);
        expect(mesh.material).toBeInstanceOf(THREE.Material);
      }
      // Low-poly budget per dock.
      expect(trianglesOf(group)).toBeLessThan(500);
    }
    // The model groups do not share geometry or materials between kinds.
    expect(river.getObjectByName('dock-platform')).not.toBe(createDockMesh('river_dock').getObjectByName('dock-platform'));
  });

  test('renderer syncs docks from sim state only, updates positions and removes stale docks', () => {
    const state = dockState();
    const beforeMoney = state.money;
    const beforeDocks = JSON.stringify(state.docks);
    const renderer = new DockRenderer();
    renderer.sync(state);
    expect(renderer.getCount()).toBe(4);
    expect(renderer.group.name).toBe('docks');
    const records = listDocks(state);
    for (const record of records) {
      const group = renderer.getDockGroup(record.id);
      expect(group).not.toBeNull();
      expect(group?.name).toBe(`dock-${record.kind}`);
      expect(group?.userData.dockId).toBe(record.id);
      expect(group?.userData.dockName).toBe(record.name);
      expect(Number.isFinite(group?.position.x)).toBe(true);
      expect(Number.isFinite(group?.position.y)).toBe(true);
      expect(Number.isFinite(group?.position.z)).toBe(true);
      expect(group?.position.y).toBeGreaterThanOrEqual(0);
    }
    // Renderer reads state only and does not mutate money or dock records.
    expect(state.money).toBe(beforeMoney);
    expect(JSON.stringify(state.docks)).toBe(beforeDocks);

    // Removing one dock from state removes its mesh on the next sync.
    const first = records[0]!;
    const stateDocks = state.docks as { version: 1; docks: typeof state.docks.docks };
    stateDocks.docks = stateDocks.docks.filter((entry) => entry.id !== first.id);
    renderer.sync(state);
    expect(renderer.getCount()).toBe(3);
    expect(renderer.getDockGroup(first.id)).toBeNull();

    // One-shot helper group holds the remaining docks.
    const group = createDocksFromState(state);
    expect(group.name).toBe('docks');
    expect(group.children.length).toBe(3);

    renderer.clear();
    expect(renderer.getCount()).toBe(0);
  });
});

describe('VIS-022 ship models, wake and animation', () => {
  test('all 16 ship types build parametric models for every class and era', () => {
    expect(SHIP_VEHICLE_TYPES).toHaveLength(16);
    const dimsByClass = new Map<string, Set<string>>();
    const eraShapes = new Map<string, Set<number>>();
    for (const type of SHIP_VEHICLE_TYPES) {
      expect(getShipTypeById(type.id)?.id).toBe(type.id);
      const dims = shipDimensionsFor(type);
      expect(dims).toEqual(SHIP_CLASS_DIMENSIONS[type.vehicleClass as keyof typeof SHIP_CLASS_DIMENSIONS]);
      const high = createShipModel(type, { lod: 'high', cargoFill: 0.5, cargoColor: 0x336699 });
      expect(high.name).toBe(`ship-${type.vehicleClass}`);
      expect(high.userData.shipTypeId).toBe(type.id);
      expect(high.userData.shipClass).toBe(type.vehicleClass);
      expect(high.userData.era).toBe(type.era);
      expect(high.userData.draft).toBe(type.draft);
      expect(high.userData.capacity).toBe(type.capacity);
      expect(high.userData.lod).toBe('high');
      expect(high.getObjectByName('hull')).toBeDefined();
      expect(high.getObjectByName('deck')).toBeDefined();
      expect(high.getObjectByName('cabin')).toBeDefined();
      expect(high.getObjectByName('wake')).toBeDefined();
      expect(high.getObjectByName('cargo-fill')).toBeDefined();
      expect(colorOf(high, 'hull')).toBe(type.primaryColor);
      if (type.vehicleClass === 'tanker') expect(high.getObjectByName('tank')).toBeDefined();
      if (type.vehicleClass === 'container') expect(high.getObjectByName('container-0-left')).toBeDefined();
      if (type.vehicleClass === 'barge') expect(high.getObjectByName('cargo-hold')).toBeDefined();
      if (type.vehicleClass === 'coaster') expect(high.getObjectByName('cargo-well')).toBeDefined();
      // The low LOD version has no more meshes and fewer triangles than high detail.
      const low = createShipModel(type, { lod: 'low', cargoFill: 0.5, cargoColor: 0x336699 });
      expect(low.userData.lod).toBe('low');
      expect(meshesOf(low).length).toBeLessThanOrEqual(meshesOf(high).length);
      expect(trianglesOf(low)).toBeLessThanOrEqual(trianglesOf(high));
      expect(high.getObjectByName('mast')).toBeDefined();
      expect(low.getObjectByName('mast')).toBeUndefined();

      const classKey = type.vehicleClass;
      const dimsSet = dimsByClass.get(classKey) ?? new Set<string>();
      dimsSet.add(`${dims.length}x${dims.width}x${dims.hullHeight}`);
      dimsByClass.set(classKey, dimsSet);
      const key = `${type.vehicleClass}|${type.id}`;
      const shapes = eraShapes.get(key) ?? new Set<number>();
      shapes.add(meshesOf(high).length + trianglesOf(high));
      eraShapes.set(key, shapes);
    }
    // Four distinct class sizes.
    expect(dimsByClass.size).toBe(4);
    for (const set of dimsByClass.values()) expect(set.size).toBe(1);
    // Models have a sensible low-poly triangle budget.
    for (const type of SHIP_VEHICLE_TYPES) {
      const high = createShipModel(type);
      expect(trianglesOf(high)).toBeLessThan(1600);
    }
    expect(() => createShipModel({ ...SHIP_VEHICLE_TYPES[0], transport: 'truck' } as unknown as BoatVehicleType)).toThrow();
  });

  test('company livery colors, cargo fill and wake update on ship models', () => {
    const type = SHIP_VEHICLE_TYPES[0] as BoatVehicleType; // barge
    const cb = createCompanyLivery('cb_orange_blue');
    const colors = getShipColors(type, cb);
    expect(colors.hullColor).toBe(cb.primaryColor);
    expect(colors.accentColor).toBe(type.secondaryColor);
    expect(colors.colorBlindSafe).toBe(true);
    expect(colors.pattern).toBe(cb.pattern);
    const group = createShipModel(type, { livery: cb, cargoFill: 0, lod: 'high' });
    expect(colorOf(group, 'hull')).toBe(cb.primaryColor);
    expect(colorOf(group, 'deck')).toBe(type.secondaryColor);
    expect(group.userData.liveryPattern).toBe(cb.pattern);
    expect(group.userData.colorBlindSafe).toBe(true);

    const fill = group.getObjectByName('cargo-fill') as THREE.Mesh;
    expect(fill.visible).toBe(false);
    updateShipModelCargo(group, 0.5, 0xd6493a);
    expect(fill.visible).toBe(true);
    expect(fill.scale.y).toBeCloseTo(0.5, 5);
    expect((fill.material as THREE.MeshLambertMaterial).color.getHex()).toBe(0xd6493a);
    expect(group.userData.cargoFill).toBe(0.5);
    updateShipModelCargo(group, 3, null);
    expect(group.userData.cargoFill).toBe(1);
    expect(fill.scale.y).toBeCloseTo(1, 5);
    updateShipModelCargo(group, -2);
    expect(group.userData.cargoFill).toBe(0);
    expect(fill.visible).toBe(false);

    // Custom/invalid livery fallback to the type colors.
    const invalid = { ...cb, liveryId: 'missing', primaryColor: 1 } as unknown as typeof cb;
    const fallback = getShipColors(type, invalid);
    expect(fallback.hullColor).toBe(type.primaryColor);

    // Wake shows only while moving and pulses over time.
    const wake = group.getObjectByName('wake') as THREE.Group;
    expect(wake.visible).toBe(false);
    updateShipWake(group, true, 0);
    expect(wake.visible).toBe(true);
    expect(wake.children.length).toBeGreaterThan(0);
    const first = wake.children[0] as THREE.Mesh;
    const material = first.material as THREE.MeshBasicMaterial;
    const opacityAtZero = material.opacity;
    updateShipWake(group, true, 0.3);
    expect(material.opacity).not.toBe(opacityAtZero);
    expect(material.opacity).toBeGreaterThan(0);
    expect(material.opacity).toBeLessThanOrEqual(0.7);
    updateShipWake(group, false);
    expect(wake.visible).toBe(false);
  });

  test('ships follow water paths, glide between tiles and turn toward travel direction', () => {
    const state = makeState(16, 0);
    const path = planShipWaterPath(state, tile(3, 6), tile(10, 6), 0);
    expect(path.length).toBeGreaterThan(2);
    expect(path[0]).toEqual(tile(3, 6));
    expect(path[path.length - 1]).toEqual(tile(10, 6));
    expect(planShipWaterPath(state, tile(-1, 0), tile(2, 2), 0)).toEqual([]);

    const moving = boat(1, 'river_barge', path, 0.5);
    const pose = readShipPose(moving, state);
    expect(pose).not.toBeNull();
    if (!pose) return;
    expect(pose.moving).toBe(true);
    expect(pose.worldY).toBe(WATER_LEVEL);
    expect(pose.worldX).toBeCloseTo(tileCenterX(3.5, 16), 5);
    expect(pose.worldZ).toBeCloseTo(tileCenterZ(6, 16), 5);
    // Travel +x in tile space maps to yaw atan2(dx, dz) = pi/2.
    expect(pose.yaw).toBeCloseTo(Math.atan2(1, 0), 5);

    // Vertical leg turns the ship toward +z.
    const south = boat(2, 'coastal_coaster', [tile(5, 2), tile(5, 8)], 0.25);
    const southPose = readShipPose(south, state);
    expect(southPose?.worldZ).toBeCloseTo(tileCenterZ(3.5, 16), 5);
    expect(southPose?.yaw).toBeCloseTo(0, 5);

    // Stationary ships sit on their tile and do not move.
    const stopped = boat(3, 'river_barge', [], 0, { status: 'loading', lastDir: { dx: 0, dy: -1 } });
    stopped.tile = tile(4, 4);
    const still = readShipPose(stopped, state);
    expect(still?.moving).toBe(false);
    expect(still?.worldX).toBeCloseTo(tileCenterX(4, 16), 5);
    expect(still?.worldZ).toBeCloseTo(tileCenterZ(4, 16), 5);
    expect(still?.yaw).toBeCloseTo(Math.PI, 5);

    // Non-boat or out-of-bounds vehicles produce no ship pose.
    expect(readShipPose({ ...moving, transport: 'truck' } as unknown as VehicleState, state)).toBeNull();
    expect(readShipPose({ ...moving, tile: tile(99, 99), path: [] } as unknown as VehicleState, state)).toBeNull();
  });

  test('LOD selection keeps at most the nearest high-detail ships and handles 50 ships', () => {
    const distances = Array.from({ length: 50 }, (_, index) => index * 0.5);
    const lods = selectShipLods(distances);
    expect(lods).toHaveLength(50);
    expect(lods.filter((lod) => lod === 'high').length).toBe(SHIP_MAX_HIGH_DETAIL);
    for (let i = 0; i < SHIP_MAX_HIGH_DETAIL; i++) expect(lods[i]).toBe('high');
    for (let i = SHIP_MAX_HIGH_DETAIL; i < 50; i++) expect(lods[i]).toBe('low');
    // Far ships stay low even when there is room.
    expect(selectShipLods([100, 5], { highDistance: SHIP_LOD_HIGH_DISTANCE })).toEqual(['low', 'high']);
    expect(selectShipLods([1, 2, 3], { maxHigh: 2 })).toEqual(['high', 'high', 'low']);
    expect(selectShipLods([1, 2], { maxHigh: 0 })).toEqual(['low', 'low']);
    expect(selectShipLods([Number.NaN, 2])).toEqual(['low', 'high']);

    const state = makeState(40, 0);
    const vehicles: VehicleState[] = [];
    for (let i = 0; i < 50; i++) {
      const x = 2 + (i % 10) * 3;
      const y = 2 + Math.floor(i / 10) * 5;
      vehicles.push(
        boat(100 + i, i % 2 === 0 ? 'river_barge' : 'coastal_coaster', [tile(x, y), tile(x + 1, y)], 0.25, {
          cargo: { typeId: 'grain', amount: i % 3 === 0 ? 10 : 0 },
        }),
      );
    }
    state.vehicles = vehicles;
    const renderer = new ShipRenderer();
    renderer.sync(state, { cameraX: 0, cameraZ: 0, timeSeconds: 1 });
    expect(renderer.getCount()).toBe(50);
    expect(renderer.getMovingCount()).toBe(50);
    expect(renderer.getHighDetailCount()).toBeLessThanOrEqual(SHIP_MAX_HIGH_DETAIL);
    expect(renderer.getHighDetailCount()).toBeGreaterThan(0);
    expect(renderer.group.children.length).toBe(50);

    // Every ship has a distinct world position and a group with a wake.
    const positions = new Set<string>();
    for (const vehicle of vehicles) {
      const group = renderer.getShipGroup(vehicle.id);
      expect(group).not.toBeNull();
      if (!group) continue;
      expect(group.userData.vehicleId).toBe(vehicle.id);
      expect(group.getObjectByName('wake')).toBeDefined();
      positions.add(`${group.position.x.toFixed(2)},${group.position.z.toFixed(2)}`);
      // Cargo fill reflects loaded units: grain cap for barge is 30, coaster 56.
      if ((vehicle.id - 100) % 3 === 0) {
        const fill = group.getObjectByName('cargo-fill') as THREE.Mesh;
        expect(fill.visible).toBe(true);
        expect(group.userData.cargoFill).toBeGreaterThan(0);
      }
    }
    expect(positions.size).toBe(50);

    // Advancing progress moves the ship along its path on the next sync.
    const first = vehicles[0]!;
    const beforeX = renderer.getShipGroup(first.id)!.position.x;
    first.progress = 0.8;
    renderer.sync(state, { cameraX: 0, cameraZ: 0, timeSeconds: 1.1 });
    const afterX = renderer.getShipGroup(first.id)!.position.x;
    expect(afterX).toBeGreaterThan(beforeX);
    expect(renderer.getCount()).toBe(50);

    // Removing a ship from state removes its mesh; invalid types are skipped.
    state.vehicles = vehicles.slice(1);
    state.vehicles.push(boat(999, 'not_a_ship', [tile(1, 1)], 0));
    renderer.sync(state, { cameraX: 0, cameraZ: 0 });
    expect(renderer.getCount()).toBe(49);
    expect(renderer.getShipGroup(first.id)).toBeNull();
    renderer.clear();
    expect(renderer.getCount()).toBe(0);
    // Test water map constant is used by animation.
    expect(readShipPose(boat(1, 'river_barge', [tile(1, 1), tile(2, 1)], 0), WATER_MAP)?.worldY).toBe(
      WATER_LEVEL,
    );
  });
});
