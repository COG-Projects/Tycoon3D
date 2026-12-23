import {
  ROAD_TOOL_INFO,
  ROAD_TOOL_MODES,
  applyRoadTool,
  createRoadToolState,
  isRoadToolMode,
  pickRoadToolTile,
  previewRoadTool,
  type RoadToolActionName,
  type RoadToolActions,
  type RoadToolApplyResult,
  type RoadToolMode,
  type RoadToolPick,
  type RoadToolPreview,
  type RoadToolState,
} from '../../sim/roads/buildTools';
import type { GameState, TileCoord } from '../../sim/types';
import { formatMoney } from '../core/widgets';

// RD-012 road build tools panel with UI-067 build tool callbacks.
//
// Small HUD panel with one button per road build mode (road, ramp, bridge, tunnel) and a
// status line that shows the ghost cost and validity for the current span, or the clear
// reason why the span is invalid before the player clicks. pick() runs the same start and
// end tile flow as the live road tool and applies the span through the RoadToolActions
// callbacks (buildRoadLine, buildBridge, buildTunnel). The panel only reads the preview
// data and calls callbacks; state changes stay in the action callbacks.
// Plain TypeScript and DOM APIs only, no Three.js.

export interface RoadToolCommitEvent {
  readonly ok: true;
  readonly mode: RoadToolMode;
  readonly action: RoadToolActionName;
  readonly cost: number;
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly tiles: readonly TileCoord[];
}

export interface RoadToolsCallbacks {
  onMode?: (mode: RoadToolMode) => void;
  onPreview?: (preview: RoadToolPreview | null) => void;
  onCommit?: (event: RoadToolCommitEvent) => void;
}

export interface RoadToolPickResult {
  readonly complete: boolean;
  readonly preview: RoadToolPreview | null;
  readonly result?: RoadToolApplyResult;
  readonly error?: string;
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export class RoadToolsPanel {
  private readonly callbacks: RoadToolsCallbacks;
  private mode: RoadToolMode = 'road';
  private preview: RoadToolPreview | null = null;
  private anchor: TileCoord | null = null;
  private message: string | null = null;
  private messageIsError = false;

  private root: HTMLElement | null = null;
  private buttons: HTMLButtonElement[] = [];
  private statusEl: HTMLElement | null = null;

  constructor(callbacks: RoadToolsCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Road tools panel needs a root element.');
    }
    if (this.root === root) {
      this.refresh();
      return;
    }
    if (this.root) this.unmount();
    this.root = root;
    this.buildDom();
    this.refresh();
  }

  unmount(): void {
    const root = this.root;
    if (root) root.replaceChildren();
    this.root = null;
    this.buttons = [];
    this.statusEl = null;
  }

  private buildDom(): void {
    const container = el('div', 'road-tools');
    const row = el('div', 'road-tool-modes');
    this.buttons = [];
    for (const mode of ROAD_TOOL_MODES) {
      const info = ROAD_TOOL_INFO[mode];
      const button = el('button', 'road-tool-btn');
      button.type = 'button';
      button.dataset.mode = mode;
      button.textContent = info.label;
      button.title = info.hint;
      button.addEventListener('click', () => {
        this.setMode(mode);
      });
      row.append(button);
      this.buttons.push(button);
    }
    const status = el('div', 'road-tool-status');
    container.append(row, status);
    this.statusEl = status;
    this.root?.append(container);
  }

  getMode(): RoadToolMode {
    return this.mode;
  }

  getPreview(): RoadToolPreview | null {
    return this.preview;
  }

  getAnchor(): TileCoord | null {
    return this.anchor ? copyTile(this.anchor) : null;
  }

  getMessage(): string | null {
    return this.message;
  }

  // Switch the build mode. A mode change clears the start tile, ghost and message and tells
  // the caller.
  setMode(mode: RoadToolMode): boolean {
    if (!isRoadToolMode(mode)) return false;
    if (mode === this.mode) return true;
    this.mode = mode;
    this.anchor = null;
    this.preview = null;
    this.message = null;
    this.messageIsError = false;
    this.refresh();
    this.callbacks.onMode?.(mode);
    this.callbacks.onPreview?.(null);
    return true;
  }

  // Cancel a pending start tile and clear the ghost. Returns true when something changed.
  cancel(): boolean {
    if (this.anchor === null && this.preview === null && this.message === null) return false;
    this.anchor = null;
    this.preview = null;
    this.message = null;
    this.messageIsError = false;
    this.refresh();
    this.callbacks.onPreview?.(null);
    return true;
  }

  // Show the ghost for an explicit span. Null clears the ghost. A pending start tile from
  // pick() is cleared; use hover() to keep the anchored pick flow. Returns the preview.
  setGhost(
    state: GameState | null,
    from: TileCoord | null,
    to: TileCoord | null,
  ): RoadToolPreview | null {
    this.anchor = null;
    this.message = null;
    this.messageIsError = false;
    if (!state || !from || !to) {
      this.preview = null;
    } else {
      this.preview = previewRoadTool(state, this.mode, from, to);
    }
    this.refresh();
    this.callbacks.onPreview?.(this.preview);
    return this.preview;
  }

  // Update the ghost while the pointer moves after the first pick. The preview runs from
  // the start tile to the hovered tile through the RD-012 build tool callbacks. Without a
  // start tile the ghost clears and the status returns to the mode hint.
  hover(state: GameState | null, tile: TileCoord | null): RoadToolPreview | null {
    if (!state || !tile || !this.anchor) {
      if (this.preview === null && this.message === null) return null;
      this.preview = null;
      this.message = null;
      this.messageIsError = false;
      this.refresh();
      this.callbacks.onPreview?.(null);
      return null;
    }
    return this.showPreview(state, this.anchor, tile);
  }

  // Pick one tile through the RD-012 tool state machine: the first pick sets the start
  // tile, the second pick previews the span and applies it through the build tool
  // callbacks. A failed span leaves the state untouched and returns the clear reason. An
  // invalid tile is ignored like pickRoadToolTile and keeps a pending start tile.
  pick(
    state: GameState | null,
    tile: TileCoord | null,
    actions: RoadToolActions | null = null,
  ): RoadToolPickResult {
    if (!state || !tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) {
      return { complete: false, preview: null, error: 'Road ends must be on the map.' };
    }
    // pickRoadToolTile ignores invalid tiles; the guard above only reports the reason.
    const toolState: RoadToolState = this.anchor
      ? { mode: this.mode, from: copyTile(this.anchor) }
      : createRoadToolState(this.mode);
    const picked: RoadToolPick = pickRoadToolTile(toolState, tile);
    if (!picked.complete) {
      this.anchor = picked.state.from ? copyTile(picked.state.from) : null;
      this.preview = null;
      this.message = null;
      this.messageIsError = false;
      this.refresh();
      this.callbacks.onPreview?.(null);
      return { complete: false, preview: null };
    }
    this.anchor = null;
    const from = picked.from as TileCoord;
    const to = picked.to as TileCoord;
    const preview = this.showPreview(state, from, to);
    if (!preview.ok) {
      return { complete: true, preview, error: preview.error ?? 'Cannot build this span.' };
    }
    const result = this.applyPreview(state, preview, from, to, actions);
    return {
      complete: true,
      preview,
      result,
      ...(result.error ? { error: result.error } : {}),
    };
  }

  // Preview and commit an explicit span in the current mode through the build tool
  // callbacks. Mirrors BuildToolsPanel.commitRoad for callers that keep their own span.
  commit(
    state: GameState | null,
    from: TileCoord | null,
    to: TileCoord | null,
    actions: RoadToolActions | null = null,
  ): RoadToolApplyResult {
    const mode = this.mode;
    if (!state || !from || !to) {
      const error = 'Set a road span first.';
      this.anchor = null;
      this.preview = null;
      this.message = error;
      this.messageIsError = true;
      this.refresh();
      return Object.freeze({ ok: false, mode, error });
    }
    this.anchor = null;
    const preview = this.showPreview(state, from, to);
    if (!preview.ok) {
      return Object.freeze({ ok: false, mode, error: preview.error ?? 'Cannot build this span.' });
    }
    return this.applyPreview(state, preview, from, to, actions);
  }

  getStatusText(): string {
    if (this.message) return this.message;
    const preview = this.preview;
    if (!preview) {
      if (this.anchor) {
        return `Start tile set at (${this.anchor.x}, ${this.anchor.y}). Pick the end tile.`;
      }
      return ROAD_TOOL_INFO[this.mode].hint;
    }
    if (preview.ok) {
      return `${ROAD_TOOL_INFO[preview.mode].label} ready: ${formatMoney(preview.cost ?? 0)}`;
    }
    return preview.error ?? 'Cannot build this span.';
  }

  private showPreview(state: GameState, from: TileCoord, to: TileCoord): RoadToolPreview {
    this.preview = previewRoadTool(state, this.mode, from, to);
    this.message = null;
    this.messageIsError = false;
    this.refresh();
    this.callbacks.onPreview?.(this.preview);
    return this.preview;
  }

  private applyPreview(
    state: GameState,
    preview: RoadToolPreview,
    from: TileCoord,
    to: TileCoord,
    actions: RoadToolActions | null,
  ): RoadToolApplyResult {
    const mode = preview.mode;
    if (!actions || typeof actions !== 'object') {
      const error = 'Road build actions are not available.';
      this.failCommit(error);
      return Object.freeze({ ok: false, mode, error });
    }
    const result = applyRoadTool(state, mode, from, to, actions);
    if (!result.ok) {
      this.failCommit(result.error ?? 'Cannot build this span.');
      return result;
    }
    const info = ROAD_TOOL_INFO[mode];
    const cost = result.cost ?? preview.cost ?? 0;
    const event: RoadToolCommitEvent = Object.freeze({
      ok: true,
      mode,
      action: info.action,
      cost,
      from: Object.freeze(copyTile(from)),
      to: Object.freeze(copyTile(to)),
      tiles: Object.freeze((preview.tiles ?? []).map((tile) => Object.freeze(copyTile(tile)))),
    });
    this.anchor = null;
    this.preview = null;
    this.message = `Built ${info.label.toLowerCase()} for ${formatMoney(cost)}.`;
    this.messageIsError = false;
    this.refresh();
    this.callbacks.onPreview?.(null);
    this.callbacks.onCommit?.(event);
    return result;
  }

  private failCommit(error: string): void {
    this.preview = null;
    this.message = error;
    this.messageIsError = true;
    this.refresh();
    this.callbacks.onPreview?.(null);
  }

  private refresh(): void {
    for (const button of this.buttons) {
      const active = button.dataset.mode === this.mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const status = this.statusEl;
    if (!status) return;
    status.textContent = this.getStatusText();
    status.classList.toggle(
      'invalid',
      (this.preview !== null && !this.preview.ok) || (this.message !== null && this.messageIsError),
    );
    status.classList.toggle('valid', this.preview !== null && this.preview.ok);
  }
}

export function createRoadToolsPanel(callbacks: RoadToolsCallbacks = {}): RoadToolsPanel {
  return new RoadToolsPanel(callbacks);
}
