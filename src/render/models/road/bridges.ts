import * as THREE from 'three';
import {
  bridgeGapTiles,
  sanitizeBridgeState,
  type BridgeAxis,
} from '../../../sim/roads/bridges';
import type { GameState, TileCoord } from '../../../sim/types';
import { TILE_SIZE } from '../../constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';

// RD-003 bridge road models. Visual-only: reads state.bridges, heights and roads and
// never writes simulation state.
//
// Pure layout (getBridgeRenderSpans) turns each valid bridge span into world positions
// for the deck, rails and piers; createBridgeRoadMeshes builds one merged-by-material
// group with a deck box, two side rails and one pier per interior gap tile for each
// span. Invalid or out-of-bounds spans are ignored. The mesh builder returns null when
// there is nothing to draw.

export type BridgeRenderState = Pick<GameState, 'mapSize' | 'heights' | 'roads' | 'bridges'>;

export const BRIDGE_ROAD_STYLE = Object.freeze({
  deckColor: 0x9ca3af,
  sideColor: 0x4b5563,
  railColor: 0xf3f4f6,
  pierColor: 0x6b7280,
  roadWidth: TILE_SIZE * 0.82,
  // World units.
  deckThickness: 0.16,
  railHeight: 0.14,
  railWidth: 0.07,
  pierWidth: TILE_SIZE * 0.28,
  // Deck sits just above the terrain height of the deck height level.
  lift: 0.02,
});

export interface BridgeRenderSpan {
  readonly bridgeId: number;
  readonly axis: BridgeAxis;
  readonly from: Readonly<TileCoord>;
  readonly to: Readonly<TileCoord>;
  // Interior gap tiles, in travel order from -> to.
  readonly tiles: readonly Readonly<TileCoord>[];
  readonly length: number;
  readonly deckHeight: number;
  // World Y of the deck surface.
  readonly deckY: number;
  // World X/Z of the two road ends and of the deck center.
  readonly startX: number;
  readonly startZ: number;
  readonly endX: number;
  readonly endZ: number;
  readonly centerX: number;
  readonly centerZ: number;
  // Yaw around world Y for a local +X deck box along the span.
  readonly rotationY: number;
  // Length of the deck in world units (gap tiles * TILE_SIZE).
  readonly worldLength: number;
}

function freezeTile(tile: TileCoord): Readonly<TileCoord> {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function validRenderState(state: BridgeRenderState): boolean {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  const count = size * size;
  if (!Array.isArray(state.heights) || !Array.isArray(state.roads)) return false;
  return state.heights.length === count && state.roads.length === count;
}

// Pure layout for all valid bridge spans, in id order. Never throws; bad state gives [].
export function getBridgeRenderSpans(
  state: BridgeRenderState,
): readonly BridgeRenderSpan[] {
  if (!validRenderState(state)) return Object.freeze([]);
  const size = state.mapSize;
  const checked = sanitizeBridgeState(state.bridges, size, state.heights, state.roads);
  if (!checked || checked.bridges.length === 0) return Object.freeze([]);
  const spans: BridgeRenderSpan[] = [];
  for (const span of checked.bridges) {
    const tiles = bridgeGapTiles(span.from, span.to);
    if (tiles.length === 0) continue;
    const startX = tileCenterX(span.from.x, size);
    const startZ = tileCenterZ(span.from.y, size);
    const endX = tileCenterX(span.to.x, size);
    const endZ = tileCenterZ(span.to.y, size);
    const centerX = (startX + endX) / 2;
    const centerZ = (startZ + endZ) / 2;
    spans.push(
      Object.freeze({
        bridgeId: span.id,
        axis: span.axis,
        from: freezeTile(span.from),
        to: freezeTile(span.to),
        tiles: Object.freeze(tiles.map(freezeTile)),
        length: span.length,
        deckHeight: span.deckHeight,
        deckY: tileTopY(span.deckHeight) + BRIDGE_ROAD_STYLE.lift,
        startX,
        startZ,
        endX,
        endZ,
        centerX,
        centerZ,
        rotationY: span.axis === 'horizontal' ? 0 : Math.PI / 2,
        worldLength: span.length * TILE_SIZE,
      }),
    );
  }
  return Object.freeze(spans);
}

// Build the visual bridge group: one span group per valid span with a deck box, two
// rails and one pier per interior gap tile. Returns null when there is nothing to draw.
export function createBridgeRoadMeshes(state: BridgeRenderState): THREE.Group | null {
  const spans = getBridgeRenderSpans(state);
  if (spans.length === 0) return null;
  const style = BRIDGE_ROAD_STYLE;
  const size = state.mapSize;
  const deckMaterial = new THREE.MeshLambertMaterial({ color: style.deckColor });
  const sideMaterial = new THREE.MeshLambertMaterial({ color: style.sideColor });
  const railMaterial = new THREE.MeshLambertMaterial({ color: style.railColor });
  const pierMaterial = new THREE.MeshLambertMaterial({ color: style.pierColor });
  const group = new THREE.Group();
  group.name = 'bridge-road-models';
  let deckTileCount = 0;

  for (const span of spans) {
    const spanGroup = new THREE.Group();
    spanGroup.name = `bridge-span-${span.bridgeId}`;
    spanGroup.position.set(span.centerX, 0, span.centerZ);
    spanGroup.rotation.y = span.rotationY;
    spanGroup.userData = Object.freeze({
      bridgeId: span.bridgeId,
      axis: span.axis,
      length: span.length,
      deckTiles: span.tiles.length,
      deckHeight: span.deckHeight,
    });

    // Deck box along local X. Its top sits at deckY.
    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(span.worldLength, style.deckThickness, style.roadWidth),
      deckMaterial,
    );
    deck.name = 'bridge-deck';
    deck.position.set(0, span.deckY - style.deckThickness / 2, 0);
    spanGroup.add(deck);

    // Dark side beam under the deck edges (gives thickness from the side).
    const side = new THREE.Mesh(
      new THREE.BoxGeometry(span.worldLength, style.deckThickness * 0.6, style.roadWidth * 0.96),
      sideMaterial,
    );
    side.name = 'bridge-side';
    side.position.set(0, span.deckY - style.deckThickness * 1.15, 0);
    spanGroup.add(side);

    // Two rails on the deck edges.
    const railLateral = style.roadWidth / 2 + style.railWidth / 2;
    for (const sideSign of [-1, 1]) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(span.worldLength, style.railHeight, style.railWidth),
        railMaterial,
      );
      rail.name = 'bridge-rail';
      rail.position.set(
        0,
        span.deckY + style.railHeight / 2,
        sideSign * railLateral,
      );
      spanGroup.add(rail);
    }

    // One pier per interior gap tile, from the ground below up to the deck underside.
    const firstX = -(span.length - 1) * TILE_SIZE * 0.5;
    for (let i = 0; i < span.tiles.length; i++) {
      const tile = span.tiles[i]!;
      const groundHeight = state.heights[tile.y * size + tile.x] ?? 0;
      const groundY = tileTopY(groundHeight);
      const deckBottom = span.deckY - style.deckThickness;
      const pierHeight = Math.max(0.05, deckBottom - groundY);
      const pier = new THREE.Mesh(
        new THREE.BoxGeometry(style.pierWidth, pierHeight, style.roadWidth * 0.55),
        pierMaterial,
      );
      pier.name = 'bridge-pier';
      pier.position.set(firstX + i * TILE_SIZE, groundY + pierHeight / 2, 0);
      spanGroup.add(pier);
    }

    deckTileCount += span.tiles.length;
    group.add(spanGroup);
  }

  group.userData = Object.freeze({
    spanCount: spans.length,
    deckTileCount,
    bridgeIds: Object.freeze(spans.map((span) => span.bridgeId)),
  });
  return group;
}

// Free every geometry and material in the group and clear its children. Safe on null.
export function disposeBridgeRoadMeshes(group: THREE.Group | null | undefined): void {
  if (!group) return;
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  group.clear();
}
