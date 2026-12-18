import * as THREE from 'three';
import { listRailTiles, type ReadonlyRailTile } from '../sim/rail/graph';
import { listRailBridges, listRailTunnels, type RailBridgeSpan, type RailTunnelSpan } from '../sim/rail/bridges';
import { listRailCrossings, type RailCrossing } from '../sim/rail/crossings';
import { listRailStations, type RailStationRecord } from '../sim/rail/stations';
import { listRailDepots, type RailDepotRecord } from '../sim/rail/depots';
import type { GameState } from '../sim/types';
import { TILE_SIZE } from './constants';
import { tileCenterX, tileCenterZ, tileTopY } from './coords';

// VIS-021 instanced low-poly rail infrastructure. Visual-only: reads the RD-016 rail
// tiles plus the RD-018 station/depot, RD-017 bridge/tunnel and crossing state; it never
// writes simulation state.
//
// Every structure family is drawn with InstancedMesh so a large network stays cheap:
// - Track: one ballast pad and sleepers per rail tile plus one double rail segment per
//   connected neighbour (an isolated tile gets a default east-west segment).
// - Bridges: deck, side beams, rail beams, one pier per gap tile and gateway posts/caps.
// - Tunnels: two portal arches (posts, lintel, keystone cap) and a dark tube between them.
// - Crossings: timber plank, two signal posts and two red lamps on the rail/road tile.
// - Stations: platform slabs on the footprint tiles, canopy, posts and one lamp per bay.
// - Depots: shed body, roof and two doors.
//
// RailInfrastructureLayer rebuilds only when the layout signature changes.

export const RAIL_INFRA_STYLE = Object.freeze({
  ballastColor: 0x6b6259,
  sleeperColor: 0x4a3728,
  railColor: 0xb9c2cc,
  bridgeDeckColor: 0x6c727a,
  bridgeSideColor: 0x3f454d,
  bridgeRailColor: 0xd7dde3,
  bridgePierColor: 0x8a8f96,
  portalPostColor: 0x57534e,
  portalCapColor: 0xf3f4f6,
  tunnelTubeColor: 0x1f2937,
  crossingPlankColor: 0x8a6a45,
  crossingPostColor: 0x2f3540,
  crossingLampColor: 0xd93a2b,
  stationPlatformColor: 0xd9c9a3,
  stationCanopyColor: 0xb23a2f,
  stationPostColor: 0x4b5563,
  stationBayLampColor: 0x38bdf8,
  depotBodyColor: 0x9a4b3a,
  depotRoofColor: 0x3f4652,
  depotDoorColor: 0x1f2937,
});

interface InstanceSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly yaw: number;
  readonly roll?: number;
}

interface Batch {
  readonly color: number;
  readonly colored: boolean;
  readonly instances: InstanceSpec[];
}

// Collects unit-box instances per named part and builds one InstancedMesh per part.
class RailMeshBuilder {
  private readonly batches = new Map<string, Batch>();

  constructor(private readonly geometry: THREE.BoxGeometry) {}

  add(name: string, color: number, spec: Omit<InstanceSpec, 'roll'> & { roll?: number }): void {
    let batch = this.batches.get(name);
    if (!batch) {
      batch = { color, colored: false, instances: [] };
      this.batches.set(name, batch);
    }
    batch.instances.push(spec);
  }

  addColored(name: string, spec: InstanceSpec & { readonly color: number }): void {
    let batch = this.batches.get(name);
    if (!batch) {
      batch = { color: 0xffffff, colored: true, instances: [] };
      this.batches.set(name, batch);
    }
    batch.instances.push(spec);
  }

  build(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'rail-instances';
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const scale = new THREE.Vector3();
    const color = new THREE.Color();
    for (const [name, batch] of this.batches) {
      if (batch.instances.length === 0) continue;
      const material = new THREE.MeshLambertMaterial({ color: batch.color });
      const mesh = new THREE.InstancedMesh(this.geometry, material, batch.instances.length);
      mesh.name = name;
      for (let i = 0; i < batch.instances.length; i++) {
        const spec = batch.instances[i]!;
        position.set(spec.x, spec.y, spec.z);
        euler.set(0, spec.yaw, spec.roll ?? 0);
        quaternion.setFromEuler(euler);
        scale.set(spec.sx, spec.sy, spec.sz);
        matrix.compose(position, quaternion, scale);
        mesh.setMatrixAt(i, matrix);
        if (batch.colored) {
          color.setHex((spec as InstanceSpec & { color: number }).color);
          mesh.setColorAt(i, color);
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
    return group;
  }
}

function tileGroundY(state: GameState, heights: readonly number[] | ArrayLike<number>, x: number, y: number): number {
  const h = heights[y * state.mapSize + x];
  return tileTopY(typeof h === 'number' && Number.isFinite(h) ? Math.max(0, h) : 0);
}

function railTileSet(tiles: readonly ReadonlyRailTile[]): Set<string> {
  const set = new Set<string>();
  for (const tile of tiles) set.add(`${tile.x},${tile.y}`);
  return set;
}

// Yaw around world Y so local +X points along the tile step (dx, dz).
function axisYaw(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}

// Yaw around world Y so local +Z points along the tile step (dx, dz).
function facingYaw(dx: number, dz: number): number {
  return Math.atan2(dx, dz);
}

// Rotate a local XZ offset around world Y by yaw (same convention as THREE.Object3D.rotation.y).
function rotateXZ(x: number, z: number, yaw: number): readonly [number, number] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [x * c + z * s, -x * s + z * c];
}

function buildTrack(
  state: GameState,
  tiles: readonly ReadonlyRailTile[],
  set: Set<string>,
  builder: RailMeshBuilder,
): void {
  const size = state.mapSize;
  const style = RAIL_INFRA_STYLE;
  const has = (x: number, y: number): boolean => set.has(`${x},${y}`);
  const railSpec = (tile: ReadonlyRailTile, alongX: boolean, dirSign: number): void => {
    const yBase = tileTopY(Math.max(0, tile.height));
    const cx = tileCenterX(tile.x, size);
    const cz = tileCenterZ(tile.y, size);
    for (const lateral of [-0.2, 0.2]) {
      if (alongX) {
        builder.add('rail-track-rail', style.railColor, {
          x: cx + dirSign * 0.25,
          y: yBase + 0.075,
          z: cz + lateral,
          sx: 0.5,
          sy: 0.04,
          sz: 0.05,
          yaw: 0,
        });
      } else {
        builder.add('rail-track-rail', style.railColor, {
          x: cx + lateral,
          y: yBase + 0.075,
          z: cz + dirSign * 0.25,
          sx: 0.05,
          sy: 0.04,
          sz: 0.5,
          yaw: 0,
        });
      }
    }
  };

  for (const tile of tiles) {
    const cx = tileCenterX(tile.x, size);
    const cz = tileCenterZ(tile.y, size);
    const y = tileTopY(Math.max(0, tile.height));
    const east = has(tile.x + 1, tile.y);
    const west = has(tile.x - 1, tile.y);
    const north = has(tile.x, tile.y - 1);
    const south = has(tile.x, tile.y + 1);
    const alongX = east || west || !(north || south);
    const alongZ = north || south || !(east || west);
    const both = alongX && alongZ;

    // Ballast pad. Junctions use a square pad, plain tile runs use an elongated one.
    builder.add('rail-track-ballast', style.ballastColor, {
      x: cx,
      y: y + 0.02,
      z: cz,
      sx: both ? 0.94 : alongX ? 0.98 : 0.62,
      sy: 0.04,
      sz: both ? 0.94 : alongX ? 0.62 : 0.98,
      yaw: 0,
    });

    // Sleepers. One along X for an east-west run, one along Z for a north-south run.
    if (alongX) {
      builder.add('rail-track-sleeper', style.sleeperColor, {
        x: cx,
        y: y + 0.05,
        z: cz,
        sx: 0.12,
        sy: 0.035,
        sz: 0.56,
        yaw: 0,
      });
    }
    if (alongZ) {
      builder.add('rail-track-sleeper', style.sleeperColor, {
        x: cx,
        y: y + 0.055,
        z: cz,
        sx: 0.12,
        sy: 0.035,
        sz: 0.56,
        yaw: Math.PI / 2,
      });
    }

    // Double rail segments toward every connected neighbour; isolated tiles get both sides.
    const isolated = !east && !west && !north && !south;
    if (east || isolated) railSpec(tile, true, 1);
    if (west || isolated) railSpec(tile, true, -1);
    if (south || isolated) railSpec(tile, false, 1);
    if (north || isolated) railSpec(tile, false, -1);
  }
  void facingYaw;
}

function buildBridges(
  state: GameState,
  spans: readonly Readonly<RailBridgeSpan>[],
  builder: RailMeshBuilder,
): void {
  const size = state.mapSize;
  const style = RAIL_INFRA_STYLE;
  for (const span of spans) {
    const fx = tileCenterX(span.from.x, size);
    const fz = tileCenterZ(span.from.y, size);
    const tx = tileCenterX(span.to.x, size);
    const tz = tileCenterZ(span.to.y, size);
    const dx = Math.sign(span.to.x - span.from.x);
    const dz = Math.sign(span.to.y - span.from.y);
    const yaw = axisYaw(dx, dz);
    const midX = (fx + tx) / 2;
    const midZ = (fz + tz) / 2;
    const deckLength = Math.max(TILE_SIZE, span.length * TILE_SIZE);
    const deckY = tileTopY(Math.max(0, span.deckHeight)) + 0.06;

    // Deck, two side beams and two rail beams along the gap.
    builder.add('rail-bridge-deck', style.bridgeDeckColor, {
      x: midX,
      y: deckY,
      z: midZ,
      sx: deckLength,
      sy: 0.1,
      sz: 0.68,
      yaw,
    });
    for (const side of [-1, 1]) {
      const [ox, oz] = rotateXZ(0, side * 0.34, yaw);
      builder.add('rail-bridge-side', style.bridgeSideColor, {
        x: midX + ox,
        y: deckY - 0.07,
        z: midZ + oz,
        sx: deckLength,
        sy: 0.12,
        sz: 0.08,
        yaw,
      });
      const [rx, rz] = rotateXZ(0, side * 0.2, yaw);
      builder.add('rail-bridge-rail', style.bridgeRailColor, {
        x: midX + rx,
        y: deckY + 0.09,
        z: midZ + rz,
        sx: deckLength,
        sy: 0.05,
        sz: 0.055,
        yaw,
      });
    }

    // One pier per gap tile from the ground up to the deck underside.
    for (let i = 1; i <= span.length; i++) {
      const gx = span.from.x + dx * i;
      const gy = span.from.y + dz * i;
      const groundY = tileGroundY(state, state.heights, gx, gy);
      const top = deckY - 0.05;
      const height = Math.max(0.08, top - groundY);
      builder.add('rail-bridge-pier', style.bridgePierColor, {
        x: tileCenterX(gx, size),
        y: groundY + height / 2,
        z: tileCenterZ(gy, size),
        sx: 0.18,
        sy: height,
        sz: 0.42,
        yaw: 0,
      });
    }

    // Gateway posts and caps at both ends of the gap.
    const startX = fx + dx * (TILE_SIZE / 2);
    const startZ = fz + dz * (TILE_SIZE / 2);
    const endX = tx - dx * (TILE_SIZE / 2);
    const endZ = tz - dz * (TILE_SIZE / 2);
    for (const [ex, ez] of [
      [startX, startZ],
      [endX, endZ],
    ] as const) {
      for (const side of [-1, 1]) {
        const [ox, oz] = rotateXZ(0, side * 0.42, yaw);
        builder.add('rail-bridge-portal', style.portalPostColor, {
          x: ex + ox,
          y: deckY + 0.3,
          z: ez + oz,
          sx: 0.12,
          sy: 0.52,
          sz: 0.12,
          yaw,
        });
      }
      builder.add('rail-bridge-cap', style.portalCapColor, {
        x: ex,
        y: deckY + 0.62,
        z: ez,
        sx: 0.14,
        sy: 0.09,
        sz: 1.06,
        yaw,
      });
    }
  }
}

function buildTunnels(
  spans: readonly Readonly<RailTunnelSpan>[],
  state: GameState,
  builder: RailMeshBuilder,
): void {
  const size = state.mapSize;
  const style = RAIL_INFRA_STYLE;
  for (const span of spans) {
    const fx = tileCenterX(span.from.x, size);
    const fz = tileCenterZ(span.from.y, size);
    const tx = tileCenterX(span.to.x, size);
    const tz = tileCenterZ(span.to.y, size);
    const dx = Math.sign(span.to.x - span.from.x);
    const dz = Math.sign(span.to.y - span.from.y);
    const yaw = axisYaw(dx, dz);
    const startX = fx + dx * (TILE_SIZE / 2);
    const startZ = fz + dz * (TILE_SIZE / 2);
    const endX = tx - dx * (TILE_SIZE / 2);
    const endZ = tz - dz * (TILE_SIZE / 2);
    const midX = (startX + endX) / 2;
    const midZ = (startZ + endZ) / 2;
    const length = Math.max(TILE_SIZE, span.length * TILE_SIZE);
    const portalY = tileTopY(Math.max(0, span.portalHeight)) + 0.03;

    // Dark tube between the two portals.
    builder.add('rail-tunnel-tube', style.tunnelTubeColor, {
      x: midX,
      y: portalY + 0.27,
      z: midZ,
      sx: length,
      sy: 0.42,
      sz: 0.56,
      yaw,
    });

    // Portal arches at both tunnel mouths.
    for (const [endXPos, endZPos] of [
      [startX, startZ],
      [endX, endZ],
    ] as const) {
      for (const side of [-1, 1]) {
        const [ox, oz] = rotateXZ(0, side * 0.34, yaw);
        builder.add('rail-tunnel-portal', style.portalPostColor, {
          x: endXPos + ox,
          y: portalY + 0.3,
          z: endZPos + oz,
          sx: 0.14,
          sy: 0.6,
          sz: 0.14,
          yaw,
        });
      }
      builder.add('rail-tunnel-lintel', style.portalPostColor, {
        x: endXPos,
        y: portalY + 0.64,
        z: endZPos,
        sx: 0.16,
        sy: 0.14,
        sz: 0.86,
        yaw,
      });
      builder.add('rail-tunnel-cap', style.portalCapColor, {
        x: endXPos,
        y: portalY + 0.76,
        z: endZPos,
        sx: 0.2,
        sy: 0.09,
        sz: 0.34,
        yaw,
      });
    }
  }
}

function buildCrossings(
  state: GameState,
  crossings: readonly RailCrossing[],
  builder: RailMeshBuilder,
): void {
  const size = state.mapSize;
  const style = RAIL_INFRA_STYLE;
  for (const crossing of crossings) {
    const cx = tileCenterX(crossing.x, size);
    const cz = tileCenterZ(crossing.y, size);
    const groundY = tileGroundY(state, state.heights, crossing.x, crossing.y);
    builder.add('rail-crossing-plank', style.crossingPlankColor, {
      x: cx,
      y: groundY + 0.095,
      z: cz,
      sx: 0.98,
      sy: 0.035,
      sz: 0.5,
      yaw: 0,
    });
    for (const side of [-1, 1]) {
      builder.add('rail-crossing-post', style.crossingPostColor, {
        x: cx + side * 0.42,
        y: groundY + 0.3,
        z: cz - 0.42,
        sx: 0.07,
        sy: 0.55,
        sz: 0.07,
        yaw: 0,
      });
      builder.add('rail-crossing-lamp', style.crossingLampColor, {
        x: cx + side * 0.42,
        y: groundY + 0.54,
        z: cz - 0.42,
        sx: 0.12,
        sy: 0.12,
        sz: 0.1,
        yaw: 0,
      });
    }
  }
}

function buildStations(
  state: GameState,
  stations: readonly Readonly<RailStationRecord>[],
  builder: RailMeshBuilder,
): void {
  const size = state.mapSize;
  const style = RAIL_INFRA_STYLE;
  for (const station of stations) {
    if (station.tiles.length === 0) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxGround = 0;
    let sumX = 0;
    let sumZ = 0;
    for (const tile of station.tiles) {
      const cx = tileCenterX(tile.x, size);
      const cz = tileCenterZ(tile.y, size);
      const groundY = tileGroundY(state, state.heights, tile.x, tile.y);
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minZ = Math.min(minZ, cz);
      maxZ = Math.max(maxZ, cz);
      maxGround = Math.max(maxGround, groundY);
      sumX += cx;
      sumZ += cz;
      builder.add('rail-station-platform', style.stationPlatformColor, {
        x: cx,
        y: groundY + 0.09,
        z: cz,
        sx: 0.9,
        sy: 0.16,
        sz: 0.9,
        yaw: 0,
      });
    }
    const centerX = sumX / station.tiles.length;
    const centerZ = sumZ / station.tiles.length;
    const width = maxX - minX + 0.94;
    const depth = maxZ - minZ + 0.94;
    const roofY = maxGround + 1.02;

    builder.add('rail-station-canopy', style.stationCanopyColor, {
      x: centerX,
      y: roofY,
      z: centerZ,
      sx: width,
      sy: 0.09,
      sz: depth,
      yaw: 0,
    });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        builder.add('rail-station-post', style.stationPostColor, {
          x: centerX + sx * (width / 2 - 0.18),
          y: maxGround + 0.6,
          z: centerZ + sz * (depth / 2 - 0.18),
          sx: 0.08,
          sy: 0.84,
          sz: 0.08,
          yaw: 0,
        });
      }
    }

    // One lamp per bay along the track-facing edge of the platform.
    const yaw = ((station.orientation % 4) * Math.PI) / 2;
    const bays = Math.max(1, station.bays);
    for (let i = 0; i < bays; i++) {
      const along = (i - (bays - 1) / 2) * 0.24;
      const [ox, oz] = rotateXZ(along, depth / 2 - 0.1, yaw);
      builder.add('rail-station-bay-lamp', style.stationBayLampColor, {
        x: centerX + ox,
        y: maxGround + 0.36,
        z: centerZ + oz,
        sx: 0.09,
        sy: 0.16,
        sz: 0.09,
        yaw,
      });
    }
  }
}

function buildDepots(
  state: GameState,
  depots: readonly Readonly<RailDepotRecord>[],
  builder: RailMeshBuilder,
): void {
  const size = state.mapSize;
  const style = RAIL_INFRA_STYLE;
  for (const depot of depots) {
    if (depot.tiles.length === 0) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxGround = 0;
    for (const tile of depot.tiles) {
      const cx = tileCenterX(tile.x, size);
      const cz = tileCenterZ(tile.y, size);
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minZ = Math.min(minZ, cz);
      maxZ = Math.max(maxZ, cz);
      maxGround = Math.max(maxGround, tileGroundY(state, state.heights, tile.x, tile.y));
    }
    const centerX = (minX + maxX) / 2;
    const centerZ = (minZ + maxZ) / 2;
    const width = maxX - minX + 0.94;
    const depth = maxZ - minZ + 0.94;

    builder.add('rail-depot-body', style.depotBodyColor, {
      x: centerX,
      y: maxGround + 0.39,
      z: centerZ,
      sx: width * 0.86,
      sy: 0.72,
      sz: depth * 0.86,
      yaw: 0,
    });
    builder.add('rail-depot-roof', style.depotRoofColor, {
      x: centerX,
      y: maxGround + 0.82,
      z: centerZ,
      sx: width * 0.98,
      sy: 0.16,
      sz: depth * 0.98,
      yaw: 0,
    });
    for (const side of [-1, 1]) {
      builder.add('rail-depot-door', style.depotDoorColor, {
        x: centerX + side * (width * 0.22),
        y: maxGround + 0.32,
        z: centerZ + depth * 0.43 + 0.01,
        sx: width * 0.28,
        sy: 0.52,
        sz: 0.04,
        yaw: 0,
      });
    }
  }
}

export interface RailInfrastructureCounts {
  readonly railTiles: number;
  readonly bridges: number;
  readonly tunnels: number;
  readonly crossings: number;
  readonly stations: number;
  readonly depots: number;
}

// Build the instanced rail infrastructure for a state. Returns null when no rail
// structure is present.
export function createRailInfrastructure(state: GameState | null | undefined): THREE.Group | null {
  if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) return null;
  if (!Array.isArray(state.heights) && !ArrayBuffer.isView(state.heights)) return null;
  if (state.heights.length !== state.mapSize * state.mapSize) return null;

  const tiles = listRailTiles(state);
  const bridges = listRailBridges(state);
  const tunnels = listRailTunnels(state);
  const crossings = listRailCrossings(state);
  const stations = listRailStations(state);
  const depots = listRailDepots(state);
  if (
    tiles.length === 0 &&
    bridges.length === 0 &&
    tunnels.length === 0 &&
    crossings.length === 0 &&
    stations.length === 0 &&
    depots.length === 0
  ) {
    return null;
  }

  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const builder = new RailMeshBuilder(geometry);
  if (tiles.length > 0) buildTrack(state, tiles, railTileSet(tiles), builder);
  if (bridges.length > 0) buildBridges(state, bridges, builder);
  if (tunnels.length > 0) buildTunnels(tunnels, state, builder);
  if (crossings.length > 0) buildCrossings(state, crossings, builder);
  if (stations.length > 0) buildStations(state, stations, builder);
  if (depots.length > 0) buildDepots(state, depots, builder);

  const root = new THREE.Group();
  root.name = 'rail-infrastructure';
  root.add(builder.build());
  const counts: RailInfrastructureCounts = Object.freeze({
    railTiles: tiles.length,
    bridges: bridges.length,
    tunnels: tunnels.length,
    crossings: crossings.length,
    stations: stations.length,
    depots: depots.length,
  });
  root.userData = Object.freeze({ ...counts });
  return root;
}

// Stable layout signature. Changes when a rail tile, bridge, tunnel, crossing, station
// or depot changes.
export function getRailInfrastructureSignature(state: GameState | null | undefined): string {
  if (!state || !Number.isInteger(state.mapSize) || state.mapSize < 1) return 'invalid';
  const tiles = listRailTiles(state);
  const bridges = listRailBridges(state);
  const tunnels = listRailTunnels(state);
  const crossings = listRailCrossings(state);
  const stations = listRailStations(state);
  const depots = listRailDepots(state);
  const tileKeys = tiles
    .map((tile) => `${tile.x}:${tile.y}:${tile.height}`)
    .sort();
  const bridgeKeys = bridges.map((span) =>
    [
      span.id,
      span.from.x,
      span.from.y,
      span.to.x,
      span.to.y,
      span.length,
      span.deckHeight,
    ].join(':'),
  );
  const tunnelKeys = tunnels.map((span) =>
    [
      span.id,
      span.from.x,
      span.from.y,
      span.to.x,
      span.to.y,
      span.length,
      span.portalHeight,
      span.hillHeight,
    ].join(':'),
  );
  const crossingKeys = crossings.map((item) => `${item.id}:${item.x}:${item.y}`).sort();
  const stationKeys = stations.map((station) =>
    [
      station.id,
      station.orientation,
      station.bays,
      station.tiles.map((tile) => `${tile.x}:${tile.y}`).join(','),
    ].join(':'),
  );
  const depotKeys = depots.map((depot) =>
    [depot.id, depot.tiles.map((tile) => `${tile.x}:${tile.y}`).join(',')].join(':'),
  );
  return JSON.stringify({
    size: state.mapSize,
    graphVersion: state.rail?.graphVersion ?? 0,
    tiles: tileKeys,
    bridges: bridgeKeys,
    tunnels: tunnelKeys,
    crossings: crossingKeys,
    stations: stationKeys,
    depots: depotKeys,
  });
}

// Free every geometry, material and instance buffer under a rail infrastructure root.
export function disposeRailInfrastructure(group: THREE.Group | null | undefined): void {
  if (!group) return;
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
    const instanced = object as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) instanced.dispose();
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  group.clear();
  group.removeFromParent();
}

// Keeps the instanced rail infrastructure in step with the state. sync() rebuilds only
// when the layout signature changes.
export class RailInfrastructureLayer {
  readonly group = new THREE.Group();
  private content: THREE.Group | null = null;
  private signature: string | null = null;

  constructor() {
    this.group.name = 'rail-infrastructure-layer';
  }

  // Sync with the state. Returns true when the meshes were rebuilt or removed.
  sync(state: GameState | null | undefined): boolean {
    const nextSignature = getRailInfrastructureSignature(state);
    if (nextSignature === this.signature) return false;
    this.signature = nextSignature;

    if (this.content) {
      this.group.remove(this.content);
      disposeRailInfrastructure(this.content);
      this.content = null;
    }
    const built = createRailInfrastructure(state);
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

  getCounts(): RailInfrastructureCounts | null {
    if (!this.content) return null;
    const data = this.content.userData;
    return {
      railTiles: data.railTiles ?? 0,
      bridges: data.bridges ?? 0,
      tunnels: data.tunnels ?? 0,
      crossings: data.crossings ?? 0,
      stations: data.stations ?? 0,
      depots: data.depots ?? 0,
    };
  }

  dispose(): void {
    if (this.content) {
      this.group.remove(this.content);
      disposeRailInfrastructure(this.content);
      this.content = null;
    }
    this.signature = null;
    this.group.clear();
    this.group.removeFromParent();
  }
}

