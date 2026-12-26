import { SETTINGS } from '../../data/settings';
import { AIRCRAFT_VEHICLE_TYPES } from '../../data/vehicles/aircraft';
import { RAIL_VEHICLE_TYPES } from '../../data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../data/vehicles/ships';
import { ALL_TRUCK_TYPES } from '../../data/vehicles/stage3';
import type { VehicleType } from '../../data/vehicles/types';
import { dateFromDay } from '../../sim/date';
import { getLiveTruckView } from '../../sim/fleet/state';
import { computeUnlockProgress } from '../../sim/unlocks/registry';
import type { GameState } from '../../sim/types';

// UI-011 tutorial and onboarding panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// The tutorial teaches the first 10 minutes in six short steps: roads, truck stops, a road
// depot, the first truck, the first orders and the first unlock. Each step watches the live
// game state and ticks itself off when the player does it, so the panel never asks for busy
// work and never locks the HUD. Players can skip at any time; the choice is saved under a
// small localStorage record so experienced players are never blocked again. Finishing the
// tutorial also dismisses it for later games. The panel only reads the game state.

export type TutorialStepId = 'roads' | 'stops' | 'depot' | 'truck' | 'orders' | 'unlock';

export const TUTORIAL_STORAGE_KEY = 'tycoon3d.tutorial.v1';

export interface TutorialStepDef {
  readonly id: TutorialStepId;
  readonly title: string;
  readonly text: string;
  readonly hint: string;
  readonly shortcut: string;
  readonly isComplete: (state: GameState) => boolean;
}

const ALL_VEHICLE_TYPES: readonly VehicleType[] = [
  ...ALL_TRUCK_TYPES,
  ...RAIL_VEHICLE_TYPES,
  ...AIRCRAFT_VEHICLE_TYPES,
  ...SHIP_VEHICLE_TYPES,
];

const VEHICLE_TYPES_BY_ID = new Map<string, VehicleType>();
for (const type of ALL_VEHICLE_TYPES) if (!VEHICLE_TYPES_BY_ID.has(type.id)) VEHICLE_TYPES_BY_ID.set(type.id, type);

function asArray<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [];
}

export function hasBuiltRoad(state: Pick<GameState, 'roads'>): boolean {
  return asArray<boolean>(state?.roads).some((tile) => tile === true);
}

export function hasBuiltStop(state: Pick<GameState, 'stations'>): boolean {
  return asArray<unknown>(state?.stations).length > 0;
}

export function hasBuiltDepot(state: Pick<GameState, 'depots'>): boolean {
  return asArray<unknown>(state?.depots).length > 0;
}

export function hasBoughtTruck(state: Pick<GameState, 'truck' | 'vehicles'>): boolean {
  if (state && getLiveTruckView(state as GameState)) return true;
  return asArray<unknown>(state?.vehicles).length > 0;
}

export function hasAnyOrders(state: Pick<GameState, 'truck' | 'routes'>): boolean {
  const truck = state ? getLiveTruckView(state as GameState) : null;
  if (truck && asArray<unknown>(truck.orders).length > 0) return true;
  return asArray<{ orders?: unknown }>(state?.routes).some(
    (route) => route && asArray<unknown>(route.orders).length > 0,
  );
}

// True once the player reaches the first vehicle unlock: a non-starter type is granted by
// milestones or a contract, a contract is complete, or year and milestones unlock a type.
export function hasFirstUnlock(state: Pick<GameState, 'unlocks' | 'day'>): boolean {
  const unlocks = state?.unlocks;
  if (!unlocks || typeof unlocks !== 'object') return false;
  const granted = asArray<string>(unlocks.unlockedTypeIds).filter((id) => typeof id === 'string');
  for (const id of granted) {
    const type = VEHICLE_TYPES_BY_ID.get(id);
    // An unknown granted id still counts as an unlock; a granted starter type does not.
    if (!type || !type.unlock.starter) return true;
  }
  if (asArray<unknown>(unlocks.completedContracts).length > 0) return true;
  const day = typeof state.day === 'number' && Number.isFinite(state.day) ? state.day : 0;
  const year = dateFromDay(day, SETTINGS.startYear).year;
  for (const type of ALL_VEHICLE_TYPES) {
    if (type.unlock.starter) continue;
    if (computeUnlockProgress(type, unlocks, year).unlocked) return true;
  }
  return false;
}

export const TUTORIAL_STEPS: readonly TutorialStepDef[] = Object.freeze([
  Object.freeze({
    id: 'roads',
    title: 'Build a road',
    text: 'Pick the road tool and drag from an industry to a town to lay road tiles between them.',
    hint: 'Roads connect industries and towns. Each tile costs a little money.',
    shortcut: '2',
    isComplete: (state: GameState) => hasBuiltRoad(state),
  }),
  Object.freeze({
    id: 'stops',
    title: 'Place truck stops',
    text: 'Use the truck stop tool on a tile beside an industry, and another beside a town. Stops are where trucks load and unload.',
    hint: 'You need at least one pickup stop and one drop-off stop. Press R to rotate a stop before you place it.',
    shortcut: '5',
    isComplete: (state: GameState) => hasBuiltStop(state),
  }),
  Object.freeze({
    id: 'depot',
    title: 'Build a road depot',
    text: 'Place a road depot beside your road network. New trucks are bought at depots and serviced there.',
    hint: 'A depot on a disconnected tile cannot reach your roads, so keep it next to a road tile.',
    shortcut: '4',
    isComplete: (state: GameState) => hasBuiltDepot(state),
  }),
  Object.freeze({
    id: 'truck',
    title: 'Buy your first truck',
    text: 'Open Buy vehicles (V), pick a truck model and click a road tile or a connected depot to buy it.',
    hint: 'Start with a Small Truck. It is cheap and carries general, bulk and chilled cargo.',
    shortcut: '6',
    isComplete: (state: GameState) => hasBoughtTruck(state),
  }),
  Object.freeze({
    id: 'orders',
    title: 'Set truck orders',
    text: 'Open the Fleet panel (F) or the Orders tool (7) and add a load stop, then an unload stop for your truck.',
    hint: 'A truck needs at least one load and one drop-off order before it can earn money.',
    shortcut: '7',
    isComplete: (state: GameState) => hasAnyOrders(state),
  }),
  Object.freeze({
    id: 'unlock',
    title: 'Reach your first unlock',
    text: 'Deliver cargo and grow your routes. New vehicle types unlock by year, company milestones or contracts.',
    hint: 'Each delivery counts toward milestones. The first City Van unlocks after one delivery.',
    shortcut: 'F',
    isComplete: (state: GameState) => hasFirstUnlock(state),
  }),
]);

export interface TutorialStepView {
  readonly id: TutorialStepId;
  readonly index: number;
  readonly title: string;
  readonly text: string;
  readonly hint: string;
  readonly shortcut: string;
  readonly complete: boolean;
  readonly current: boolean;
}

export interface TutorialView {
  readonly enabled: boolean;
  readonly skipped: boolean;
  readonly visible: boolean;
  readonly active: boolean;
  // The panel is a side hint card and never takes input away from the game.
  readonly blocking: boolean;
  readonly allDone: boolean;
  readonly currentStepId: TutorialStepId | null;
  readonly currentIndex: number;
  readonly totalSteps: number;
  readonly completedCount: number;
  readonly progressText: string;
  readonly title: string;
  readonly text: string;
  readonly hint: string;
  readonly shortcut: string;
  readonly summary: string;
  readonly steps: readonly TutorialStepView[];
}

export interface TutorialViewOptions {
  readonly skipped?: boolean;
  readonly enabled?: boolean;
}

// Build the read-only tutorial view from a game state. Completed steps tick off in order;
// the current step is the first incomplete one. When every step is done the panel hides.
export function buildTutorialView(state: GameState, options: TutorialViewOptions = {}): TutorialView {
  const enabled = options.enabled !== false;
  const skipped = options.skipped === true;
  const steps: TutorialStepView[] = [];
  let completedCount = 0;
  let currentIndex = -1;
  TUTORIAL_STEPS.forEach((def, index) => {
    const complete = def.isComplete(state);
    if (complete) completedCount++;
    else if (currentIndex === -1) currentIndex = index;
    steps.push({
      id: def.id,
      index,
      title: def.title,
      text: def.text,
      hint: def.hint,
      shortcut: def.shortcut,
      complete,
      current: false,
    });
  });
  const totalSteps = TUTORIAL_STEPS.length;
  const allDone = completedCount === totalSteps;
  const active = enabled && !skipped && !allDone;
  const currentIndexOut = currentIndex === -1 ? totalSteps - 1 : currentIndex;
  const currentDef = currentIndex === -1 ? null : TUTORIAL_STEPS[currentIndex];
  const currentStepId = active ? (currentDef?.id ?? null) : null;
  const finalSteps = steps.map((step) => ({
    ...step,
    current: active && step.index === currentIndexOut,
  }));
  const progressText = `${completedCount} of ${totalSteps} done`;
  const summary = allDone
    ? 'Tutorial complete. Keep building your company!'
    : skipped
      ? 'Tutorial skipped.'
      : currentDef
        ? `Step ${currentIndex + 1} of ${totalSteps}: ${currentDef.title}. ${progressText}.`
        : `Tutorial complete. ${progressText}.`;
  return Object.freeze({
    enabled,
    skipped,
    visible: active,
    active,
    blocking: false,
    allDone,
    currentStepId,
    currentIndex: active ? currentIndexOut : -1,
    totalSteps,
    completedCount,
    progressText,
    title: active && currentDef ? currentDef.title : allDone ? 'Tutorial complete' : 'Getting started',
    text: active && currentDef ? currentDef.text : allDone ? summary : '',
    hint: active && currentDef ? currentDef.hint : '',
    shortcut: active && currentDef ? currentDef.shortcut : '',
    summary,
    steps: Object.freeze(finalSteps),
  });
}

// --- Dismissal storage (skip or finish) ---

export interface TutorialStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface TutorialRecord {
  dismissed: boolean;
  reason: 'skipped' | 'completed';
  at: number;
}

function resolveStorage(storage?: TutorialStorage | null): TutorialStorage | null {
  if (storage) return storage;
  try {
    const candidate = (globalThis as { localStorage?: TutorialStorage }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

// Read the saved tutorial dismissal. Missing, malformed or unreadable data means not dismissed.
export function readTutorialDismissed(
  storage?: TutorialStorage | null,
  key: string = TUTORIAL_STORAGE_KEY,
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const raw = store.getItem(key);
    if (typeof raw !== 'string' || raw.trim() === '') return false;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === true) return true;
    if (parsed && typeof parsed === 'object') {
      const record = parsed as { dismissed?: unknown; skipped?: unknown };
      return record.dismissed === true || record.skipped === true;
    }
    return false;
  } catch {
    return false;
  }
}

function writeTutorialRecord(
  storage: TutorialStorage | null,
  key: string,
  record: TutorialRecord | null,
): void {
  if (!storage) return;
  try {
    if (record === null) storeRemove(storage, key);
    else storage.setItem(key, JSON.stringify(record));
  } catch {
    // Storage can be full or blocked; the tutorial still works for this session.
  }
}

function storeRemove(storage: TutorialStorage, key: string): void {
  if (typeof storage.removeItem === 'function') storage.removeItem(key);
  else storage.setItem(key, '');
}

export interface TutorialPanelOptions {
  // Injection for tests; defaults to globalThis.localStorage when available.
  readonly storage?: TutorialStorage | null;
  readonly storageKey?: string;
  // Set false to never show the tutorial (for example in a guided scenario).
  readonly enabled?: boolean;
  readonly onNotify?: (text: string, kind?: 'info' | 'error') => void;
  readonly onSkip?: () => void;
  readonly onFinish?: () => void;
  readonly onStep?: (stepId: TutorialStepId) => void;
}

export class TutorialPanel {
  private readonly options: TutorialPanelOptions;
  private readonly storage: TutorialStorage | null;
  private readonly storageKey: string;
  private root: HTMLElement | null = null;
  private container: HTMLElement | null = null;
  private headingEl: HTMLElement | null = null;
  private progressEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private skipButton: HTMLButtonElement | null = null;
  private stepRows = new Map<TutorialStepId, HTMLElement>();
  private dismissed: boolean;
  private view: TutorialView | null = null;
  private lastState: GameState | null = null;
  private lastStepId: TutorialStepId | null = null;
  private finishedNotified = false;

  constructor(options: TutorialPanelOptions = {}) {
    this.options = { ...options };
    this.storage = resolveStorage(options.storage ?? null);
    this.storageKey = typeof options.storageKey === 'string' && options.storageKey !== ''
      ? options.storageKey
      : TUTORIAL_STORAGE_KEY;
    this.dismissed = readTutorialDismissed(this.storage, this.storageKey);
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Tutorial panel needs a root element.');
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
    this.container = null;
    this.headingEl = null;
    this.progressEl = null;
    this.titleEl = null;
    this.textEl = null;
    this.hintEl = null;
    this.skipButton = null;
    this.stepRows = new Map();
  }

  isSkipped(): boolean {
    return this.dismissed;
  }

  getView(): TutorialView | null {
    return this.view;
  }

  // New game or save load: keep the saved skip/finish choice and re-read the state on the
  // next update. The panel never blocks the HUD.
  reset(): void {
    this.lastState = null;
    this.lastStepId = null;
    this.finishedNotified = false;
    this.refresh();
  }

  // Show the tutorial again and forget the saved dismissal.
  restart(): void {
    this.dismissed = false;
    this.lastStepId = null;
    this.finishedNotified = false;
    writeTutorialRecord(this.storage, this.storageKey, null);
    this.refresh();
  }

  // Skip the tutorial from the button or from game code. Saves the choice.
  skip(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    writeTutorialRecord(this.storage, this.storageKey, { dismissed: true, reason: 'skipped', at: Date.now() });
    this.refresh();
    this.notify('Tutorial skipped. Press F for Fleet, L for Routes or V to buy vehicles when you need them.');
    this.options.onSkip?.();
  }

  update(state: GameState): void {
    this.lastState = state;
    const view = buildTutorialView(state, { skipped: this.dismissed, enabled: this.options.enabled });
    // Finishing all steps dismisses the tutorial for later games too.
    if (this.options.enabled !== false && !this.dismissed && view.allDone) {
      this.dismissed = true;
      writeTutorialRecord(this.storage, this.storageKey, {
        dismissed: true,
        reason: 'completed',
        at: Date.now(),
      });
      if (!this.finishedNotified) {
        this.finishedNotified = true;
        this.notify('Tutorial complete. Build, deliver and unlock new vehicles!');
        this.options.onFinish?.();
      }
    } else if (view.active && view.currentStepId !== null && view.currentStepId !== this.lastStepId) {
      this.lastStepId = view.currentStepId;
      this.options.onStep?.(view.currentStepId);
    }
    this.refresh();
  }

  private refresh(): void {
    const state = this.lastState;
    const view = state
      ? buildTutorialView(state, { skipped: this.dismissed, enabled: this.options.enabled })
      : null;
    this.view = view;
    if (!view) return;
    this.render(view);
  }

  private buildDom(): void {
    const root = this.root;
    if (!root) return;
    const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return;
    const make = (tag: string, className: string, text = ''): HTMLElement => {
      const el = doc.createElement(tag) as HTMLElement;
      el.className = className;
      if (text !== '') el.textContent = text;
      return el;
    };
    const container = make('section', 'tutorial-panel');
    container.dataset.tutorial = 'panel';
    const head = make('div', 'tutorial-head');
    const heading = make('h2', 'tutorial-heading', 'Getting started');
    const progress = make('p', 'tutorial-progress', '');
    head.append(heading, progress);
    const steps = make('ol', 'tutorial-steps');
    this.stepRows = new Map();
    for (const step of TUTORIAL_STEPS) {
      const row = make('li', 'tutorial-step');
      row.dataset.step = step.id;
      const mark = make('span', 'tutorial-step-mark', '');
      mark.setAttribute('aria-hidden', 'true');
      const label = make('span', 'tutorial-step-label', step.title);
      row.append(mark, label);
      steps.append(row);
      this.stepRows.set(step.id, row);
    }
    const current = make('div', 'tutorial-current');
    const title = make('h3', 'tutorial-title', '');
    const text = make('p', 'tutorial-text', '');
    const hint = make('p', 'tutorial-hint', '');
    current.append(title, text, hint);
    const actions = make('div', 'tutorial-actions');
    const skip = doc.createElement('button') as HTMLButtonElement;
    skip.className = 'tutorial-skip';
    skip.type = 'button';
    skip.dataset.tutorialAction = 'skip';
    skip.textContent = 'Skip tutorial';
    skip.title = 'Hide the tutorial. You can turn it back on from the tutorial controls.';
    skip.addEventListener('click', () => this.skip());
    actions.append(skip);
    container.append(head, steps, current, actions);
    root.append(container);
    this.container = container;
    this.headingEl = heading;
    this.progressEl = progress;
    this.titleEl = title;
    this.textEl = text;
    this.hintEl = hint;
    this.skipButton = skip;
    root.classList?.add('tutorial-root');
  }

  private render(view: TutorialView): void {
    const container = this.container;
    if (!container) return;
    container.classList.toggle('hidden', !view.visible);
    container.dataset.tutorialState = view.allDone
      ? 'complete'
      : view.skipped
        ? 'skipped'
        : view.visible
          ? 'active'
          : 'disabled';
    if (this.headingEl) this.headingEl.textContent = 'Getting started';
    if (this.progressEl) this.progressEl.textContent = view.progressText;
    for (const step of view.steps) {
      const row = this.stepRows.get(step.id);
      if (!row) continue;
      row.classList.toggle('complete', step.complete);
      row.classList.toggle('current', step.current);
      row.dataset.complete = step.complete ? 'true' : 'false';
      row.dataset.current = step.current ? 'true' : 'false';
      const mark = row.children?.[0] ?? null;
      if (mark) mark.textContent = step.complete ? '✓' : step.current ? '▸' : '·';
    }
    if (this.titleEl) this.titleEl.textContent = view.title;
    if (this.textEl) this.textEl.textContent = view.text;
    if (this.hintEl) {
      this.hintEl.textContent = view.visible && view.hint !== ''
        ? `${view.hint} (Shortcut: ${view.shortcut})`
        : '';
    }
    if (this.skipButton) {
      this.skipButton.disabled = !view.visible;
      this.skipButton.setAttribute('aria-hidden', view.visible ? 'false' : 'true');
    }
  }

  private notify(text: string, kind: 'info' | 'error' = 'info'): void {
    this.options.onNotify?.(text, kind);
  }
}

export function createTutorialPanel(options: TutorialPanelOptions = {}): TutorialPanel {
  return new TutorialPanel(options);
}
