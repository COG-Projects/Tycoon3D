import {
  ROAD_TOOL_INFO,
  ROAD_TOOL_MODES,
  applyRoadTool,
  previewRoadTool,
  type RoadToolActionName,
  type RoadToolActions,
  type RoadToolApplyResult,
  type RoadToolMode,
  type RoadToolPreview,
} from '../../sim/roads/buildTools';
import type { GameState, TileCoord } from '../../sim/types';
import {
  TERRAFORM_RULES,
  previewLevel,
  previewLower,
  previewRaise,
  terraformLevel,
  terraformLower,
  terraformRaise,
  type TerraformAction,
  type TerraformHost,
  type TerraformPreview,
  type TerraformResult,
} from '../../sim/world/actions';
import { formatMoney } from '../core/widgets';

// UI-002 build tools panel: road, ramp, bridge, tunnel and terraform modes.
// Plain TypeScript and DOM APIs only, no Three.js. The panel shows the ghost cost and
// validity with a clear reason before the player commits. Road modes reuse RD-012
// preview/apply helpers. Terraform mode reuses WLD-008 preview/action helpers.

export type BuildToolMode = RoadToolMode | 'terraform';

export const BUILD_TOOL_MODES: readonly BuildToolMode[] = Object.freeze([
  ...ROAD_TOOL_MODES,
  'terraform',
]);

export const TERRAFORM_TOOL_ACTIONS: readonly TerraformAction[] = Object.freeze([
  'raise',
  'lower',
  'level',
]);

export interface BuildToolInfo {
  readonly mode: BuildToolMode;
  readonly label: string;
  readonly hint: string;
}

export interface TerraformToolInfo {
  readonly action: TerraformAction;
  readonly label: string;
  readonly hint: string;
}

export const TERRAFORM_TOOL_INFO: Readonly<Record<TerraformAction, TerraformToolInfo>> = Object.freeze({
  raise: Object.freeze({
    action: 'raise',
    label: 'Raise',
    hint: 'Raise the tile by one height level.',
  }),
  lower: Object.freeze({
    action: 'lower',
    label: 'Lower',
    hint: 'Lower the tile by one height level.',
  }),
  level: Object.freeze({
    action: 'level',
    label: 'Level',
    hint: 'Set the tile to the target height.',
  }),
});

export const BUILD_TOOL_INFO: Readonly<Record<BuildToolMode, BuildToolInfo>> = Object.freeze({
  road: Object.freeze({
    mode: 'road',
    label: ROAD_TOOL_INFO.road.label,
    hint: ROAD_TOOL_INFO.road.hint,
  }),
  ramp: Object.freeze({
    mode: 'ramp',
    label: ROAD_TOOL_INFO.ramp.label,
    hint: ROAD_TOOL_INFO.ramp.hint,
  }),
  bridge: Object.freeze({
    mode: 'bridge',
    label: ROAD_TOOL_INFO.bridge.label,
    hint: ROAD_TOOL_INFO.bridge.hint,
  }),
  tunnel: Object.freeze({
    mode: 'tunnel',
    label: ROAD_TOOL_INFO.tunnel.label,
    hint: ROAD_TOOL_INFO.tunnel.hint,
  }),
  terraform: Object.freeze({
    mode: 'terraform',
    label: 'Terraform',
    hint: 'Pick a tile to raise, lower or level. Cost and validity show before you commit.',
  }),
});

export function isBuildToolMode(value: unknown): value is BuildToolMode {
  return typeof value === 'string' && (BUILD_TOOL_MODES as readonly string[]).includes(value);
}

export function isTerraformToolAction(value: unknown): value is TerraformAction {
  return typeof value === 'string' && (TERRAFORM_TOOL_ACTIONS as readonly string[]).includes(value);
}

export interface BuildGhostView {
  readonly mode: BuildToolMode;
  readonly ok: boolean;
  readonly cost: number;
  readonly label: string;
  readonly error?: string;
  readonly detail: string;
  readonly tiles: readonly TileCoord[];
  readonly action: TerraformAction | RoadToolActionName;
  readonly road?: RoadToolPreview;
  readonly terraform?: TerraformPreview;
}

export interface BuildCommitEvent {
  readonly mode: BuildToolMode;
  readonly action: TerraformAction | RoadToolActionName;
  readonly cost: number;
  readonly tiles: readonly TileCoord[];
  readonly removedRoads: readonly TileCoord[];
  readonly roadEffect?: string;
}

export interface BuildToolsCallbacks {
  onMode?: (mode: BuildToolMode) => void;
  onPreview?: (ghost: BuildGhostView | null) => void;
  onCommit?: (event: BuildCommitEvent) => void;
}

export interface PendingRoadSpan {
  readonly mode: RoadToolMode;
  readonly from: TileCoord;
  readonly to: TileCoord;
}

export interface PendingTerraformTile {
  readonly x: number;
  readonly y: number;
  readonly action: TerraformAction;
  readonly targetHeight: number;
}

export interface BuildToolMessage {
  readonly kind: 'info' | 'error';
  readonly text: string;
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

function roadGhost(preview: RoadToolPreview): BuildGhostView {
  const info = ROAD_TOOL_INFO[preview.mode];
  const tiles = preview.tiles ?? [];
  if (preview.ok) {
    const cost = preview.cost ?? 0;
    const tileCount = tiles.length;
    return Object.freeze({
      mode: preview.mode,
      ok: true,
      cost,
      label: `${info.label} ready: ${formatMoney(cost)}`,
      detail: `${tileCount} tile${tileCount === 1 ? '' : 's'} · ${info.hint}`,
      tiles: Object.freeze(tiles.map(copyTile)),
      action: preview.action,
      road: preview,
    });
  }
  const error = preview.error ?? 'Cannot build this span.';
  return Object.freeze({
    mode: preview.mode,
    ok: false,
    cost: 0,
    label: error,
    error,
    detail: info.hint,
    tiles: Object.freeze([]),
    action: preview.action,
    road: preview,
  });
}

function terraformGhost(
  preview: TerraformPreview,
  action: TerraformAction,
): BuildGhostView {
  const info = TERRAFORM_TOOL_INFO[action];
  const tiles = preview.removedRoads.map(copyTile);
  if (preview.ok) {
    const removed = tiles.length;
    let detail = `${preview.fromHeight} → ${preview.toHeight} · ${info.hint}`;
    if (preview.roadEffect === 'removed') {
      detail = `${removed} road tile${removed === 1 ? '' : 's'} removed · ${detail}`;
    } else if (preview.roadEffect === 'kept') {
      detail = `Roads kept · ${detail}`;
    }
    return Object.freeze({
      mode: 'terraform',
      ok: true,
      cost: preview.cost,
      label: `${info.label} ready: ${formatMoney(preview.cost)}`,
      detail,
      tiles: Object.freeze(tiles),
      action,
      terraform: preview,
    });
  }
  const error = preview.error ?? 'Cannot terraform this tile.';
  return Object.freeze({
    mode: 'terraform',
    ok: false,
    cost: 0,
    label: error,
    error,
    detail: `${preview.fromHeight} → ${preview.toHeight} · ${info.hint}`,
    tiles: Object.freeze(tiles),
    action,
    terraform: preview,
  });
}

export class BuildToolsPanel {
  private readonly callbacks: BuildToolsCallbacks;
  private mode: BuildToolMode = 'road';
  private ghost: BuildGhostView | null = null;
  private message: BuildToolMessage | null = null;
  private pendingRoad: PendingRoadSpan | null = null;
  private pendingTerraform: PendingTerraformTile | null = null;
  private terraformAction: TerraformAction = 'raise';
  private targetHeight = 1;

  private root: HTMLElement | null = null;
  private modeButtons: HTMLButtonElement[] = [];
  private terraformPanel: HTMLElement | null = null;
  private terraformButtons: HTMLButtonElement[] = [];
  private targetInput: HTMLInputElement | null = null;
  private statusEl: HTMLElement | null = null;
  private detailEl: HTMLElement | null = null;

  constructor(callbacks: BuildToolsCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Build tools panel needs a root element.');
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
    if (this.root) this.root.replaceChildren();
    this.root = null;
    this.modeButtons = [];
    this.terraformPanel = null;
    this.terraformButtons = [];
    this.targetInput = null;
    this.statusEl = null;
    this.detailEl = null;
  }

  private buildDom(): void {
    const container = el('div', 'build-tools');

    const modes = el('div', 'build-tool-modes');
    this.modeButtons = [];
    for (const mode of BUILD_TOOL_MODES) {
      const info = BUILD_TOOL_INFO[mode];
      const button = el('button', 'build-tool-btn');
      button.type = 'button';
      button.dataset.mode = mode;
      button.textContent = info.label;
      button.title = info.hint;
      button.addEventListener('click', () => {
        this.setMode(mode);
      });
      modes.append(button);
      this.modeButtons.push(button);
    }

    const terraform = el('div', 'terraform-options');
    const actionRow = el('div', 'terraform-actions');
    this.terraformButtons = [];
    for (const action of TERRAFORM_TOOL_ACTIONS) {
      const info = TERRAFORM_TOOL_INFO[action];
      const button = el('button', 'terraform-action-btn');
      button.type = 'button';
      button.dataset.terraformAction = action;
      button.textContent = info.label;
      button.title = info.hint;
      button.addEventListener('click', () => {
        this.setTerraformAction(action);
      });
      actionRow.append(button);
      this.terraformButtons.push(button);
    }
    const targetField = el('label', 'terraform-target-field');
    const targetLabel = el('span', 'terraform-target-label');
    targetLabel.textContent = 'Target height';
    const targetInput = el('input', 'terraform-target');
    targetInput.type = 'number';
    targetInput.dataset.role = 'target-height';
    targetInput.min = String(TERRAFORM_RULES.minHeight);
    targetInput.max = String(TERRAFORM_RULES.maxHeight);
    targetInput.step = '1';
    targetInput.value = String(this.targetHeight);
    targetInput.addEventListener('change', () => {
      const value = Number(targetInput.value);
      if (!this.setTargetHeight(value) && this.targetInput) {
        this.targetInput.value = String(this.targetHeight);
      }
    });
    this.targetInput = targetInput;
    targetField.append(targetLabel, targetInput);
    terraform.append(actionRow, targetField);
    this.terraformPanel = terraform;

    const status = el('div', 'build-tool-status');
    status.dataset.role = 'status';
    const detail = el('div', 'build-tool-detail');
    detail.dataset.role = 'detail';
    this.statusEl = status;
    this.detailEl = detail;

    container.append(modes, terraform, status, detail);
    this.root?.append(container);
  }

  getMode(): BuildToolMode {
    return this.mode;
  }

  getGhost(): BuildGhostView | null {
    return this.ghost;
  }

  getMessage(): BuildToolMessage | null {
    return this.message ? { ...this.message } : null;
  }

  getTerraformAction(): TerraformAction {
    return this.terraformAction;
  }

  getTargetHeight(): number {
    return this.targetHeight;
  }

  getPendingRoad(): PendingRoadSpan | null {
    return this.pendingRoad ? { mode: this.pendingRoad.mode, from: copyTile(this.pendingRoad.from), to: copyTile(this.pendingRoad.to) } : null;
  }

  getPendingTerraform(): PendingTerraformTile | null {
    return this.pendingTerraform ? { ...this.pendingTerraform } : null;
  }

  // Switch between road, ramp, bridge, tunnel and terraform modes.
  setMode(mode: unknown): boolean {
    if (!isBuildToolMode(mode)) return false;
    if (mode === this.mode) return true;
    this.mode = mode;
    this.clearState();
    this.refresh();
    this.callbacks.onMode?.(mode);
    this.callbacks.onPreview?.(null);
    return true;
  }

  // Pick the terraform action: raise, lower or level.
  setTerraformAction(action: unknown): boolean {
    if (!isTerraformToolAction(action)) return false;
    if (action === this.terraformAction) return true;
    this.terraformAction = action;
    this.ghost = null;
    this.message = null;
    this.pendingTerraform = null;
    this.refresh();
    this.callbacks.onPreview?.(null);
    return true;
  }

  // Target height for the level terraform action.
  setTargetHeight(height: unknown): boolean {
    if (
      typeof height !== 'number' ||
      !Number.isInteger(height) ||
      height < TERRAFORM_RULES.minHeight ||
      height > TERRAFORM_RULES.maxHeight
    ) {
      return false;
    }
    if (height === this.targetHeight) {
      this.refresh();
      return true;
    }
    this.targetHeight = height;
    this.ghost = null;
    this.message = null;
    this.pendingTerraform = null;
    this.refresh();
    this.callbacks.onPreview?.(null);
    return true;
  }

  // Show the road ghost for a span in the current road mode. Null clears it.
  setRoadGhost(
    state: GameState | null,
    from: TileCoord | null,
    to: TileCoord | null,
  ): BuildGhostView | null {
    if (this.mode === 'terraform') return null;
    if (!state || !from || !to) {
      this.ghost = null;
      this.pendingRoad = null;
      this.message = null;
      this.refresh();
      this.callbacks.onPreview?.(null);
      return null;
    }
    const preview = previewRoadTool(state, this.mode, from, to);
    this.pendingRoad = {
      mode: this.mode,
      from: copyTile(preview.from ?? from),
      to: copyTile(preview.to ?? to),
    };
    this.ghost = roadGhost(preview);
    this.message = null;
    this.refresh();
    this.callbacks.onPreview?.(this.ghost);
    return this.ghost;
  }

  // Validate and commit the pending road span through the real road build actions.
  commitRoad(state: GameState, actions: RoadToolActions): RoadToolApplyResult {
    const span = this.pendingRoad;
    if (!span || this.mode === 'terraform' || this.mode !== span.mode) {
      const error = 'Set a road span first.';
      this.setError(error);
      return Object.freeze({ ok: false, mode: span?.mode ?? (this.mode === 'terraform' ? 'road' : this.mode), error });
    }
    const result = applyRoadTool(state, span.mode, span.from, span.to, actions);
    if (!result.ok) {
      this.setError(result.error ?? 'Cannot build this road.');
      return result;
    }
    const cost = result.cost ?? this.ghost?.cost ?? 0;
    const info = ROAD_TOOL_INFO[span.mode];
    const tiles = this.ghost?.tiles ?? [];
    this.ghost = null;
    this.pendingRoad = null;
    this.message = { kind: 'info', text: `Built ${info.label.toLowerCase()} for ${formatMoney(cost)}.` };
    this.refresh();
    this.callbacks.onPreview?.(null);
    this.callbacks.onCommit?.({
      mode: span.mode,
      action: info.action,
      cost,
      tiles,
      removedRoads: [],
    });
    return result;
  }

  // Show the terraform ghost for a tile in the current terraform action.
  setTerraformGhost(host: TerraformHost | null, x: number, y: number): BuildGhostView | null {
    if (this.mode !== 'terraform') return null;
    if (!host || !Number.isInteger(x) || !Number.isInteger(y)) {
      this.ghost = null;
      this.pendingTerraform = null;
      this.message = null;
      this.refresh();
      this.callbacks.onPreview?.(null);
      return null;
    }
    let preview: TerraformPreview;
    if (this.terraformAction === 'raise') preview = previewRaise(host, x, y);
    else if (this.terraformAction === 'lower') preview = previewLower(host, x, y);
    else preview = previewLevel(host, x, y, this.targetHeight);
    this.pendingTerraform = {
      x,
      y,
      action: this.terraformAction,
      targetHeight: this.targetHeight,
    };
    this.ghost = terraformGhost(preview, this.terraformAction);
    this.message = null;
    this.refresh();
    this.callbacks.onPreview?.(this.ghost);
    return this.ghost;
  }

  // Commit the pending terraform tile through the real WLD-008 action helpers.
  commitTerraform(host: TerraformHost | null): TerraformResult {
    const pending = this.pendingTerraform;
    if (!host || !pending || this.mode !== 'terraform') {
      const error = 'Set a terraform tile first.';
      this.setError(error);
      return Object.freeze({ ok: false, error });
    }
    let result: TerraformResult;
    if (pending.action === 'raise') result = terraformRaise(host, pending.x, pending.y);
    else if (pending.action === 'lower') result = terraformLower(host, pending.x, pending.y);
    else result = terraformLevel(host, pending.x, pending.y, pending.targetHeight);
    if (!result.ok) {
      this.setError(result.error ?? 'Terraform action failed.');
      return result;
    }
    const info = TERRAFORM_TOOL_INFO[pending.action];
    const removedRoads = result.removedRoads ?? [];
    const removed = removedRoads.length;
    const cost = result.cost ?? 0;
    const tiles = this.ghost?.tiles ?? [];
    const roadEffect = this.ghost?.terraform?.roadEffect;
    this.ghost = null;
    this.pendingTerraform = null;
    this.message = {
      kind: 'info',
      text:
        `${info.label} done for ${formatMoney(cost)}.` +
        (removed > 0 ? ` Removed ${removed} road tile${removed === 1 ? '' : 's'}.` : ''),
    };
    this.refresh();
    this.callbacks.onPreview?.(null);
    this.callbacks.onCommit?.({
      mode: 'terraform',
      action: pending.action,
      cost,
      tiles,
      removedRoads: removedRoads.map(copyTile),
      roadEffect,
    });
    return result;
  }

  clearGhost(): void {
    this.clearState();
    this.refresh();
    this.callbacks.onPreview?.(null);
  }

  getStatusText(): string {
    if (this.message) return this.message.text;
    if (this.ghost) return this.ghost.label;
    return BUILD_TOOL_INFO[this.mode].hint;
  }

  getDetailText(): string {
    if (this.ghost) return this.ghost.detail;
    if (this.mode === 'terraform') return TERRAFORM_TOOL_INFO[this.terraformAction].hint;
    return '';
  }

  private clearState(): void {
    this.ghost = null;
    this.message = null;
    this.pendingRoad = null;
    this.pendingTerraform = null;
  }

  private setError(error: string): void {
    this.ghost = null;
    this.pendingRoad = null;
    this.pendingTerraform = null;
    this.message = { kind: 'error', text: error };
    this.refresh();
  }

  private refresh(): void {
    for (const button of this.modeButtons) {
      const active = button.dataset.mode === this.mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (this.terraformPanel) {
      this.terraformPanel.classList.toggle('hidden', this.mode !== 'terraform');
    }
    for (const button of this.terraformButtons) {
      const active = button.dataset.terraformAction === this.terraformAction;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (this.targetInput) {
      this.targetInput.value = String(this.targetHeight);
      this.targetInput.disabled = this.terraformAction !== 'level';
    }
    if (this.statusEl) {
      const state = this.message
        ? this.message.kind
        : this.ghost
          ? this.ghost.ok
            ? 'valid'
            : 'invalid'
          : 'idle';
      this.statusEl.textContent = this.getStatusText();
      this.statusEl.dataset.state = state;
      this.statusEl.classList.toggle('valid', state === 'valid');
      this.statusEl.classList.toggle('invalid', state === 'invalid' || state === 'error');
    }
    if (this.detailEl) {
      this.detailEl.textContent = this.getDetailText();
      this.detailEl.classList.toggle('hidden', this.getDetailText().length === 0);
    }
  }
}

export function createBuildToolsPanel(callbacks: BuildToolsCallbacks = {}): BuildToolsPanel {
  return new BuildToolsPanel(callbacks);
}

export interface LandscapingPanelCallbacks {
  onAction?: (action: TerraformAction) => void;
  onTargetHeight?: (height: number) => void;
}

function terraformPreviewFor(
  host: TerraformHost,
  action: TerraformAction,
  x: number,
  y: number,
  targetHeight: number,
): TerraformPreview {
  if (action === 'raise') return previewRaise(host, x, y);
  if (action === 'lower') return previewLower(host, x, y);
  return previewLevel(host, x, y, targetHeight);
}

// UI-083 live Landscaping panel: Raise, Lower and Level with a target height field. It shows
// the UI-065 terraform preview cost and blocked reason for the hovered tile before a click.
export class LandscapingPanel {
  private readonly callbacks: LandscapingPanelCallbacks;
  private action: TerraformAction = 'raise';
  private targetHeight = 1;
  private preview: TerraformPreview | null = null;
  private message: BuildToolMessage | null = null;
  private root: HTMLElement | null = null;
  private actionButtons: HTMLButtonElement[] = [];
  private targetInput: HTMLInputElement | null = null;
  private statusEl: HTMLElement | null = null;
  private detailEl: HTMLElement | null = null;

  constructor(callbacks: LandscapingPanelCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Landscaping panel needs a root element.');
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
    if (this.root) this.root.replaceChildren();
    this.root = null;
    this.actionButtons = [];
    this.targetInput = null;
    this.statusEl = null;
    this.detailEl = null;
  }

  private buildDom(): void {
    const container = el('div', 'build-tools landscaping-tools');
    const actionRow = el('div', 'terraform-actions');
    this.actionButtons = [];
    for (const action of TERRAFORM_TOOL_ACTIONS) {
      const info = TERRAFORM_TOOL_INFO[action];
      const button = el('button', 'terraform-action-btn');
      button.type = 'button';
      button.dataset.landscapingAction = action;
      button.textContent = info.label;
      button.title = info.hint;
      button.addEventListener('click', () => {
        this.setAction(action);
      });
      actionRow.append(button);
      this.actionButtons.push(button);
    }
    const targetField = el('label', 'terraform-target-field');
    const targetLabel = el('span', 'terraform-target-label');
    targetLabel.textContent = 'Target height';
    const targetInput = el('input', 'terraform-target');
    targetInput.type = 'number';
    targetInput.dataset.role = 'target-height';
    targetInput.min = String(TERRAFORM_RULES.minHeight);
    targetInput.max = String(TERRAFORM_RULES.maxHeight);
    targetInput.step = '1';
    targetInput.value = String(this.targetHeight);
    targetInput.addEventListener('change', () => {
      const value = Number(targetInput.value);
      if (!this.setTargetHeight(value) && this.targetInput) {
        this.targetInput.value = String(this.targetHeight);
      }
    });
    this.targetInput = targetInput;
    targetField.append(targetLabel, targetInput);
    const status = el('div', 'build-tool-status');
    status.dataset.role = 'status';
    const detail = el('div', 'build-tool-detail');
    detail.dataset.role = 'detail';
    this.statusEl = status;
    this.detailEl = detail;
    container.append(actionRow, targetField, status, detail);
    this.root?.append(container);
  }

  getAction(): TerraformAction {
    return this.action;
  }

  getTargetHeight(): number {
    return this.targetHeight;
  }

  getPreview(): TerraformPreview | null {
    return this.preview;
  }

  getMessage(): BuildToolMessage | null {
    return this.message ? { ...this.message } : null;
  }

  setAction(action: unknown): boolean {
    if (!isTerraformToolAction(action)) return false;
    if (action === this.action) return true;
    this.action = action;
    this.preview = null;
    this.message = null;
    this.refresh();
    this.callbacks.onAction?.(action);
    return true;
  }

  setTargetHeight(height: unknown): boolean {
    if (
      typeof height !== 'number' ||
      !Number.isInteger(height) ||
      height < TERRAFORM_RULES.minHeight ||
      height > TERRAFORM_RULES.maxHeight
    ) {
      return false;
    }
    if (height === this.targetHeight) {
      this.refresh();
      return true;
    }
    this.targetHeight = height;
    this.preview = null;
    this.message = null;
    this.refresh();
    this.callbacks.onTargetHeight?.(height);
    return true;
  }

  // Preview the terraform cost and blocked reason for the hovered tile before a click.
  showPreview(host: TerraformHost | null, x: number, y: number): TerraformPreview | null {
    if (!host || !Number.isInteger(x) || !Number.isInteger(y)) {
      this.preview = null;
      this.message = null;
      this.refresh();
      return null;
    }
    this.preview = terraformPreviewFor(host, this.action, x, y, this.targetHeight);
    this.message = null;
    this.refresh();
    return this.preview;
  }

  clearPreview(): void {
    this.preview = null;
    this.message = null;
    this.refresh();
  }

  setMessage(kind: 'info' | 'error', text: string): void {
    this.message = { kind, text };
    this.refresh();
  }

  reset(): void {
    this.action = 'raise';
    this.targetHeight = 1;
    this.preview = null;
    this.message = null;
    this.refresh();
  }

  getStatusText(): string {
    if (this.message) return this.message.text;
    if (this.preview) {
      if (this.preview.ok) {
        return `${TERRAFORM_TOOL_INFO[this.preview.action].label} ready: ${formatMoney(this.preview.cost)}`;
      }
      return this.preview.error ?? 'Cannot terraform this tile.';
    }
    return TERRAFORM_TOOL_INFO[this.action].hint;
  }

  getDetailText(): string {
    const preview = this.preview;
    if (!preview) return '';
    const info = TERRAFORM_TOOL_INFO[preview.action];
    const removed = preview.removedRoads.length;
    let detail = `${preview.fromHeight} → ${preview.toHeight} · ${info.hint}`;
    if (preview.roadEffect === 'removed') {
      detail = `${removed} road tile${removed === 1 ? '' : 's'} removed · ${detail}`;
    } else if (preview.roadEffect === 'kept') {
      detail = `Roads kept · ${detail}`;
    }
    return detail;
  }

  private refresh(): void {
    for (const button of this.actionButtons) {
      const active = button.dataset.landscapingAction === this.action;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (this.targetInput) {
      this.targetInput.value = String(this.targetHeight);
      this.targetInput.disabled = this.action !== 'level';
    }
    if (this.statusEl) {
      const state = this.message
        ? this.message.kind
        : this.preview
          ? this.preview.ok
            ? 'valid'
            : 'invalid'
          : 'idle';
      this.statusEl.textContent = this.getStatusText();
      this.statusEl.dataset.state = state;
      this.statusEl.classList.toggle('valid', state === 'valid');
      this.statusEl.classList.toggle('invalid', state === 'invalid' || state === 'error');
    }
    if (this.detailEl) {
      const detail = this.getDetailText();
      this.detailEl.textContent = detail;
      this.detailEl.classList.toggle('hidden', detail.length === 0);
    }
  }
}

export function createLandscapingPanel(callbacks: LandscapingPanelCallbacks = {}): LandscapingPanel {
  return new LandscapingPanel(callbacks);
}
