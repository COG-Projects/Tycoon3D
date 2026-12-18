import type { ActionResult, GameState, TileCoord } from '../../sim/types';
import {
  AIRPORT_KIND_DEFS,
  AIRPORT_KINDS,
  airportFootprint,
  buildAirport,
  isAirportKind,
  quoteAirportPlacement,
  type AircraftClass,
  type AirportBuildResult,
  type AirportKind,
} from '../../sim/air/airports';
import { formatMoney } from '../core/widgets';

// UI-018 airport build tools. Plain TypeScript, no Three.js.
//
// The tool previews footprint, flat-land check and cost for each airport type through the
// read-only RD-020 quote helper. Commit sends the request to the actions host only; the tool
// never changes game state itself.

export const AIRPORT_BUILD_MODES = AIRPORT_KINDS;
export type AirportBuildMode = AirportKind;

export interface AirportBuildModeInfo {
  readonly kind: AirportKind;
  readonly label: string;
  readonly hint: string;
  readonly color: string;
}

export const AIRPORT_BUILD_INFO: Readonly<Record<AirportKind, AirportBuildModeInfo>> = Object.freeze({
  airstrip: {
    kind: 'airstrip',
    label: 'Airstrip',
    hint: 'Place a 3x3 flat airstrip for feeder aircraft.',
    color: '#6f8f4f',
  },
  regional: {
    kind: 'regional',
    label: 'Regional Airport',
    hint: 'Place a 5x5 flat airport for feeder and regional aircraft.',
    color: '#4f7f9f',
  },
  international: {
    kind: 'international',
    label: 'International Airport',
    hint: 'Place a 7x7 flat airport for all aircraft classes.',
    color: '#3f5f8f',
  },
  hangar: {
    kind: 'hangar',
    label: 'Hangar',
    hint: 'Place a 2x2 flat hangar to buy, refit and service aircraft.',
    color: '#b33a2f',
  },
});

export function isAirportBuildMode(value: unknown): value is AirportBuildMode {
  return isAirportKind(value);
}

export interface AirportBuildInput {
  readonly kind: AirportKind;
  readonly tile: TileCoord | null;
  readonly name?: string;
}

export interface AirportBuildGhost {
  readonly kind: AirportKind;
  readonly valid: boolean;
  readonly cost: number;
  readonly costLabel: string;
  readonly footprint: readonly TileCoord[];
  readonly tiles: readonly TileCoord[];
  readonly reason: string | null;
  readonly color: string;
  readonly label: string;
  readonly bays: number;
  readonly maxAircraftClass: AircraftClass;
}

export interface AirportBuildActionResult extends ActionResult {
  readonly cost?: number;
  readonly tiles?: readonly TileCoord[];
  readonly airport?: AirportBuildResult['airport'];
}

export interface AirportBuildActions {
  buildAirport(
    kind: AirportKind,
    tile: TileCoord,
    options?: { name?: string },
  ): AirportBuildActionResult;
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

function isWholeTile(tile: unknown): tile is TileCoord {
  return (
    typeof tile === 'object' &&
    tile !== null &&
    Number.isInteger((tile as TileCoord).x) &&
    Number.isInteger((tile as TileCoord).y)
  );
}

function invalidGhost(
  kind: AirportKind,
  reason: string,
  footprint: TileCoord[],
): AirportBuildGhost {
  const def = AIRPORT_KIND_DEFS[kind];
  const info = AIRPORT_BUILD_INFO[kind];
  return {
    kind,
    valid: false,
    cost: 0,
    costLabel: formatMoney(0),
    footprint,
    tiles: footprint.map(copyTile),
    reason,
    color: info.color,
    label: info.label,
    bays: def.bays,
    maxAircraftClass: def.maxAircraftClass,
  };
}

// Best-effort footprint preview when a quote fails before it returns its own tile list.
function previewFootprint(kind: AirportKind, tile: TileCoord | null): TileCoord[] {
  if (!isAirportKind(kind) || !isWholeTile(tile)) return [];
  return airportFootprint(kind, tile).map(copyTile);
}

// Build a ghost preview from the read-only RD-020 airport quote helper.
export function getAirportBuildGhost(state: GameState, input: AirportBuildInput): AirportBuildGhost {
  if (!isAirportKind(input?.kind)) {
    return invalidGhost('airstrip', 'Unknown airport build mode.', []);
  }
  const kind = input.kind;
  const tile = input.tile ? copyTile(input.tile) : null;
  if (!tile) return invalidGhost(kind, 'Choose a tile on the map.', []);
  if (!isWholeTile(tile)) return invalidGhost(kind, 'Airport anchor must be a whole tile coordinate.', []);
  const footprint = previewFootprint(kind, tile);
  const quote = quoteAirportPlacement(
    state,
    kind,
    tile,
    input.name !== undefined ? { name: input.name } : {},
  );
  const tiles = copyTiles(quote.tiles);
  if (!quote.ok || quote.cost === undefined) {
    return invalidGhost(kind, quote.error ?? 'Cannot build this airport here.', footprint);
  }
  const def = AIRPORT_KIND_DEFS[kind];
  const info = AIRPORT_BUILD_INFO[kind];
  return {
    kind,
    valid: true,
    cost: quote.cost,
    costLabel: formatMoney(quote.cost),
    footprint: tiles,
    tiles: tiles.map(copyTile),
    reason: null,
    color: info.color,
    label: info.label,
    bays: quote.bays ?? def.bays,
    maxAircraftClass: quote.maxAircraftClass ?? def.maxAircraftClass,
  };
}

// Default actions host: wraps the real RD-020 build action on the given game state.
export function createAirportBuildActions(state: GameState): AirportBuildActions {
  return {
    buildAirport: (kind, tile, options = {}) => {
      const result = buildAirport(state, kind, tile, options);
      if (!result.ok) return { ok: false, error: result.error };
      return {
        ok: true,
        cost: result.quote?.cost,
        tiles: copyTiles(result.quote?.tiles),
        airport: result.airport,
      };
    },
  };
}

export interface AirportBuildToolOptions {
  readonly kind?: AirportKind;
  readonly name?: string;
}

// Stateful build tool: kind, anchor tile, ghost preview and commit.
export class AirportBuildTool {
  private readonly actions: AirportBuildActions;
  private kind: AirportKind;
  private tile: TileCoord | null = null;
  private name: string | undefined;
  private lastGhost: AirportBuildGhost | null = null;
  private lastError: string | null = null;
  private readonly listeners: Array<(ghost: AirportBuildGhost | null) => void> = [];

  constructor(actions: AirportBuildActions, options: AirportBuildToolOptions = {}) {
    this.actions = actions;
    this.kind = isAirportKind(options.kind) ? options.kind : 'airstrip';
    this.name = typeof options.name === 'string' ? options.name : undefined;
  }

  onChange(listener: (ghost: AirportBuildGhost | null) => void): void {
    this.listeners.push(listener);
  }

  getKind(): AirportKind {
    return this.kind;
  }

  getTile(): TileCoord | null {
    return this.tile ? copyTile(this.tile) : null;
  }

  getName(): string | undefined {
    return this.name;
  }

  getError(): string | null {
    return this.lastError;
  }

  getLastGhost(): AirportBuildGhost | null {
    return this.lastGhost;
  }

  setKind(kind: AirportKind): void {
    if (!isAirportKind(kind)) return;
    this.kind = kind;
    this.lastError = null;
    this.emit();
  }

  setName(name: string | undefined): void {
    this.name = typeof name === 'string' && name.trim().length > 0 ? name : undefined;
    this.lastError = null;
    this.emit();
  }

  setTile(tile: TileCoord | null): void {
    this.tile = tile ? copyTile(tile) : null;
    this.lastError = null;
    this.emit();
  }

  private emit(): void {
    this.lastGhost = null;
    for (const listener of this.listeners) listener(null);
  }

  getGhost(state: GameState): AirportBuildGhost {
    const ghost = getAirportBuildGhost(state, {
      kind: this.kind,
      tile: this.tile,
      ...(this.name !== undefined ? { name: this.name } : {}),
    });
    this.lastGhost = ghost;
    return ghost;
  }

  // Commit the current ghost through the actions host. Invalid ghosts and action failures
  // return an error and are kept in lastError for the panel.
  commit(state: GameState): AirportBuildActionResult {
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
    let result: AirportBuildActionResult;
    try {
      result = this.actions.buildAirport(
        this.kind,
        copyTile(this.tile),
        this.name !== undefined ? { name: this.name } : {},
      );
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      this.lastError = result.error ?? 'Airport build failed.';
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

export function createAirportBuildTool(
  actions: AirportBuildActions,
  options: AirportBuildToolOptions = {},
): AirportBuildTool {
  return new AirportBuildTool(actions, options);
}
