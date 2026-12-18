import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getCargoType } from '../../src/data/cargoTypes';
import {
  createCompanyLivery,
  getVehicleLiveryColors,
  type CompanyLivery,
} from '../../src/data/vehicles/liveries';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../src/data/vehicles/railRoster';
import type { TrainLocoVehicleType, TrainWagonVehicleType } from '../../src/data/vehicles/types';
import { buildRailBridge, listRailBridges } from '../../src/sim/rail/bridges';
import { buildRailCrossing } from '../../src/sim/rail/crossings';
import { buildRailDepot } from '../../src/sim/rail/depots';
import { buildRailTile, listRailTiles } from '../../src/sim/rail/graph';
import { buildRailStation } from '../../src/sim/rail/stations';
import { buildRailTunnel, listRailTunnels } from '../../src/sim/rail/bridges';
import type { VehicleState, VehicleUnit } from '../../src/sim/fleet/types';
import type { GameState } from '../../src/sim/types';
import { TILE_SIZE } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  RAIL_INFRA_STYLE,
  RailInfrastructureLayer,
  createRailInfrastructure,
  disposeRailInfrastructure,
  getRailInfrastructureSignature,
} from '../../src/render/rail';
import {
  TRAIN_LOD_DISTANCES,
  TRAIN_MODEL_STYLE,
  TrainLayer,
  applyTrainCargo,
  createTrainLocoModel,
  createTrainModel,
  createTrainWagonModel,
  getRailType,
  getTrainLodForDistance,
  getTrainUnitCargo,
  readTrainVehiclePose,
  sampleTrainSway,
} from '../../src/render/models/train';

const SIZE = 16;

function makeState(size: number = SIZE): GameState {
  const heights = new Array<number>(size * size).fill(2);
  const roads = new Array<boolean>(size * size).fill(false);
  return {
    mapSize: size,
    heights,
    roads,
    money: 1_000_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// Full rail world: track row, bridge over water, tunnel under a hill, crossing, station, depot.
function railWorld(): GameState {
  const state = makeState();
  // Track row 3 with a gap at x = 3 for the road/rail crossing.
  for (const x of [1, 2, 4, 5]) expect(buildRailTile(state, x, 3).ok).toBe(true);
  state.roads[3 * SIZE + 3] = true;
  expect(buildRailCrossing(state, 3, 3).ok).toBe(true);

  // Bridge row 7: rail ends on x = 1 and 5, water in between.
  for (const x of [2, 3, 4]) state.heights[7 * SIZE + x] = 0;
  expect(buildRailTile(state, 1, 7).ok).toBe(true);
  expect(buildRailTile(state, 5, 7).ok).toBe(true);
  expect(buildRailBridge(state, { x: 1, y: 7 }, { x: 5, y: 7 }).ok).toBe(true);

  // Tunnel column 12: portals at y = 1 and 4, hill of height 4 in between.
  state.heights[2 * SIZE + 12] = 4;
  state.heights[3 * SIZE + 12] = 4;
  expect(buildRailTile(state, 12, 1).ok).toBe(true);
  expect(buildRailTile(state, 12, 4).ok).toBe(true);
  expect(buildRailTunnel(state, { x: 12, y: 1 }, { x: 12, y: 4 }).ok).toBe(true);

  // Station platform on row 4 next to the track row.
  expect(buildRailStation(state, { tile: { x: 2, y: 4 }, orientation: 0, bays: 2 }).ok).toBe(true);

  // Depot at (9, 4) with an adjacent track tile at (8, 4).
  expect(buildRailTile(state, 8, 4).ok).toBe(true);
  expect(buildRailDepot(state, { tile: { x: 9, y: 4 } }).ok).toBe(true);
  return state;
}

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  return meshes;
}

function named(root: THREE.Object3D, name: string): THREE.Object3D {
  const found = root.getObjectByName(name);
  if (!found) throw new Error(`Missing object ${name}`);
  return found;
}

function instanced(root: THREE.Object3D, name: string): THREE.InstancedMesh {
  const found = named(root, name);
  expect((found as THREE.InstancedMesh).isInstancedMesh).toBe(true);
  return found as THREE.InstancedMesh;
}

function instancePosition(mesh: THREE.InstancedMesh, index: number): THREE.Vector3 {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return new THREE.Vector3().setFromMatrixPosition(matrix);
}

function instanceScale(mesh: THREE.InstancedMesh, index: number): THREE.Vector3 {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return new THREE.Vector3().setFromMatrixScale(matrix);
}

function trackResources(root: THREE.Object3D): {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  disposedG: Map<THREE.BufferGeometry, number>;
  disposedM: Map<THREE.Material, number>;
} {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const disposedG = new Map<THREE.BufferGeometry, number>();
  const disposedM = new Map<THREE.Material, number>();
  for (const mesh of meshesOf(root)) {
    if (!geometries.has(mesh.geometry)) {
      geometries.add(mesh.geometry);
      mesh.geometry.addEventListener('dispose', () => {
        disposedG.set(mesh.geometry, (disposedG.get(mesh.geometry) ?? 0) + 1);
      });
    }
    const material = mesh.material as THREE.Material;
    if (!materials.has(material)) {
      materials.add(material);
      material.addEventListener('dispose', () => {
        disposedM.set(material, (disposedM.get(material) ?? 0) + 1);
      });
    }
  }
  return { geometries, materials, disposedG, disposedM };
}

function makeUnit(id: number, typeId: string, cargo: VehicleUnit['cargo'] = null): VehicleUnit {
  return { id, typeId, condition: 1, mileage: 0, ageTicks: 0, cargo };
}

function makeTrain(
  id: number,
  tile: { x: number; y: number },
  overrides: Partial<VehicleState> = {},
): VehicleState {
  return {
    id,
    name: `Train ${id}`,
    transport: 'train',
    typeId: 'freight_hauler',
    units: [
      makeUnit(id * 10 + 1, 'freight_hauler'),
      makeUnit(id * 10 + 2, 'van_wagon', { typeId: 'goods', amount: 17 }),
      makeUnit(id * 10 + 3, 'tank_wagon', null),
    ],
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

function stateWithTrains(trains: VehicleState[], size: number = SIZE): GameState {
  const state = makeState(size);
  (state as { vehicles?: VehicleState[] }).vehicles = trains;
  return state;
}

describe('VIS-021 rail models and trains', () => {
  test('instanced rail track, bridge, tunnel, crossing, station and depot render from sim state', () => {
    const state = railWorld();
    const tiles = listRailTiles(state);
    expect(tiles.length).toBeGreaterThanOrEqual(10);
    expect(listRailBridges(state)).toHaveLength(1);
    expect(listRailTunnels(state)).toHaveLength(1);

    const root = createRailInfrastructure(state)!;
    expect(root).not.toBeNull();
    expect(root.name).toBe('rail-infrastructure');
    expect(root.userData).toMatchObject({
      railTiles: tiles.length,
      bridges: 1,
      tunnels: 1,
      crossings: 1,
      stations: 1,
      depots: 1,
    });

    // Every rail structure mesh is an InstancedMesh.
    for (const mesh of meshesOf(root)) {
      expect((mesh as THREE.InstancedMesh).isInstancedMesh).toBe(true);
    }

    // Track: one ballast pad and sleeper set per tile, rails toward connections and both
    // sides of isolated tiles.
    const ballast = instanced(root, 'rail-track-ballast');
    expect(ballast.count).toBe(tiles.length);
    const sleepers = instanced(root, 'rail-track-sleeper');
    expect(sleepers.count).toBeGreaterThanOrEqual(tiles.length);
    const rails = instanced(root, 'rail-track-rail');
    expect(rails.count).toBeGreaterThanOrEqual(tiles.length * 2);
    expect(rails.count % 2).toBe(0);
    // Ballast sits on the tile top: row 3 tiles are terrain height 2.
    for (let i = 0; i < ballast.count; i++) {
      const pos = instancePosition(ballast, i);
      expect(pos.y).toBeCloseTo(tileTopY(2) + 0.02, 6);
      expect(pos.x).toBeGreaterThan(-SIZE / 2);
      expect(pos.x).toBeLessThan(SIZE / 2);
    }
    // The raised rail tile at (12, 1) also has height 2; the hill gap is not a rail tile.
    expect(tiles.some((tile) => tile.x === 12 && tile.y === 2)).toBe(false);

    // Bridge: deck, side beams, rails, one pier per gap tile and gateway posts/caps.
    const deck = instanced(root, 'rail-bridge-deck');
    expect(deck.count).toBe(1);
    const deckPos = instancePosition(deck, 0);
    expect(deckPos.x).toBeCloseTo(tileCenterX(3, SIZE), 6);
    expect(deckPos.z).toBeCloseTo(tileCenterZ(7, SIZE), 6);
    expect(deckPos.y).toBeCloseTo(tileTopY(2) + 0.06, 6);
    const deckScale = instanceScale(deck, 0);
    expect(deckScale.x).toBeCloseTo(3 * TILE_SIZE, 6);
    expect(instanced(root, 'rail-bridge-side').count).toBe(2);
    expect(instanced(root, 'rail-bridge-rail').count).toBe(2);
    expect(instanced(root, 'rail-bridge-pier').count).toBe(3);
    expect(instanced(root, 'rail-bridge-portal').count).toBe(4);
    expect(instanced(root, 'rail-bridge-cap').count).toBe(2);

    // Tunnel: dark tube between two portal arches (posts, lintels, keystone caps).
    const tube = instanced(root, 'rail-tunnel-tube');
    expect(tube.count).toBe(1);
    const tubeScale = instanceScale(tube, 0);
    expect(tubeScale.x).toBeCloseTo(2 * TILE_SIZE, 6);
    expect(instanced(root, 'rail-tunnel-portal').count).toBe(4);
    expect(instanced(root, 'rail-tunnel-lintel').count).toBe(2);
    expect(instanced(root, 'rail-tunnel-cap').count).toBe(2);

    // Crossing: plank, two posts and two red lamps.
    const plank = instanced(root, 'rail-crossing-plank');
    expect(plank.count).toBe(1);
    expect(instancePosition(plank, 0).x).toBeCloseTo(tileCenterX(3, SIZE), 6);
    expect(instancePosition(plank, 0).z).toBeCloseTo(tileCenterZ(3, SIZE), 6);
    expect(instanced(root, 'rail-crossing-post').count).toBe(2);
    const lamps = instanced(root, 'rail-crossing-lamp');
    expect(lamps.count).toBe(2);
    expect((lamps.material as THREE.MeshLambertMaterial).color.getHex()).toBe(
      RAIL_INFRA_STYLE.crossingLampColor,
    );

    // Station: three platform slabs, canopy, four posts and one lamp per bay (2 bays).
    expect(instanced(root, 'rail-station-platform').count).toBe(3);
    expect(instanced(root, 'rail-station-canopy').count).toBe(1);
    expect(instanced(root, 'rail-station-post').count).toBe(4);
    expect(instanced(root, 'rail-station-bay-lamp').count).toBe(2);

    // Depot: shed body, roof and two doors.
    expect(instanced(root, 'rail-depot-body').count).toBe(1);
    expect(instanced(root, 'rail-depot-roof').count).toBe(1);
    expect(instanced(root, 'rail-depot-door').count).toBe(2);
    expect((named(root, 'rail-depot-body') as THREE.Mesh).material).toBeInstanceOf(
      THREE.MeshLambertMaterial,
    );

    // Empty and invalid states draw nothing.
    expect(createRailInfrastructure(makeState())).toBeNull();
    expect(createRailInfrastructure(null)).toBeNull();
    expect(createRailInfrastructure({ mapSize: 4, heights: [1] } as unknown as GameState)).toBeNull();
  });

  test('RailInfrastructureLayer rebuilds only on layout changes and frees every resource once', () => {
    const state = railWorld();
    const layer = new RailInfrastructureLayer();
    const scene = new THREE.Group();
    scene.add(layer.group);
    expect(layer.group.name).toBe('rail-infrastructure-layer');
    expect(layer.getSignature()).toBeNull();
    expect(layer.getContent()).toBeNull();
    expect(layer.getCounts()).toBeNull();

    expect(layer.sync(state)).toBe(true);
    const content = layer.getContent()!;
    expect(content).not.toBeNull();
    expect(layer.getCounts()).toMatchObject({ bridges: 1, tunnels: 1, stations: 1, depots: 1 });
    const signature = getRailInfrastructureSignature(state);
    expect(layer.sync(state)).toBe(false);
    expect(layer.getContent()).toBe(content);
    expect(layer.getSignature()).toBe(signature);

    // A new rail tile changes the signature and rebuilds, disposing the old content once.
    const tracker = trackResources(content);
    expect(buildRailTile(state, 6, 3).ok).toBe(true);
    expect(getRailInfrastructureSignature(state)).not.toBe(signature);
    expect(layer.sync(state)).toBe(true);
    const next = layer.getContent()!;
    expect(next).not.toBe(content);
    for (const geometry of tracker.geometries) {
      expect(tracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of tracker.materials) {
      expect(tracker.disposedM.get(material) ?? 0).toBe(1);
    }
    expect((next.getObjectByName('rail-track-ballast') as THREE.InstancedMesh).count).toBe(
      listRailTiles(state).length,
    );

    // Removal of all rail structures clears the content.
    layer.dispose();
    expect(layer.getContent()).toBeNull();
    expect(layer.getSignature()).toBeNull();
    expect(layer.group.parent).toBeNull();
    expect(scene.children).toHaveLength(0);
    expect(layer.getCounts()).toBeNull();
    expect(() => layer.dispose()).not.toThrow();
    expect(() => disposeRailInfrastructure(null)).not.toThrow();

    // Direct dispose frees each geometry and material exactly once.
    const direct = createRailInfrastructure(state)!;
    const directTracker = trackResources(direct);
    disposeRailInfrastructure(direct);
    expect(direct.children).toHaveLength(0);
    expect(direct.parent).toBeNull();
    for (const geometry of directTracker.geometries) {
      expect(directTracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of directTracker.materials) {
      expect(directTracker.disposedM.get(material) ?? 0).toBe(1);
    }
  });

  test('parametric train models build every loco and wagon type from type data with livery colors and cargo fill', () => {
    const livery: CompanyLivery = createCompanyLivery();
    expect(RAIL_LOCO_TYPES.length).toBe(16);
    expect(RAIL_WAGON_TYPES.length).toBe(6);

    // Every locomotive type builds from type data with its class dimensions and livery colors.
    const chassisLengths = new Map<string, number>();
    for (const type of RAIL_LOCO_TYPES) {
      const colors = getVehicleLiveryColors(livery, type);
      const model = createTrainLocoModel(type, colors, 0);
      expect(model.name).toBe('loco-model');
      expect(model.userData).toMatchObject({
        typeId: type.id,
        role: 'loco',
        vehicleClass: type.vehicleClass,
        lod: 0,
      });
      const body = named(model, 'loco-body') as THREE.Mesh;
      expect((body.material as THREE.MeshLambertMaterial).color.getHex()).toBe(colors.primaryColor);
      const chassis = named(model, 'loco-chassis') as THREE.Mesh;
      const chassisDepth = (chassis.geometry as THREE.BoxGeometry).parameters.depth;
      chassisLengths.set(type.vehicleClass, chassisDepth);
      const roof = named(model, 'loco-roof') as THREE.Mesh;
      expect((roof.material as THREE.MeshLambertMaterial).color.getHex()).toBe(colors.secondaryColor);
      expect(named(model, 'loco-headlight')).toBeInstanceOf(THREE.Mesh);
      const wheels = meshesOf(model).filter((mesh) => mesh.name.startsWith('wheel-'));
      expect(wheels).toHaveLength(4);
      // Wheels sit on both sides of the chassis at the axle ends.
      const wheelXs = wheels.map((wheel) => wheel.position.x);
      expect(Math.min(...wheelXs)).toBeLessThan(0);
      expect(Math.max(...wheelXs)).toBeGreaterThan(0);
    }
    // Class drives the body length: shunter is shorter than heavy and express.
    expect(chassisLengths.get('shunter')!).toBeLessThan(chassisLengths.get('heavy')!);
    expect(chassisLengths.get('freight')!).toBeLessThan(chassisLengths.get('express')!);

    // LOD reduces locomotive detail.
    const express = RAIL_LOCO_TYPES.find((type) => type.vehicleClass === 'express')!;
    const colors = getVehicleLiveryColors(livery, express);
    const full = createTrainLocoModel(express, colors, 0);
    const mid = createTrainLocoModel(express, colors, 1);
    const far = createTrainLocoModel(express, colors, 2);
    expect(meshesOf(mid).length).toBeLessThan(meshesOf(full).length);
    expect(meshesOf(far).length).toBeLessThan(meshesOf(mid).length);
    expect(meshesOf(mid).some((mesh) => mesh.name.startsWith('wheel-'))).toBe(false);
    expect(far.userData.lod).toBe(2);

    // Every wagon type builds from type data with cargo fill mesh, color and load height.
    const cargoColor = getCargoType('goods').color;
    for (const type of RAIL_WAGON_TYPES) {
      const wagonColors = getVehicleLiveryColors(livery, type);
      const empty = createTrainWagonModel(type, wagonColors, { fill: 0, cargoColor, lod: 0 });
      expect(empty.userData).toMatchObject({ typeId: type.id, role: 'wagon', fill: 0 });
      const emptyFills = meshesOf(empty).filter((mesh) => mesh.name === 'cargo-fill');
      expect(emptyFills.length).toBeGreaterThan(0);
      for (const fillMesh of emptyFills) expect(fillMesh.visible).toBe(false);

      const half = createTrainWagonModel(type, wagonColors, { fill: 0.5, cargoColor, lod: 0 });
      const halfFills = meshesOf(half).filter((mesh) => mesh.name === 'cargo-fill');
      for (const fillMesh of halfFills) {
        expect(fillMesh.visible).toBe(true);
        expect((fillMesh.material as THREE.MeshLambertMaterial).color.getHex()).toBe(cargoColor);
        const maxHeight = fillMesh.userData.maxHeight as number;
        expect(maxHeight).toBeGreaterThan(0);
        expect(fillMesh.scale.y).toBeCloseTo(maxHeight * 0.5, 6);
        const baseY = fillMesh.userData.baseY as number;
        expect(fillMesh.position.y).toBeCloseTo(baseY + maxHeight * 0.25, 6);
      }

      const fullWagon = createTrainWagonModel(type, wagonColors, { fill: 1, cargoColor, lod: 0 });
      const fullFill = meshesOf(fullWagon).find((mesh) => mesh.name === 'cargo-fill')!;
      const halfFill = halfFills[0]!;
      expect(fullFill.scale.y).toBeGreaterThan(halfFill.scale.y);
      expect(fullFill.scale.y).toBeCloseTo(fullFill.userData.maxHeight as number, 6);

      const wheels = meshesOf(half).filter((mesh) => mesh.name.startsWith('wheel-'));
      expect(wheels).toHaveLength(4);
      const midWagon = createTrainWagonModel(type, wagonColors, { fill: 0.5, cargoColor, lod: 1 });
      expect(meshesOf(midWagon).some((mesh) => mesh.name.startsWith('wheel-'))).toBe(false);
      const farWagon = createTrainWagonModel(type, wagonColors, { fill: 0.5, cargoColor, lod: 2 });
      expect(meshesOf(farWagon).length).toBeLessThan(meshesOf(midWagon).length);
      expect(farWagon.userData.lod).toBe(2);
    }
    // Wagon shapes differ by type: tank has a cylindrical tank body, open wagon a box body.
    const tankType = RAIL_WAGON_TYPES.find((type) => type.id === 'tank_wagon')!;
    const tank = createTrainWagonModel(tankType, getVehicleLiveryColors(livery, tankType), { lod: 0 });
    expect((named(tank, 'wagon-body') as THREE.Mesh).geometry).toBeInstanceOf(THREE.CylinderGeometry);
    const openType = RAIL_WAGON_TYPES.find((type) => type.id === 'open_wagon')!;
    const open = createTrainWagonModel(openType, getVehicleLiveryColors(livery, openType), { lod: 0 });
    expect((named(open, 'wagon-body') as THREE.Mesh).geometry).toBeInstanceOf(THREE.BoxGeometry);
    expect(getRailType('yard_shunter')?.role).toBe('loco');
    expect(getRailType('tank_wagon')?.role).toBe('wagon');
    expect(getRailType('unknown_type')).toBeNull();

    // Whole train model: loco followed by wagons, cargo fills applied from unit state.
    const train = makeTrain(7, { x: 2, y: 3 });
    const model = createTrainModel(train, livery);
    expect(model.name).toBe('train-7');
    expect(model.userData.unitCount).toBe(3);
    const units = ['train-unit-0', 'train-unit-1', 'train-unit-2'].map((name) => named(model, name));
    expect(units[0]!.position.z).toBeCloseTo(0, 6);
    expect(units[1]!.position.z).toBeCloseTo(-TRAIN_MODEL_STYLE.unitSpacing, 6);
    expect(units[2]!.position.y).toBe(0);

    // Wagon 1 has goods cargo: half-ish fill with the goods color; empty wagon hidden.
    const wagonFill = named(units[1]!, 'cargo-fill') as THREE.Mesh;
    const vanType = RAIL_WAGON_TYPES.find((type) => type.id === 'van_wagon')!;
    const expectedFill = 17 / vanType.capacity;
    expect(wagonFill.visible).toBe(true);
    expect((wagonFill.material as THREE.MeshLambertMaterial).color.getHex()).toBe(cargoColor);
    expect(wagonFill.scale.y).toBeCloseTo((wagonFill.userData.maxHeight as number) * expectedFill, 6);
    const tankFill = named(units[2]!, 'cargo-fill') as THREE.Mesh;
    expect(tankFill.visible).toBe(false);

    // Live cargo update: fill and recolor without rebuilding the model.
    const updated: VehicleState = {
      ...train,
      units: [
        train.units[0]!,
        { ...train.units[1]!, cargo: { typeId: 'milk', amount: vanType.capacity } },
        { ...train.units[2]!, cargo: { typeId: 'crude_oil', amount: 18 } },
      ],
    };
    applyTrainCargo(model, updated);
    expect((wagonFill.material as THREE.MeshLambertMaterial).color.getHex()).toBe(
      getCargoType('milk').color,
    );
    expect(wagonFill.scale.y).toBeCloseTo(wagonFill.userData.maxHeight as number, 6);
    expect(tankFill.visible).toBe(true);
    expect((tankFill.material as THREE.MeshLambertMaterial).color.getHex()).toBe(
      getCargoType('crude_oil').color,
    );
    expect(getTrainUnitCargo(train.units[0]!, RAIL_LOCO_TYPES[0]!)).toEqual({
      fill: 0,
      cargoColor: null,
      cargoId: null,
    });
    // Unknown cargo ids keep the fallback color and full fill.
    expect(getTrainUnitCargo({ ...train.units[1]!, cargo: { typeId: 'nope', amount: 99 } }, vanType)).toEqual({
      fill: 1,
      cargoColor: null,
      cargoId: 'nope',
    });

    // Unknown unit types are skipped without breaking the model.
    const odd = createTrainModel(
      { ...train, units: [train.units[0]!, makeUnit(999, 'not_a_type'), train.units[1]!] },
      livery,
    );
    expect(odd.userData.unitCount).toBe(2);
  });

  test('trains follow the rail path with wagon spacing, slope heights and stationary direction', () => {
    const path = [
      { x: 1, y: 3 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ];
    const state = stateWithTrains([]);
    const moving = makeTrain(1, { x: 2, y: 3 }, { path, pathIndex: 1, progress: 0.5, status: 'driving' });
    const pose = readTrainVehiclePose(moving, state)!;
    expect(pose).not.toBeNull();
    expect(pose.vehicleId).toBe(1);
    expect(pose.moving).toBe(true);
    expect(pose.units).toHaveLength(3);
    // Loco is halfway between tiles (2, 3) and (3, 3), facing east (+X => yaw PI/2).
    const locoWorldX = tileCenterX(2.5, SIZE);
    const locoWorldZ = tileCenterZ(3, SIZE);
    expect(pose.units[0]!.worldX).toBeCloseTo(locoWorldX, 6);
    expect(pose.units[0]!.worldZ).toBeCloseTo(locoWorldZ, 6);
    expect(pose.units[0]!.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(pose.units[0]!.worldY).toBeCloseTo(tileTopY(2) + TRAIN_MODEL_STYLE.railTopLift, 6);
    // Wagons trail behind along the path by one spacing each and keep the same heading.
    for (let i = 1; i < pose.units.length; i++) {
      const unit = pose.units[i]!;
      expect(unit.worldX).toBeCloseTo(locoWorldX - i * TRAIN_MODEL_STYLE.unitSpacing, 6);
      expect(unit.worldZ).toBeCloseTo(locoWorldZ, 6);
      expect(unit.yaw).toBeCloseTo(Math.PI / 2, 6);
      expect(unit.moving).toBe(true);
      expect(unit.swayPhase).toBeCloseTo(i * TRAIN_MODEL_STYLE.swayPhaseStep, 6);
    }

    // Slope: rail tile heights drive unit world height along the path.
    const slopeState = stateWithTrains([]);
    slopeState.heights[3 * SIZE + 2] = 3;
    (slopeState as { rail?: { version: 1; graphVersion: number; tiles: Array<{ x: number; y: number; height: number; grade: number; cost: number; blockId: number }> } }).rail = {
      version: 1,
      graphVersion: 1,
      tiles: [
        { x: 1, y: 3, height: 2, grade: 0, cost: 80, blockId: 1 },
        { x: 2, y: 3, height: 3, grade: 1, cost: 110, blockId: 1 },
        { x: 3, y: 3, height: 3, grade: 0, cost: 80, blockId: 1 },
      ],
    };
    const slopePath = [
      { x: 1, y: 3 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
    ];
    const slopeTrain = makeTrain(2, { x: 1, y: 3 }, { path: slopePath, pathIndex: 0, progress: 0.5, status: 'driving' });
    const slopePose = readTrainVehiclePose(slopeTrain, slopeState)!;
    expect(slopePose.units[0]!.worldY).toBeCloseTo(
      tileTopY(2.5) + TRAIN_MODEL_STYLE.railTopLift,
      6,
    );
    // Unit 1 is behind the path start: it extrapolates backward at the start height.
    expect(slopePose.units[1]!.worldY).toBeCloseTo(tileTopY(2) + TRAIN_MODEL_STYLE.railTopLift, 6);

    // Stationary train lines its units up behind the last direction.
    const parked = makeTrain(3, { x: 4, y: 4 }, { lastDir: { dx: 0, dy: -1 }, status: 'idle' });
    const parkedPose = readTrainVehiclePose(parked, state)!;
    expect(parkedPose.moving).toBe(false);
    expect(parkedPose.units[0]!.yaw).toBeCloseTo(Math.PI, 6);
    expect(parkedPose.units[0]!.worldX).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(parkedPose.units[0]!.worldZ).toBeCloseTo(tileCenterZ(4, SIZE), 6);
    for (let i = 1; i < parkedPose.units.length; i++) {
      expect(parkedPose.units[i]!.worldZ).toBeCloseTo(
        tileCenterZ(4, SIZE) + i * TRAIN_MODEL_STYLE.unitSpacing,
        6,
      );
      expect(parkedPose.units[i]!.moving).toBe(false);
    }

    // Invalid pose returns null; a driving train with a broken path falls back to its tile.
    expect(readTrainVehiclePose(makeTrain(4, { x: -1, y: 2 }), state)).toBeNull();
    const brokenPath = readTrainVehiclePose(
      makeTrain(5, { x: 2, y: 3 }, { path: [{ x: 2, y: 3 }], pathIndex: 0, progress: 0.4, status: 'driving' }),
      state,
    )!;
    expect(brokenPath.moving).toBe(false);
    expect(brokenPath.units[0]!.worldX).toBeCloseTo(tileCenterX(2, SIZE), 6);

    // LOD thresholds.
    expect(getTrainLodForDistance(-5)).toBe(0);
    expect(getTrainLodForDistance(Number.NaN)).toBe(0);
    expect(getTrainLodForDistance(0)).toBe(0);
    expect(getTrainLodForDistance(TRAIN_LOD_DISTANCES.near - 0.01)).toBe(0);
    expect(getTrainLodForDistance(TRAIN_LOD_DISTANCES.near)).toBe(1);
    expect(getTrainLodForDistance(TRAIN_LOD_DISTANCES.mid - 0.01)).toBe(1);
    expect(getTrainLodForDistance(TRAIN_LOD_DISTANCES.mid)).toBe(2);
    expect(getTrainLodForDistance(TRAIN_LOD_DISTANCES.hide - 0.01)).toBe(2);
    expect(getTrainLodForDistance(TRAIN_LOD_DISTANCES.hide)).toBe(3);

    // Sway: zero when stopped, bounded by the amplitude when moving, varies over time.
    expect(sampleTrainSway(1.2, 0, false)).toBe(0);
    const swayA = sampleTrainSway(0, 1, true);
    const swayB = sampleTrainSway(0.4, 1, true);
    expect(Math.abs(swayA)).toBeLessThanOrEqual(TRAIN_MODEL_STYLE.swayAmplitude + 1e-9);
    expect(swayA).not.toBeCloseTo(swayB, 6);
  });

  test('TrainLayer animates wheels and wagon sway; LOD holds with 100 trains', () => {
    const state = stateWithTrains([]);
    const path = [
      { x: 1, y: 3 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ];
    const train = makeTrain(1, { x: 2, y: 3 }, {
      path,
      pathIndex: 1,
      progress: 0.25,
      status: 'driving',
      tripDistance: 12,
    });
    state.vehicles = [train];
    const livery = createCompanyLivery();
    const layer = new TrainLayer();
    const scene = new THREE.Group();
    scene.add(layer.group);
    expect(layer.group.name).toBe('rail-trains');

    // Near camera: full model.
    expect(layer.sync(state, { x: 0, y: 10, z: 0 }, livery)).toBe(true);
    expect(layer.trainCount).toBe(1);
    expect(layer.getRenderedUnitCount()).toBe(3);
    expect(layer.getTrainLod(1)).toBe(0);
    expect(layer.getLodCounts()).toEqual({ near: 1, mid: 0, far: 0, hidden: 0 });
    const model = layer.getTrainObject(1)!;
    expect(model).toBeInstanceOf(THREE.Group);
    expect(named(model, 'train-unit-0').position.x).toBeCloseTo(tileCenterX(2.25, SIZE), 6);
    expect(named(model, 'train-unit-1').position.x).toBeCloseTo(
      tileCenterX(2.25, SIZE) - TRAIN_MODEL_STYLE.unitSpacing,
      6,
    );
    // Cargo state from the vehicle units is applied on sync.
    const cargoFill = named(named(model, 'train-unit-1'), 'cargo-fill') as THREE.Mesh;
    expect(cargoFill.visible).toBe(true);
    expect((cargoFill.material as THREE.MeshLambertMaterial).color.getHex()).toBe(
      getCargoType('goods').color,
    );
    expect((named(named(model, 'train-unit-2'), 'cargo-fill') as THREE.Mesh).visible).toBe(false);

    // Wheels spin from trip distance and then advance with dt; wagons sway while moving.
    const wheels = meshesOf(model).filter((mesh) => mesh.name.startsWith('wheel-'));
    expect(wheels.length).toBeGreaterThan(0);
    const initialSpin = layer.getWheelSpin(1)!;
    expect(initialSpin).toBeCloseTo(12 * (TILE_SIZE / TRAIN_MODEL_STYLE.wheelRadius), 6);
    expect(wheels[0]!.rotation.x).toBeCloseTo(initialSpin, 6);
    const beforeElapsed = layer.elapsedTime;
    layer.advance(0.4);
    expect(layer.elapsedTime).toBeCloseTo(beforeElapsed + 0.4, 6);
    expect(layer.getWheelSpin(1)!).toBeGreaterThan(initialSpin);
    expect(wheels[0]!.rotation.x).toBeCloseTo(layer.getWheelSpin(1)!, 6);
    expect(initialSpin).toBeGreaterThan(0);
    expect(named(model, 'train-unit-1').rotation.z).toBeCloseTo(
      sampleTrainSway(layer.elapsedTime, 1, true),
      6,
    );
    expect(Math.abs(named(model, 'train-unit-1').rotation.z)).toBeGreaterThan(0);
    layer.advance(0);

    // Sync with no changes and same camera does not rebuild.
    expect(layer.sync(state, { x: 0, y: 10, z: 0 }, livery)).toBe(false);
    expect(layer.getTrainObject(1)).toBe(model);

    // A stopped train does not spin wheels or sway.
    state.vehicles = [{ ...train, status: 'idle', path: [] }];
    expect(layer.sync(state, { x: 0, y: 10, z: 0 }, livery)).toBe(false);
    const spinBefore = layer.getWheelSpin(1)!;
    layer.advance(0.5);
    expect(layer.getWheelSpin(1)!).toBe(spinBefore);
    expect(named(model, 'train-unit-1').rotation.z).toBe(0);

    // Moving the camera far away rebuilds at mid, then far LOD, then culls at hide distance.
    state.vehicles = [train];
    const leadWorldX = tileCenterX(2.25, SIZE);
    const leadWorldZ = tileCenterZ(3, SIZE);
    expect(layer.sync(state, { x: leadWorldX + 35, y: 0, z: leadWorldZ }, livery)).toBe(true);
    expect(layer.getTrainLod(1)).toBe(1);
    const midModel = layer.getTrainObject(1)!;
    expect(midModel).not.toBe(model);
    expect(meshesOf(midModel).some((mesh) => mesh.name.startsWith('wheel-'))).toBe(false);

    expect(layer.sync(state, { x: leadWorldX + 80, y: 0, z: leadWorldZ }, livery)).toBe(true);
    expect(layer.getTrainLod(1)).toBe(2);
    const farModel = layer.getTrainObject(1)!;
    expect(meshesOf(farModel).length).toBeLessThan(meshesOf(midModel).length);

    const tracker = trackResources(farModel);
    expect(layer.sync(state, { x: leadWorldX + TRAIN_LOD_DISTANCES.hide + 5, y: 0, z: leadWorldZ }, livery)).toBe(true);
    expect(layer.trainCount).toBe(0);
    expect(layer.getTrainObject(1)).toBeUndefined();
    expect(layer.group.children).toHaveLength(0);
    for (const geometry of tracker.geometries) {
      expect(tracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of tracker.materials) {
      expect(tracker.disposedM.get(material) ?? 0).toBe(1);
    }

    // 100 trains: LOD holds near, far and at the hide distance.
    const trains: VehicleState[] = [];
    for (let i = 0; i < 100; i++) {
      const x = i % 10;
      const y = 3 + Math.floor(i / 10) * 2;
      const railPath = [
        { x, y },
        { x: x + 1, y },
        { x: x + 2, y },
      ];
      trains.push(
        makeTrain(100 + i, { x, y }, {
          path: railPath,
          pathIndex: 1,
          progress: 0.5,
          status: 'driving',
          tripDistance: i,
          units: [
            makeUnit((100 + i) * 10 + 1, i % 2 === 0 ? 'freight_hauler' : 'e_express'),
            makeUnit((100 + i) * 10 + 2, 'open_wagon', { typeId: 'grain', amount: (i % 5) * 8 }),
          ],
        }),
      );
    }
    const fleetState = stateWithTrains(trains, 32);
    layer.dispose();
    const fleetLayer = new TrainLayer();
    const fleetScene = new THREE.Group();
    fleetScene.add(fleetLayer.group);

    // Camera near the map center: all near LOD with full models.
    expect(fleetLayer.sync(fleetState, { x: 0, y: 12, z: 0 }, livery)).toBe(true);
    expect(fleetLayer.trainCount).toBe(100);
    expect(fleetLayer.getRenderedUnitCount()).toBe(200);
    expect(fleetLayer.getLodCounts().near).toBe(100);
    const nearMeshes = meshesOf(fleetLayer.group).length;
    expect(nearMeshes).toBeGreaterThan(100 * 4);

    // Camera far to the side: all far LOD, each train is at most four meshes.
    expect(fleetLayer.sync(fleetState, { x: 90, y: 0, z: 0 }, livery)).toBe(true);
    expect(fleetLayer.trainCount).toBe(100);
    expect(fleetLayer.getLodCounts()).toEqual({ near: 0, mid: 0, far: 100, hidden: 0 });
    const farMeshes = meshesOf(fleetLayer.group).length;
    expect(farMeshes).toBeLessThanOrEqual(100 * 4);
    expect(farMeshes).toBeLessThan(nearMeshes);
    for (const trainVehicle of trains.slice(0, 5)) {
      const object = fleetLayer.getTrainObject(trainVehicle.id)!;
      expect(meshesOf(object).length).toBeLessThanOrEqual(4);
    }
    // Animation runs across 100 trains without rebuilding.
    fleetLayer.advance(0.25);
    expect(fleetLayer.sync(fleetState, { x: 90, y: 0, z: 0 }, livery)).toBe(false);

    // Camera far beyond the hide distance: every train is culled.
    expect(fleetLayer.sync(fleetState, { x: 500, y: 0, z: 500 }, livery)).toBe(true);
    expect(fleetLayer.trainCount).toBe(0);
    expect(fleetLayer.getRenderedUnitCount()).toBe(0);
    expect(fleetLayer.getLodCounts()).toEqual({ near: 0, mid: 0, far: 0, hidden: 0 });
    expect(fleetLayer.group.children).toHaveLength(0);

    // Invalid state clears the layer.
    fleetLayer.sync(fleetState, null, livery);
    expect(fleetLayer.trainCount).toBe(100);
    expect(fleetLayer.sync(null)).toBe(true);
    expect(fleetLayer.trainCount).toBe(0);

    // Dispose frees every remaining model and detaches the layer.
    const disposeLayer = new TrainLayer();
    const disposeScene = new THREE.Group();
    disposeScene.add(disposeLayer.group);
    disposeLayer.sync(fleetState, null, livery);
    const first = disposeLayer.getTrainObject(100)!;
    const disposeTracker = trackResources(first);
    expect(disposeLayer.trainCount).toBe(100);
    disposeLayer.dispose();
    expect(disposeLayer.trainCount).toBe(0);
    expect(disposeLayer.group.children).toHaveLength(0);
    expect(disposeLayer.group.parent).toBeNull();
    expect(disposeScene.children).toHaveLength(0);
    for (const geometry of disposeTracker.geometries) {
      expect(disposeTracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of disposeTracker.materials) {
      expect(disposeTracker.disposedM.get(material) ?? 0).toBe(1);
    }
    expect(() => disposeLayer.dispose()).not.toThrow();
    disposeLayer.advance(-1);
    disposeLayer.advance(Number.NaN);
  });
});
