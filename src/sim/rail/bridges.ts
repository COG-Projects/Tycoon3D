import type { ActionResult, GameState, TileCoord } from '../types';
import { SLOPE_RULES } from '../world/slopes';
import {
  BRIDGE_RULES,
  bridgeAxis,
  bridgeCost,
  bridgeGapTiles,
  bridgeSpanTiles,
  type BridgeAxis,
} from '../roads/bridges';
import {
  TUNNEL_RULES,
  tunnelAxis,
  tunnelCost,
  tunnelGapTiles,
  tunnelSpanTiles,
  type TunnelAxis,
} from '../roads/tunnels';

// RD-017 rail bridges and tunnels. Plain TypeScript, no Three.js.
//
// Rail bridges and tunnels reuse the RD-003 and RD-004 road span, grade and cost rules
// at 2x the road cost. Rail bridge state is { version: 1, nextId: 1, bridges: [...] } on
// the optional state.railBridges field; rail tunnel state is
// { version: 1, nextId: 1, tunnels: [...] } on the optional state.railTunnels field.
// Both ends (bridge ends or tunnel portals) need a rail tile on land. Bridge gaps must be
// water or low ground below the deck; tunnel interiors must be hill terrain with cover
// above the portal height. Gap and interior tiles are not rail tiles in the rail graph.
//
// Boats pass under rail bridges over water: a rail bridge never blocks a water tile and
// never changes the height map, so water pathfinding ignores it. railBridgeClearanceAt
// reports the free height between the water and the deck.

export const RAIL_BRIDGE_RULES = Object.freeze({
  // Rail bridges and tunnels cost twice the road cost.
  costMultiplier: 2,
  maxSpan: BRIDGE_RULES.maxSpan,
  maxLowGroundHeight: BRIDGE_RULES.maxLowGroundHeight,
  maxDeckGradeSteps: BRIDGE_RULES.maxDeckGradeSteps,
  minClearance: BRIDGE_RULES.minClearance,
});

export const RAIL_TUNNEL_RULES = Object.freeze({
  costMultiplier: 2,
  maxLength: TUNNEL_RULES.maxLength,
  maxCost: TUNNEL_RULES.maxCost * 2,
  maxPortalGradeSteps: TUNNEL_RULES.maxPortalGradeSteps,
  minCover: TUNNEL_RULES.minCover,
});

export interface RailBridgeSpan {
  id: number;
  axis: BridgeAxis;
  from: TileCoord;
  to: TileCoord;
  length: number;
  deckHeight: number;
  cost: number;
}

export interface RailBridgeState {
  version: 1;
  nextId: number;
  bridges: RailBridgeSpan[];
}

export interface RailTunnelSpan {
  id: number;
  axis: TunnelAxis;
  from: TileCoord;
  to: TileCoord;
  length: number;
  portalHeight: number;
  hillHeight: number;
  cost: number;
}

export interface RailTunnelState {
  version: 1;
  nextId: number;
  tunnels: RailTunnelSpan[];
}

declare module '../types' {
  interface GameState {
    railBridges?: RailBridgeState;
    railTunnels?: RailTunnelState;
  }
}

export interface RailBridgeCheck {
  readonly ok: boolean;
  readonly error?: string;
  readonly from?: TileCoord;
  readonly to?: TileCoord;
  readonly axis?: BridgeAxis;
  readonly length?: number;
  readonly deckHeight?: number;
  readonly cost?: number;
  readonly gapTiles?: readonly TileCoord[];
}

export interface RailBridgeBuildResult extends ActionResult {
  readonly bridge?: Readonly<RailBridgeSpan>;
  readonly cost?: number;
}

export interface RailBridgeRemovalResult extends ActionResult {
  readonly removed: readonly number[];
}

export interface RailTunnelCheck {
  readonly ok: boolean;
  readonly error?: string;
  readonly from?: TileCoord;
  readonly to?: TileCoord;
  readonly axis?: TunnelAxis;
  readonly length?: number;
  readonly portalHeight?: number;
  readonly hillHeight?: number;
  readonly cost?: number;
  readonly interiorTiles?: readonly TileCoord[];
}

export interface RailTunnelBuildResult extends ActionResult {
  readonly tunnel?: Readonly<RailTunnelSpan>;
  readonly cost?: number;
}

export interface RailTunnelRemovalResult extends ActionResult {
  readonly removed: readonly number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTile(value: unknown): value is TileCoord {
  if (!isRecord(value)) return false;
  return isWhole(value.x) && isWhole(value.y);
}

function copyTile(tile: TileCoord): TileCoord {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function fail<T extends { ok: false; error: string }>(error: string): T {
  return { ok: false, error } as T;
}

function validTerrain(state: GameState | null | undefined): state is GameState {
  if (!state || typeof state !== 'object') return false;
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) return false;
  if (!Array.isArray(state.heights) && !ArrayBuffer.isView(state.heights)) return false;
  return state.heights.length === size * size;
}

function heightAt(state: GameState, x: number, y: number): number {
  return state.heights[y * state.mapSize + x];
}

function inBounds(state: GameState, tile: TileCoord): boolean {
  const size = state.mapSize;
  return tile.x >= 0 && tile.y >= 0 && tile.x < size && tile.y < size;
}

function hasRail(state: GameState, x: number, y: number): boolean {
  const tiles = state.rail?.tiles;
  if (!Array.isArray(tiles)) return false;
  return tiles.some((tile) => tile.x === x && tile.y === y);
}

function hasRoad(state: GameState, x: number, y: number): boolean {
  const roads = state.roads;
  if (!Array.isArray(roads) && !ArrayBuffer.isView(roads)) return false;
  return roads[y * state.mapSize + x] === true;
}

function freezeSpan<T extends RailBridgeSpan | RailTunnelSpan>(span: T): Readonly<T> {
  return Object.freeze({
    ...span,
    from: copyTile(span.from),
    to: copyTile(span.to),
  }) as Readonly<T>;
}

// Whole-number rail bridge cost: 2x the road bridge cost for the same gap length.
export function railBridgeCost(gapLength: number): number {
  return RAIL_BRIDGE_RULES.costMultiplier * bridgeCost(gapLength);
}

// Whole-number rail tunnel cost: 2x the road tunnel cost for the same length and hill.
export function railTunnelCost(interiorLength: number, hillHeight: number): number {
  return RAIL_TUNNEL_RULES.costMultiplier * tunnelCost(interiorLength, hillHeight);
}

function existingBridges(state: GameState): readonly RailBridgeSpan[] {
  const raw = state.railBridges;
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.bridges)) return [];
  return raw.bridges.filter(
    (span): span is RailBridgeSpan =>
      isRecord(span) &&
      isWhole(span.id) &&
      isTile(span.from) &&
      isTile(span.to) &&
      isWhole(span.length) &&
      typeof span.deckHeight === 'number' &&
      typeof span.cost === 'number',
  );
}

function existingTunnels(state: GameState): readonly RailTunnelSpan[] {
  const raw = state.railTunnels;
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.tunnels)) return [];
  return raw.tunnels.filter(
    (span): span is RailTunnelSpan =>
      isRecord(span) &&
      isWhole(span.id) &&
      isTile(span.from) &&
      isTile(span.to) &&
      isWhole(span.length) &&
      typeof span.portalHeight === 'number' &&
      typeof span.hillHeight === 'number' &&
      typeof span.cost === 'number',
  );
}

export function listRailBridges(state: GameState | null | undefined): readonly Readonly<RailBridgeSpan>[] {
  if (!state || typeof state !== 'object') return Object.freeze([]);
  return Object.freeze(existingBridges(state).map(freezeSpan));
}

export function listRailTunnels(state: GameState | null | undefined): readonly Readonly<RailTunnelSpan>[] {
  if (!state || typeof state !== 'object') return Object.freeze([]);
  return Object.freeze(existingTunnels(state).map(freezeSpan));
}

// Check one rail bridge span from -> to. Same span, grade and clearance rules as a road
// bridge, with rail ends instead of road ends. Cost is 2x the road bridge cost.
export function checkRailBridge(state: GameState, from: TileCoord, to: TileCoord): RailBridgeCheck {
  if (!validTerrain(state)) return fail('Invalid terrain state.');
  if (!isTile(from) || !isTile(to)) return fail('Rail bridge ends must be on the map.');
  if (!inBounds(state, from) || !inBounds(state, to)) {
    return fail('Rail bridge ends must be on the map.');
  }
  const axis = bridgeAxis(from, to);
  if (!axis) return fail('Rail bridges must run in a straight line along one axis.');
  const gapTiles = bridgeGapTiles(from, to);
  const length = gapTiles.length;
  if (length < 1) return fail('Rail bridge ends must be at least 2 tiles apart.');
  if (length > RAIL_BRIDGE_RULES.maxSpan) {
    return fail(`Rail bridge span is too long (max ${RAIL_BRIDGE_RULES.maxSpan} tiles).`);
  }
  if (!hasRail(state, from.x, from.y) || !hasRail(state, to.x, to.y)) {
    return fail('Rail bridge ends need rail track.');
  }
  const fromHeight = heightAt(state, from.x, from.y);
  const toHeight = heightAt(state, to.x, to.y);
  if (!Number.isFinite(fromHeight) || !Number.isFinite(toHeight)) {
    return fail('Invalid terrain state.');
  }
  if (fromHeight <= SLOPE_RULES.waterHeight || toHeight <= SLOPE_RULES.waterHeight) {
    return fail('Rail bridge ends must be on land.');
  }
  if (Math.abs(fromHeight - toHeight) > RAIL_BRIDGE_RULES.maxDeckGradeSteps) {
    return fail('Rail bridge ends are too far apart in height.');
  }
  const deckHeight = Math.max(fromHeight, toHeight);
  for (const tile of gapTiles) {
    const gapHeight = heightAt(state, tile.x, tile.y);
    if (!Number.isFinite(gapHeight)) return fail('Invalid terrain state.');
    if (gapHeight > RAIL_BRIDGE_RULES.maxLowGroundHeight) {
      return fail('Rail bridge can only cross water or low ground.');
    }
    if (deckHeight - gapHeight < RAIL_BRIDGE_RULES.minClearance) {
      return fail('Rail bridge must clear the ground below.');
    }
    if (hasRail(state, tile.x, tile.y)) return fail('Rail bridge gap tile already has rail track.');
    if (hasRoad(state, tile.x, tile.y)) return fail('Rail bridge gap tile already has a road.');
  }
  const size = state.mapSize;
  const newIndexes = new Set(bridgeSpanTiles(from, to).map((tile) => tile.y * size + tile.x));
  for (const span of existingBridges(state)) {
    for (const tile of bridgeSpanTiles(span.from, span.to)) {
      if (newIndexes.has(tile.y * size + tile.x)) {
        return fail('Rail bridge overlaps an existing rail bridge.');
      }
    }
  }
  const cost = railBridgeCost(length);
  return Object.freeze({
    ok: true,
    from: copyTile(from),
    to: copyTile(to),
    axis,
    length,
    deckHeight,
    cost,
    gapTiles: Object.freeze(gapTiles.map(copyTile)),
  });
}

export function canPlaceRailBridge(state: GameState, from: TileCoord, to: TileCoord): boolean {
  return checkRailBridge(state, from, to).ok;
}

function ensureBridgeState(state: GameState): RailBridgeState {
  const raw = state.railBridges;
  if (isRecord(raw) && raw.version === 1 && isWhole(raw.nextId) && Array.isArray(raw.bridges)) {
    return raw as unknown as RailBridgeState;
  }
  const fresh: RailBridgeState = { version: 1, nextId: 1, bridges: [] };
  state.railBridges = fresh;
  return fresh;
}

// Build one rail bridge: validate, check money, deduct the cost and store the span.
export function buildRailBridge(
  state: GameState,
  from: TileCoord,
  to: TileCoord,
): RailBridgeBuildResult {
  const checked = checkRailBridge(state, from, to);
  if (!checked.ok || !checked.from || !checked.to || !checked.axis || checked.length === undefined) {
    return { ok: false, error: checked.error ?? 'Cannot build this rail bridge.' };
  }
  const cost = checked.cost ?? railBridgeCost(checked.length);
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return { ok: false, error: 'Not enough money.' };
  }
  const bridgeState = ensureBridgeState(state);
  const maxExisting = bridgeState.bridges.reduce((max, span) => Math.max(max, span.id), 0);
  const stateNext = isWhole(state.nextId) && state.nextId >= 1 ? state.nextId : 1;
  const id = Math.max(stateNext, bridgeState.nextId, maxExisting + 1);
  state.nextId = id + 1;
  bridgeState.nextId = id + 1;
  const stored: RailBridgeSpan = {
    id,
    axis: checked.axis,
    from: copyTile(checked.from),
    to: copyTile(checked.to),
    length: checked.length,
    deckHeight: checked.deckHeight ?? 1,
    cost,
  };
  bridgeState.bridges.push(stored);
  bridgeState.bridges.sort((a, b) => a.id - b.id);
  state.money -= cost;
  state.buildSpend = (typeof state.buildSpend === 'number' ? state.buildSpend : 0) + cost;
  return Object.freeze({ ok: true, cost, bridge: freezeSpan(stored) });
}

// Remove one rail bridge by id. Returns ok with removed [] when the id is not present.
export function removeRailBridge(state: GameState, bridgeId: number): RailBridgeRemovalResult {
  if (!isWhole(bridgeId)) return { ok: false, error: 'Invalid rail bridge id.', removed: [] };
  if (!state || typeof state !== 'object') {
    return { ok: false, error: 'Invalid game state.', removed: [] };
  }
  const bridgeState = state.railBridges;
  if (!isRecord(bridgeState) || !Array.isArray(bridgeState.bridges)) {
    return { ok: true, removed: [] };
  }
  const before = bridgeState.bridges.length;
  bridgeState.bridges = bridgeState.bridges.filter((span) => span.id !== bridgeId);
  const removed = before - bridgeState.bridges.length;
  return { ok: true, removed: removed > 0 ? [bridgeId] : [] };
}

// Find the rail bridge whose span (ends or deck) covers the tile.
export function getRailBridgeAt(
  state: GameState | null | undefined,
  x: number,
  y: number,
): Readonly<RailBridgeSpan> | null {
  if (!state || typeof state !== 'object' || !isWhole(x) || !isWhole(y)) return null;
  for (const span of existingBridges(state)) {
    if (bridgeSpanTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return freezeSpan(span);
    }
  }
  return null;
}

export function isRailBridgeDeckTile(
  state: GameState | null | undefined,
  x: number,
  y: number,
): boolean {
  if (!state || typeof state !== 'object' || !isWhole(x) || !isWhole(y)) return false;
  for (const span of existingBridges(state)) {
    if (bridgeGapTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return true;
    }
  }
  return false;
}

// Boats pass under rail bridges over water. A rail bridge never blocks a water tile.
export function railBridgeBlocksWater(
  state: GameState | null | undefined,
  x: number,
  y: number,
): boolean {
  if (!state || typeof state !== 'object' || !isWhole(x) || !isWhole(y)) return false;
  if (!isRailBridgeDeckTile(state, x, y)) return false;
  // The deck is above the water, so the water tile stays open to ships.
  return false;
}

// Free height between the terrain under a rail bridge deck tile and the deck, or null
// when the tile is not a rail bridge deck tile.
export function railBridgeClearanceAt(
  state: GameState | null | undefined,
  x: number,
  y: number,
): number | null {
  if (!state || typeof state !== 'object' || !isWhole(x) || !isWhole(y)) return null;
  for (const span of existingBridges(state)) {
    const onDeck = bridgeGapTiles(span.from, span.to).some(
      (tile) => tile.x === x && tile.y === y,
    );
    if (!onDeck) continue;
    const ground = heightAt(state, x, y);
    if (!Number.isFinite(ground)) return null;
    return span.deckHeight - ground;
  }
  return null;
}

// Check one rail tunnel span from -> to. Same length, grade, cover and cost rules as a
// road tunnel, with rail portals instead of road portals. Cost is 2x the road tunnel cost.
export function checkRailTunnel(state: GameState, from: TileCoord, to: TileCoord): RailTunnelCheck {
  if (!validTerrain(state)) return fail('Invalid terrain state.');
  if (!isTile(from) || !isTile(to)) return fail('Rail tunnel portals must be on the map.');
  if (!inBounds(state, from) || !inBounds(state, to)) {
    return fail('Rail tunnel portals must be on the map.');
  }
  const axis = tunnelAxis(from, to);
  if (!axis) return fail('Rail tunnels must run in a straight line along one axis.');
  const gapTiles = tunnelGapTiles(from, to);
  const length = gapTiles.length;
  if (length < 1) return fail('Rail tunnel portals must be at least 2 tiles apart.');
  if (length > RAIL_TUNNEL_RULES.maxLength) {
    return fail(`Rail tunnel is too long (max ${RAIL_TUNNEL_RULES.maxLength} tiles).`);
  }
  if (!hasRail(state, from.x, from.y) || !hasRail(state, to.x, to.y)) {
    return fail('Rail tunnel portals need rail track.');
  }
  const fromHeight = heightAt(state, from.x, from.y);
  const toHeight = heightAt(state, to.x, to.y);
  if (!Number.isFinite(fromHeight) || !Number.isFinite(toHeight)) {
    return fail('Invalid terrain state.');
  }
  if (fromHeight <= SLOPE_RULES.waterHeight || toHeight <= SLOPE_RULES.waterHeight) {
    return fail('Rail tunnel portals must be on land.');
  }
  if (Math.abs(fromHeight - toHeight) > RAIL_TUNNEL_RULES.maxPortalGradeSteps) {
    return fail('Rail tunnel portals are too far apart in height.');
  }
  const portalHeight = Math.max(fromHeight, toHeight);
  let hillHeight = 0;
  for (const tile of gapTiles) {
    const gapHeight = heightAt(state, tile.x, tile.y);
    if (!Number.isFinite(gapHeight)) return fail('Invalid terrain state.');
    if (gapHeight - portalHeight < RAIL_TUNNEL_RULES.minCover) {
      return fail('Rail tunnel can only pass through a hill.');
    }
    if (hasRail(state, tile.x, tile.y)) return fail('Rail tunnel gap tile already has rail track.');
    if (hasRoad(state, tile.x, tile.y)) return fail('Rail tunnel gap tile already has a road.');
    if (gapHeight > hillHeight) hillHeight = gapHeight;
  }
  const cost = railTunnelCost(length, hillHeight);
  if (cost > RAIL_TUNNEL_RULES.maxCost) return fail('Rail tunnel cost is too high.');
  const size = state.mapSize;
  const newIndexes = new Set(tunnelSpanTiles(from, to).map((tile) => tile.y * size + tile.x));
  for (const span of existingTunnels(state)) {
    for (const tile of tunnelSpanTiles(span.from, span.to)) {
      if (newIndexes.has(tile.y * size + tile.x)) {
        return fail('Rail tunnel overlaps an existing rail tunnel.');
      }
    }
  }
  return Object.freeze({
    ok: true,
    from: copyTile(from),
    to: copyTile(to),
    axis,
    length,
    portalHeight,
    hillHeight,
    cost,
    interiorTiles: Object.freeze(gapTiles.map(copyTile)),
  });
}

export function canPlaceRailTunnel(state: GameState, from: TileCoord, to: TileCoord): boolean {
  return checkRailTunnel(state, from, to).ok;
}

function ensureTunnelState(state: GameState): RailTunnelState {
  const raw = state.railTunnels;
  if (isRecord(raw) && raw.version === 1 && isWhole(raw.nextId) && Array.isArray(raw.tunnels)) {
    return raw as unknown as RailTunnelState;
  }
  const fresh: RailTunnelState = { version: 1, nextId: 1, tunnels: [] };
  state.railTunnels = fresh;
  return fresh;
}

// Build one rail tunnel: validate, check money, deduct the cost and store the span.
export function buildRailTunnel(
  state: GameState,
  from: TileCoord,
  to: TileCoord,
): RailTunnelBuildResult {
  const checked = checkRailTunnel(state, from, to);
  if (
    !checked.ok ||
    !checked.from ||
    !checked.to ||
    !checked.axis ||
    checked.length === undefined ||
    checked.portalHeight === undefined ||
    checked.hillHeight === undefined
  ) {
    return { ok: false, error: checked.error ?? 'Cannot build this rail tunnel.' };
  }
  const cost = checked.cost ?? railTunnelCost(checked.length, checked.hillHeight);
  if (typeof state.money !== 'number' || !Number.isFinite(state.money) || state.money < cost) {
    return { ok: false, error: 'Not enough money.' };
  }
  const tunnelState = ensureTunnelState(state);
  const maxExisting = tunnelState.tunnels.reduce((max, span) => Math.max(max, span.id), 0);
  const stateNext = isWhole(state.nextId) && state.nextId >= 1 ? state.nextId : 1;
  const id = Math.max(stateNext, tunnelState.nextId, maxExisting + 1);
  state.nextId = id + 1;
  tunnelState.nextId = id + 1;
  const stored: RailTunnelSpan = {
    id,
    axis: checked.axis,
    from: copyTile(checked.from),
    to: copyTile(checked.to),
    length: checked.length,
    portalHeight: checked.portalHeight,
    hillHeight: checked.hillHeight,
    cost,
  };
  tunnelState.tunnels.push(stored);
  tunnelState.tunnels.sort((a, b) => a.id - b.id);
  state.money -= cost;
  state.buildSpend = (typeof state.buildSpend === 'number' ? state.buildSpend : 0) + cost;
  return Object.freeze({ ok: true, cost, tunnel: freezeSpan(stored) });
}

// Remove one rail tunnel by id. Returns ok with removed [] when the id is not present.
export function removeRailTunnel(state: GameState, tunnelId: number): RailTunnelRemovalResult {
  if (!isWhole(tunnelId)) return { ok: false, error: 'Invalid rail tunnel id.', removed: [] };
  if (!state || typeof state !== 'object') {
    return { ok: false, error: 'Invalid game state.', removed: [] };
  }
  const tunnelState = state.railTunnels;
  if (!isRecord(tunnelState) || !Array.isArray(tunnelState.tunnels)) {
    return { ok: true, removed: [] };
  }
  const before = tunnelState.tunnels.length;
  tunnelState.tunnels = tunnelState.tunnels.filter((span) => span.id !== tunnelId);
  const removed = before - tunnelState.tunnels.length;
  return { ok: true, removed: removed > 0 ? [tunnelId] : [] };
}

// Find the rail tunnel whose span (portals or interior) covers the tile.
export function getRailTunnelAt(
  state: GameState | null | undefined,
  x: number,
  y: number,
): Readonly<RailTunnelSpan> | null {
  if (!state || typeof state !== 'object' || !isWhole(x) || !isWhole(y)) return null;
  for (const span of existingTunnels(state)) {
    if (tunnelSpanTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return freezeSpan(span);
    }
  }
  return null;
}

export function isRailTunnelInteriorTile(
  state: GameState | null | undefined,
  x: number,
  y: number,
): boolean {
  if (!state || typeof state !== 'object' || !isWhole(x) || !isWhole(y)) return false;
  for (const span of existingTunnels(state)) {
    if (tunnelGapTiles(span.from, span.to).some((tile) => tile.x === x && tile.y === y)) {
      return true;
    }
  }
  return false;
}
