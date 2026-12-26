import {
  MAP_GENERATORS,
  isMapGeneratorId,
  type MapGeneratorId,
} from '../../data/maps/generators';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
  type DifficultyLevel,
  type DifficultyProfile,
} from '../../data/economy/difficulty';
import {
  MAP_PICKER_CELL_LABELS,
  MAP_PICKER_SEED_MAX,
  MAP_SIZE_CHOICES,
  buildMapPickerPreview,
  createRandomMapPickerSeed,
  formatMapPickerSeed,
  getMapGeneratorChoice,
  isMapSizeSetting,
  isValidPickerSeed,
  nextMapGeneratorId,
  nextMapSize,
  parseMapPickerSeedInput,
  sanitizeMapPickerSelection,
  seedRangeError,
  stepMapPickerSeed,
  validateMapPickerSelection,
  type MapPickerCellKind,
  type MapPickerPreview,
  type MapPickerSelection,
} from '../../data/maps/picker';
import {
  FIVE_PLUS_SANDBOX_IDS,
  FIVE_PLUS_SANDBOX_SCENARIOS,
  SANDBOX_SCENARIO_ID,
  type FivePlusSandboxId,
} from '../../data/scenarios/five';
import type { ScenarioDef, ScenarioGoalDef } from '../../data/scenarios/framework';
import { MAP_SIZES, type MapSizeSetting } from '../../data/settings';

// WLD-004 seed preview and map picker panel.
//
// New game screen panel that lets the player pick a generator, map size and seed and shows a
// small deterministic map summary and 16 x 16 height thumbnail before starting. The panel only
// reads picker data and calls callbacks; it never starts a simulation or changes game state.
// Mouse: buttons and click delegation. Keyboard: Tab focuses native buttons/input, arrow keys
// cycle generator (Up/Down) and map size (Left/Right), Up/Down on the seed field step the seed
// (Shift = 10), R picks a random seed, Enter starts and Escape cancels.
//
// Plain TypeScript and DOM APIs only, no Three.js.

export interface MapPickerCallbacks {
  onStart?: (selection: MapPickerSelection, preview: MapPickerPreview) => void;
  onCancel?: () => void;
  onChange?: (selection: MapPickerSelection, preview: MapPickerPreview) => void;
}

export interface MapPickerPanelOptions {
  // Partial initial selection; invalid fields fall back to the picker defaults.
  readonly initialSelection?: unknown;
  // Seed source for the Random seed button and R key. Default: Date.now().
  readonly seedSource?: () => number;
}

export interface MapPickerKeyEventLike {
  readonly key?: string;
  readonly code?: string;
  readonly target?: {
    readonly tagName?: string;
    readonly dataset?: Readonly<Record<string, string | undefined>>;
    readonly value?: string;
    readonly disabled?: boolean;
  } | null;
  readonly shiftKey?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function eventKey(event: MapPickerKeyEventLike): string {
  if (typeof event.key === 'string' && event.key.length > 0) return event.key;
  if (typeof event.code === 'string' && event.code.length > 0) return event.code;
  return '';
}

export class MapPickerPanel {
  private readonly callbacks: MapPickerCallbacks;
  private readonly seedSource: () => number;
  private selection: MapPickerSelection;
  private preview: MapPickerPreview;
  private seedText: string;
  private seedError: string | null = null;

  private root: HTMLElement | null = null;
  private renderCount = 0;
  private previewKey = '';

  private container: HTMLElement | null = null;
  private generatorButtons: HTMLButtonElement[] = [];
  private generatorDescription: HTMLElement | null = null;
  private sizeButtons: HTMLButtonElement[] = [];
  private seedInput: HTMLInputElement | null = null;
  private seedErrorEl: HTMLElement | null = null;
  private previewMeta: HTMLElement | null = null;
  private previewSummary: HTMLElement | null = null;
  private previewThumbnail: HTMLElement | null = null;
  private previewStats: HTMLElement | null = null;
  private previewWarnings: HTMLElement | null = null;
  private startButton: HTMLButtonElement | null = null;
  private cancelButton: HTMLButtonElement | null = null;
  private randomButton: HTMLButtonElement | null = null;

  constructor(callbacks: MapPickerCallbacks = {}, options: MapPickerPanelOptions = {}) {
    this.callbacks = { ...callbacks };
    this.seedSource =
      typeof options.seedSource === 'function' ? options.seedSource : () => Date.now();
    this.selection = sanitizeMapPickerSelection(options.initialSelection);
    this.preview = buildMapPickerPreview(this.selection);
    this.seedText = formatMapPickerSeed(this.selection.seed);
  }

  // --- Lifecycle ---

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Map picker panel needs a root element.');
    }
    if (this.root === root) {
      this.refresh(true);
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    this.buildDom();
    root.addEventListener('click', this.onClick);
    root.addEventListener('input', this.onInput);
    root.addEventListener('change', this.onInput);
    root.addEventListener('keydown', this.onKeyDown);
    this.refresh(true);
  }

  unmount(): void {
    this.detach();
  }

  private detach(): void {
    const root = this.root;
    if (root) {
      root.removeEventListener('click', this.onClick);
      root.removeEventListener('input', this.onInput);
      root.removeEventListener('change', this.onInput);
      root.removeEventListener('keydown', this.onKeyDown);
      root.replaceChildren();
    }
    this.root = null;
    this.container = null;
    this.generatorButtons = [];
    this.generatorDescription = null;
    this.sizeButtons = [];
    this.seedInput = null;
    this.seedErrorEl = null;
    this.previewMeta = null;
    this.previewSummary = null;
    this.previewThumbnail = null;
    this.previewStats = null;
    this.previewWarnings = null;
    this.startButton = null;
    this.cancelButton = null;
    this.randomButton = null;
    this.previewKey = '';
  }

  // Reset the picker for a new game screen visit. Without an argument the current selection
  // stays; invalid fields in the argument fall back to picker defaults.
  open(initial?: unknown): void {
    if (initial !== undefined) {
      this.selection = sanitizeMapPickerSelection(initial);
      this.preview = buildMapPickerPreview(this.selection);
      this.seedText = formatMapPickerSeed(this.selection.seed);
    }
    this.seedError = null;
    if (this.root) this.refresh(true);
  }

  // --- Read state ---

  getSelection(): MapPickerSelection {
    return this.selection;
  }

  getPreview(): MapPickerPreview {
    return this.preview;
  }

  getSeedText(): string {
    return this.seedText;
  }

  getSeedError(): string | null {
    return this.seedError;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  // --- Mouse and keyboard actions ---

  selectGenerator(value: unknown): boolean {
    const id = typeof value === 'string' ? value : '';
    if (!isMapGeneratorId(id)) return false;
    if (id === this.selection.generatorId) return true;
    return this.applySelection({ ...this.selection, generatorId: id });
  }

  selectMapSize(value: unknown): boolean {
    const parsed =
      typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
    if (!isMapSizeSetting(parsed)) return false;
    if (parsed === this.selection.mapSize) return true;
    return this.applySelection({ ...this.selection, mapSize: parsed });
  }

  // Set a complete seed value from a number or numeric text. Invalid input shows an error and
  // keeps the current preview.
  setSeed(value: unknown): boolean {
    const parsed = parseMapPickerSeedInput(value);
    if (!parsed.ok) {
      this.seedText = typeof value === 'string' ? value : this.seedText;
      this.seedError = parsed.error;
      if (this.root) this.refresh();
      return false;
    }
    this.seedText = formatMapPickerSeed(parsed.seed);
    return this.applySelection({ ...this.selection, seed: parsed.seed });
  }

  // Handle raw text from the seed field. While the text is invalid the previous preview stays
  // and Start is disabled.
  setSeedText(text: unknown): boolean {
    const raw = typeof text === 'string' ? text : String(text ?? '');
    this.seedText = raw;
    const parsed = parseMapPickerSeedInput(raw);
    if (!parsed.ok) {
      this.seedError = parsed.error;
      if (this.root) this.refresh();
      return false;
    }
    const checked = validateMapPickerSelection({ ...this.selection, seed: parsed.seed });
    if (!checked.ok) {
      this.seedError = checked.errors[0] ?? 'Invalid seed.';
      if (this.root) this.refresh();
      return false;
    }
    this.seedError = null;
    const changed = checked.selection.seed !== this.selection.seed;
    this.selection = checked.selection;
    this.preview = buildMapPickerPreview(this.selection);
    if (this.root) this.refresh();
    if (changed) this.callbacks.onChange?.(this.selection, this.preview);
    return true;
  }

  stepGenerator(delta = 1): boolean {
    return this.selectGenerator(nextMapGeneratorId(this.selection.generatorId, delta));
  }

  stepMapSize(delta = 1): boolean {
    return this.selectMapSize(nextMapSize(this.selection.mapSize, delta));
  }

  stepSeed(delta = 1): boolean {
    return this.setSeed(stepMapPickerSeed(this.selection.seed, delta));
  }

  randomizeSeed(): number {
    const seed = createRandomMapPickerSeed(this.seedSource);
    this.setSeed(seed);
    return seed;
  }

  // Start the new game with the current selection. Fails while the seed text is invalid.
  start(): boolean {
    if (this.seedError !== null) return false;
    const checked = validateMapPickerSelection(this.selection);
    if (!checked.ok) return false;
    this.callbacks.onStart?.(checked.selection, this.preview);
    return true;
  }

  cancel(): void {
    this.callbacks.onCancel?.();
  }

  handleKeyDown(event: MapPickerKeyEventLike): boolean {
    if (!event || typeof event !== 'object') return false;
    const key = eventKey(event);
    const target = event.target ?? null;
    const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : '';
    const inSeedInput = target?.dataset?.role === 'seed-input' || tag === 'INPUT';
    const onButton = tag === 'BUTTON';

    if (key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      this.cancel();
      return true;
    }
    if (key === 'Enter') {
      // A focused button activates natively on Enter; do not start twice.
      if (onButton) return false;
      event.preventDefault?.();
      this.start();
      return true;
    }
    if (inSeedInput) {
      if (key === 'ArrowUp') {
        event.preventDefault?.();
        this.stepSeed(event.shiftKey ? 10 : 1);
        return true;
      }
      if (key === 'ArrowDown') {
        event.preventDefault?.();
        this.stepSeed(event.shiftKey ? -10 : -1);
        return true;
      }
      return false;
    }
    if (key === 'ArrowLeft') {
      event.preventDefault?.();
      this.stepMapSize(-1);
      return true;
    }
    if (key === 'ArrowRight') {
      event.preventDefault?.();
      this.stepMapSize(1);
      return true;
    }
    if (key === 'ArrowUp') {
      event.preventDefault?.();
      this.stepGenerator(-1);
      return true;
    }
    if (key === 'ArrowDown') {
      event.preventDefault?.();
      this.stepGenerator(1);
      return true;
    }
    if ((key === 'r' || key === 'R') && event.shiftKey !== true) {
      event.preventDefault?.();
      this.randomizeSeed();
      return true;
    }
    return false;
  }

  // --- Internal state changes ---

  private applySelection(candidate: unknown): boolean {
    const checked = validateMapPickerSelection(candidate);
    if (!checked.ok) return false;
    const next = checked.selection;
    const changed =
      next.generatorId !== this.selection.generatorId ||
      next.mapSize !== this.selection.mapSize ||
      next.seed !== this.selection.seed;
    this.selection = next;
    this.preview = buildMapPickerPreview(next);
    this.seedText = formatMapPickerSeed(next.seed);
    this.seedError = null;
    if (this.root) this.refresh();
    if (changed) this.callbacks.onChange?.(this.selection, this.preview);
    return true;
  }

  // --- DOM events ---

  private readonly onClick = (event: Event): void => {
    let node = event.target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') break;
      node = node.parentElement;
    }
    if (!node || node === root || !node.dataset.action) return;
    const action = node.dataset.action;
    if (action === 'select-generator') {
      this.selectGenerator(node.dataset.generatorId);
      return;
    }
    if (action === 'select-map-size') {
      this.selectMapSize(node.dataset.mapSize);
      return;
    }
    if (action === 'randomize-seed') {
      this.randomizeSeed();
      return;
    }
    if (action === 'start-game') {
      this.start();
      return;
    }
    if (action === 'cancel') {
      this.cancel();
    }
  };

  private readonly onInput = (event: Event): void => {
    const target = event.target as HTMLInputElement | null;
    if (!target || !target.dataset || target.dataset.role !== 'seed-input') return;
    this.setSeedText(String(target.value ?? ''));
  };

  private readonly onKeyDown = (event: Event): void => {
    this.handleKeyDown(event as unknown as MapPickerKeyEventLike);
  };

  // --- DOM build and render ---

  private buildDom(): void {
    const root = this.root;
    if (!root) return;

    const container = el('div', 'map-picker');
    container.setAttribute('role', 'dialog');
    container.setAttribute('aria-label', 'New game map picker');

    const header = el('header', 'map-picker-header');
    const title = el('h2', 'map-picker-title');
    title.textContent = 'New game';
    const subtitle = el('p', 'map-picker-subtitle');
    subtitle.textContent = 'Pick a map generator, map size and seed. Check the preview before starting.';
    header.append(title, subtitle);
    container.append(header);

    // Generator choices.
    const generatorSection = el('section', 'map-picker-section map-picker-generators');
    generatorSection.setAttribute('aria-label', 'Map generator');
    const generatorTitle = el('h3', 'map-picker-section-title');
    generatorTitle.textContent = 'Map generator';
    const generatorOptions = el('div', 'map-picker-options');
    generatorOptions.setAttribute('role', 'group');
    generatorOptions.setAttribute('aria-label', 'Map generator choices');
    const generatorButtons: HTMLButtonElement[] = [];
    for (const generator of MAP_GENERATORS) {
      const button = el('button', 'map-picker-generator');
      button.type = 'button';
      button.dataset.action = 'select-generator';
      button.dataset.generatorId = generator.id;
      button.textContent = generator.name;
      button.title = generator.description;
      generatorOptions.append(button);
      generatorButtons.push(button);
    }
    const generatorDescription = el('p', 'map-picker-generator-description');
    generatorSection.append(generatorTitle, generatorOptions, generatorDescription);
    container.append(generatorSection);

    // Map size choices.
    const sizeSection = el('section', 'map-picker-section map-picker-sizes');
    sizeSection.setAttribute('aria-label', 'Map size');
    const sizeTitle = el('h3', 'map-picker-section-title');
    sizeTitle.textContent = 'Map size';
    const sizeOptions = el('div', 'map-picker-options');
    sizeOptions.setAttribute('role', 'group');
    sizeOptions.setAttribute('aria-label', 'Map size choices');
    const sizeButtons: HTMLButtonElement[] = [];
    for (const choice of MAP_SIZE_CHOICES) {
      const button = el('button', 'map-picker-size');
      button.type = 'button';
      button.dataset.action = 'select-map-size';
      button.dataset.mapSize = String(choice.mapSize);
      button.textContent = choice.label;
      button.title = choice.description;
      sizeOptions.append(button);
      sizeButtons.push(button);
    }
    sizeSection.append(sizeTitle, sizeOptions);
    container.append(sizeSection);

    // Seed entry.
    const seedSection = el('section', 'map-picker-section map-picker-seed');
    seedSection.setAttribute('aria-label', 'Seed');
    const seedTitle = el('h3', 'map-picker-section-title');
    seedTitle.textContent = 'Seed';
    const seedLabel = el('label', 'map-picker-label');
    seedLabel.textContent = 'Map seed';
    const seedInput = el('input', 'map-picker-seed-input');
    seedInput.type = 'text';
    seedInput.dataset.role = 'seed-input';
    seedInput.inputMode = 'numeric';
    seedInput.autocomplete = 'off';
    seedInput.setAttribute('aria-label', 'Map seed');
    seedLabel.append(seedInput);
    const randomButton = el('button', 'map-picker-random-seed');
    randomButton.type = 'button';
    randomButton.dataset.action = 'randomize-seed';
    randomButton.textContent = 'Random seed';
    randomButton.title = 'Pick a random seed';
    const seedHint = el('p', 'map-picker-seed-hint');
    seedHint.textContent = `Whole number from 0 to ${MAP_PICKER_SEED_MAX}. Up/Down arrows step the seed.`;
    const seedErrorEl = el('p', 'map-picker-seed-error');
    seedErrorEl.dataset.role = 'seed-error';
    seedErrorEl.setAttribute('role', 'alert');
    seedSection.append(seedTitle, seedLabel, randomButton, seedHint, seedErrorEl);
    container.append(seedSection);

    // Preview summary and thumbnail.
    const previewSection = el('section', 'map-picker-preview');
    previewSection.setAttribute('aria-label', 'Map preview');
    const previewTitle = el('h3', 'map-picker-section-title');
    previewTitle.textContent = 'Preview';
    const previewMeta = el('p', 'map-picker-preview-meta');
    previewMeta.dataset.role = 'preview-meta';
    const previewSummary = el('p', 'map-picker-preview-summary');
    previewSummary.dataset.role = 'preview-summary';
    const previewThumbnail = el('div', 'map-picker-thumbnail');
    previewThumbnail.dataset.role = 'preview-thumbnail';
    previewThumbnail.setAttribute('role', 'img');
    previewThumbnail.setAttribute('aria-label', 'Map height thumbnail');
    const legend = el('ul', 'map-picker-legend');
    for (const kind of ['water', 'lowland', 'hills'] as const) {
      const item = el('li', `map-picker-legend-item ${kind}`);
      const swatch = el('span', `map-picker-swatch ${kind}`);
      const text = el('span', 'map-picker-legend-label');
      text.textContent = MAP_PICKER_CELL_LABELS[kind];
      item.append(swatch, text);
      legend.append(item);
    }
    const previewStats = el('p', 'map-picker-preview-stats');
    previewStats.dataset.role = 'preview-stats';
    const previewWarnings = el('p', 'map-picker-warnings');
    previewWarnings.dataset.role = 'preview-warnings';
    previewWarnings.setAttribute('role', 'status');
    previewSection.append(
      previewTitle,
      previewMeta,
      previewSummary,
      previewThumbnail,
      legend,
      previewStats,
      previewWarnings,
    );
    container.append(previewSection);

    // Actions.
    const actions = el('footer', 'map-picker-actions');
    const startButton = el('button', 'map-picker-start');
    startButton.type = 'button';
    startButton.dataset.action = 'start-game';
    startButton.textContent = 'Start game';
    const cancelButton = el('button', 'map-picker-cancel');
    cancelButton.type = 'button';
    cancelButton.dataset.action = 'cancel';
    cancelButton.textContent = 'Back';
    actions.append(startButton, cancelButton);
    container.append(actions);

    root.replaceChildren(container);

    this.container = container;
    this.generatorButtons = generatorButtons;
    this.generatorDescription = generatorDescription;
    this.sizeButtons = sizeButtons;
    this.seedInput = seedInput;
    this.seedErrorEl = seedErrorEl;
    this.previewMeta = previewMeta;
    this.previewSummary = previewSummary;
    this.previewThumbnail = previewThumbnail;
    this.previewStats = previewStats;
    this.previewWarnings = previewWarnings;
    this.startButton = startButton;
    this.cancelButton = cancelButton;
    this.randomButton = randomButton;
    this.previewKey = '';
  }

  private refresh(force = false): void {
    if (!this.root || !this.container) return;
    this.renderCount += 1;

    const generator = getMapGeneratorChoice(this.selection.generatorId);
    for (const button of this.generatorButtons) {
      const selected = button.dataset.generatorId === this.selection.generatorId;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    if (this.generatorDescription) {
      this.generatorDescription.textContent = `${generator.name}: ${generator.feature} ${generator.description}`;
    }

    for (const button of this.sizeButtons) {
      const selected = button.dataset.mapSize === String(this.selection.mapSize);
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }

    if (this.seedInput && this.seedInput.value !== this.seedText) {
      this.seedInput.value = this.seedText;
    }
    if (this.seedInput) {
      this.seedInput.setAttribute('aria-invalid', String(this.seedError !== null));
    }
    if (this.seedErrorEl) {
      this.seedErrorEl.textContent = this.seedError ?? '';
      this.seedErrorEl.classList.toggle('hidden', this.seedError === null);
    }
    if (this.startButton) {
      const blocked = this.seedError !== null;
      this.startButton.disabled = blocked;
      this.startButton.setAttribute('aria-disabled', String(blocked));
    }
    if (this.randomButton) this.randomButton.disabled = false;
    if (this.cancelButton) this.cancelButton.disabled = false;

    const preview = this.preview;
    if (this.previewMeta) {
      this.previewMeta.textContent =
        `${preview.generatorName} · ${preview.mapSizeLabel} · Seed ${preview.seed} · ` +
        `${preview.playable ? 'Playable' : 'Not playable'}`;
    }
    if (this.previewSummary) this.previewSummary.textContent = preview.summaryText;
    if (this.previewStats) {
      this.previewStats.textContent =
        `Land ${preview.landPercent}% · Water ${preview.waterPercent}% · Hills ${preview.hillPercent}% · ` +
        `Lakes ${preview.lakeCount} · Industries ${preview.industryCount} · ` +
        `Towns ${preview.townCount} · Buildings ${preview.townBuildingCount}`;
    }
    if (this.previewWarnings) {
      this.previewWarnings.textContent = preview.warnings.join(' ');
      this.previewWarnings.classList.toggle('hidden', preview.warnings.length === 0);
    }

    const key = `${preview.generatorId}|${preview.mapSize}|${preview.seed}`;
    if (force || key !== this.previewKey) {
      this.previewKey = key;
      if (this.previewThumbnail) this.renderThumbnail(this.previewThumbnail, preview);
    }
  }

  private renderThumbnail(container: HTMLElement, preview: MapPickerPreview): void {
    const cells: HTMLElement[] = [];
    for (const cell of preview.cells) {
      const kind: MapPickerCellKind = cell.kind;
      const node = el('div', `map-picker-cell ${kind}`);
      node.dataset.kind = kind;
      node.dataset.height = String(cell.height);
      node.dataset.x = String(cell.x);
      node.dataset.y = String(cell.y);
      const label = `${MAP_PICKER_CELL_LABELS[kind]} at (${cell.x}, ${cell.y}), height ${cell.height}`;
      node.title = label;
      node.setAttribute('aria-label', label);
      cells.push(node);
    }
    container.replaceChildren(...cells);
  }
}

export function createMapPickerPanel(
  callbacks: MapPickerCallbacks = {},
  options: MapPickerPanelOptions = {},
): MapPickerPanel {
  return new MapPickerPanel(callbacks, options);
}

export type { MapPickerPreview, MapPickerSelection };
export type { MapGeneratorId, MapSizeSetting };

// --- UI-072 New Game picker options: scenario, map size, seed and difficulty ---
//
// The NewGamePickerPanel is the New Game picker panel split from UI-058. It offers the six
// scenario definitions (five scenarios and the sandbox) with their real goals, starting cash,
// map size, seed, rivals and deadline, and the easy, normal and hard difficulty profiles with
// their real starting cash, loan limits, rival strength and event pressure. It returns the
// chosen options { scenarioId, difficulty, mapSize, seed } for UI-071 startLiveScenario and
// rejects invalid input. MapPickerPanel above stays the WLD-004 generator picker.

function formatWholeDollars(amount: number): string {
  const whole = Math.trunc(amount);
  const sign = whole < 0 ? '-' : '';
  const digits = String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${digits}`;
}

function formatMultiplier(value: number): string {
  return `×${value}`;
}

export interface NewGameScenarioGoalView {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly target: number;
  readonly text: string;
}

export interface NewGameScenarioChoice {
  readonly scenarioId: FivePlusSandboxId;
  readonly name: string;
  readonly description: string;
  readonly startMoney: number;
  readonly mapSize: MapSizeSetting;
  readonly seed: number;
  readonly rivalCount: number;
  readonly rivalNames: readonly string[];
  readonly deadlineDays: number | null;
  readonly goals: readonly NewGameScenarioGoalView[];
  readonly summary: string;
}

export interface NewGameDifficultyChoice {
  readonly level: DifficultyLevel;
  readonly name: string;
  readonly description: string;
  readonly startingMoney: number;
  readonly minLoan: number;
  readonly maxLoan: number;
  readonly maxDebt: number;
  readonly maxActiveLoans: number;
  readonly rivalStrength: number;
  readonly eventPressure: number;
  readonly summary: string;
}

function buildGoalView(goal: ScenarioGoalDef): NewGameScenarioGoalView {
  const metric = goal.type === 'stat' && goal.stat ? goal.stat : goal.type;
  return Object.freeze({
    id: goal.id,
    name: goal.name,
    type: goal.type,
    target: goal.target,
    text: `${goal.name} (${metric} >= ${goal.target})`,
  });
}

function buildScenarioChoice(def: ScenarioDef): NewGameScenarioChoice {
  const goals = Object.freeze(def.goals.map(buildGoalView));
  const rivalCount = def.rivals.length;
  const deadlineDays = def.deadlineDays ?? null;
  const rivalText = rivalCount === 1 ? '1 rival' : `${rivalCount} rivals`;
  const deadlineText = deadlineDays === null ? 'No deadline' : `${deadlineDays}-day deadline`;
  const summary =
    `Start cash ${formatWholeDollars(def.startMoney)} · Map ${def.mapSize} × ${def.mapSize} · ` +
    `Seed ${def.seed} · ${rivalText} · ${deadlineText} · ` +
    `Goals: ${goals.map((goal) => goal.text).join('; ')}`;
  return Object.freeze({
    scenarioId: def.id as FivePlusSandboxId,
    name: def.name,
    description: def.description,
    startMoney: def.startMoney,
    mapSize: def.mapSize,
    seed: def.seed,
    rivalCount,
    rivalNames: Object.freeze(def.rivals.map((rival) => rival.name)),
    deadlineDays,
    goals,
    summary,
  });
}

function buildDifficultyChoice(profile: DifficultyProfile): NewGameDifficultyChoice {
  const limits = profile.loanLimits;
  const summary =
    `Difficulty profile starting money ${formatWholeDollars(profile.startingMoney)} · ` +
    `Loans ${formatWholeDollars(limits.minLoan)} to ${formatWholeDollars(limits.maxLoan)} · ` +
    `Max debt ${formatWholeDollars(limits.maxDebt)} · Up to ${limits.maxActiveLoans} active loans · ` +
    `Rivals ${formatMultiplier(profile.rivalStrength)} · Events ${formatMultiplier(profile.eventPressure)}`;
  return Object.freeze({
    level: profile.level,
    name: profile.name,
    description: profile.description,
    startingMoney: profile.startingMoney,
    minLoan: limits.minLoan,
    maxLoan: limits.maxLoan,
    maxDebt: limits.maxDebt,
    maxActiveLoans: limits.maxActiveLoans,
    rivalStrength: profile.rivalStrength,
    eventPressure: profile.eventPressure,
    summary,
  });
}

function buildScenarioChoices(): Readonly<Record<FivePlusSandboxId, NewGameScenarioChoice>> {
  const map = {} as Record<FivePlusSandboxId, NewGameScenarioChoice>;
  for (const def of FIVE_PLUS_SANDBOX_SCENARIOS) {
    const choice = buildScenarioChoice(def);
    map[choice.scenarioId] = choice;
  }
  return Object.freeze(map);
}

const NEW_GAME_SCENARIO_CHOICE_BY_ID = buildScenarioChoices();
const NEW_GAME_DIFFICULTY_CHOICE_BY_LEVEL: Readonly<Record<DifficultyLevel, NewGameDifficultyChoice>> =
  Object.freeze({
    easy: buildDifficultyChoice(DIFFICULTY_PROFILES.easy),
    normal: buildDifficultyChoice(DIFFICULTY_PROFILES.normal),
    hard: buildDifficultyChoice(DIFFICULTY_PROFILES.hard),
  });

export const NEW_GAME_SCENARIO_CHOICES: readonly NewGameScenarioChoice[] = Object.freeze(
  FIVE_PLUS_SANDBOX_IDS.map((id) => NEW_GAME_SCENARIO_CHOICE_BY_ID[id]),
);

export const NEW_GAME_DIFFICULTY_CHOICES: readonly NewGameDifficultyChoice[] = Object.freeze(
  DIFFICULTY_LEVELS.map((level) => NEW_GAME_DIFFICULTY_CHOICE_BY_LEVEL[level]),
);

export function isNewGameScenarioId(value: unknown): value is FivePlusSandboxId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(NEW_GAME_SCENARIO_CHOICE_BY_ID, value)
  );
}

export function getNewGameScenarioChoice(id: unknown): NewGameScenarioChoice {
  if (!isNewGameScenarioId(id)) throw new RangeError(`Unknown scenario: ${String(id)}.`);
  return NEW_GAME_SCENARIO_CHOICE_BY_ID[id];
}

export function isNewGameDifficulty(value: unknown): value is DifficultyLevel {
  return value === 'easy' || value === 'normal' || value === 'hard';
}

export function getNewGameDifficultyChoice(level: unknown): NewGameDifficultyChoice {
  if (!isNewGameDifficulty(level)) throw new RangeError(`Unknown difficulty: ${String(level)}.`);
  return NEW_GAME_DIFFICULTY_CHOICE_BY_LEVEL[level];
}

export interface NewGamePickerOptions {
  readonly scenarioId: FivePlusSandboxId;
  readonly difficulty: DifficultyLevel;
  readonly mapSize: MapSizeSetting;
  readonly seed: number;
}

const DEFAULT_NEW_GAME_SCENARIO = NEW_GAME_SCENARIO_CHOICE_BY_ID[SANDBOX_SCENARIO_ID];

export const NEW_GAME_PICKER_DEFAULTS: NewGamePickerOptions = Object.freeze({
  scenarioId: DEFAULT_NEW_GAME_SCENARIO.scenarioId,
  difficulty: DEFAULT_DIFFICULTY,
  mapSize: DEFAULT_NEW_GAME_SCENARIO.mapSize,
  seed: DEFAULT_NEW_GAME_SCENARIO.seed,
});

export type NewGamePickerValidationResult =
  | { readonly ok: true; readonly options: NewGamePickerOptions }
  | { readonly ok: false; readonly errors: readonly string[] };

// Strict check for a complete New Game choice. Reports every bad field.
export function validateNewGamePickerOptions(input: unknown): NewGamePickerValidationResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: Object.freeze(['New game options must be an object.']) };
  }
  const raw = input as Record<string, unknown>;
  const errors: string[] = [];
  if (!isNewGameScenarioId(raw.scenarioId)) {
    errors.push(`Scenario must be one of: ${FIVE_PLUS_SANDBOX_IDS.join(', ')}.`);
  }
  if (!isMapSizeSetting(raw.mapSize)) {
    errors.push(`Map size must be one of: ${MAP_SIZES.join(', ')}.`);
  }
  if (!isValidPickerSeed(raw.seed)) {
    errors.push(seedRangeError());
  }
  if (!isNewGameDifficulty(raw.difficulty)) {
    errors.push(`Difficulty must be one of: ${DIFFICULTY_LEVELS.join(', ')}.`);
  }
  if (errors.length > 0) return { ok: false, errors: Object.freeze(errors) };
  return {
    ok: true,
    options: Object.freeze({
      scenarioId: raw.scenarioId as FivePlusSandboxId,
      difficulty: raw.difficulty as DifficultyLevel,
      mapSize: raw.mapSize as MapSizeSetting,
      seed: raw.seed as number,
    }),
  };
}

// Lenient fallback for initial options: bad fields use the scenario defaults.
export function sanitizeNewGamePickerOptions(input: unknown): NewGamePickerOptions {
  const raw =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const scenario = isNewGameScenarioId(raw.scenarioId)
    ? NEW_GAME_SCENARIO_CHOICE_BY_ID[raw.scenarioId]
    : DEFAULT_NEW_GAME_SCENARIO;
  const difficulty = isNewGameDifficulty(raw.difficulty)
    ? raw.difficulty
    : NEW_GAME_PICKER_DEFAULTS.difficulty;
  const mapSize = isMapSizeSetting(raw.mapSize) ? raw.mapSize : scenario.mapSize;
  let seed = scenario.seed;
  if (isValidPickerSeed(raw.seed)) {
    seed = raw.seed;
  } else if (typeof raw.seed === 'string') {
    const parsed = parseMapPickerSeedInput(raw.seed);
    if (parsed.ok) seed = parsed.seed;
  }
  return Object.freeze({ scenarioId: scenario.scenarioId, difficulty, mapSize, seed });
}

export interface NewGamePickerCallbacks {
  onStart?: (options: NewGamePickerOptions) => void;
  onCancel?: () => void;
  onChange?: (options: NewGamePickerOptions) => void;
}

export interface NewGamePickerPanelOptions {
  // Partial initial choice; invalid fields fall back to the scenario defaults.
  readonly initialOptions?: unknown;
  // Seed source for the Random seed button and R key. Default: Date.now().
  readonly seedSource?: () => number;
}

export class NewGamePickerPanel {
  private readonly callbacks: NewGamePickerCallbacks;
  private readonly seedSource: () => number;
  private options: NewGamePickerOptions;
  private seedText: string;
  private seedError: string | null = null;

  private root: HTMLElement | null = null;
  private renderCount = 0;

  private container: HTMLElement | null = null;
  private scenarioButtons: HTMLButtonElement[] = [];
  private scenarioSummary: HTMLElement | null = null;
  private sizeButtons: HTMLButtonElement[] = [];
  private seedInput: HTMLInputElement | null = null;
  private seedErrorEl: HTMLElement | null = null;
  private difficultyButtons: HTMLButtonElement[] = [];
  private difficultySummary: HTMLElement | null = null;
  private optionsSummary: HTMLElement | null = null;
  private startButton: HTMLButtonElement | null = null;
  private cancelButton: HTMLButtonElement | null = null;
  private randomButton: HTMLButtonElement | null = null;

  constructor(callbacks: NewGamePickerCallbacks = {}, options: NewGamePickerPanelOptions = {}) {
    this.callbacks = { ...callbacks };
    this.seedSource =
      typeof options.seedSource === 'function' ? options.seedSource : () => Date.now();
    this.options = sanitizeNewGamePickerOptions(options.initialOptions);
    this.seedText = formatMapPickerSeed(this.options.seed);
  }

  // --- Lifecycle ---

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('New game picker panel needs a root element.');
    }
    if (this.root === root) {
      this.refresh();
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    this.buildDom();
    root.addEventListener('click', this.onClick);
    root.addEventListener('input', this.onInput);
    root.addEventListener('change', this.onInput);
    root.addEventListener('keydown', this.onKeyDown);
    this.refresh();
  }

  unmount(): void {
    this.detach();
  }

  private detach(): void {
    const root = this.root;
    if (root) {
      root.removeEventListener('click', this.onClick);
      root.removeEventListener('input', this.onInput);
      root.removeEventListener('change', this.onInput);
      root.removeEventListener('keydown', this.onKeyDown);
      root.replaceChildren();
    }
    this.root = null;
    this.container = null;
    this.scenarioButtons = [];
    this.scenarioSummary = null;
    this.sizeButtons = [];
    this.seedInput = null;
    this.seedErrorEl = null;
    this.difficultyButtons = [];
    this.difficultySummary = null;
    this.optionsSummary = null;
    this.startButton = null;
    this.cancelButton = null;
    this.randomButton = null;
  }

  // Reset the picker for a new game screen visit. Without an argument the current choice
  // stays and the seed text returns to the saved seed; invalid fields in the argument fall
  // back to the scenario defaults.
  open(initial?: unknown): void {
    if (initial !== undefined) {
      this.options = sanitizeNewGamePickerOptions(initial);
    }
    this.seedText = formatMapPickerSeed(this.options.seed);
    this.seedError = null;
    if (this.root) this.refresh();
  }

  // --- Read state ---

  getOptions(): NewGamePickerOptions {
    return this.options;
  }

  getSeedText(): string {
    return this.seedText;
  }

  getSeedError(): string | null {
    return this.seedError;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  // --- Mouse and keyboard actions ---

  // Valid scenario ids apply that scenario's real map size and seed as a preset.
  selectScenario(value: unknown): boolean {
    if (!isNewGameScenarioId(value)) return false;
    if (value === this.options.scenarioId) return true;
    const scenario = NEW_GAME_SCENARIO_CHOICE_BY_ID[value];
    return this.applyOptions({
      ...this.options,
      scenarioId: value,
      mapSize: scenario.mapSize,
      seed: scenario.seed,
    });
  }

  selectMapSize(value: unknown): boolean {
    const parsed =
      typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
    if (!isMapSizeSetting(parsed)) return false;
    if (parsed === this.options.mapSize) return true;
    return this.applyOptions({ ...this.options, mapSize: parsed });
  }

  selectDifficulty(value: unknown): boolean {
    if (!isNewGameDifficulty(value)) return false;
    if (value === this.options.difficulty) return true;
    return this.applyOptions({ ...this.options, difficulty: value });
  }

  // Set a complete seed value from a number or numeric text. Invalid input shows an error and
  // keeps the current choice.
  setSeed(value: unknown): boolean {
    const parsed = parseMapPickerSeedInput(value);
    if (!parsed.ok) {
      this.seedText = typeof value === 'string' ? value : this.seedText;
      this.seedError = parsed.error;
      if (this.root) this.refresh();
      return false;
    }
    return this.applyOptions({ ...this.options, seed: parsed.seed });
  }

  // Handle raw text from the seed field. While the text is invalid the old choice stays and
  // Start is disabled.
  setSeedText(text: unknown): boolean {
    const raw = typeof text === 'string' ? text : String(text ?? '');
    this.seedText = raw;
    const parsed = parseMapPickerSeedInput(raw);
    if (!parsed.ok) {
      this.seedError = parsed.error;
      if (this.root) this.refresh();
      return false;
    }
    const checked = validateNewGamePickerOptions({ ...this.options, seed: parsed.seed });
    if (!checked.ok) {
      this.seedError = checked.errors[0] ?? 'Invalid seed.';
      if (this.root) this.refresh();
      return false;
    }
    this.seedError = null;
    const changed = checked.options.seed !== this.options.seed;
    this.options = checked.options;
    if (this.root) this.refresh();
    if (changed) this.callbacks.onChange?.(this.options);
    return true;
  }

  stepSeed(delta = 1): boolean {
    return this.setSeed(stepMapPickerSeed(this.options.seed, delta));
  }

  randomizeSeed(): number {
    const seed = createRandomMapPickerSeed(this.seedSource);
    this.setSeed(seed);
    return seed;
  }

  // Start the new game with the chosen options. Fails while the seed text is invalid.
  start(): boolean {
    if (this.seedError !== null) return false;
    const checked = validateNewGamePickerOptions(this.options);
    if (!checked.ok) return false;
    this.callbacks.onStart?.(checked.options);
    return true;
  }

  cancel(): void {
    this.callbacks.onCancel?.();
  }

  handleKeyDown(event: MapPickerKeyEventLike): boolean {
    if (!event || typeof event !== 'object') return false;
    const key = eventKey(event);
    const target = event.target ?? null;
    const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : '';
    const inSeedInput = target?.dataset?.role === 'seed-input' || tag === 'INPUT';
    const onButton = tag === 'BUTTON';

    if (key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      this.cancel();
      return true;
    }
    if (key === 'Enter') {
      // A focused button activates natively on Enter; do not start twice.
      if (onButton) return false;
      event.preventDefault?.();
      this.start();
      return true;
    }
    if (inSeedInput) {
      if (key === 'ArrowUp') {
        event.preventDefault?.();
        this.stepSeed(event.shiftKey ? 10 : 1);
        return true;
      }
      if (key === 'ArrowDown') {
        event.preventDefault?.();
        this.stepSeed(event.shiftKey ? -10 : -1);
        return true;
      }
      return false;
    }
    if (key === 'ArrowLeft') {
      event.preventDefault?.();
      this.selectMapSize(nextMapSize(this.options.mapSize, -1));
      return true;
    }
    if (key === 'ArrowRight') {
      event.preventDefault?.();
      this.selectMapSize(nextMapSize(this.options.mapSize, 1));
      return true;
    }
    if ((key === 'r' || key === 'R') && event.shiftKey !== true) {
      event.preventDefault?.();
      this.randomizeSeed();
      return true;
    }
    return false;
  }

  // --- Internal state changes ---

  private applyOptions(candidate: unknown): boolean {
    const checked = validateNewGamePickerOptions(candidate);
    if (!checked.ok) return false;
    const next = checked.options;
    const changed =
      next.scenarioId !== this.options.scenarioId ||
      next.difficulty !== this.options.difficulty ||
      next.mapSize !== this.options.mapSize ||
      next.seed !== this.options.seed;
    this.options = next;
    this.seedText = formatMapPickerSeed(next.seed);
    this.seedError = null;
    if (this.root) this.refresh();
    if (changed) this.callbacks.onChange?.(this.options);
    return true;
  }

  // --- DOM events ---

  private readonly onClick = (event: Event): void => {
    let node = event.target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') break;
      node = node.parentElement;
    }
    if (!node || node === root || !node.dataset.action) return;
    const action = node.dataset.action;
    if (action === 'select-scenario') {
      this.selectScenario(node.dataset.scenarioId);
      return;
    }
    if (action === 'select-map-size') {
      this.selectMapSize(node.dataset.mapSize);
      return;
    }
    if (action === 'select-difficulty') {
      this.selectDifficulty(node.dataset.difficulty);
      return;
    }
    if (action === 'randomize-seed') {
      this.randomizeSeed();
      return;
    }
    if (action === 'start-game') {
      this.start();
      return;
    }
    if (action === 'cancel') {
      this.cancel();
    }
  };

  private readonly onInput = (event: Event): void => {
    const target = event.target as HTMLInputElement | null;
    if (!target || !target.dataset || target.dataset.role !== 'seed-input') return;
    this.setSeedText(String(target.value ?? ''));
  };

  private readonly onKeyDown = (event: Event): void => {
    this.handleKeyDown(event as unknown as MapPickerKeyEventLike);
  };

  // --- DOM build and render ---

  private buildDom(): void {
    const root = this.root;
    if (!root) return;

    const container = el('div', 'new-game-picker');
    container.setAttribute('role', 'dialog');
    container.setAttribute('aria-label', 'New game setup');

    const header = el('header', 'new-game-picker-header');
    const title = el('h2', 'new-game-picker-title');
    title.textContent = 'New game';
    const subtitle = el('p', 'new-game-picker-subtitle');
    subtitle.textContent =
      'Pick a scenario, map size, seed and difficulty. Each choice shows its real numbers.';
    header.append(title, subtitle);
    container.append(header);

    // Scenario choices.
    const scenarioSection = el('section', 'new-game-picker-section new-game-picker-scenarios');
    scenarioSection.setAttribute('aria-label', 'Scenario');
    const scenarioTitle = el('h3', 'new-game-picker-section-title');
    scenarioTitle.textContent = 'Scenario';
    const scenarioOptions = el('div', 'new-game-picker-options');
    scenarioOptions.setAttribute('role', 'group');
    scenarioOptions.setAttribute('aria-label', 'Scenario choices');
    const scenarioButtons: HTMLButtonElement[] = [];
    for (const choice of NEW_GAME_SCENARIO_CHOICES) {
      const button = el('button', 'new-game-picker-scenario');
      button.type = 'button';
      button.dataset.action = 'select-scenario';
      button.dataset.scenarioId = choice.scenarioId;
      button.textContent = choice.name;
      button.title = choice.description;
      scenarioOptions.append(button);
      scenarioButtons.push(button);
    }
    const scenarioSummary = el('p', 'new-game-picker-scenario-summary');
    scenarioSummary.dataset.role = 'scenario-summary';
    scenarioSection.append(scenarioTitle, scenarioOptions, scenarioSummary);
    container.append(scenarioSection);

    // Map size choices.
    const sizeSection = el('section', 'new-game-picker-section new-game-picker-sizes');
    sizeSection.setAttribute('aria-label', 'Map size');
    const sizeTitle = el('h3', 'new-game-picker-section-title');
    sizeTitle.textContent = 'Map size';
    const sizeOptions = el('div', 'new-game-picker-options');
    sizeOptions.setAttribute('role', 'group');
    sizeOptions.setAttribute('aria-label', 'Map size choices');
    const sizeButtons: HTMLButtonElement[] = [];
    for (const choice of MAP_SIZE_CHOICES) {
      const button = el('button', 'new-game-picker-size');
      button.type = 'button';
      button.dataset.action = 'select-map-size';
      button.dataset.mapSize = String(choice.mapSize);
      button.textContent = choice.label;
      button.title = choice.description;
      sizeOptions.append(button);
      sizeButtons.push(button);
    }
    sizeSection.append(sizeTitle, sizeOptions);
    container.append(sizeSection);

    // Seed entry.
    const seedSection = el('section', 'new-game-picker-section new-game-picker-seed');
    seedSection.setAttribute('aria-label', 'Seed');
    const seedTitle = el('h3', 'new-game-picker-section-title');
    seedTitle.textContent = 'Seed';
    const seedLabel = el('label', 'new-game-picker-label');
    seedLabel.textContent = 'Map seed';
    const seedInput = el('input', 'new-game-picker-seed-input');
    seedInput.type = 'text';
    seedInput.dataset.role = 'seed-input';
    seedInput.inputMode = 'numeric';
    seedInput.autocomplete = 'off';
    seedInput.setAttribute('aria-label', 'Map seed');
    seedLabel.append(seedInput);
    const randomButton = el('button', 'new-game-picker-random-seed');
    randomButton.type = 'button';
    randomButton.dataset.action = 'randomize-seed';
    randomButton.textContent = 'Random seed';
    randomButton.title = 'Pick a random seed';
    const seedHint = el('p', 'new-game-picker-seed-hint');
    seedHint.textContent = `Whole number from 0 to ${MAP_PICKER_SEED_MAX}. Up/Down arrows step the seed.`;
    const seedErrorEl = el('p', 'new-game-picker-seed-error');
    seedErrorEl.dataset.role = 'seed-error';
    seedErrorEl.setAttribute('role', 'alert');
    seedSection.append(seedTitle, seedLabel, randomButton, seedHint, seedErrorEl);
    container.append(seedSection);

    // Difficulty choices.
    const difficultySection = el('section', 'new-game-picker-section new-game-picker-difficulties');
    difficultySection.setAttribute('aria-label', 'Difficulty');
    const difficultyTitle = el('h3', 'new-game-picker-section-title');
    difficultyTitle.textContent = 'Difficulty';
    const difficultyOptions = el('div', 'new-game-picker-options');
    difficultyOptions.setAttribute('role', 'group');
    difficultyOptions.setAttribute('aria-label', 'Difficulty choices');
    const difficultyButtons: HTMLButtonElement[] = [];
    for (const choice of NEW_GAME_DIFFICULTY_CHOICES) {
      const button = el('button', 'new-game-picker-difficulty');
      button.type = 'button';
      button.dataset.action = 'select-difficulty';
      button.dataset.difficulty = choice.level;
      button.textContent = choice.name;
      button.title = choice.description;
      difficultyOptions.append(button);
      difficultyButtons.push(button);
    }
    const difficultySummary = el('p', 'new-game-picker-difficulty-summary');
    difficultySummary.dataset.role = 'difficulty-summary';
    difficultySection.append(difficultyTitle, difficultyOptions, difficultySummary);
    container.append(difficultySection);

    // Chosen options summary.
    const optionsSummary = el('p', 'new-game-picker-options-summary');
    optionsSummary.dataset.role = 'options-summary';
    optionsSummary.setAttribute('role', 'status');
    container.append(optionsSummary);

    // Actions.
    const actions = el('footer', 'new-game-picker-actions');
    const startButton = el('button', 'new-game-picker-start');
    startButton.type = 'button';
    startButton.dataset.action = 'start-game';
    startButton.textContent = 'Start game';
    const cancelButton = el('button', 'new-game-picker-cancel');
    cancelButton.type = 'button';
    cancelButton.dataset.action = 'cancel';
    cancelButton.textContent = 'Back';
    actions.append(startButton, cancelButton);
    container.append(actions);

    root.replaceChildren(container);

    this.container = container;
    this.scenarioButtons = scenarioButtons;
    this.scenarioSummary = scenarioSummary;
    this.sizeButtons = sizeButtons;
    this.seedInput = seedInput;
    this.seedErrorEl = seedErrorEl;
    this.difficultyButtons = difficultyButtons;
    this.difficultySummary = difficultySummary;
    this.optionsSummary = optionsSummary;
    this.startButton = startButton;
    this.cancelButton = cancelButton;
    this.randomButton = randomButton;
  }

  private refresh(): void {
    if (!this.root || !this.container) return;
    this.renderCount += 1;

    const scenario = NEW_GAME_SCENARIO_CHOICE_BY_ID[this.options.scenarioId];
    const difficulty = NEW_GAME_DIFFICULTY_CHOICE_BY_LEVEL[this.options.difficulty];

    for (const button of this.scenarioButtons) {
      const selected = button.dataset.scenarioId === this.options.scenarioId;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const button of this.sizeButtons) {
      const selected = button.dataset.mapSize === String(this.options.mapSize);
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const button of this.difficultyButtons) {
      const selected = button.dataset.difficulty === this.options.difficulty;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }

    if (this.scenarioSummary) {
      this.scenarioSummary.textContent = `${scenario.name}: ${scenario.summary}`;
    }
    if (this.difficultySummary) {
      this.difficultySummary.textContent = `${difficulty.name}: ${difficulty.summary}`;
    }
    if (this.optionsSummary) {
      this.optionsSummary.textContent =
        `${scenario.name} · Start cash ${formatWholeDollars(scenario.startMoney)} · ` +
        `${this.options.mapSize} × ${this.options.mapSize} · ` +
        `Seed ${this.options.seed} · ${difficulty.name} difficulty`;
    }

    if (this.seedInput && this.seedInput.value !== this.seedText) {
      this.seedInput.value = this.seedText;
    }
    if (this.seedInput) {
      this.seedInput.setAttribute('aria-invalid', String(this.seedError !== null));
    }
    if (this.seedErrorEl) {
      this.seedErrorEl.textContent = this.seedError ?? '';
      this.seedErrorEl.classList.toggle('hidden', this.seedError === null);
    }
    if (this.startButton) {
      const blocked = this.seedError !== null;
      this.startButton.disabled = blocked;
      this.startButton.setAttribute('aria-disabled', String(blocked));
    }
    if (this.randomButton) this.randomButton.disabled = false;
    if (this.cancelButton) this.cancelButton.disabled = false;
  }
}

export function createNewGamePickerPanel(
  callbacks: NewGamePickerCallbacks = {},
  options: NewGamePickerPanelOptions = {},
): NewGamePickerPanel {
  return new NewGamePickerPanel(callbacks, options);
}
