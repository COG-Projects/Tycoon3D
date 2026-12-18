import type { ActionResult, GameState, TileCoord } from '../../sim/types';
import { buildRailLine, checkRailLine } from '../../sim/rail/graph';
import {
  buildRailBridge,
  buildRailTunnel,
  checkRailBridge,
  checkRailTunnel,
  railBridgeCost,
  railTunnelCost,
} from '../../sim/rail/bridges';
import {
  buildRailDepot,
  quoteRailDepotPlacement,
  type RailDepotPlacementQuote,
} from '../../sim/rail/depots';
import {
  buildRailStation,
  quoteRailStationPlacement,
  type RailStationPlacementQuote,
} from '../../sim/rail/stations';
import { formatMoney } from '../core/widgets';

// UI-016 rail build tools. Plain TypeScript, no Three.js.
//
// The tool shows a ghost with cost and footprint before commit. Ghost checks use the
// read-only quote helpers from RD-016 and RD-018. Commit sends the request to the actions
// host only; the tool never changes game state itself.

export const RAIL_BUILD_MODES = ['track', 'bridge', 'tunnel', 'station', 'depot'] as const;
export type RailBuildMode = (typeof RAIL_BUILD_MODES)[number];

export interface RailBuildModeInfo {
  readonly mode: RailBuildMode;
  readonly label: string;
  readonly hint: string;
  readonly usesSpan: boolean;
  readonly color: string;
}

export const RAIL_BUILD_INFO: Readonly<Record<RailBuildMode, RailBuildModeInfo>> = Object.freeze({
  track: {
    mode: 'track',
    label: 'Track line',
    hint: 'Drag from the start tile to the end tile to lay a straight track line.',
    usesSpan: true,
    color: '#8b6f47',
  },
  bridge: {
    mode: 'bridge',
    label: 'Rail bridge',
    hint: 'Drag between two land tiles across a gap to span it with rail.',
    usesSpan: true,
    color: '#b07a3c',
  },
  tunnel: {
    mode: 'tunnel',
    label: 'Rail tunnel',
    hint: 'Drag between two portal tiles to bore a rail tunnel.',
    usesSpan: true,
    color: '#5f6672',
  },
  station: {
    mode: 'station',
    label: 'Rail station',
    hint: 'Place a 1x3 platform beside an existing track tile.',
    usesSpan: false,
    color: '#2f8f83',
  },
  depot: {
    mode: 'depot',
    label: 'Rail depot',
    hint: 'Place a 2x2 depot next to an existing track tile.',
    usesSpan: false,
    color: '#b33a2f',
  },
});

export function isRailBuildMode(value: unknown): value is RailBuildMode {
  return typeof value === 'string' && (RAIL_BUILD_MODES as readonly string[]).includes(value);
}

export interface RailBuildInput {
  readonly mode: RailBuildMode;
  readonly tile: TileCoord | null;
  readonly end?: TileCoord | null;
  readonly orientation?: number;
  readonly bays?: number;
}

export interface RailBuildGhost {
  readonly mode: RailBuildMode;
  readonly valid: boolean;
  readonly cost: number;
  readonly costLabel: string;
  readonly footprint: readonly TileCoord[];
  readonly tiles: readonly TileCoord[];
  readonly reason: string | null;
  readonly color: string;
  readonly label: string;
}

export interface RailBuildActionResult extends ActionResult {
  readonly cost?: number;
  readonly tiles?: readonly TileCoord[];
}

export interface RailBuildActions {
  buildTrack(from: TileCoord, to: TileCoord): RailBuildActionResult;
  buildBridge(from: TileCoord, to: TileCoord): RailBuildActionResult;
  buildTunnel(from: TileCoord, to: TileCoord): RailBuildActionResult;
  buildStation(input: {
    tile: TileCoord;
    orientation?: number;
    bays?: number;
  }): RailBuildActionResult;
  buildDepot(input: { tile: TileCoord }): RailBuildActionResult;
}

function copyTile(tile: Readonly<TileCoord>): TileCoord {
  return { x: tile.x, y: tile.y };
}

function copyTiles(tiles: readonly Readonly<TileCoord>[] | undefined): TileCoord[] {
  if (!Array.isArray(tiles)) return [];
  const out: TileCoord[] = [];
  for (const tile of tiles) {
    if (tile && typeof tile.x === 'number' && typeof tile.y === 'number') {
      out.push({ x: tile.x, y: tile.y });
    }
  }
  return out;
}

// Inclusive straight line between two tiles, used as a best-effort footprint preview when
// a span quote fails before it can return its own tile list.
function spanFootprint(from: TileCoord | null, to: TileCoord | null): TileCoord[] {
  if (!from || !to) return [];
  if (from.x !== to.x && from.y !== to.y) return [copyTile(from), copyTile(to)];
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  const steps = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
  if (steps > 64) return [copyTile(from), copyTile(to)];
  const tiles: TileCoord[] = [];
  for (let i = 0; i <= steps; i++) {
    tiles.push({ x: from.x + dx * i, y: from.y + dy * i });
  }
  return tiles;
}

function stationFootprint(
  quote: RailStationPlacementQuote,
): TileCoord[] {
  return copyTiles(quote.tiles);
}

function depotFootprint(quote: RailDepotPlacementQuote): TileCoord[] {
  return copyTiles(quote.tiles);
}

function invalidGhost(
  input: RailBuildInput,
  reason: string,
  footprint: TileCoord[],
): RailBuildGhost {
  const info = RAIL_BUILD_INFO[input.mode];
  return {
    mode: input.mode,
    valid: false,
    cost: 0,
    costLabel: formatMoney(0),
    footprint,
    tiles: footprint.map(copyTile),
    reason,
    color: info.color,
    label: info.label,
  };
}

// Build a ghost preview from the read-only rail quote helpers.
export function getRailBuildGhost(state: GameState, input: RailBuildInput): RailBuildGhost {
  if (!isRailBuildMode(input?.mode)) {
    return invalidGhost(
      { mode: 'track', tile: null },
      'Unknown rail build mode.',
      [],
    );
  }
  const info = RAIL_BUILD_INFO[input.mode];
  const from = input.tile ? copyTile(input.tile) : null;
  if (!from) return invalidGhost(input, 'Choose a tile on the map.', []);

  if (input.mode === 'track') {
    const to = input.end ? copyTile(input.end) : copyTile(from);
    const plan = checkRailLine(state, from, to);
    const tiles = copyTiles(plan.tiles);
    if (!plan.ok) return invalidGhost(input, plan.error ?? 'Cannot build rail here.', tiles);
    const cost = plan.cost;
    return {
      mode: input.mode,
      valid: true,
      cost,
      costLabel: formatMoney(cost),
      footprint: tiles.map(copyTile),
      tiles: tiles.map(copyTile),
      reason: null,
      color: info.color,
      label: info.label,
    };
  }

  if (input.mode === 'bridge') {
    const to = input.end ? copyTile(input.end) : copyTile(from);
    const checked = checkRailBridge(state, from, to);
    const tiles = spanFootprint(from, to);
    if (!checked.ok || checked.length === undefined) {
      return invalidGhost(input, checked.error ?? 'Cannot build this rail bridge.', tiles);
    }
    const cost = checked.cost ?? railBridgeCost(checked.length);
    return {
      mode: input.mode,
      valid: true,
      cost,
      costLabel: formatMoney(cost),
      footprint: tiles,
      tiles: tiles.map(copyTile),
      reason: null,
      color: info.color,
      label: info.label,
    };
  }

  if (input.mode === 'tunnel') {
    const to = input.end ? copyTile(input.end) : copyTile(from);
    const checked = checkRailTunnel(state, from, to);
    const interior = copyTiles(checked.interiorTiles);
    const tiles =
      interior.length > 0
        ? [copyTile(from), ...interior.map(copyTile), copyTile(to)]
        : spanFootprint(from, to);
    if (
      !checked.ok ||
      checked.length === undefined ||
      checked.portalHeight === undefined ||
      checked.hillHeight === undefined
    ) {
      return invalidGhost(input, checked.error ?? 'Cannot build this rail tunnel.', tiles);
    }
    const cost = checked.cost ?? railTunnelCost(checked.length, checked.hillHeight);
    return {
      mode: input.mode,
      valid: true,
      cost,
      costLabel: formatMoney(cost),
      footprint: tiles,
      tiles: tiles.map(copyTile),
      reason: null,
      color: info.color,
      label: info.label,
    };
  }

  if (input.mode === 'station') {
    const bays = input.bays ?? 1;
    const quote = quoteRailStationPlacement(state, {
      tile: from,
      orientation: input.orientation ?? 0,
      bays,
    });
    const tiles = stationFootprint(quote);
    if (!quote.ok || quote.cost === undefined) {
      return invalidGhost(input, quote.error ?? 'Cannot place a rail station here.', tiles);
    }
    const cost = quote.cost;
    return {
      mode: input.mode,
      valid: true,
      cost,
      costLabel: formatMoney(cost),
      footprint: tiles,
      tiles: tiles.map(copyTile),
      reason: null,
      color: info.color,
      label: info.label,
    };
  }

  const quote = quoteRailDepotPlacement(state, { tile: from });
  const tiles = depotFootprint(quote);
  if (!quote.ok || quote.cost === undefined) {
    return invalidGhost(input, quote.error ?? 'Cannot place a rail depot here.', tiles);
  }
  const cost = quote.cost;
  return {
    mode: input.mode,
    valid: true,
    cost,
    costLabel: formatMoney(cost),
    footprint: tiles,
    tiles: tiles.map(copyTile),
    reason: null,
    color: info.color,
    label: info.label,
  };
}

// Default actions host: wraps the real RD-016/RD-018 actions on the given game state.
export function createRailBuildActions(state: GameState): RailBuildActions {
  return {
    buildTrack: (from, to) => buildRailLine(state, from, to),
    buildBridge: (from, to) => buildRailBridge(state, from, to),
    buildTunnel: (from, to) => buildRailTunnel(state, from, to),
    buildStation: (input) => buildRailStation(state, input),
    buildDepot: (input) => buildRailDepot(state, input),
  };
}

export interface RailBuildToolOptions {
  readonly mode?: RailBuildMode;
  readonly orientation?: number;
  readonly bays?: number;
}

// Stateful build tool: mode, anchor tile, span end, ghost preview and commit.
export class RailBuildTool {
  private readonly actions: RailBuildActions;
  private mode: RailBuildMode;
  private tile: TileCoord | null = null;
  private end: TileCoord | null = null;
  private orientation: number;
  private bays: number;
  private lastGhost: RailBuildGhost | null = null;
  private lastError: string | null = null;
  private readonly listeners: Array<(ghost: RailBuildGhost | null) => void> = [];

  constructor(actions: RailBuildActions, options: RailBuildToolOptions = {}) {
    this.actions = actions;
    this.mode = isRailBuildMode(options.mode) ? options.mode : 'track';
    this.orientation = Number.isInteger(options.orientation) ? (options.orientation as number) : 0;
    this.bays = Number.isInteger(options.bays) ? (options.bays as number) : 1;
  }

  onChange(listener: (ghost: RailBuildGhost | null) => void): void {
    this.listeners.push(listener);
  }

  getMode(): RailBuildMode {
    return this.mode;
  }

  getTile(): TileCoord | null {
    return this.tile ? copyTile(this.tile) : null;
  }

  getEnd(): TileCoord | null {
    return this.end ? copyTile(this.end) : null;
  }

  getOrientation(): number {
    return this.orientation;
  }

  getBays(): number {
    return this.bays;
  }

  getError(): string | null {
    return this.lastError;
  }

  getLastGhost(): RailBuildGhost | null {
    return this.lastGhost;
  }

  setMode(mode: RailBuildMode): void {
    if (!isRailBuildMode(mode)) return;
    this.mode = mode;
    this.lastError = null;
    this.emit();
  }

  setOrientation(orientation: number): void {
    if (!Number.isInteger(orientation) || orientation < 0 || orientation > 3) return;
    this.orientation = orientation;
    this.emit();
  }

  setBays(bays: number): void {
    if (!Number.isInteger(bays) || bays < 1) return;
    this.bays = bays;
    this.emit();
  }

  // A single click sets both the anchor and the default span end.
  setTile(tile: TileCoord | null): void {
    this.tile = tile ? copyTile(tile) : null;
    this.end = tile ? copyTile(tile) : null;
    this.lastError = null;
    this.emit();
  }

  setSpan(from: TileCoord | null, to: TileCoord | null): void {
    this.tile = from ? copyTile(from) : null;
    this.end = to ? copyTile(to) : null;
    this.lastError = null;
    this.emit();
  }

  private emit(): void {
    this.lastGhost = null;
    for (const listener of this.listeners) listener(null);
  }

  getGhost(state: GameState): RailBuildGhost {
    const ghost = getRailBuildGhost(state, {
      mode: this.mode,
      tile: this.tile,
      end: this.end,
      orientation: this.orientation,
      bays: this.bays,
    });
    this.lastGhost = ghost;
    return ghost;
  }

  // Commit the current ghost through the actions host. Invalid ghosts and action failures
  // return an error and are kept in lastError for the panel.
  commit(state: GameState): RailBuildActionResult {
    const ghost = this.getGhost(state);
    if (!ghost.valid) {
      const error = ghost.reason ?? 'Cannot build here.';
      this.lastError = error;
      return { ok: false, error };
    }
    if (!this.tile) {
      this.lastError = 'Choose a tile on the map.';
      return { ok: false, error: this.lastError };
    }
    const from = copyTile(this.tile);
    const to = this.end ? copyTile(this.end) : copyTile(from);
    let result: RailBuildActionResult;
    try {
      if (this.mode === 'track') result = this.actions.buildTrack(from, to);
      else if (this.mode === 'bridge') result = this.actions.buildBridge(from, to);
      else if (this.mode === 'tunnel') result = this.actions.buildTunnel(from, to);
      else if (this.mode === 'station') {
        result = this.actions.buildStation({
          tile: from,
          orientation: this.orientation,
          bays: this.bays,
        });
      } else result = this.actions.buildDepot({ tile: from });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      this.lastError = result.error ?? 'Rail build failed.';
      return { ok: false, error: this.lastError };
    }
    this.lastError = null;
    return {
      ...result,
      ok: true,
      cost: result.cost ?? ghost.cost,
      tiles: ghost.footprint.map(copyTile),
    };
  }
}

export function createRailBuildTool(
  actions: RailBuildActions,
  options: RailBuildToolOptions = {},
): RailBuildTool {
  return new RailBuildTool(actions, options);
}
