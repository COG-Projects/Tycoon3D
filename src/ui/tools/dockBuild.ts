import type { ActionResult, GameState, TileCoord } from '../../sim/types';
import {
  DOCK_KINDS,
  DOCK_KIND_DEFS,
  buildDock,
  dockFootprint,
  isDockKind,
  quoteDockPlacement,
  type DockKind,
} from '../../sim/water/docks';
import { formatMoney } from '../core/widgets';

// UI-017 dock build tools. Plain TypeScript, no Three.js.
//
// Ghost previews use the RD-019 read-only quote helper and show footprint, berth entry,
// water access tiles, depth, bays and cost. Commit goes through the actions host only.

export interface DockBuildGhost {
  readonly kind: DockKind;
  readonly label: string;
  readonly valid: boolean;
  readonly cost: number;
  readonly costLabel: string;
  readonly footprint: readonly TileCoord[];
  readonly tiles: readonly TileCoord[];
  readonly entry: TileCoord | null;
  readonly accessTiles: readonly TileCoord[];
  readonly accessDepth: number;
  readonly berthDepth: number;
  readonly bays: number;
  readonly maxDraft: number;
  readonly reason: string | null;
}

export interface DockBuildResult extends ActionResult {
  readonly cost?: number;
  readonly footprint?: readonly TileCoord[];
}

export interface DockBuildActions {
  buildDock(kind: DockKind, tile: TileCoord, name?: string): DockBuildResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function copyTile(tile: Readonly<TileCoord>): TileCoord {
  return { x: tile.x, y: tile.y };
}

function copyTiles(tiles: readonly Readonly<TileCoord>[] | undefined): TileCoord[] {
  if (!Array.isArray(tiles)) return [];
  const out: TileCoord[] = [];
  for (const tile of tiles) {
    if (tile && Number.isInteger(tile.x) && Number.isInteger(tile.y)) {
      out.push({ x: tile.x, y: tile.y });
    }
  }
  return out;
}

function safeFootprint(kind: DockKind, tile: TileCoord): TileCoord[] {
  try {
    return copyTiles(dockFootprint(kind, tile));
  } catch {
    return [];
  }
}

function invalidGhost(
  kind: DockKind,
  _tile: TileCoord | null,
  reason: string,
  footprint: TileCoord[],
): DockBuildGhost {
  const def = isDockKind(kind) ? DOCK_KIND_DEFS[kind] : null;
  return {
    kind,
    label: def ? def.label : String(kind),
    valid: false,
    cost: 0,
    costLabel: formatMoney(0),
    footprint,
    tiles: footprint.map(copyTile),
    entry: null,
    accessTiles: [],
    accessDepth: 0,
    berthDepth: def ? def.berthDepth : 0,
    bays: def ? def.bays : 0,
    maxDraft: def ? def.maxDraft : 0,
    reason,
  };
}

// Preview one dock placement. Never changes game state.
export function getDockBuildGhost(
  state: GameState,
  kind: DockKind,
  tile: TileCoord | null,
): DockBuildGhost {
  if (!isDockKind(kind)) {
    return invalidGhost(kind, tile, `Unknown dock kind: ${String(kind)}.`, []);
  }
  if (!tile) {
    return invalidGhost(kind, null, 'Choose a tile on the map.', []);
  }
  const anchor = copyTile(tile);
  const footprint = safeFootprint(kind, anchor);
  const quote = quoteDockPlacement(state, kind, anchor);
  if (!quote.ok) {
    return invalidGhost(kind, anchor, quote.error ?? 'Cannot build a dock here.', footprint);
  }
  const tiles = copyTiles(quote.tiles);
  const cost = typeof quote.cost === 'number' ? quote.cost : 0;
  return {
    kind,
    label: quote.label ?? DOCK_KIND_DEFS[kind].label,
    valid: true,
    cost,
    costLabel: formatMoney(cost),
    footprint: tiles,
    tiles: tiles.map(copyTile),
    entry: quote.entry ? copyTile(quote.entry) : null,
    accessTiles: copyTiles(quote.accessTiles),
    accessDepth: quote.accessDepth ?? 0,
    berthDepth: quote.berthDepth ?? DOCK_KIND_DEFS[kind].berthDepth,
    bays: quote.bays ?? DOCK_KIND_DEFS[kind].bays,
    maxDraft: quote.maxDraft ?? DOCK_KIND_DEFS[kind].maxDraft,
    reason: null,
  };
}

// Default actions host: wraps the real RD-019 buildDock action on the given state.
export function createDockBuildActions(state: GameState): DockBuildActions {
  return {
    buildDock(kind, tile, name) {
      try {
        const result = buildDock(state, kind, tile, name !== undefined ? { name } : {});
        if (!result.ok) return { ok: false, error: result.error ?? 'Dock build failed.' };
        return {
          ok: true,
          cost: result.quote?.cost,
          ...(result.quote?.tiles ? { footprint: copyTiles(result.quote.tiles) } : {}),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

// Stateful dock build tool: kind, anchor tile, ghost preview and commit.
export class DockBuildTool {
  private readonly actions: DockBuildActions;
  private kind: DockKind;
  private tile: TileCoord | null = null;
  private label: string | undefined;
  private lastGhost: DockBuildGhost | null = null;
  private lastError: string | null = null;
  private readonly listeners: Array<(ghost: DockBuildGhost | null) => void> = [];

  constructor(actions: DockBuildActions, kind: DockKind = 'river_dock') {
    this.actions = actions;
    this.kind = isDockKind(kind) ? kind : 'river_dock';
  }

  onChange(listener: (ghost: DockBuildGhost | null) => void): void {
    this.listeners.push(listener);
  }

  getKind(): DockKind {
    return this.kind;
  }

  getTile(): TileCoord | null {
    return this.tile ? copyTile(this.tile) : null;
  }

  getError(): string | null {
    return this.lastError;
  }

  getLastGhost(): DockBuildGhost | null {
    return this.lastGhost;
  }

  setKind(kind: DockKind): void {
    if (!isDockKind(kind)) return;
    this.kind = kind;
    this.label = undefined;
    this.lastError = null;
    this.emit();
  }

  setLabel(name: string | undefined): void {
    this.label = name;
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

  getGhost(state: GameState): DockBuildGhost {
    const ghost = getDockBuildGhost(state, this.kind, this.tile);
    this.lastGhost = ghost;
    return ghost;
  }

  // Commit the current ghost through the actions host. Invalid ghosts never reach actions.
  commit(state: GameState): DockBuildResult {
    const ghost = this.getGhost(state);
    if (!ghost.valid) {
      const error = ghost.reason ?? 'Cannot build a dock here.';
      this.lastError = error;
      return { ok: false, error };
    }
    if (!this.tile) {
      this.lastError = 'Choose a tile on the map.';
      return { ok: false, error: this.lastError };
    }
    let result: DockBuildResult;
    try {
      result = this.actions.buildDock(this.kind, copyTile(this.tile), this.label);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      const message =
        isRecord(result) && typeof result.error === 'string' && result.error.trim() !== ''
          ? result.error
          : 'Dock build failed.';
      this.lastError = message;
      return { ok: false, error: message };
    }
    this.lastError = null;
    return {
      ...result,
      ok: true,
      cost: typeof result.cost === 'number' ? result.cost : ghost.cost,
      footprint: ghost.footprint.map(copyTile),
    };
  }
}

export function createDockBuildTool(
  actions: DockBuildActions,
  kind: DockKind = 'river_dock',
): DockBuildTool {
  return new DockBuildTool(actions, kind);
}

export { DOCK_KINDS, DOCK_KIND_DEFS };
export type { DockKind };
