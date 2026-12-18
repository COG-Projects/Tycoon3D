// UI-014 UI polish, responsive layout classes and the new-player onboarding guide.
// Plain TypeScript and DOM APIs only, no Three.js.
//
// - Viewport classes on <html> (ui-compact, ui-regular, ui-large) drive polish.css so panels
//   fit 1280x720 and 1920x1080 without covering each other or the top bar.
// - The onboarding guide is a short step-by-step tour reachable from the main menu. The
//   first New game from the menu walks through it before the map opens; later new games
//   start straight away. Finishing or skipping stores the choice under a small key.
// - applyPolishToDocument marks existing empty states, lists and tips with shared classes so
//   the whole HUD looks consistent. It is safe to call more than once.

export type ViewportClass = 'compact' | 'regular' | 'large';

export const POLISH_BREAKPOINTS = Object.freeze({
  compactMaxWidth: 1366,
  compactMaxHeight: 768,
  largeMinWidth: 1800,
  largeMinHeight: 1000,
});

// Pick the layout class for a viewport size. Small or short windows use the compact layout;
// big windows use the roomy large layout; everything else is regular.
export function classifyViewport(width: unknown, height: unknown): ViewportClass {
  const w = typeof width === 'number' && Number.isFinite(width) ? width : 0;
  const h = typeof height === 'number' && Number.isFinite(height) ? height : 0;
  if (w <= 0 || h <= 0) return 'regular';
  if (w <= POLISH_BREAKPOINTS.compactMaxWidth || h <= POLISH_BREAKPOINTS.compactMaxHeight) {
    return 'compact';
  }
  if (w >= POLISH_BREAKPOINTS.largeMinWidth && h >= POLISH_BREAKPOINTS.largeMinHeight) {
    return 'large';
  }
  return 'regular';
}

export const POLISH_EMPTY_CLASS = 'ui-empty';
export const POLISH_LIST_CLASS = 'ui-list';
export const POLISH_TIP_CLASS = 'ui-tip';

export const POLISH_EMPTY_SELECTORS: readonly string[] = Object.freeze([
  '#truck-empty',
  '#orders-empty',
  '.hud-shell-empty',
  '.hud-shell-hint',
  '.menu-slot-empty',
  '.market-empty',
]);

export const POLISH_LIST_SELECTORS: readonly string[] = Object.freeze([
  '#orders-list',
  '#chains-list',
  '.hud-shell-list',
  '.slot-list',
  '.tutorial-steps',
  '.onboarding-points',
]);

export const POLISH_TIP_SELECTORS: readonly string[] = Object.freeze([
  '.tutorial-hint',
  '.onboarding-tip',
  '.menu-note',
  '#road-hint',
]);

export interface PolishApplyReport {
  readonly empties: number;
  readonly lists: number;
  readonly tips: number;
}

function addClassToMatches(doc: Document, selectors: readonly string[], className: string): number {
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  const seen = new Set<Element>();
  for (const selector of selectors) {
    let matches: ArrayLike<Element>;
    try {
      matches = doc.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of Array.from(matches as ArrayLike<Element>)) {
      if (!el || seen.has(el)) continue;
      seen.add(el);
      (el as { classList?: { add?: (...names: string[]) => void } }).classList?.add?.(className);
    }
  }
  return seen.size;
}

// Mark the static HUD's empty states, lists and tips with shared polish classes. The same
// look is also wired to the original selectors in polish.css so panels created later match.
export function applyPolishToDocument(doc?: Document): PolishApplyReport {
  const target = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!target) return { empties: 0, lists: 0, tips: 0 };
  const root = target.documentElement as HTMLElement | null;
  root?.classList?.add('ui-polished');
  return {
    empties: addClassToMatches(target, POLISH_EMPTY_SELECTORS, POLISH_EMPTY_CLASS),
    lists: addClassToMatches(target, POLISH_LIST_SELECTORS, POLISH_LIST_CLASS),
    tips: addClassToMatches(target, POLISH_TIP_SELECTORS, POLISH_TIP_CLASS),
  };
}

export interface PolishControllerOptions {
  readonly doc?: Document;
  readonly win?: Window;
}

// Applies the viewport layout class at startup and keeps it in step with window resizes.
export class PolishController {
  private readonly doc: Document;
  private readonly win: Window | null;
  private current: ViewportClass = 'regular';
  private readonly onResize = (): void => {
    if (this.win) this.applyViewport(this.win.innerWidth, this.win.innerHeight);
  };

  constructor(options: PolishControllerOptions = {}) {
    this.doc = options.doc ?? document;
    this.win =
      options.win ?? (typeof window !== 'undefined' ? window : null);
    applyPolishToDocument(this.doc);
    const width = this.win && typeof this.win.innerWidth === 'number' ? this.win.innerWidth : 1280;
    const height = this.win && typeof this.win.innerHeight === 'number' ? this.win.innerHeight : 720;
    this.applyViewport(width, height);
    this.win?.addEventListener?.('resize', this.onResize);
  }

  get viewportClass(): ViewportClass {
    return this.current;
  }

  // Set the layout classes for a viewport size and return the class that was chosen.
  applyViewport(width: unknown, height: unknown): ViewportClass {
    const next = classifyViewport(width, height);
    this.current = next;
    const root = this.doc.documentElement as HTMLElement | null;
    if (root?.classList) {
      root.classList.toggle('ui-compact', next === 'compact');
      root.classList.toggle('ui-regular', next === 'regular');
      root.classList.toggle('ui-large', next === 'large');
    }
    if (root && root.dataset) root.dataset.uiLayout = next;
    return next;
  }

  dispose(): void {
    this.win?.removeEventListener?.('resize', this.onResize);
  }
}

export const ONBOARDING_STORAGE_KEY = 'tycoon3d.onboarding.v1';

export interface OnboardingStep {
  readonly id: 'welcome' | 'roads' | 'stops' | 'vehicles' | 'orders';
  readonly title: string;
  readonly text: string;
  readonly points: readonly string[];
  readonly tip: string;
}

export const ONBOARDING_STEPS: readonly OnboardingStep[] = Object.freeze([
  Object.freeze({
    id: 'welcome' as const,
    title: 'Build a transport company',
    text: 'Connect industries and towns by road, rail, air and sea. Every delivery earns money; every road and vehicle costs money.',
    points: Object.freeze([
      'The top bar shows your money, the date and the game speed.',
      'Pause with Space and pick a speed with the 1x, 2x and 4x buttons.',
      'Press Esc to cancel the current tool or close a panel.',
    ]),
    tip: 'The Getting started panel in game tracks your first steps and ticks them off as you play.',
  }),
  Object.freeze({
    id: 'roads' as const,
    title: 'Build roads',
    text: 'Choose the Road tool and drag across the map to lay a straight road line between an industry, a depot and a town.',
    points: Object.freeze([
      'Press 2 or click Road. Press B to build and M to remove.',
      'Each road tile costs money, so keep lines short and direct.',
      'Drag with the left mouse button; right drag rotates the camera.',
    ]),
    tip: 'Roads must reach the entry tile of every building they serve.',
  }),
  Object.freeze({
    id: 'stops' as const,
    title: 'Place truck stops and depots',
    text: 'Put a truck stop next to a free part of an industry or town. A road depot parks trucks and connects them to the road network.',
    points: Object.freeze([
      'Press 5 for a truck stop and 4 for a road depot.',
      'Press R to rotate before you place it. The arrow marks the entry tile.',
      'The entry tile must join a road or the building shows as disconnected.',
    ]),
    tip: 'A processor stop unloads input cargo and loads output cargo in one visit.',
  }),
  Object.freeze({
    id: 'vehicles' as const,
    title: 'Buy your first truck',
    text: 'Pick a vehicle in the Buy panel, then click a road tile or a connected road depot on the map to place it.',
    points: Object.freeze([
      'Press 6 and click the map, or open Buy with V.',
      'Each vehicle costs money up front and running costs over time.',
      'The Fleet panel (F) lists every truck, train, plane and boat.',
    ]),
    tip: 'Start with one small truck on a short route before expanding your fleet.',
  }),
  Object.freeze({
    id: 'orders' as const,
    title: 'Add orders and deliver',
    text: 'Give your vehicle orders so it carries cargo between stops. Deliveries pay income when the cargo reaches the right stop.',
    points: Object.freeze([
      'Press 7 and click a truck stop to add it to the truck orders.',
      'Open Routes (L) for multi-vehicle routes and the full order editor.',
      'Watch Alerts (N) for vehicle problems and Overview (O) for your company.',
    ]),
    tip: 'Load and unload orders let one truck collect and drop different cargo in a single tour.',
  }),
]);

interface OnboardingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface StoredOnboardingRecord {
  readonly dismissed: boolean;
  readonly at?: number;
}

function resolveStorage(explicit?: OnboardingStorage | null): OnboardingStorage | null {
  if (explicit !== undefined) return explicit;
  try {
    return (globalThis as { localStorage?: OnboardingStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function parseOnboardingRecord(raw: string | null): StoredOnboardingRecord | null {
  if (raw === null) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
    const record = data as { dismissed?: unknown; at?: unknown };
    if (typeof record.dismissed !== 'boolean') return null;
    return {
      dismissed: record.dismissed,
      at: typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : undefined,
    };
  } catch {
    return null;
  }
}

export function readOnboardingDismissed(storage?: OnboardingStorage | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const record = parseOnboardingRecord(store.getItem(ONBOARDING_STORAGE_KEY));
    return record?.dismissed === true;
  } catch {
    return false;
  }
}

export function writeOnboardingDismissed(
  dismissed: boolean,
  storage?: OnboardingStorage | null,
  at: number = Date.now(),
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({ dismissed: !!dismissed, at: Number.isFinite(at) ? at : Date.now() }),
    );
    return true;
  } catch {
    return false;
  }
}

interface OnboardingKeyEventLike {
  key?: string;
  code?: string;
  shiftKey?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

export type OnboardingMode = 'new-game' | 'review';

export interface OnboardingGuideOptions {
  readonly doc?: Document;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly storage?: OnboardingStorage | null;
  // Called when a first-run guide finishes or is skipped from the New game flow.
  readonly onStartGame?: () => void;
  readonly onClose?: () => void;
  readonly notify?: (text: string, kind?: 'info' | 'error') => void;
  readonly now?: () => number;
}

// New-player onboarding overlay controller. It walks through ONBOARDING_STEPS with Back,
// Next and Skip, traps Tab while open and closes on Escape. In the New game flow its finish
// or skip callback starts the game; in review mode it just closes and returns focus.
export class OnboardingGuide {
  private readonly doc: Document;
  private readonly win: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  private readonly storage: OnboardingStorage | null;
  private readonly cb: OnboardingGuideOptions;
  private readonly overlay: HTMLElement;
  private readonly progressEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly pointsEl: HTMLElement;
  private readonly tipEl: HTMLElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly skipBtn: HTMLButtonElement;
  private readonly menuButton: HTMLElement | null;
  private readonly keyHandler = (event: Event): void => {
    this.handleKeydown(event as unknown as OnboardingKeyEventLike);
  };

  private index = 0;
  private mode: OnboardingMode = 'review';
  private pendingStart: (() => void) | null = null;
  private dismissed: boolean;
  private opener: HTMLElement | null = null;

  constructor(options: OnboardingGuideOptions = {}) {
    this.cb = options;
    this.doc = options.doc ?? document;
    this.win = options.win ?? (typeof window !== 'undefined' ? window : null);
    this.storage = resolveStorage(options.storage);
    this.dismissed = readOnboardingDismissed(this.storage);
    this.overlay = this.byId<HTMLElement>('onboarding-overlay');
    this.progressEl = this.byId<HTMLElement>('onboarding-progress');
    this.titleEl = this.byId<HTMLElement>('onboarding-title');
    this.textEl = this.byId<HTMLElement>('onboarding-text');
    this.pointsEl = this.byId<HTMLElement>('onboarding-points');
    this.tipEl = this.byId<HTMLElement>('onboarding-tip');
    this.backBtn = this.byId<HTMLButtonElement>('onboarding-back');
    this.nextBtn = this.byId<HTMLButtonElement>('onboarding-next');
    this.skipBtn = this.byId<HTMLButtonElement>('onboarding-skip');
    this.menuButton = this.doc.getElementById('menu-onboarding-open');
    this.bind();
    this.render();
  }

  private byId<T extends HTMLElement>(id: string): T {
    const el = this.doc.getElementById(id);
    if (!el) throw new Error(`Missing element #${id}`);
    return el as T;
  }

  private bind(): void {
    this.menuButton?.addEventListener('click', () => this.openFromMenu());
    this.backBtn.addEventListener('click', () => this.back());
    this.nextBtn.addEventListener('click', () => this.next());
    this.skipBtn.addEventListener('click', () => this.skip());
    this.win?.addEventListener?.('keydown', this.keyHandler, true);
  }

  get isOpen(): boolean {
    return !this.overlay.classList.contains('hidden');
  }

  get modeName(): OnboardingMode {
    return this.mode;
  }

  get stepIndex(): number {
    return this.index;
  }

  get currentStep(): OnboardingStep {
    return ONBOARDING_STEPS[this.index]!;
  }

  get isDismissed(): boolean {
    return this.dismissed;
  }

  // New game from the main menu: first-time players see the guide before the map opens.
  // Returning players (guide already dismissed) start straight away.
  beginNewGame(start: () => void): void {
    if (this.dismissed) {
      start();
      return;
    }
    this.mode = 'new-game';
    this.pendingStart = start;
    this.index = 0;
    this.show();
  }

  // Open the guide from the main menu button without starting a game.
  openFromMenu(): void {
    this.mode = 'review';
    this.pendingStart = null;
    this.index = 0;
    this.opener = this.doc.activeElement as HTMLElement | null;
    this.show();
  }

  next(): void {
    if (!this.isOpen) return;
    if (this.index < ONBOARDING_STEPS.length - 1) {
      this.index += 1;
      this.render();
      return;
    }
    this.finish();
  }

  back(): void {
    if (!this.isOpen || this.index <= 0) return;
    this.index -= 1;
    this.render();
  }

  // Finish the guide: store the dismissal and start a pending new game, if any.
  finish(): void {
    if (!this.isOpen) return;
    const start = this.pendingStart;
    const mode = this.mode;
    this.pendingStart = null;
    this.markDismissed();
    this.hide();
    this.notify(mode === 'new-game' ? 'Guide complete. New game started.' : 'Guide closed.');
    if (mode === 'new-game' && start) start();
    else this.restoreFocus();
  }

  // Skip the guide: store the dismissal and continue the pending new game, if any.
  skip(): void {
    if (!this.isOpen) return;
    const start = this.pendingStart;
    const mode = this.mode;
    this.pendingStart = null;
    this.markDismissed();
    this.hide();
    if (mode === 'new-game' && start) {
      this.notify('Guide skipped. New game started.');
      start();
    } else {
      this.notify('Guide closed.');
      this.restoreFocus();
    }
  }

  private markDismissed(): void {
    this.dismissed = true;
    writeOnboardingDismissed(true, this.storage, this.cb.now?.() ?? Date.now());
  }

  private show(): void {
    this.render();
    this.overlay.classList.remove('hidden');
    this.focusFirst();
  }

  private hide(): void {
    this.overlay.classList.add('hidden');
  }

  private notify(text: string, kind: 'info' | 'error' = 'info'): void {
    this.cb.notify?.(text, kind);
  }

  private restoreFocus(): void {
    const target = this.opener ?? this.menuButton;
    this.opener = null;
    if (target && typeof (target as HTMLElement).focus === 'function') {
      try {
        target.focus();
      } catch {
        // Focus moves are best effort when the menu is closing.
      }
    }
  }

  private focusableButtons(): HTMLButtonElement[] {
    return [this.backBtn, this.nextBtn, this.skipBtn].filter((btn) => !btn.disabled && !btn.classList.contains('hidden'));
  }

  private focusFirst(): void {
    const first = this.focusableButtons()[0];
    if (first && typeof first.focus === 'function') {
      try {
        first.focus();
      } catch {
        // Focus moves are best effort; the guide still works with the mouse.
      }
    }
  }

  private render(): void {
    const step = this.currentStep;
    const total = ONBOARDING_STEPS.length;
    this.overlay.dataset.mode = this.mode;
    this.overlay.dataset.step = step.id;
    this.progressEl.textContent = `Step ${this.index + 1} of ${total}`;
    this.titleEl.textContent = step.title;
    this.textEl.textContent = step.text;
    const items = step.points.map((point) => {
      const li = this.doc.createElement('li');
      li.textContent = point;
      return li;
    });
    this.pointsEl.replaceChildren(...items);
    this.tipEl.textContent = step.tip;
    this.backBtn.disabled = this.index === 0;
    const last = this.index === total - 1;
    this.nextBtn.textContent = last ? (this.mode === 'new-game' ? 'Start playing' : 'Close') : 'Next';
    this.skipBtn.classList.toggle('hidden', this.mode === 'review');
    this.skipBtn.textContent = 'Skip guide';
  }

  // Keyboard support: Escape skips (or closes review), arrows move between steps and Tab
  // stays inside the visible guide buttons. Returns true when the event was used.
  handleKeydown(event: OnboardingKeyEventLike): boolean {
    if (!this.isOpen || !event) return false;
    const key = event.key ?? '';
    const code = event.code ?? '';
    if (key === 'Escape' || code === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      this.skip();
      return true;
    }
    if (key === 'ArrowRight' || code === 'ArrowRight') {
      event.preventDefault?.();
      event.stopPropagation?.();
      this.next();
      return true;
    }
    if (key === 'ArrowLeft' || code === 'ArrowLeft') {
      event.preventDefault?.();
      event.stopPropagation?.();
      this.back();
      return true;
    }
    if (key === 'Tab' || code === 'Tab') {
      event.preventDefault?.();
      event.stopPropagation?.();
      const buttons = this.focusableButtons();
      if (buttons.length === 0) return true;
      const active = this.doc.activeElement as HTMLElement | null;
      let index = active ? buttons.indexOf(active as HTMLButtonElement) : -1;
      if (index === -1) index = event.shiftKey ? 0 : buttons.length - 1;
      const nextIndex = event.shiftKey
        ? (index - 1 + buttons.length) % buttons.length
        : (index + 1) % buttons.length;
      buttons[nextIndex]?.focus?.();
      return true;
    }
    return false;
  }

  dispose(): void {
    this.win?.removeEventListener?.('keydown', this.keyHandler, true);
    this.hide();
    this.pendingStart = null;
    this.opener = null;
  }
}
