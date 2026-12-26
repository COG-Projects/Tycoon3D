import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createLiveNewGameStart, scenarioGoalsText } from '../../src/app/wiring/saveMenu';
import { DIFFICULTY_LEVELS } from '../../src/data/economy/difficulty';
import { MAP_SIZE_CHOICES, formatMapPickerSeed } from '../../src/data/maps/picker';
import { FIVE_PLUS_SANDBOX_SCENARIOS } from '../../src/data/scenarios/five';
import type { GameState } from '../../src/sim/types';
import {
  NEW_GAME_DIFFICULTY_CHOICES,
  NEW_GAME_PICKER_DEFAULTS,
  NEW_GAME_SCENARIO_CHOICES,
  type NewGamePickerOptions,
} from '../../src/ui/panels/mapPicker';
import {
  loadGameFromSlot,
  MenuController,
  saveGameToSlot,
  type MenuCallbacks,
} from '../../src/ui/panels/menu';

// UI-086 live New Game picker: the UI-072 picker mounts in the live menu overlay and its
// choice starts the game through UI-071 startLiveScenario.

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.className = [...new Set(tokens)].join(' ');
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names: string[]): void {
    this.write(this.tokens().filter((name) => !names.includes(name)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

interface FakeEvent {
  type: string;
  target: FakeElement | null;
  currentTarget: FakeElement | null;
  code?: string;
  shiftKey?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

class FakeElement {
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  disabled = false;
  title = '';
  type = '';
  value = '';
  checked = false;
  hidden = false;
  focusCount = 0;
  readonly classList = new FakeClassList(this);
  private readonly attrs = new Map<string, string>();

  constructor(
    readonly tagName: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parent = null;
      child.parentElement = null;
    }
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  focus(): void {
    this.focusCount += 1;
    this.ownerDocument.activeElement = this;
  }
  contains(target: FakeElement | null): boolean {
    let node = target;
    while (node) {
      if (node === this) return true;
      node = node.parentElement;
    }
    return false;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const selectors = selector.split(',').map((part) => part.trim());
    const out: FakeElement[] = [];
    const walk = (parent: FakeElement): void => {
      for (const child of parent.children) {
        if (selectors.some((part) => matchesFakeSelector(child, part))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  click(): void {
    if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName)) this.focus();
    this.dispatch('click');
  }
  trigger(type: string): void {
    this.dispatch(type);
  }
  private dispatch(type: string): void {
    const event: FakeEvent = { type, target: this, currentTarget: this };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      node = node.parentElement;
    }
  }
}

function matchesFakeSelector(el: FakeElement, selector: string): boolean {
  if (selector === 'button') return el.tagName === 'BUTTON';
  if (selector === 'input') return el.tagName === 'INPUT';
  if (selector === 'select') return el.tagName === 'SELECT';
  if (selector === 'textarea') return el.tagName === 'TEXTAREA';
  if (selector === 'a[href]') return el.tagName === 'A' && el.hasAttribute('href');
  if (selector === '[tabindex]:not([tabindex="-1"])') {
    return el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1';
  }
  if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  return el.tagName === selector.toUpperCase();
}

class FakeDocument {
  readonly listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  activeElement: FakeElement | null = null;
  private readonly byId = new Map<string, FakeElement>();

  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = this.createElement(tag);
    el.id = id;
    el.className = className;
    this.byId.set(id, el);
    return el;
  }
  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase(), this);
  }
  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }
  dispatchKeydown(code: string, options: { shiftKey?: boolean } = {}): FakeEvent {
    const event: FakeEvent = {
      type: 'keydown',
      target: this.activeElement,
      currentTarget: this,
      code,
      shiftKey: !!options.shiftKey,
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'keydown') listener.fn(event);
    }
    for (let node: FakeElement | null = this.activeElement; node; node = node.parentElement) {
      event.currentTarget = node;
      for (const listener of [...node.listeners]) {
        if (listener.type === 'keydown') listener.fn(event);
      }
    }
    return event;
  }
}

class MemoryStorage {
  private readonly store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

function makeFakeDom(): { doc: FakeDocument; el: (id: string) => FakeElement } {
  const doc = new FakeDocument();
  doc.add('btn-menu', 'button');
  doc.add('help', 'aside', 'panel');
  const root = doc.add('main-menu', 'div', 'menu-overlay hidden');
  const mainView = doc.add('menu-main', 'section', 'menu-view');
  const slotsView = doc.add('menu-slots', 'section', 'menu-view hidden');
  const settingsView = doc.add('menu-settings-panel', 'section', 'menu-view hidden');
  const pickerView = doc.add('menu-picker', 'section', 'menu-view hidden');
  const pickerRoot = doc.add('menu-picker-root', 'div');
  pickerView.append(pickerRoot);
  root.append(mainView, slotsView, settingsView, pickerView);

  const resume = doc.add('menu-resume', 'button', 'menu-button hidden');
  const newGame = doc.add('menu-new-game', 'button', 'menu-button primary');
  const loadGame = doc.add('menu-load-game', 'button', 'menu-button');
  const saveGame = doc.add('menu-save-game', 'button', 'menu-button hidden');
  const settings = doc.add('menu-settings', 'button', 'menu-button');
  for (const button of [resume, newGame, loadGame, saveGame, settings]) button.type = 'button';
  mainView.append(resume, newGame, loadGame, saveGame, settings);
  doc.add('menu-status', 'p', 'menu-status');
  doc.add('menu-goals', 'p', 'menu-status hidden');

  const slotsTitle = doc.add('menu-slots-title', 'h2');
  const slotList = doc.add('menu-slot-list', 'div', 'slot-list');
  const slotsMessage = doc.add('menu-slots-message', 'p', 'menu-message');
  const slotsBack = doc.add('menu-slots-back', 'button', 'menu-back');
  slotsView.append(slotsTitle, slotsBack, slotList, slotsMessage);

  const settingsBack = doc.add('menu-settings-back', 'button', 'menu-back');
  const helpCheck = doc.add('menu-setting-help', 'input');
  helpCheck.type = 'checkbox';
  const settingsMessage = doc.add('menu-settings-message', 'p', 'menu-message');
  settingsView.append(settingsBack, helpCheck, settingsMessage);

  return {
    doc,
    el: (id) => {
      const el = doc.getElementById(id);
      if (!el) throw new Error(`Missing fake element #${id}`);
      return el;
    },
  };
}

function descendants(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    for (const child of node.children) {
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function pickerAction(root: FakeElement, action: string, key: keyof FakeElement['dataset'], value?: string): FakeElement | undefined {
  return descendants(root).find(
    (node) =>
      node.dataset.action === action &&
      (value === undefined || node.dataset[key] === value),
  );
}

interface Calls {
  started: Array<{ options: NewGamePickerOptions; start: { state: GameState; message: string } }>;
  loads: Array<{ state: GameState; slot: number }>;
}

let previousDocument: unknown;
let previousStorage: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { localStorage?: unknown }).localStorage = previousStorage;
});

function setupMenu(): { dom: ReturnType<typeof makeFakeDom>; menu: MenuController; calls: Calls } {
  const dom = makeFakeDom();
  (globalThis as { document?: unknown }).document = dom.doc;
  const calls: Calls = { started: [], loads: [] };
  const callbacks: MenuCallbacks = {
    onNewGame: (options) => {
      calls.started.push({ options, start: createLiveNewGameStart(options) });
    },
    onLoadGame: (state, slot) => {
      calls.loads.push({ state, slot });
    },
    onSaveSlot: () => null,
    onResume: () => {},
    onQuitToMenu: () => {},
  };
  const menu = new MenuController(callbacks);
  return { dom, menu, calls };
}

describe('UI-086 live New Game picker', () => {
  test('New Game opens the picker view inside the main menu with the UI-072 choices', () => {
    const { dom, menu, calls } = setupMenu();
    const pickerRoot = dom.el('menu-picker-root');
    expect(descendants(pickerRoot)).toHaveLength(0);

    dom.el('menu-new-game').click();
    expect(menu.currentView).toBe('newgame');
    expect(menu.isOpen).toBe(true);
    expect(dom.el('main-menu').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-picker').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(true);
    expect(calls.started).toHaveLength(0);

    // Scenario, map size, difficulty, seed and action buttons come from the UI-072 picker.
    const scenarioButtons = descendants(pickerRoot).filter(
      (node) => node.dataset.action === 'select-scenario',
    );
    expect(scenarioButtons.map((button) => button.dataset.scenarioId)).toEqual(
      NEW_GAME_SCENARIO_CHOICES.map((choice) => choice.scenarioId),
    );
    expect(scenarioButtons.map((button) => button.textContent)).toEqual(
      NEW_GAME_SCENARIO_CHOICES.map((choice) => choice.name),
    );
    expect(scenarioButtons).toHaveLength(FIVE_PLUS_SANDBOX_SCENARIOS.length);
    const sizeButtons = descendants(pickerRoot).filter(
      (node) => node.dataset.action === 'select-map-size',
    );
    expect(sizeButtons.map((button) => button.dataset.mapSize)).toEqual(
      MAP_SIZE_CHOICES.map((choice) => String(choice.mapSize)),
    );
    const difficultyButtons = descendants(pickerRoot).filter(
      (node) => node.dataset.action === 'select-difficulty',
    );
    expect(difficultyButtons.map((button) => button.dataset.difficulty)).toEqual([...DIFFICULTY_LEVELS]);
    expect(NEW_GAME_DIFFICULTY_CHOICES.map((choice) => choice.level)).toEqual([...DIFFICULTY_LEVELS]);
    const seedInput = descendants(pickerRoot).find((node) => node.dataset.role === 'seed-input');
    expect(seedInput?.tagName).toBe('INPUT');
    expect(seedInput?.value).toBe(formatMapPickerSeed(NEW_GAME_PICKER_DEFAULTS.seed));
    const startButton = pickerAction(pickerRoot, 'start-game', 'action') as FakeElement;
    expect(startButton.textContent).toBe('Start game');
    expect(startButton.disabled).toBe(false);
    expect(pickerAction(pickerRoot, 'cancel', 'action')?.textContent).toBe('Back');
    expect(dom.el('menu-picker').contains(pickerRoot)).toBe(true);

    // Back returns to the main menu without starting a game.
    pickerAction(pickerRoot, 'cancel', 'action')!.click();
    expect(menu.currentView).toBe('main');
    expect(dom.el('menu-picker').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(false);
    expect(menu.isOpen).toBe(true);
    expect(calls.started).toHaveLength(0);

    // The picker mounts again on the next New Game click.
    dom.el('menu-new-game').click();
    expect(menu.currentView).toBe('newgame');
    expect(
      descendants(pickerRoot).filter((node) => node.dataset.action === 'select-scenario'),
    ).toHaveLength(FIVE_PLUS_SANDBOX_SCENARIOS.length);

    // Escape in the picker returns to the main menu without starting.
    dom.doc.activeElement = scenarioButtons[0] ?? null;
    dom.doc.dispatchKeydown('Escape');
    expect(menu.currentView).toBe('main');
    expect(dom.el('menu-picker').classList.contains('hidden')).toBe(true);
    expect(calls.started).toHaveLength(0);
  });

  test('the chosen scenario, size, seed and difficulty reach startLiveScenario and show goals', () => {
    const { dom, menu, calls } = setupMenu();
    dom.el('menu-new-game').click();
    const pickerRoot = dom.el('menu-picker-root');
    const startButton = pickerAction(pickerRoot, 'start-game', 'action') as FakeElement;
    const seedInput = descendants(pickerRoot).find(
      (node) => node.dataset.role === 'seed-input',
    ) as FakeElement;

    // Pick Coastal Trade, hard difficulty, a 256 map and seed 777.
    pickerAction(pickerRoot, 'select-scenario', 'scenarioId', 'coastal-trade')!.click();
    pickerAction(pickerRoot, 'select-difficulty', 'difficulty', 'hard')!.click();
    pickerAction(pickerRoot, 'select-map-size', 'mapSize', '256')!.click();
    seedInput.value = '777';
    seedInput.trigger('input');
    expect(startButton.disabled).toBe(false);

    // An invalid seed disables Start and blocks the start callback.
    seedInput.value = 'not-a-seed';
    seedInput.trigger('input');
    expect(startButton.disabled).toBe(true);
    startButton.click();
    expect(calls.started).toHaveLength(0);
    seedInput.value = '777';
    seedInput.trigger('input');
    expect(startButton.disabled).toBe(false);

    startButton.click();
    expect(calls.started).toHaveLength(1);
    const { options, start } = calls.started[0]!;
    expect(options).toEqual({
      scenarioId: 'coastal-trade',
      difficulty: 'hard',
      mapSize: 256,
      seed: 777,
    });

    // The live start goes through UI-071 startLiveScenario with the chosen options.
    const state = start.state;
    expect(state.scenarioRun?.scenarioId).toBe('coastal-trade');
    expect(state.scenarioRun?.seed).toBe(777);
    expect(state.mapSize).toBe(256);
    expect(state.seed).toBe(777);
    expect(state.difficulty).toBe('hard');
    expect(state.money).toBe(65_000);
    expect(state.rivals).toHaveLength(1);
    expect(state.rivals?.[0]?.name).toBe('Harbour Haul');

    // The picker choice shows the scenario goals in the start message and goals text.
    expect(start.message).toContain('New game started.');
    expect(start.message).toContain('Scenario: Coastal Trade.');
    expect(start.message).toContain('Goals:');
    expect(start.message).toContain('Complete 15 deliveries (target 15)');
    expect(start.message).toContain('Open two routes (target 2)');
    expect(scenarioGoalsText(state)).toBe(
      'Scenario: Coastal Trade. Goals: Complete 15 deliveries (target 15); Open two routes (target 2).',
    );

    // Starting from the picker closes the menu and marks the game active.
    expect(menu.isOpen).toBe(false);
    expect(menu.hasActiveGame).toBe(true);
    expect(menu.currentView).toBe('main');
  });

  test('the scenario choice survives save and load and the menu shows the goals line', () => {
    const { dom, menu, calls } = setupMenu();
    const start = createLiveNewGameStart({
      scenarioId: 'river-basin',
      difficulty: 'easy',
      mapSize: 256,
      seed: 4_242,
    });
    expect(start.message).toContain('Scenario: River Basin.');

    // Slot save and load keep the scenario run stored on the game state.
    expect(saveGameToSlot(1, start.state).ok).toBe(true);
    const loaded = loadGameFromSlot(1);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('expected saved slot');
    expect(loaded.state.scenarioRun).toEqual(start.state.scenarioRun);
    expect(loaded.state.scenarioRun?.scenarioId).toBe('river-basin');
    expect(loaded.state.scenarioRun?.seed).toBe(4_242);
    expect(loaded.state.difficulty).toBe('easy');
    expect(loaded.state.mapSize).toBe(256);
    expect(loaded.state.seed).toBe(4_242);
    expect(scenarioGoalsText(loaded.state)).toBe(scenarioGoalsText(start.state));

    // Loading that slot from the live menu returns the same scenario state.
    dom.el('menu-load-game').click();
    expect(menu.currentView).toBe('slots');
    const slot1 = dom
      .el('menu-slot-list')
      .children.find((row) => row.dataset.slot === '1');
    expect(slot1).toBeDefined();
    const loadButton = descendants(slot1 as FakeElement).find(
      (node) => node.dataset.action === 'load' && node.dataset.slot === '1',
    );
    loadButton?.click();
    expect(calls.loads).toHaveLength(1);
    expect(calls.loads[0]?.slot).toBe(1);
    expect(calls.loads[0]?.state.scenarioRun).toEqual(start.state.scenarioRun);

    // The menu goals line shows the scenario goals and hides for plain saves.
    const goalsEl = dom.el('menu-goals');
    expect(goalsEl.classList.contains('hidden')).toBe(true);
    menu.setScenarioGoals(scenarioGoalsText(start.state));
    expect(goalsEl.classList.contains('hidden')).toBe(false);
    expect(goalsEl.textContent).toBe(
      'Scenario: River Basin. Goals: Reach $120,000 cash (target 120000); Complete 18 deliveries (target 18); Open three routes (target 3).',
    );
    menu.setScenarioGoals(null);
    expect(goalsEl.classList.contains('hidden')).toBe(true);
    expect(goalsEl.textContent).toBe('');

    // A plain state without a scenario run has no goals text.
    expect(scenarioGoalsText({} as GameState)).toBeNull();
  });
});
