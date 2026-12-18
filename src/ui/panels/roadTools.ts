import {
  ROAD_TOOL_INFO,
  ROAD_TOOL_MODES,
  isRoadToolMode,
  previewRoadTool,
  type RoadToolMode,
  type RoadToolPreview,
} from '../../sim/roads/buildTools';
import type { GameState, TileCoord } from '../../sim/types';
import { formatMoney } from '../core/widgets';

// RD-012 road build tools panel.
//
// Small HUD panel with one button per road build mode (road, ramp, bridge, tunnel) and a
// status line that shows the ghost cost and validity for the current span, or the clear
// reason why the span is invalid before the player clicks. The panel only reads the
// preview data and calls callbacks; it never changes game state.
// Plain TypeScript and DOM APIs only, no Three.js.

export interface RoadToolsCallbacks {
  onMode?: (mode: RoadToolMode) => void;
  onPreview?: (preview: RoadToolPreview | null) => void;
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

  // Switch the build mode. A mode change clears the ghost and tells the caller.
  setMode(mode: RoadToolMode): boolean {
    if (!isRoadToolMode(mode)) return false;
    if (mode === this.mode) return true;
    this.mode = mode;
    this.preview = null;
    this.refresh();
    this.callbacks.onMode?.(mode);
    this.callbacks.onPreview?.(null);
    return true;
  }

  // Show the ghost for the current span. Null clears the ghost. Returns the preview.
  setGhost(
    state: GameState | null,
    from: TileCoord | null,
    to: TileCoord | null,
  ): RoadToolPreview | null {
    if (!state || !from || !to) {
      this.preview = null;
    } else {
      this.preview = previewRoadTool(state, this.mode, from, to);
    }
    this.refresh();
    this.callbacks.onPreview?.(this.preview);
    return this.preview;
  }

  getStatusText(): string {
    const preview = this.preview;
    if (!preview) return ROAD_TOOL_INFO[this.mode].hint;
    if (preview.ok) {
      return `${ROAD_TOOL_INFO[preview.mode].label} ready: ${formatMoney(preview.cost ?? 0)}`;
    }
    return preview.error ?? 'Cannot build this span.';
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
    status.classList.toggle('invalid', this.preview !== null && !this.preview.ok);
    status.classList.toggle('valid', this.preview !== null && this.preview.ok);
  }
}

export function createRoadToolsPanel(callbacks: RoadToolsCallbacks = {}): RoadToolsPanel {
  return new RoadToolsPanel(callbacks);
}
