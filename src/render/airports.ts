import * as THREE from 'three';
import {
  AIRPORT_KIND_DEFS,
  listAirports,
  type AirportKind,
  type AirportRecord,
} from '../sim/air/airports';
import type { GameState } from '../sim/types';
import { TILE_SIZE } from './constants';
import { tileCenterX, tileCenterZ, tileTopY } from './coords';

// VIS-023 low-poly airport and hangar models. Visual-only: reads the RD-020 airport
// records and map heights; never writes simulation state.
//
// Each airport kind has its own footprint-sized layout:
// - airstrip: short runway, small terminal shelter, control mast and one bay marker.
// - regional: longer runway, apron, terminal with roof and windows, control tower and
//   one bay marker per bay.
// - international: long runway with threshold bars, large apron, two-storey terminal,
//   tall control tower, jet bridges and one bay marker per bay.
// - hangar: apron slab, hangar shed with door and a small office.
//
// All layouts use shared tile coordinates: tiles run from the anchor tile over the kind
// footprint, so the model bounds follow the sim record.

export const AIRPORT_MODEL_STYLE = Object.freeze({
  runwayColor: 0x3b4148,
  runwayMarkingColor: 0xf3f4f6,
  apronColor: 0x9aa2aa,
  taxiwayColor: 0x565d66,
  terminalColor: 0xe4e7ea,
  terminalRoofColor: 0x2f6fb0,
  terminalWindowColor: 0x9fd4e8,
  towerColor: 0xd7dbe0,
  towerCabColor: 0x9fd4e8,
  towerRoofColor: 0xb23a2f,
  bayMarkerColor: 0xfacc15,
  jetBridgeColor: 0xc3c9cf,
  hangarBodyColor: 0x8f9aa6,
  hangarRoofColor: 0x4b5563,
  hangarDoorColor: 0x2f3540,
  officeColor: 0xd9d2c4,
  mastColor: 0x4b5563,
  shelterColor: 0xd9d2c4,
});

interface ModelMaterials {
  readonly runway: THREE.MeshLambertMaterial;
  readonly marking: THREE.MeshLambertMaterial;
  readonly apron: THREE.MeshLambertMaterial;
  readonly taxiway: THREE.MeshLambertMaterial;
  readonly terminal: THREE.MeshLambertMaterial;
  readonly roof: THREE.MeshLambertMaterial;
  readonly glass: THREE.MeshLambertMaterial;
  readonly tower: THREE.MeshLambertMaterial;
  readonly bay: THREE.MeshLambertMaterial;
  readonly dark: THREE.MeshLambertMaterial;
  readonly hangar: THREE.MeshLambertMaterial;
  readonly office: THREE.MeshLambertMaterial;
}

function createMaterials(): ModelMaterials {
  const style = AIRPORT_MODEL_STYLE;
  return {
    runway: new THREE.MeshLambertMaterial({ color: style.runwayColor }),
    marking: new THREE.MeshLambertMaterial({ color: style.runwayMarkingColor }),
    apron: new THREE.MeshLambertMaterial({ color: style.apronColor }),
    taxiway: new THREE.MeshLambertMaterial({ color: style.taxiwayColor }),
    terminal: new THREE.MeshLambertMaterial({ color: style.terminalColor }),
    roof: new THREE.MeshLambertMaterial({ color: style.terminalRoofColor }),
    glass: new THREE.MeshLambertMaterial({ color: style.terminalWindowColor }),
    tower: new THREE.MeshLambertMaterial({ color: style.towerColor }),
    bay: new THREE.MeshLambertMaterial({ color: style.bayMarkerColor }),
    dark: new THREE.MeshLambertMaterial({ color: style.hangarDoorColor }),
    hangar: new THREE.MeshLambertMaterial({ color: style.hangarBodyColor }),
    office: new THREE.MeshLambertMaterial({ color: style.officeColor }),
  };
}

function addBox(
  parent: THREE.Object3D,
  name: string,
  size: readonly [number, number, number],
  position: readonly [number, number, number],
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  mesh.name = name;
  mesh.position.set(position[0], position[1], position[2]);
  parent.add(mesh);
  return mesh;
}

interface FootprintBounds {
  readonly centerX: number;
  readonly centerZ: number;
  readonly width: number;
  readonly depth: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly groundY: number;
  readonly tiles: number;
}

function readBounds(record: AirportRecord, state: Pick<GameState, 'mapSize' | 'heights'>): FootprintBounds | null {
  if (!record || !Array.isArray(record.tiles) || record.tiles.length === 0) return null;
  if (!Number.isInteger(state.mapSize) || state.mapSize < 1) return null;
  const heights = state.heights;
  if (!heights || heights.length !== state.mapSize * state.mapSize) return null;
  const size = state.mapSize;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxHeight = 0;
  for (const tile of record.tiles) {
    if (!tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return null;
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return null;
    const cx = tileCenterX(tile.x, size);
    const cz = tileCenterZ(tile.y, size);
    minX = Math.min(minX, cx);
    maxX = Math.max(maxX, cx);
    minZ = Math.min(minZ, cz);
    maxZ = Math.max(maxZ, cz);
    const h = heights[tile.y * size + tile.x];
    if (typeof h === 'number' && Number.isFinite(h)) maxHeight = Math.max(maxHeight, h);
  }
  return {
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
    width: maxX - minX + TILE_SIZE,
    depth: maxZ - minZ + TILE_SIZE,
    minX: minX - TILE_SIZE / 2,
    maxX: maxX + TILE_SIZE / 2,
    minZ: minZ - TILE_SIZE / 2,
    maxZ: maxZ + TILE_SIZE / 2,
    groundY: tileTopY(Math.max(0, maxHeight)),
    tiles: record.tiles.length,
  };
}

// Runway along the X axis with a dashed centerline and threshold bars at both ends.
function buildRunway(
  group: THREE.Group,
  bounds: FootprintBounds,
  materials: ModelMaterials,
  runwayLength: number,
  runwayWidth: number,
  offsetZ: number,
  dashes: number,
): void {
  const y = bounds.groundY;
  const z = bounds.centerZ + offsetZ;
  addBox(group, 'airport-runway', [runwayLength, 0.06, runwayWidth], [bounds.centerX, y + 0.03, z], materials.runway);
  const dashLength = Math.min(0.22, runwayLength / (dashes * 2.4));
  for (let i = 0; i < dashes; i++) {
    const t = (i + 0.5) / dashes;
    const x = bounds.centerX - runwayLength / 2 + t * runwayLength;
    addBox(group, 'airport-runway-marking', [dashLength, 0.012, 0.055], [x, y + 0.066, z], materials.marking);
  }
  const barLength = 0.12;
  for (const side of [-1, 1]) {
    const x = bounds.centerX + side * (runwayLength / 2 - barLength * 0.7);
    addBox(
      group,
      'airport-runway-marking',
      [barLength, 0.012, runwayWidth * 0.78],
      [x, y + 0.066, z],
      materials.marking,
    );
  }
}

// Control tower: shaft, glass cab and roof cap.
function buildTower(
  group: THREE.Group,
  x: number,
  z: number,
  y: number,
  shaftWidth: number,
  shaftHeight: number,
  materials: ModelMaterials,
): THREE.Group {
  const tower = new THREE.Group();
  tower.name = 'airport-tower';
  tower.position.set(x, y, z);
  addBox(tower, 'airport-tower-shaft', [shaftWidth, shaftHeight, shaftWidth], [0, shaftHeight / 2, 0], materials.tower);
  addBox(
    tower,
    'airport-tower-cab',
    [shaftWidth * 1.6, shaftWidth * 0.9, shaftWidth * 1.6],
    [0, shaftHeight + shaftWidth * 0.45, 0],
    materials.glass,
  );
  addBox(
    tower,
    'airport-tower-roof',
    [shaftWidth * 1.8, shaftWidth * 0.28, shaftWidth * 1.8],
    [0, shaftHeight + shaftWidth * 1.05, 0],
    materials.roof,
  );
  group.add(tower);
  return tower;
}

// One bay marker lamp per bay, lined up along the apron edge.
function buildBayMarkers(
  group: THREE.Group,
  bays: number,
  x: number,
  z: number,
  y: number,
  spacing: number,
  materials: ModelMaterials,
): void {
  const count = Math.max(0, Math.min(4, Math.floor(bays)));
  for (let i = 0; i < count; i++) {
    const offset = (i - (count - 1) / 2) * spacing;
    addBox(group, 'airport-bay-marker', [0.16, 0.08, 0.16], [x + offset, y + 0.14, z], materials.bay);
  }
}

function buildAirstrip(
  group: THREE.Group,
  bounds: FootprintBounds,
  record: AirportRecord,
  materials: ModelMaterials,
): void {
  const y = bounds.groundY;
  buildRunway(group, bounds, materials, bounds.width * 0.9, 0.86, 0, 4);
  // Small terminal shelter at the north-west corner.
  const shelterX = bounds.minX + 0.55;
  const shelterZ = bounds.minZ + 0.5;
  addBox(group, 'airport-terminal', [0.7, 0.42, 0.52], [shelterX, y + 0.25, shelterZ], materials.terminal);
  addBox(group, 'airport-terminal-roof', [0.8, 0.07, 0.62], [shelterX, y + 0.49, shelterZ], materials.roof);
  addBox(group, 'airport-terminal-window', [0.42, 0.12, 0.03], [shelterX, y + 0.3, shelterZ + 0.27], materials.glass);
  buildBayMarkers(group, Math.max(1, record.bays), bounds.maxX - 0.55, bounds.maxZ - 0.5, y, 0.3, materials);
  // Windsock mast at the south-east corner.
  addBox(group, 'airport-mast', [0.06, 0.6, 0.06], [bounds.maxX - 0.5, y + 0.3, bounds.minZ + 0.45], materials.dark);
  addBox(group, 'airport-mast-flag', [0.2, 0.08, 0.02], [bounds.maxX - 0.4, y + 0.54, bounds.minZ + 0.45], materials.bay);
}

function buildRegional(
  group: THREE.Group,
  bounds: FootprintBounds,
  record: AirportRecord,
  materials: ModelMaterials,
): void {
  const y = bounds.groundY;
  buildRunway(group, bounds, materials, bounds.width * 0.9, 1.1, -bounds.depth * 0.16, 6);
  // Apron south of the runway.
  addBox(
    group,
    'airport-apron',
    [bounds.width * 0.86, 0.05, bounds.depth * 0.34],
    [bounds.centerX, y + 0.025, bounds.centerZ + bounds.depth * 0.22],
    materials.apron,
  );
  addBox(
    group,
    'airport-taxiway',
    [0.34, 0.04, bounds.depth * 0.34],
    [bounds.centerX - bounds.width * 0.28, y + 0.03, bounds.centerZ + bounds.depth * 0.05],
    materials.taxiway,
  );
  // Terminal with roof and window band.
  const terminalX = bounds.centerX - bounds.width * 0.06;
  const terminalZ = bounds.maxZ - 0.85;
  addBox(group, 'airport-terminal', [bounds.width * 0.5, 0.62, 0.8], [terminalX, y + 0.36, terminalZ], materials.terminal);
  addBox(group, 'airport-terminal-roof', [bounds.width * 0.56, 0.08, 0.95], [terminalX, y + 0.71, terminalZ], materials.roof);
  addBox(
    group,
    'airport-terminal-window',
    [bounds.width * 0.42, 0.2, 0.03],
    [terminalX, y + 0.42, terminalZ - 0.41],
    materials.glass,
  );
  buildTower(group, bounds.maxX - 0.7, bounds.maxZ - 1.1, y, 0.22, 1.0, materials);
  buildBayMarkers(group, record.bays, bounds.centerX, terminalZ - 0.7, y, 0.44, materials);
}

function buildInternational(
  group: THREE.Group,
  bounds: FootprintBounds,
  record: AirportRecord,
  materials: ModelMaterials,
): void {
  const y = bounds.groundY;
  buildRunway(group, bounds, materials, bounds.width * 0.92, 1.45, -bounds.depth * 0.22, 9);
  // Parallel taxiway and big apron in front of the terminal.
  addBox(
    group,
    'airport-taxiway',
    [bounds.width * 0.9, 0.04, 0.42],
    [bounds.centerX, y + 0.03, bounds.centerZ - bounds.depth * 0.05],
    materials.taxiway,
  );
  addBox(
    group,
    'airport-apron',
    [bounds.width * 0.88, 0.05, bounds.depth * 0.36],
    [bounds.centerX, y + 0.025, bounds.centerZ + bounds.depth * 0.15],
    materials.apron,
  );
  // Two-storey terminal with roof and window band.
  const terminalZ = bounds.maxZ - 1.25;
  const terminalWidth = bounds.width * 0.58;
  addBox(group, 'airport-terminal', [terminalWidth, 0.95, 1.3], [bounds.centerX, y + 0.52, terminalZ], materials.terminal);
  addBox(group, 'airport-terminal-roof', [terminalWidth * 1.08, 0.1, 1.5], [bounds.centerX, y + 1.05, terminalZ], materials.roof);
  addBox(
    group,
    'airport-terminal-window',
    [terminalWidth * 0.9, 0.28, 0.04],
    [bounds.centerX, y + 0.62, terminalZ - 0.66],
    materials.glass,
  );
  addBox(
    group,
    'airport-terminal-window',
    [terminalWidth * 0.7, 0.16, 0.04],
    [bounds.centerX, y + 0.3, terminalZ - 0.66],
    materials.glass,
  );
  // Tall control tower beside the terminal.
  buildTower(group, bounds.maxX - 0.9, bounds.maxZ - 1.4, y, 0.3, 1.5, materials);
  // Jet bridges reach from the terminal to the apron.
  for (const side of [-1, 1]) {
    addBox(
      group,
      'airport-jet-bridge',
      [0.22, 0.16, 0.7],
      [bounds.centerX + side * terminalWidth * 0.3, y + 0.2, terminalZ - 0.9],
      materials.tower,
    );
  }
  buildBayMarkers(group, record.bays, bounds.centerX, terminalZ - 1.6, y, 0.6, materials);
}

function buildHangar(
  group: THREE.Group,
  bounds: FootprintBounds,
  materials: ModelMaterials,
): void {
  const y = bounds.groundY;
  addBox(
    group,
    'airport-apron',
    [bounds.width * 0.9, 0.05, bounds.depth * 0.9],
    [bounds.centerX, y + 0.025, bounds.centerZ],
    materials.apron,
  );
  const bodyX = bounds.centerX - 0.15;
  addBox(group, 'airport-hangar-body', [1.3, 0.82, 1.26], [bodyX, y + 0.46, bounds.centerZ], materials.hangar);
  addBox(group, 'airport-hangar-roof', [1.42, 0.14, 1.4], [bodyX, y + 0.93, bounds.centerZ], materials.dark);
  addBox(group, 'airport-hangar-ridge', [1.0, 0.1, 1.42], [bodyX, y + 1.04, bounds.centerZ], materials.hangar);
  addBox(
    group,
    'airport-hangar-door',
    [0.86, 0.56, 0.04],
    [bodyX, y + 0.36, bounds.centerZ + 0.64],
    materials.dark,
  );
  // Small office block beside the hangar door.
  addBox(group, 'airport-terminal', [0.42, 0.5, 0.52], [bounds.maxX - 0.34, y + 0.3, bounds.minZ + 0.36], materials.office);
  addBox(group, 'airport-terminal-window', [0.24, 0.14, 0.03], [bounds.maxX - 0.34, y + 0.36, bounds.minZ + 0.63], materials.glass);
}

export interface AirportModelCounts {
  readonly airports: number;
  readonly hangars: number;
}

// Build one airport or hangar model from a sim airport record. Returns null for an
// unknown kind or invalid footprint.
export function createAirportModel(
  record: AirportRecord,
  state: Pick<GameState, 'mapSize' | 'heights'>,
): THREE.Group | null {
  if (!record || typeof record.id !== 'number') return null;
  const def = AIRPORT_KIND_DEFS[record.kind as AirportKind];
  if (!def) return null;
  const bounds = readBounds(record, state);
  if (!bounds) return null;
  const materials = createMaterials();
  const group = new THREE.Group();
  group.name = `airport-${record.id}`;
  group.userData = {
    airportId: record.id,
    kind: record.kind,
    role: def.role,
    bays: record.bays,
    footprintTiles: bounds.tiles,
    centerX: bounds.centerX,
    centerZ: bounds.centerZ,
    groundY: bounds.groundY,
  };
  switch (record.kind) {
    case 'airstrip':
      buildAirstrip(group, bounds, record, materials);
      break;
    case 'regional':
      buildRegional(group, bounds, record, materials);
      break;
    case 'international':
      buildInternational(group, bounds, record, materials);
      break;
    case 'hangar':
      buildHangar(group, bounds, materials);
      break;
  }
  return group;
}

// Build meshes for every airport and hangar in the state. Returns null when there are none.
export function createAirportModels(state: GameState | null | undefined): THREE.Group | null {
  if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) return null;
  if (!state.heights || state.heights.length !== state.mapSize * state.mapSize) return null;
  const airports = listAirports(state);
  if (airports.length === 0) return null;
  const root = new THREE.Group();
  root.name = 'airport-models';
  let built = 0;
  let hangars = 0;
  for (const record of airports) {
    const model = createAirportModel(record, state);
    if (!model) continue;
    root.add(model);
    built += 1;
    if (record.kind === 'hangar') hangars += 1;
  }
  if (built === 0) return null;
  const counts: AirportModelCounts = Object.freeze({ airports: built, hangars });
  root.userData = Object.freeze({ ...counts });
  return root;
}

// Stable signature of the airport layout. Changes when an airport or hangar is built or
// removed or its record changes.
export function getAirportModelSignature(state: GameState | null | undefined): string {
  if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) return 'invalid';
  const airports = listAirports(state);
  const keys = airports.map((record) =>
    [
      record.id,
      record.kind,
      record.bays,
      record.tiles.map((tile) => `${tile.x}:${tile.y}`).join(','),
    ].join(':'),
  );
  return JSON.stringify({ size: state.mapSize, airports: keys });
}

function disposeObjectTree(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    geometries.add(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  group.clear();
  group.removeFromParent();
}

// Free every geometry and material under an airport model root (each resource once).
export function disposeAirportModels(group: THREE.Group | null | undefined): void {
  if (!group) return;
  disposeObjectTree(group);
}

// Keeps airport and hangar models in step with the sim state. Rebuilds only when the
// airport layout signature changes.
export class AirportModelLayer {
  readonly group = new THREE.Group();
  private content: THREE.Group | null = null;
  private signature: string | null = null;

  constructor() {
    this.group.name = 'airport-model-layer';
  }

  // Sync with the state. Returns true when the models were rebuilt or removed.
  sync(state: GameState | null | undefined): boolean {
    const nextSignature = getAirportModelSignature(state);
    if (nextSignature === this.signature) return false;
    this.signature = nextSignature;
    if (this.content) {
      this.group.remove(this.content);
      disposeAirportModels(this.content);
      this.content = null;
    }
    const built = createAirportModels(state);
    if (built) {
      this.content = built;
      this.group.add(built);
    }
    return true;
  }

  getContent(): THREE.Group | null {
    return this.content;
  }

  getSignature(): string | null {
    return this.signature;
  }

  getAirportObject(airportId: number): THREE.Group | undefined {
    const found = this.content?.getObjectByName(`airport-${airportId}`);
    return found instanceof THREE.Group ? found : undefined;
  }

  getCounts(): AirportModelCounts | null {
    if (!this.content) return null;
    return {
      airports: this.content.userData.airports ?? 0,
      hangars: this.content.userData.hangars ?? 0,
    };
  }

  dispose(): void {
    if (this.content) {
      this.group.remove(this.content);
      disposeAirportModels(this.content);
      this.content = null;
    }
    this.signature = null;
    this.group.clear();
    this.group.removeFromParent();
  }
}
