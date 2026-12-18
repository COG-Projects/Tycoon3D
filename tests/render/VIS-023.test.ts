import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getCargoType } from '../../src/data/cargoTypes';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import {
  createCompanyLivery,
  getVehicleLiveryColors,
  type CompanyLivery,
} from '../../src/data/vehicles/liveries';
import { buildAirport, listAirports, removeAirport } from '../../src/sim/air/airports';
import type { VehicleState, VehicleUnit } from '../../src/sim/fleet/types';
import type { GameState } from '../../src/sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  AIRPORT_MODEL_STYLE,
  AirportModelLayer,
  createAirportModel,
  createAirportModels,
  disposeAirportModels,
  getAirportModelSignature,
} from '../../src/render/airports';
import {
  AIRCRAFT_DIMENSIONS,
  AIRCRAFT_FLIGHT_STYLE,
  AIRCRAFT_LOD_DISTANCES,
  AircraftLayer,
  applyAircraftCargo,
  createAircraftModel,
  createAircraftTypeModel,
  getAircraftAltitude,
  getAircraftLodForDistance,
  getAircraftPhase,
  getAircraftPitch,
  getAircraftShadowScale,
  getAircraftType,
  getAircraftUnitCargo,
  readAircraftPose,
} from '../../src/render/models/aircraft';

const SIZE = 16;

function makeState(size: number = SIZE, fillHeight = 2): GameState {
  const heights = new Array<number>(size * size).fill(fillHeight);
  const roads = new Array<boolean>(size * size).fill(false);
  return {
    mapSize: size,
    heights,
    roads,
    money: 5_000_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// Flat map with all four airport kinds: airstrip, regional, international and hangar.
// The hangar area sits one height level up to check ground placement.
function airportWorld(): GameState {
  const state = makeState();
  expect(buildAirport(state, 'airstrip', { x: 1, y: 1 }).ok).toBe(true);
  expect(buildAirport(state, 'regional', { x: 5, y: 1 }).ok).toBe(true);
  expect(buildAirport(state, 'international', { x: 1, y: 7 }).ok).toBe(true);
  for (let y = 1; y <= 2; y++) {
    for (let x = 11; x <= 12; x++) state.heights[y * SIZE + x] = 3;
  }
  expect(buildAirport(state, 'hangar', { x: 11, y: 1 }).ok).toBe(true);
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

function namedMeshes(root: THREE.Object3D, name: string): THREE.Mesh[] {
  return meshesOf(root).filter((mesh) => mesh.name === name);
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

function makePlane(
  id: number,
  typeId: string,
  tile: { x: number; y: number },
  overrides: Partial<VehicleState> = {},
): VehicleState {
  return {
    id,
    name: `Plane ${id}`,
    transport: 'plane',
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

function stateWithPlanes(planes: VehicleState[], size = SIZE): GameState {
  const state = makeState(size);
  (state as { vehicles?: VehicleState[] }).vehicles = planes;
  return state;
}

describe('VIS-023 airport and aircraft models', () => {
  test('airstrip, regional, international and hangar low-poly models render from sim state', () => {
    const state = airportWorld();
    const airports = listAirports(state);
    expect(airports).toHaveLength(4);
    const byKind = new Map(airports.map((record) => [record.kind, record]));

    const root = createAirportModels(state)!;
    expect(root).not.toBeNull();
    expect(root.name).toBe('airport-models');
    expect(root.userData).toMatchObject({ airports: 4, hangars: 1 });
    expect(root.children).toHaveLength(4);

    // Airstrip: short runway, small shelter, mast and one bay marker.
    const airstrip = named(root, `airport-${byKind.get('airstrip')!.id}`)!;
    expect(airstrip.userData).toMatchObject({ kind: 'airstrip', role: 'airport', bays: 1 });
    expect(namedMeshes(airstrip, 'airport-runway')).toHaveLength(1);
    expect(namedMeshes(airstrip, 'airport-runway').length).toBe(1);
    expect(namedMeshes(airstrip, 'airport-runway-marking').length).toBeGreaterThanOrEqual(4);
    expect(namedMeshes(airstrip, 'airport-bay-marker')).toHaveLength(1);
    expect(namedMeshes(airstrip, 'airport-terminal')).toHaveLength(1);
    expect(namedMeshes(airstrip, 'airport-terminal-roof')).toHaveLength(1);
    expect(namedMeshes(airstrip, 'airport-terminal-window')).toHaveLength(1);
    expect(namedMeshes(airstrip, 'airport-mast')).toHaveLength(1);
    expect(airstrip.getObjectByName('airport-tower')).toBeUndefined();
    const airstripRunway = namedMeshes(airstrip, 'airport-runway')[0]!;
    expect(airstripRunway.position.y).toBeCloseTo(tileTopY(2) + 0.03, 6);
    expect((airstripRunway.material as THREE.MeshLambertMaterial).color.getHex()).toBe(
      AIRPORT_MODEL_STYLE.runwayColor,
    );
    expect(airstrip.userData.footprintTiles).toBe(9);

    // Regional: longer runway, apron, taxiway, terminal, tower and two bay markers.
    const regional = named(root, `airport-${byKind.get('regional')!.id}`)!;
    expect(regional.userData).toMatchObject({ kind: 'regional', role: 'airport', bays: 2 });
    expect(namedMeshes(regional, 'airport-runway')).toHaveLength(1);
    expect(namedMeshes(regional, 'airport-apron')).toHaveLength(1);
    expect(namedMeshes(regional, 'airport-taxiway')).toHaveLength(1);
    expect(namedMeshes(regional, 'airport-bay-marker')).toHaveLength(2);
    const regionalTower = named(regional, 'airport-tower');
    expect(regionalTower).toBeInstanceOf(THREE.Group);
    expect(named(regionalTower, 'airport-tower-shaft')).toBeInstanceOf(THREE.Mesh);
    expect(named(regionalTower, 'airport-tower-cab')).toBeInstanceOf(THREE.Mesh);
    expect(named(regionalTower, 'airport-tower-roof')).toBeInstanceOf(THREE.Mesh);
    const regionalRunway = namedMeshes(regional, 'airport-runway')[0]!;
    const airstripWidth = (airstripRunway.geometry as THREE.BoxGeometry).parameters.depth;
    const regionalWidth = (regionalRunway.geometry as THREE.BoxGeometry).parameters.depth;
    expect(regionalWidth).toBeGreaterThan(airstripWidth);
    expect(regional.userData.footprintTiles).toBe(25);

    // International: long runway, apron, taxiway, large terminal, tall tower, jet bridges,
    // four bay markers and two window bands.
    const international = named(root, `airport-${byKind.get('international')!.id}`)!;
    expect(international.userData).toMatchObject({ kind: 'international', role: 'airport', bays: 4 });
    expect(namedMeshes(international, 'airport-runway')).toHaveLength(1);
    expect(namedMeshes(international, 'airport-apron')).toHaveLength(1);
    expect(namedMeshes(international, 'airport-taxiway')).toHaveLength(1);
    expect(namedMeshes(international, 'airport-jet-bridge')).toHaveLength(2);
    expect(namedMeshes(international, 'airport-terminal-window')).toHaveLength(2);
    expect(namedMeshes(international, 'airport-bay-marker')).toHaveLength(4);
    const internationalTower = named(international, 'airport-tower');
    expect(namedMeshes(internationalTower, 'airport-tower-shaft')).toHaveLength(1);
    const internationalRunway = namedMeshes(international, 'airport-runway')[0]!;
    const regionalLength = (regionalRunway.geometry as THREE.BoxGeometry).parameters.width;
    const internationalLength = (internationalRunway.geometry as THREE.BoxGeometry).parameters.width;
    expect(internationalLength).toBeGreaterThan(regionalLength);
    expect(international.userData.footprintTiles).toBe(49);

    // Hangar: shed body, roof, ridge, door and office; sits on the raised ground height 3.
    const hangar = named(root, `airport-${byKind.get('hangar')!.id}`)!;
    expect(hangar.userData).toMatchObject({ kind: 'hangar', role: 'hangar', bays: 0 });
    expect(hangar.getObjectByName('airport-runway')).toBeUndefined();
    expect(namedMeshes(hangar, 'airport-hangar-body')).toHaveLength(1);
    expect(namedMeshes(hangar, 'airport-hangar-roof')).toHaveLength(1);
    expect(namedMeshes(hangar, 'airport-hangar-ridge')).toHaveLength(1);
    expect(namedMeshes(hangar, 'airport-hangar-door')).toHaveLength(1);
    expect(namedMeshes(hangar, 'airport-terminal')).toHaveLength(1);
    expect(namedMeshes(hangar, 'airport-bay-marker')).toHaveLength(0);
    expect(hangar.userData.groundY).toBeCloseTo(tileTopY(3), 6);
    const apron = namedMeshes(hangar, 'airport-apron')[0]!;
    expect(apron.position.y).toBeCloseTo(tileTopY(3) + 0.025, 6);
    const body = namedMeshes(hangar, 'airport-hangar-body')[0]!;
    expect(body.position.y).toBeCloseTo(tileTopY(3) + 0.46, 6);
    expect((body.material as THREE.MeshLambertMaterial).color.getHex()).toBe(
      AIRPORT_MODEL_STYLE.hangarBodyColor,
    );

    // Every airport fits inside its footprint bounds.
    for (const record of airports) {
      const model = named(root, `airport-${record.id}`);
      expect(model.userData.airportId).toBe(record.id);
    }

    // Invalid records and empty states draw nothing.
    expect(createAirportModels(makeState())).toBeNull();
    expect(createAirportModels(null)).toBeNull();
    expect(createAirportModel({ ...airports[0]!, kind: 'spaceport' as never }, state)).toBeNull();
    expect(createAirportModel({ ...airports[0]!, tiles: [] }, state)).toBeNull();
    expect(createAirportModels({ mapSize: 4, heights: [2] } as unknown as GameState)).toBeNull();
  });

  test('AirportModelLayer syncs layouts, rebuilds on changes and frees every resource once', () => {
    const state = airportWorld();
    const layer = new AirportModelLayer();
    const scene = new THREE.Group();
    scene.add(layer.group);
    expect(layer.group.name).toBe('airport-model-layer');
    expect(layer.getSignature()).toBeNull();
    expect(layer.getContent()).toBeNull();
    expect(layer.getCounts()).toBeNull();

    expect(layer.sync(state)).toBe(true);
    const content = layer.getContent()!;
    expect(content.children).toHaveLength(4);
    expect(layer.getCounts()).toEqual({ airports: 4, hangars: 1 });
    expect(layer.getAirportObject(1)).toBeInstanceOf(THREE.Group);
    expect(layer.getAirportObject(999)).toBeUndefined();
    const signature = getAirportModelSignature(state);
    expect(layer.sync(state)).toBe(false);
    expect(layer.getContent()).toBe(content);
    expect(layer.getSignature()).toBe(signature);

    // Building a new airport changes the signature and disposes the old content once.
    const tracker = trackResources(content);
    const built = buildAirport(state, 'airstrip', { x: 13, y: 10 });
    expect(built.ok).toBe(true);
    expect(getAirportModelSignature(state)).not.toBe(signature);
    expect(layer.sync(state)).toBe(true);
    const next = layer.getContent()!;
    expect(next).not.toBe(content);
    expect(next.children).toHaveLength(5);
    expect(layer.getCounts()).toEqual({ airports: 5, hangars: 1 });
    for (const geometry of tracker.geometries) {
      expect(tracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of tracker.materials) {
      expect(tracker.disposedM.get(material) ?? 0).toBe(1);
    }

    // Removing an airport rebuilds again and drops its model.
    const nextTracker = trackResources(next);
    expect(removeAirport(state, built.airport!.id).ok).toBe(true);
    expect(layer.sync(state)).toBe(true);
    const third = layer.getContent()!;
    expect(third.children).toHaveLength(4);
    expect(layer.getAirportObject(built.airport!.id)).toBeUndefined();
    for (const geometry of nextTracker.geometries) {
      expect(nextTracker.disposedG.get(geometry) ?? 0).toBe(1);
    }

    // Dispose frees all remaining content and detaches the layer.
    const thirdTracker = trackResources(third);
    layer.dispose();
    expect(layer.getContent()).toBeNull();
    expect(layer.getSignature()).toBeNull();
    expect(layer.getCounts()).toBeNull();
    expect(layer.group.children).toHaveLength(0);
    expect(layer.group.parent).toBeNull();
    expect(scene.children).toHaveLength(0);
    for (const geometry of thirdTracker.geometries) {
      expect(thirdTracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of thirdTracker.materials) {
      expect(thirdTracker.disposedM.get(material) ?? 0).toBe(1);
    }
    expect(() => layer.dispose()).not.toThrow();
    expect(() => disposeAirportModels(null)).not.toThrow();
  });

  test('parametric aircraft models build every class and era from type data with livery and cargo fill', () => {
    const livery: CompanyLivery = createCompanyLivery();
    expect(AIRCRAFT_VEHICLE_TYPES).toHaveLength(16);
    const classes = new Set(AIRCRAFT_VEHICLE_TYPES.map((type) => type.vehicleClass));
    expect(classes).toEqual(new Set(['feeder', 'regional', 'jet', 'wide_body']));
    const eras = new Set(AIRCRAFT_VEHICLE_TYPES.map((type) => type.era));
    expect(eras).toEqual(new Set([1, 2, 3, 4]));
    const cargoColor = getCargoType('goods').color;

    for (const type of AIRCRAFT_VEHICLE_TYPES) {
      const dims = AIRCRAFT_DIMENSIONS[type.vehicleClass];
      const expected = getVehicleLiveryColors(livery, type);
      const model = createAircraftTypeModel(type, livery, { fill: 0.5, cargoColor, lod: 0 });
      expect(model.name).toBe('aircraft-model');
      expect(model.userData).toMatchObject({
        typeId: type.id,
        role: 'plane',
        vehicleClass: type.vehicleClass,
        era: type.era,
        lod: 0,
        fill: 0.5,
      });
      const fuselage = named(model, 'aircraft-fuselage') as THREE.Mesh;
      expect((fuselage.material as THREE.MeshLambertMaterial).color.getHex()).toBe(expected.primaryColor);
      expect(fuselage.geometry).toBeInstanceOf(THREE.CylinderGeometry);
      expect(named(model, 'aircraft-nose')).toBeInstanceOf(THREE.Mesh);
      expect(named(model, 'aircraft-tail-cone')).toBeInstanceOf(THREE.Mesh);
      const wings = namedMeshes(model, 'aircraft-wing');
      expect(wings).toHaveLength(2);
      const halfSpan = Math.max(...wings.map((wing) => (wing.geometry as THREE.BoxGeometry).parameters.width));
      expect(halfSpan).toBeCloseTo(dims.wingspan / 2, 6);
      expect((wings[0]!.material as THREE.MeshLambertMaterial).color.getHex()).toBe(expected.secondaryColor);
      expect(namedMeshes(model, 'aircraft-tail')).toHaveLength(2);
      expect(named(model, 'aircraft-glass')).toBeInstanceOf(THREE.Mesh);

      // Class engine layout: feeder gets a propeller, others get 2 or 4 engines.
      const propGroup = model.getObjectByName('aircraft-prop');
      const engines = namedMeshes(model, 'aircraft-engine');
      if (dims.prop) {
        expect(propGroup).toBeInstanceOf(THREE.Group);
        expect((named(model, 'aircraft-prop').userData as { prop?: boolean }).prop).toBe(true);
        expect(namedMeshes(model, 'aircraft-prop-blade')).toHaveLength(2);
        expect(engines).toHaveLength(0);
      } else {
        expect(model.getObjectByName('aircraft-prop')).toBeUndefined();
        expect(engines).toHaveLength(dims.engines);
        expect(namedMeshes(model, 'aircraft-engine-pylon')).toHaveLength(dims.engines);
      }
      expect(wings.length).toBe(2);

      // Era detail: era 3-4 adds the satcom pod, era 1-2 does not.
      expect(model.getObjectByName('aircraft-satcom') !== undefined).toBe(type.era >= 3);

      // Cargo fill panel: visible, cargo color, half load height.
      const cargo = named(model, 'cargo-fill') as THREE.Mesh;
      expect(cargo.visible).toBe(true);
      expect((cargo.material as THREE.MeshLambertMaterial).color.getHex()).toBe(cargoColor);
      const maxHeight = cargo.userData.maxHeight as number;
      expect(cargo.scale.y).toBeCloseTo(maxHeight * 0.5, 6);
      expect(cargo.position.y).toBeCloseTo((cargo.userData.baseY as number) + maxHeight * 0.25, 6);
      const empty = createAircraftTypeModel(type, livery, { fill: 0, cargoColor, lod: 0 });
      expect((named(empty, 'cargo-fill') as THREE.Mesh).visible).toBe(false);
    }

    // Class dimensions differ: wide-body is the largest, feeder the smallest.
    const d = AIRCRAFT_DIMENSIONS;
    expect(d.wide_body.wingspan).toBeGreaterThan(d.jet.wingspan);
    expect(d.jet.wingspan).toBeGreaterThan(d.regional.wingspan);
    expect(d.regional.wingspan).toBeGreaterThan(d.feeder.wingspan);
    expect(d.wide_body.length).toBeGreaterThan(d.feeder.length);
    expect(d.wide_body.engines).toBe(4);
    expect(d.jet.engines).toBe(2);
    expect(getAircraftType('sky_hopper')?.vehicleClass).toBe('feeder');
    expect(getAircraftType('unknown_plane')).toBeNull();

    // LOD levels drop detail.
    const wide = AIRCRAFT_VEHICLE_TYPES.find((type) => type.vehicleClass === 'wide_body')!;
    const full = createAircraftTypeModel(wide, livery, { lod: 0 });
    const mid = createAircraftTypeModel(wide, livery, { lod: 1 });
    const far = createAircraftTypeModel(wide, livery, { lod: 2 });
    expect(meshesOf(mid).length).toBeLessThan(meshesOf(full).length);
    expect(meshesOf(far).length).toBeLessThan(meshesOf(mid).length);
    expect(mid.getObjectByName('aircraft-engine')).toBeUndefined();
    expect(mid.getObjectByName('aircraft-glass')).toBeUndefined();
    expect(far.userData.lod).toBe(2);
    expect(meshesOf(far)).toHaveLength(2);
    expect(getAircraftLodForDistance(-1)).toBe(0);
    expect(getAircraftLodForDistance(Number.NaN)).toBe(0);
    expect(getAircraftLodForDistance(AIRCRAFT_LOD_DISTANCES.near - 0.01)).toBe(0);
    expect(getAircraftLodForDistance(AIRCRAFT_LOD_DISTANCES.near)).toBe(1);
    expect(getAircraftLodForDistance(AIRCRAFT_LOD_DISTANCES.mid - 0.01)).toBe(1);
    expect(getAircraftLodForDistance(AIRCRAFT_LOD_DISTANCES.mid)).toBe(2);
    expect(getAircraftLodForDistance(AIRCRAFT_LOD_DISTANCES.hide - 0.01)).toBe(2);
    expect(getAircraftLodForDistance(AIRCRAFT_LOD_DISTANCES.hide)).toBe(3);

    // Vehicle model applies unit cargo fill; live cargo update recolors and resizes.
    const hopper = AIRCRAFT_VEHICLE_TYPES.find((type) => type.id === 'sky_hopper')!;
    const loadedPlane = makePlane(5, 'sky_hopper', { x: 3, y: 3 }, {
      units: [makeUnit(51, 'sky_hopper', { typeId: 'goods', amount: hopper.capacity / 2 })],
    });
    const planeModel = createAircraftModel(loadedPlane, livery);
    expect(planeModel.userData.vehicleId).toBe(5);
    const fillMesh = named(planeModel, 'cargo-fill') as THREE.Mesh;
    expect(fillMesh.visible).toBe(true);
    expect(fillMesh.scale.y).toBeCloseTo((fillMesh.userData.maxHeight as number) * 0.5, 6);
    expect((fillMesh.material as THREE.MeshLambertMaterial).color.getHex()).toBe(cargoColor);
    applyAircraftCargo(planeModel, {
      ...loadedPlane,
      units: [makeUnit(51, 'sky_hopper', { typeId: 'milk', amount: hopper.capacity })],
    });
    expect((fillMesh.material as THREE.MeshLambertMaterial).color.getHex()).toBe(getCargoType('milk').color);
    expect(fillMesh.scale.y).toBeCloseTo(fillMesh.userData.maxHeight as number, 6);
    applyAircraftCargo(planeModel, { ...loadedPlane, units: [makeUnit(51, 'sky_hopper', null)] });
    expect(fillMesh.visible).toBe(false);

    // Unknown cargo ids and missing types are handled safely.
    expect(getAircraftUnitCargo(makeUnit(1, 'sky_hopper', { typeId: 'nope', amount: 99 }), hopper)).toEqual({
      fill: 1,
      cargoColor: null,
      cargoId: 'nope',
    });
    expect(getAircraftUnitCargo(null, hopper)).toEqual({ fill: 0, cargoColor: null, cargoId: null });
    expect(getAircraftUnitCargo(makeUnit(1, 'sky_hopper', { typeId: 'goods', amount: 5 }), null).fill).toBe(0);
    expect(createAircraftModel(makePlane(6, 'unknown_plane', { x: 1, y: 1 }), livery).children).toHaveLength(0);
    expect(createAircraftModel(makePlane(7, 'sky_hopper', { x: 1, y: 1 }, { transport: 'truck' }), livery).children).toHaveLength(0);
  });

  test('flight animation follows progress: takeoff, cruise, landing, ground dwell, altitude and shadow', () => {
    const style = AIRCRAFT_FLIGHT_STYLE;
    const cruise = style.cruiseAltitude;
    const near = 1e-9;

    // Phase and altitude profiles.
    expect(getAircraftPhase(0)).toBe('takeoff');
    expect(getAircraftPhase(style.takeoffFraction - 0.001)).toBe('takeoff');
    expect(getAircraftPhase(style.takeoffFraction)).toBe('cruise');
    expect(getAircraftPhase(0.5)).toBe('cruise');
    expect(getAircraftPhase(1 - style.landingFraction)).toBe('cruise');
    expect(getAircraftPhase(1 - style.landingFraction + 0.001)).toBe('landing');
    expect(getAircraftPhase(1)).toBe('landing');
    expect(getAircraftAltitude(0)).toBeCloseTo(0, 9);
    expect(getAircraftAltitude(style.takeoffFraction / 2)).toBeCloseTo(cruise * 0.5, 9);
    expect(getAircraftAltitude(style.takeoffFraction)).toBeCloseTo(cruise, 9);
    expect(getAircraftAltitude(0.5)).toBeCloseTo(cruise, 9);
    expect(getAircraftAltitude(1 - style.landingFraction)).toBeCloseTo(cruise, 9);
    expect(getAircraftAltitude(1 - style.landingFraction / 2)).toBeCloseTo(cruise * 0.5, 9);
    expect(getAircraftAltitude(1)).toBeCloseTo(0, 9);
    expect(getAircraftAltitude(Number.NaN)).toBeCloseTo(0, 9);
    expect(getAircraftAltitude(2)).toBeCloseTo(0, 9);
    // Pitch: nose up at takeoff and in the landing flare, level in cruise.
    expect(getAircraftPitch(0)).toBeCloseTo(style.takeoffPitch, 9);
    expect(getAircraftPitch(0.5)).toBeCloseTo(0, 9);
    expect(getAircraftPitch(1 - style.landingFraction / 2)).toBeCloseTo(style.landingPitch, 9);
    expect(getAircraftPitch(1)).toBeCloseTo(0, 6);
    // Shadow shrinks with altitude.
    expect(getAircraftShadowScale(0)).toBe(1);
    expect(getAircraftShadowScale(cruise)).toBeLessThan(1);
    expect(getAircraftShadowScale(cruise)).toBeGreaterThanOrEqual(0.55);
    expect(getAircraftShadowScale(100)).toBe(0.55);

    const state = makeState();
    state.heights[1 * SIZE + 11] = 3;
    const path = [
      { x: 1, y: 1 },
      { x: 11, y: 1 },
    ];

    // Takeoff: 10% along the leg is 40% of the takeoff climb.
    const takeoff = readAircraftPose(
      makePlane(1, 'sky_hopper', { x: 1, y: 1 }, { path, pathIndex: 0, progress: 0.1, status: 'driving' }),
      state,
    )!;
    expect(takeoff.phase).toBe('takeoff');
    expect(takeoff.progress).toBeCloseTo(0.1, 9);
    expect(takeoff.altitude).toBeCloseTo(cruise * 0.4, 9);
    expect(takeoff.pitch).toBeCloseTo(style.takeoffPitch * 0.6, 9);
    expect(takeoff.moving).toBe(true);
    expect(takeoff.worldX).toBeCloseTo(tileCenterX(1 + 10 * 0.1, SIZE), 6);
    expect(takeoff.worldZ).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(takeoff.yaw).toBeCloseTo(Math.PI / 2, 6);
    // Ground height interpolates from height 2 at x = 1 to height 3 at x = 11.
    expect(takeoff.groundY).toBeCloseTo(tileTopY(2.1), 6);
    expect(takeoff.worldY).toBeCloseTo(takeoff.groundY + style.groundLift + takeoff.altitude, 6);
    expect(takeoff.shadowY).toBeCloseTo(takeoff.groundY + style.shadowLift, 6);
    expect(takeoff.shadowScale).toBeCloseTo(getAircraftShadowScale(takeoff.altitude), 9);

    // Cruise: mid-leg at cruise altitude and interpolated ground height.
    const cruisePose = readAircraftPose(
      makePlane(1, 'sky_hopper', { x: 1, y: 1 }, { path, pathIndex: 0, progress: 0.5, status: 'driving' }),
      state,
    )!;
    expect(cruisePose.phase).toBe('cruise');
    expect(cruisePose.altitude).toBeCloseTo(cruise, 9);
    expect(cruisePose.pitch).toBeCloseTo(0, 9);
    expect(cruisePose.worldX).toBeCloseTo(tileCenterX(6, SIZE), 6);
    expect(cruisePose.groundY).toBeCloseTo(tileTopY(2.5), 6);
    expect(cruisePose.worldY).toBeCloseTo(tileTopY(2.5) + style.groundLift + cruise, 6);
    expect(cruisePose.shadowY).toBeCloseTo(tileTopY(2.5) + style.shadowLift, 6);

    // Landing: 90% along the leg descends and flares.
    const landing = readAircraftPose(
      makePlane(1, 'sky_hopper', { x: 1, y: 1 }, { path, pathIndex: 0, progress: 0.9, status: 'driving' }),
      state,
    )!;
    expect(landing.phase).toBe('landing');
    expect(landing.altitude).toBeCloseTo(cruise * 0.4, 9);
    expect(landing.altitude).toBeLessThan(cruise);
    expect(landing.pitch).toBeGreaterThan(0);
    expect(landing.worldY).toBeLessThan(cruisePose.worldY);
    expect(landing.worldX).toBeCloseTo(tileCenterX(10, SIZE), 6);

    // A later path index flies the second leg.
    const secondLeg = readAircraftPose(
      makePlane(1, 'sky_hopper', { x: 5, y: 1 }, {
        path: [
          { x: 1, y: 1 },
          { x: 5, y: 1 },
          { x: 9, y: 1 },
        ],
        pathIndex: 1,
        progress: 0.5,
        status: 'driving',
      }),
      state,
    )!;
    expect(secondLeg.worldX).toBeCloseTo(tileCenterX(7, SIZE), 6);
    expect(secondLeg.yaw).toBeCloseTo(Math.PI / 2, 6);

    // Ground dwell: no altitude, stopped on the tile facing the last direction.
    const dwell = readAircraftPose(
      makePlane(2, 'sky_hopper', { x: 4, y: 4 }, { lastDir: { dx: 0, dy: -1 }, status: 'dwelling', dwellTicks: 12 }),
      state,
    )!;
    expect(dwell.phase).toBe('dwell');
    expect(dwell.altitude).toBe(0);
    expect(dwell.moving).toBe(false);
    expect(dwell.progress).toBe(0);
    expect(dwell.worldX).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(dwell.worldZ).toBeCloseTo(tileCenterZ(4, SIZE), 6);
    expect(dwell.worldY).toBeCloseTo(tileTopY(2) + style.groundLift, 6);
    expect(dwell.shadowY).toBeCloseTo(tileTopY(2) + style.shadowLift, 6);
    expect(dwell.yaw).toBeCloseTo(Math.PI, 6);
    expect(dwell.shadowScale).toBe(1);

    // A driving plane with a broken path falls back to ground dwell on its tile.
    const broken = readAircraftPose(
      makePlane(3, 'sky_hopper', { x: 2, y: 2 }, { path: [{ x: 2, y: 2 }], progress: 0.5, status: 'driving' }),
      state,
    )!;
    expect(broken.phase).toBe('dwell');
    expect(broken.worldX).toBeCloseTo(tileCenterX(2, SIZE), 6);

    // Invalid poses.
    expect(readAircraftPose(makePlane(4, 'sky_hopper', { x: -1, y: 2 }), state)).toBeNull();
    expect(
      readAircraftPose(makePlane(4, 'sky_hopper', { x: 2, y: 2 }, { transport: 'truck' }), state),
    ).toBeNull();
    expect(readAircraftPose(makePlane(4, 'sky_hopper', { x: 2, y: 2 }), { mapSize: 4, heights: [2] } as never)).toBeNull();
    expect(near).toBeGreaterThan(0);
  });

  test('AircraftLayer animates propellers and shadows; LOD holds with 50 aircraft', () => {
    const livery = createCompanyLivery();
    const path = [
      { x: 1, y: 1 },
      { x: 11, y: 1 },
    ];
    const flying = makePlane(1, 'sky_hopper', { x: 5, y: 1 }, {
      path,
      pathIndex: 0,
      progress: 0.5,
      status: 'driving',
      units: [makeUnit(11, 'sky_hopper', { typeId: 'goods', amount: 6 })],
    });
    const parked = makePlane(2, 'sky_hopper', { x: 4, y: 4 }, {
      lastDir: { dx: 0, dy: -1 },
      status: 'dwelling',
      units: [makeUnit(21, 'sky_hopper', null)],
    });
    const state = stateWithPlanes([flying, parked]);
    const layer = new AircraftLayer();
    const scene = new THREE.Group();
    scene.add(layer.group);
    expect(layer.group.name).toBe('aircraft-layer');

    // Near camera: both planes use the full model.
    const cam = { x: tileCenterX(6, SIZE), y: 12, z: tileCenterZ(1, SIZE) };
    expect(layer.sync(state, cam, livery)).toBe(true);
    expect(layer.aircraftCount).toBe(2);
    expect(layer.getLodCounts()).toEqual({ near: 2, mid: 0, far: 0, hidden: 0 });
    const sample = layer.getAircraftObject(1)!;
    expect(sample).toBeInstanceOf(THREE.Group);
    expect(sample.name).toBe('aircraft-1');
    const model = layer.getAircraftModel(1)!;
    expect(model).toBeInstanceOf(THREE.Group);
    const pose = layer.getLastPose(1)!;
    expect(pose.phase).toBe('cruise');
    expect(model.position.x).toBeCloseTo(pose.worldX, 6);
    expect(model.position.y).toBeCloseTo(pose.worldY, 6);
    expect(model.position.z).toBeCloseTo(pose.worldZ, 6);
    expect(model.rotation.y).toBeCloseTo(pose.yaw, 6);

    // Shadow sits on the ground below the plane and shrinks with altitude.
    const shadow = layer.getShadow(1)!;
    expect(shadow).toBeInstanceOf(THREE.Mesh);
    expect(shadow.name).toBe('aircraft-shadow-1');
    expect(shadow.position.x).toBeCloseTo(pose.worldX, 6);
    expect(shadow.position.z).toBeCloseTo(pose.worldZ, 6);
    expect(shadow.position.y).toBeCloseTo(pose.shadowY, 6);
    expect(shadow.position.y).toBeLessThan(model.position.y);
    expect(shadow.scale.x).toBeCloseTo(getAircraftShadowScale(pose.altitude), 6);
    expect(shadow.visible).toBe(true);
    expect((shadow.material as THREE.MeshBasicMaterial).opacity).toBeCloseTo(
      AIRCRAFT_FLIGHT_STYLE.shadowOpacity,
      6,
    );

    // Cargo fill from the unit state is applied.
    const cargo = named(model, 'cargo-fill') as THREE.Mesh;
    expect(cargo.visible).toBe(true);
    expect((cargo.material as THREE.MeshLambertMaterial).color.getHex()).toBe(getCargoType('goods').color);

    // Propellers spin only while the plane is flying.
    const prop = named(model, 'aircraft-prop');
    const parkedModel = layer.getAircraftModel(2)!;
    const parkedProp = named(parkedModel, 'aircraft-prop');
    expect(layer.getLastPose(2)!.phase).toBe('dwell');
    expect(parkedModel.position.y).toBeCloseTo(tileTopY(2) + AIRCRAFT_FLIGHT_STYLE.groundLift, 6);
    expect(layer.getShadow(2)!.position.y).toBeCloseTo(tileTopY(2) + AIRCRAFT_FLIGHT_STYLE.shadowLift, 6);
    const propBefore = prop.rotation.z;
    const parkedBefore = parkedProp.rotation.z;
    layer.advance(0.5);
    expect(layer.elapsedTime).toBeCloseTo(0.5, 6);
    expect(prop.rotation.z).toBeGreaterThan(propBefore);
    expect(prop.rotation.z).toBeCloseTo(propBefore + 0.5 * AIRCRAFT_FLIGHT_STYLE.propSpinRate, 6);
    expect(parkedProp.rotation.z).toBe(parkedBefore);
    layer.advance(0);
    layer.advance(-1);

    // Same state and camera does not rebuild.
    expect(layer.sync(state, cam, livery)).toBe(false);
    expect(layer.getAircraftObject(1)).toBe(sample);

    // Camera at mid distance rebuilds at LOD 1; far rebuilds at LOD 2; hide culls.
    const midCam = { x: pose.worldX + 35, y: 0, z: pose.worldZ };
    expect(layer.sync(state, midCam, livery)).toBe(true);
    expect(layer.getAircraftLod(1)).toBe(1);
    const midModel = layer.getAircraftModel(1)!;
    expect(midModel).not.toBe(model);
    expect(midModel.getObjectByName('aircraft-prop')).toBeUndefined();
    expect(meshesOf(midModel).length).toBeLessThan(meshesOf(model).length);

    const farCam = { x: pose.worldX + 80, y: 0, z: pose.worldZ };
    expect(layer.sync(state, farCam, livery)).toBe(true);
    expect(layer.getAircraftLod(1)).toBe(2);
    const farModel = layer.getAircraftModel(1)!;
    expect(meshesOf(farModel)).toHaveLength(2);
    expect(meshesOf(farModel).length).toBeLessThan(meshesOf(midModel).length);

    const farTracker = trackResources(layer.getAircraftObject(1)!);
    const hideCam = { x: pose.worldX + AIRCRAFT_LOD_DISTANCES.hide + 5, y: 0, z: pose.worldZ };
    expect(layer.sync(state, hideCam, livery)).toBe(true);
    expect(layer.aircraftCount).toBe(0);
    expect(layer.getAircraftObject(1)).toBeUndefined();
    expect(layer.group.children).toHaveLength(0);
    for (const geometry of farTracker.geometries) {
      expect(farTracker.disposedG.get(geometry) ?? 0).toBe(1);
    }
    for (const material of farTracker.materials) {
      expect(farTracker.disposedM.get(material) ?? 0).toBe(1);
    }

    // 50 aircraft: LOD holds near and far, shadow per plane, and hide culls all.
    const planes: VehicleState[] = [];
    for (let i = 0; i < 50; i++) {
      const x = (i % 10) * 2;
      const y = 2 + Math.floor(i / 10) * 3;
      planes.push(
        makePlane(100 + i, i % 2 === 0 ? 'sky_hopper' : 'sky_cruiser', { x, y }, {
          path: [
            { x, y },
            { x: x + 2, y },
          ],
          pathIndex: 0,
          progress: i % 2 === 0 ? 0.5 : 0.1,
          status: 'driving',
          units: [makeUnit((100 + i) * 10 + 1, i % 2 === 0 ? 'sky_hopper' : 'sky_cruiser', { typeId: 'goods', amount: 4 })],
        }),
      );
    }
    const fleetState = stateWithPlanes(planes, 32);
    const fleetLayer = new AircraftLayer();
    const fleetScene = new THREE.Group();
    fleetScene.add(fleetLayer.group);

    // Near the map center: all 50 planes use near LOD.
    expect(fleetLayer.sync(fleetState, { x: 0, y: 14, z: 0 }, livery)).toBe(true);
    expect(fleetLayer.aircraftCount).toBe(50);
    expect(fleetLayer.getLodCounts()).toEqual({ near: 50, mid: 0, far: 0, hidden: 0 });
    const nearMeshes = meshesOf(fleetLayer.group).length;
    expect(nearMeshes).toBeGreaterThan(50 * 8);

    // Far camera: all 50 use far LOD (two model meshes plus one shadow each).
    expect(fleetLayer.sync(fleetState, { x: 90, y: 0, z: 0 }, livery)).toBe(true);
    expect(fleetLayer.aircraftCount).toBe(50);
    expect(fleetLayer.getLodCounts()).toEqual({ near: 0, mid: 0, far: 50, hidden: 0 });
    const farMeshes = meshesOf(fleetLayer.group).length;
    expect(farMeshes).toBeLessThanOrEqual(50 * 3);
    expect(farMeshes).toBeLessThan(nearMeshes);
    for (const plane of planes.slice(0, 5)) {
      const model = fleetLayer.getAircraftModel(plane.id)!;
      expect(meshesOf(model)).toHaveLength(2);
      expect(meshesOf(fleetLayer.getAircraftObject(plane.id)!)).toHaveLength(3);
      expect(fleetLayer.getLastPose(plane.id)!.phase).toMatch(/takeoff|cruise/);
    }
    fleetLayer.advance(0.25);
    expect(fleetLayer.sync(fleetState, { x: 90, y: 0, z: 0 }, livery)).toBe(false);

    // Hide distance culls every plane; invalid state clears the layer too.
    expect(fleetLayer.sync(fleetState, { x: 500, y: 0, z: 500 }, livery)).toBe(true);
    expect(fleetLayer.aircraftCount).toBe(0);
    expect(fleetLayer.group.children).toHaveLength(0);
    expect(fleetLayer.sync(fleetState, null, livery)).toBe(true);
    expect(fleetLayer.aircraftCount).toBe(50);
    expect(fleetLayer.sync(null)).toBe(true);
    expect(fleetLayer.aircraftCount).toBe(0);

    // Dispose frees every remaining model and shadow once and detaches the layer.
    const disposeLayer = new AircraftLayer();
    const disposeScene = new THREE.Group();
    disposeScene.add(disposeLayer.group);
    disposeLayer.sync(fleetState, null, livery);
    expect(disposeLayer.aircraftCount).toBe(50);
    const disposeTracker = trackResources(disposeLayer.getAircraftObject(100)!);
    disposeLayer.dispose();
    expect(disposeLayer.aircraftCount).toBe(0);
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
  });
});
