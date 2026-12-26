import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SETTINGS } from '../../src/data/settings';
import { formatDate } from '../../src/sim/date';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TruckState } from '../../src/sim/types';
import {
  createSaveSlotMetadata,
  DEFAULT_MENU_SETTINGS,
  deleteSaveSlot,
  listSaveSlots,
  loadGameFromSlot,
  MenuController,
  readMenuSettings,
  saveGameToSlot,
  SAVE_SLOT_COUNT,
  SAVE_SLOT_KEY_PREFIX,
  slotStorageKey,
  UI_SETTINGS_KEY,
  writeMenuSettings,
  type MenuCallbacks,
} from '../../src/ui/panels/menu';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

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

interface FakeEvent {
  type: string;
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

interface FakeKeyEvent extends FakeEvent {
  code: string;
  shiftKey: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

class FakeDocument {
  readonly listeners: Array<{ type: string; fn: (event: FakeKeyEvent) => void }> = [];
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

  addEventListener(type: string, fn: (event: FakeKeyEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  dispatchKeydown(code: string, options: { shiftKey?: boolean } = {}): FakeKeyEvent {
    const event: FakeKeyEvent = {
      type: 'keydown',
      target: this.activeElement,
      currentTarget: this,
      code,
      shiftKey: !!options.shiftKey,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault: () => {
        event.defaultPrevented = true;
      },
      stopPropagation: () => {
        event.propagationStopped = true;
      },
    };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'keydown') listener.fn(event);
    }
    return event;
  }
}

function makeFakeDom(): { doc: FakeDocument; el: (id: string) => FakeElement } {
  const doc = new FakeDocument();
  doc.add('btn-menu', 'button');
  doc.add('btn-save', 'button');
  doc.add('btn-load', 'button');
  doc.add('help', 'aside', 'panel');
  const root = doc.add('main-menu', 'div', 'menu-overlay hidden');
  const mainView = doc.add('menu-main', 'section', 'menu-view');
  const slotsView = doc.add('menu-slots', 'section', 'menu-view hidden');
  const settingsView = doc.add('menu-settings-panel', 'section', 'menu-view hidden');
  const pickerView = doc.add('menu-picker', 'section', 'menu-view hidden');
  const pickerRoot = doc.add('menu-picker-root', 'div');
  pickerView.append(pickerRoot);
  doc.add('menu-goals', 'p', 'menu-status hidden');
  root.append(mainView, slotsView, settingsView, pickerView);
  const resume = doc.add('menu-resume', 'button', 'menu-button hidden');
  resume.type = 'button';
  const newGame = doc.add('menu-new-game', 'button', 'menu-button primary');
  const loadGame = doc.add('menu-load-game', 'button', 'menu-button');
  const saveGame = doc.add('menu-save-game', 'button', 'menu-button hidden');
  const settings = doc.add('menu-settings', 'button', 'menu-button');
  for (const button of [resume, newGame, loadGame, saveGame, settings]) button.type = 'button';
  mainView.append(resume, newGame, loadGame, saveGame, settings);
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

interface MockStorage {
  store: Map<string, string>;
  storage: Storage;
}

function mockStorage(): MockStorage {
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  } as Storage;
  return { store, storage };
}

function throwingStorage(): Storage {
  const fail = (): never => {
    throw new Error('storage unavailable');
  };
  return {
    get length(): number {
      return fail();
    },
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  } as Storage;
}

let previousDocument: unknown;
let previousStorage: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const { storage } = mockStorage();
  (globalThis as { localStorage?: unknown }).localStorage = storage;
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { localStorage?: unknown }).localStorage = previousStorage;
});

function makeTruck(tile: { x: number; y: number }, overrides: Partial<TruckState> = {}): TruckState {
  return {
    id: 1,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile,
    lastDir: { dx: 1, dy: 0 },
    orders: [],
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    cargo: null,
    tripDistance: 0,
    tripTicks: 0,
    alert: null,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
    ...overrides,
  };
}

function findLandTile(sim: Simulation): { x: number; y: number } {
  const size = sim.state.mapSize;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (sim.state.heights[y * size + x] > 0) return { x, y };
    }
  }
  throw new Error('No land tile found');
}

interface StateOptions {
  seed?: number;
  company?: string;
  day?: number;
  money?: number;
  withTruck?: boolean;
}

function makeState(options: StateOptions = {}): { sim: Simulation; state: GameState } {
  const sim = Simulation.newGame(options.seed ?? 1);
  const state = sim.state;
  if (options.company !== undefined) state.company.name = options.company;
  if (options.day !== undefined) state.day = options.day;
  if (options.money !== undefined) {
    state.money = options.money;
    state.company.cash = options.money;
  }
  if (options.withTruck) {
    state.truck = makeTruck(findLandTile(sim), { id: 1, name: 'Truck 1' });
  }
  return { sim, state };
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

function textOf(root: FakeElement): string {
  let text = root.textContent;
  for (const child of root.children) text += ` ${textOf(child)}`;
  return text;
}

function findButton(root: FakeElement, action: string, slot?: number): FakeElement | undefined {
  return descendants(root).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      node.dataset.action === action &&
      (slot === undefined || node.dataset.slot === String(slot)),
  );
}

function slotRows(doc: FakeDocument): FakeElement[] {
  const list = doc.getElementById('menu-slot-list');
  if (!list) throw new Error('Missing slot list');
  return list.children;
}

function findSlotRow(doc: FakeDocument, slot: number): FakeElement {
  const row = slotRows(doc).find((child) => child.dataset.slot === String(slot));
  if (!row) throw new Error(`Missing slot row ${slot}`);
  return row;
}

function setStorage(storage: Storage): void {
  (globalThis as { localStorage?: unknown }).localStorage = storage;
}

function makeCallbacks(
  stateProvider: () => GameState | null,
): {
  calls: {
    newGame: number;
    loads: Array<{ state: GameState; slot: number }>;
    saves: number[];
    resumes: number;
    quits: number;
  };
  callsRef: {
    setStateProvider: (provider: () => GameState | null) => void;
  };
  callbacks: MenuCallbacks;
} {
  const calls = {
    newGame: 0,
    loads: [] as Array<{ state: GameState; slot: number }>,
    saves: [] as number[],
    resumes: 0,
    quits: 0,
  };
  let provider = stateProvider;
  const callbacks: MenuCallbacks = {
    onNewGame: () => {
      calls.newGame += 1;
    },
    onLoadGame: (state, slot) => {
      calls.loads.push({ state, slot });
    },
    onSaveSlot: (slot) => {
      calls.saves.push(slot);
      return provider();
    },
    onResume: () => {
      calls.resumes += 1;
    },
    onQuitToMenu: () => {
      calls.quits += 1;
    },
  };
  return {
    calls,
    callsRef: {
      setStateProvider: (next) => {
        provider = next;
      },
    },
    callbacks,
  };
}

describe('UI-010 main menu and save slots', () => {
  test('slot metadata records company, date, trucks and cash without mutating state', () => {
    const { sim, state } = makeState({
      company: 'Northern Haulage',
      day: 45,
      money: 23_456,
      withTruck: true,
    });
    const before = JSON.stringify({
      company: state.company.name,
      day: state.day,
      money: state.money,
      truck: state.truck,
    });
    const metadata = createSaveSlotMetadata(state);
    expect(Object.isFrozen(metadata)).toBe(true);
    expect(metadata.company).toBe('Northern Haulage');
    expect(metadata.day).toBe(45);
    expect(metadata.date).toBe(formatDate(45, SETTINGS.startYear));
    expect(metadata.trucks).toBe(1);
    expect(metadata.cash).toBe(23_456);
    expect(
      JSON.stringify({
        company: state.company.name,
        day: state.day,
        money: state.money,
        truck: state.truck,
      }),
    ).toBe(before);

    const empty = Simulation.newGame(2);
    expect(createSaveSlotMetadata(empty.state).trucks).toBe(0);
    expect(createSaveSlotMetadata(empty.state).company).toBe('Tycoon Transport');
    empty.state.company.name = '   ';
    expect(createSaveSlotMetadata(empty.state).company).toBe('Tycoon Transport');

    // A fleet truck without the legacy truck signal is still counted.
    const fleet = Simulation.newGame(3).state;
    fleet.truck = null;
    fleet.vehicles.push({ transport: 'truck' } as unknown as (typeof fleet.vehicles)[number]);
    const fleetMetadata = createSaveSlotMetadata(fleet);
    expect(fleetMetadata.trucks).toBe(1);
  });

  test('save slots store full validated state and metadata, and load, overwrite and delete cleanly', () => {
    const { store, storage } = mockStorage();
    setStorage(storage);

    expect(SAVE_SLOT_COUNT).toBe(3);
    expect(slotStorageKey(1)).toBe(`${SAVE_SLOT_KEY_PREFIX}1`);
    const initial = listSaveSlots();
    expect(initial).toHaveLength(3);
    expect(initial.map((slot) => slot.slot)).toEqual([1, 2, 3]);
    expect(initial.every((slot) => !slot.occupied && slot.metadata === null)).toBe(true);

    const alpha = makeState({
      seed: 1,
      company: 'Alpha Logistics',
      day: 12,
      money: 34_567,
      withTruck: true,
    });
    const savedAlpha = saveGameToSlot(1, alpha.state);
    expect(savedAlpha.ok).toBe(true);
    if (!savedAlpha.ok) throw new Error('expected saved slot');
    expect(savedAlpha.summary.slot).toBe(1);
    expect(savedAlpha.summary.occupied).toBe(true);
    expect(savedAlpha.summary.metadata).toEqual({
      company: 'Alpha Logistics',
      date: formatDate(12, SETTINGS.startYear),
      day: 12,
      trucks: 1,
      cash: 34_567,
    });
    expect(store.has(slotStorageKey(1))).toBe(true);
    const raw = JSON.parse(store.get(slotStorageKey(1))!) as {
      version: number;
      metadata: { company: string; date: string; day: number; trucks: number; cash: number };
      state: { version: number; company: { name: string }; money: number; day: number };
    };
    expect(raw.version).toBe(1);
    expect(raw.state.version).toBe(SAVE_VERSION);
    expect(raw.metadata.company).toBe('Alpha Logistics');
    expect(raw.metadata.date).toBe(formatDate(12, SETTINGS.startYear));
    expect(raw.metadata.trucks).toBe(1);
    expect(raw.metadata.cash).toBe(34_567);

    const beta = makeState({ seed: 2, company: 'Beta Freight', day: 30, money: 9_999 });
    expect(saveGameToSlot(2, beta.state).ok).toBe(true);

    const list = listSaveSlots();
    expect(list[0].occupied).toBe(true);
    expect(list[0].metadata?.company).toBe('Alpha Logistics');
    expect(list[1].occupied).toBe(true);
    expect(list[1].metadata?.company).toBe('Beta Freight');
    expect(list[1].metadata?.trucks).toBe(0);
    expect(list[2].occupied).toBe(false);
    expect(list[2].metadata).toBeNull();

    const loadedAlpha = loadGameFromSlot(1);
    expect(loadedAlpha.ok).toBe(true);
    if (!loadedAlpha.ok) throw new Error('expected loaded slot');
    expect(loadedAlpha.state.company.name).toBe('Alpha Logistics');
    expect(loadedAlpha.state.day).toBe(12);
    expect(loadedAlpha.state.money).toBe(34_567);
    expect(loadedAlpha.state.truck?.name).toBe('Truck 1');
    expect(loadedAlpha.metadata).toEqual(list[0].metadata);
    expect(loadedAlpha.state).not.toBe(alpha.state);

    // Overwrite slot 1 with a new company, date, trucks and cash.
    const alpha2 = makeState({
      seed: 3,
      company: 'Alpha Two',
      day: 60,
      money: 5_000,
      withTruck: true,
    });
    expect(saveGameToSlot(1, alpha2.state).ok).toBe(true);
    const afterOverwrite = listSaveSlots();
    expect(afterOverwrite[0].metadata?.company).toBe('Alpha Two');
    expect(afterOverwrite[0].metadata?.day).toBe(60);
    expect(afterOverwrite[0].metadata?.date).toBe(formatDate(60, SETTINGS.startYear));
    expect(afterOverwrite[0].metadata?.trucks).toBe(1);
    expect(afterOverwrite[0].metadata?.cash).toBe(5_000);
    const loadedAlpha2 = loadGameFromSlot(1);
    expect(loadedAlpha2.ok).toBe(true);
    if (loadedAlpha2.ok) expect(loadedAlpha2.state.company.name).toBe('Alpha Two');

    // Delete slot 2.
    expect(deleteSaveSlot(2)).toEqual({ ok: true });
    expect(listSaveSlots()[1].occupied).toBe(false);
    expect(loadGameFromSlot(2)).toEqual({ ok: false, error: 'Save slot 2 is empty.' });
    expect(deleteSaveSlot(2)).toEqual({ ok: true });

    // Invalid slot numbers are rejected consistently.
    const badSlots = [0, 4, 1.5, Number.NaN];
    for (const bad of badSlots) {
      expect(saveGameToSlot(bad, alpha.state)).toEqual({
        ok: false,
        error: 'Save slot must be a whole number from 1 to 3.',
      });
      expect(loadGameFromSlot(bad)).toEqual({
        ok: false,
        error: 'Save slot must be a whole number from 1 to 3.',
      });
      expect(deleteSaveSlot(bad)).toEqual({
        ok: false,
        error: 'Save slot must be a whole number from 1 to 3.',
      });
    }
    expect(listSaveSlots()).toHaveLength(3);

    // Corrupt JSON and invalid state records read as empty and report load errors.
    store.set(slotStorageKey(3), '{not json');
    expect(loadGameFromSlot(3)).toEqual({
      ok: false,
      error: 'Saved game in slot 3 is not valid.',
    });
    expect(listSaveSlots()[2].occupied).toBe(false);
    store.set(slotStorageKey(3), JSON.stringify({ version: 1, metadata: {}, state: { broken: true } }));
    expect(loadGameFromSlot(3)).toEqual({
      ok: false,
      error: 'Saved game in slot 3 is not valid.',
    });
    expect(listSaveSlots()[2].occupied).toBe(false);
    store.set(slotStorageKey(3), JSON.stringify({ version: 99, metadata: {}, state: alpha.state }));
    expect(loadGameFromSlot(3).ok).toBe(false);

    // A valid state with broken metadata falls back to freshly computed metadata.
    expect(saveGameToSlot(3, alpha2.state).ok).toBe(true);
    const tampered = JSON.parse(store.get(slotStorageKey(3))!) as { metadata: unknown; state: unknown };
    tampered.metadata = { company: 42 };
    store.set(slotStorageKey(3), JSON.stringify(tampered));
    const recovered = loadGameFromSlot(3);
    expect(recovered.ok).toBe(true);
    if (recovered.ok) expect(recovered.metadata.company).toBe('Alpha Two');
    expect(listSaveSlots()[2].metadata?.company).toBe('Alpha Two');

    // Invalid state refuses to save.
    expect(saveGameToSlot(1, { broken: true } as unknown as GameState)).toEqual({
      ok: false,
      error: 'This game state cannot be saved.',
    });
  });

  test('save slot storage failures are reported without throwing', () => {
    setStorage(throwingStorage());
    const { state } = makeState({ company: 'Storage Fail' });
    expect(listSaveSlots()).toEqual([
      { slot: 1, occupied: false, metadata: null },
      { slot: 2, occupied: false, metadata: null },
      { slot: 3, occupied: false, metadata: null },
    ]);
    expect(saveGameToSlot(1, state)).toEqual({
      ok: false,
      error: 'Could not save to slot 1 in this browser.',
    });
    expect(loadGameFromSlot(1)).toEqual({
      ok: false,
      error: 'Could not read browser storage.',
    });
    expect(deleteSaveSlot(1)).toEqual({
      ok: false,
      error: 'Could not delete save slot 1.',
    });

    // A storage that only fails on write reports a slot-specific save error.
    const { store, storage } = mockStorage();
    const failingWrite = {
      ...storage,
      get length() {
        return store.size;
      },
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: () => {
        throw new Error('quota');
      },
    } as unknown as Storage;
    setStorage(failingWrite);
    expect(saveGameToSlot(2, state)).toEqual({
      ok: false,
      error: 'Could not save to slot 2 in this browser.',
    });
    (globalThis as { localStorage?: unknown }).localStorage = undefined;
    expect(loadGameFromSlot(1)).toEqual({
      ok: false,
      error: 'Could not read browser storage.',
    });
    expect(saveGameToSlot(1, state)).toEqual({
      ok: false,
      error: 'Could not save the game in this browser.',
    });
  });

  test('menu settings persist showHelp and fall back to defaults on bad data', () => {
    expect(readMenuSettings()).toEqual(DEFAULT_MENU_SETTINGS);
    expect(DEFAULT_MENU_SETTINGS.showHelp).toBe(true);
    expect(Object.isFrozen(DEFAULT_MENU_SETTINGS)).toBe(true);

    const { store, storage } = mockStorage();
    setStorage(storage);
    expect(writeMenuSettings({ showHelp: false })).toBe(true);
    expect(JSON.parse(store.get(UI_SETTINGS_KEY)!)).toEqual({ showHelp: false });
    expect(readMenuSettings()).toEqual({ showHelp: false });
    expect(writeMenuSettings({ showHelp: true })).toBe(true);
    expect(readMenuSettings()).toEqual({ showHelp: true });

    store.set(UI_SETTINGS_KEY, '{broken');
    expect(readMenuSettings()).toEqual(DEFAULT_MENU_SETTINGS);
    store.set(UI_SETTINGS_KEY, JSON.stringify({ showHelp: 'no' }));
    expect(readMenuSettings()).toEqual(DEFAULT_MENU_SETTINGS);
    store.set(UI_SETTINGS_KEY, JSON.stringify({ showHelp: false }));
    expect(readMenuSettings()).toEqual({ showHelp: false });

    setStorage(throwingStorage());
    expect(readMenuSettings()).toEqual(DEFAULT_MENU_SETTINGS);
    expect(writeMenuSettings({ showHelp: false })).toBe(false);
  });

  test('MenuController starts a new game, opens settings, loads a slot, saves slots and quits to menu', () => {
    const { storage } = mockStorage();
    setStorage(storage);
    const alpha = makeState({
      company: 'Alpha Haul',
      day: 7,
      money: 34_567,
      withTruck: true,
    });
    expect(saveGameToSlot(1, alpha.state).ok).toBe(true);

    const dom = makeFakeDom();
    (globalThis as { document?: unknown }).document = dom.doc;
    const { calls, callsRef, callbacks } = makeCallbacks(() => alpha.state);
    const menu = new MenuController(callbacks);

    // Startup: main menu open, no active game yet.
    expect(menu.isOpen).toBe(true);
    expect(menu.currentView).toBe('main');
    expect(menu.hasActiveGame).toBe(false);
    expect(dom.el('main-menu').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-slots').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-settings-panel').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-resume').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-save-game').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-new-game').classList.contains('primary')).toBe(true);
    expect(dom.el('help').classList.contains('hidden')).toBe(false);

    // Settings: opens, shows help toggle, persists changes and toggles the help panel.
    dom.el('menu-settings').click();
    expect(menu.currentView).toBe('settings');
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-settings-panel').classList.contains('hidden')).toBe(false);
    const helpCheck = dom.el('menu-setting-help');
    expect(helpCheck.checked).toBe(true);
    helpCheck.checked = false;
    helpCheck.trigger('change');
    expect(menu.currentSettings).toEqual({ showHelp: false });
    expect(JSON.parse(storage.getItem(UI_SETTINGS_KEY)!)).toEqual({ showHelp: false });
    expect(dom.el('help').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-settings-message').textContent).toBe('Settings saved.');
    helpCheck.checked = true;
    helpCheck.trigger('change');
    expect(menu.currentSettings).toEqual({ showHelp: true });
    expect(dom.el('help').classList.contains('hidden')).toBe(false);
    dom.el('menu-settings-back').click();
    expect(menu.currentView).toBe('main');
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-settings-panel').classList.contains('hidden')).toBe(true);

    // Load game view: shows slot metadata and only offers Load on occupied slots.
    dom.el('menu-load-game').click();
    expect(menu.currentView).toBe('slots');
    expect(dom.el('menu-slots-title').textContent).toBe('Load game');
    expect(slotRows(dom.doc)).toHaveLength(3);
    const slot1 = findSlotRow(dom.doc, 1);
    const slot1Text = textOf(slot1);
    expect(slot1Text).toContain('Alpha Haul');
    expect(slot1Text).toContain(formatDate(7, SETTINGS.startYear));
    expect(slot1Text).toContain('Trucks: 1');
    expect(slot1Text).toContain('Cash: $34,567');
    expect(slot1.dataset.mode).toBe('load');
    expect(findButton(slot1, 'load', 1)).toBeDefined();
    expect(findButton(slot1, 'save', 1)).toBeUndefined();
    const slot2 = findSlotRow(dom.doc, 2);
    expect(textOf(slot2)).toContain('Empty slot');
    expect(slot2.className).toContain('empty');
    expect(findButton(slot2, 'load', 2)).toBeUndefined();

    // Loading a slot calls onLoadGame with the validated state and closes the menu.
    findButton(slot1, 'load', 1)!.click();
    expect(calls.loads).toHaveLength(1);
    expect(calls.loads[0]!.slot).toBe(1);
    expect(calls.loads[0]!.state.company.name).toBe('Alpha Haul');
    expect(calls.loads[0]!.state.day).toBe(7);
    expect(calls.loads[0]!.state.money).toBe(34_567);
    expect(menu.isOpen).toBe(false);
    expect(menu.hasActiveGame).toBe(true);
    expect(dom.el('main-menu').classList.contains('hidden')).toBe(true);

    // Quit to menu from game: pauses back to the main menu with Resume visible.
    dom.el('btn-menu').click();
    expect(calls.quits).toBe(1);
    expect(menu.isOpen).toBe(true);
    expect(menu.currentView).toBe('main');
    expect(dom.el('menu-resume').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-save-game').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-resume').classList.contains('primary')).toBe(true);
    expect(dom.el('menu-new-game').classList.contains('primary')).toBe(false);
    dom.el('menu-resume').click();
    expect(calls.resumes).toBe(1);
    expect(menu.isOpen).toBe(false);

    // In-game save flow: Save game opens slots; save buttons write state and refresh metadata.
    dom.el('btn-menu').click();
    dom.el('menu-save-game').click();
    expect(menu.currentView).toBe('slots');
    expect(dom.el('menu-slots-title').textContent).toBe('Save game');
    let row1 = findSlotRow(dom.doc, 1);
    let row2 = findSlotRow(dom.doc, 2);
    expect(row1.dataset.mode).toBe('save');
    expect(findButton(row1, 'save', 1)?.textContent).toBe('Overwrite');
    expect(findButton(row1, 'load', 1)).toBeDefined();
    expect(findButton(row2, 'save', 2)?.textContent).toBe('Save here');
    expect(findButton(row2, 'load', 2)).toBeUndefined();

    const gamma = makeState({
      company: 'Gamma Road',
      day: 20,
      money: 7_654,
      withTruck: true,
    });
    callsRef.setStateProvider(() => gamma.state);
    findButton(row2, 'save', 2)!.click();
    expect(calls.saves).toEqual([2]);
    expect(dom.el('menu-slots-message').textContent).toBe('Saved slot 2.');
    expect(slotRows(dom.doc)).toHaveLength(3);
    row2 = findSlotRow(dom.doc, 2);
    const row2Text = textOf(row2);
    expect(row2Text).toContain('Gamma Road');
    expect(row2Text).toContain(formatDate(20, SETTINGS.startYear));
    expect(row2Text).toContain('Trucks: 1');
    expect(row2Text).toContain('Cash: $7,654');
    expect(findButton(row2, 'load', 2)).toBeDefined();
    expect(findButton(row2, 'save', 2)?.textContent).toBe('Overwrite');
    const storedGamma = listSaveSlots()[1];
    expect(storedGamma.occupied).toBe(true);
    expect(storedGamma.metadata?.company).toBe('Gamma Road');

    // Overwrite slot 1.
    const alphaNew = makeState({
      company: 'Alpha New',
      day: 99,
      money: 123,
      withTruck: true,
    });
    callsRef.setStateProvider(() => alphaNew.state);
    row1 = findSlotRow(dom.doc, 1);
    findButton(row1, 'save', 1)!.click();
    row1 = findSlotRow(dom.doc, 1);
    expect(textOf(row1)).toContain('Alpha New');
    expect(textOf(row1)).toContain('Cash: $123');
    expect(listSaveSlots()[0].metadata?.company).toBe('Alpha New');
    expect(listSaveSlots()[0].metadata?.day).toBe(99);

    // No active game to save reports a message instead of throwing.
    callsRef.setStateProvider(() => null);
    row2 = findSlotRow(dom.doc, 2);
    const slot3 = findSlotRow(dom.doc, 3);
    expect(findButton(slot3, 'save', 3)?.textContent).toBe('Save here');
    findButton(slot3, 'save', 3)!.click();
    expect(dom.el('menu-slots-message').textContent).toBe('Start or load a game before saving.');
    expect(listSaveSlots()[2].occupied).toBe(false);
    row2 = findSlotRow(dom.doc, 2);
    expect(row2.dataset.slot).toBe('2');

    // Back to main and start a new game.
    dom.el('menu-slots-back').click();
    expect(menu.currentView).toBe('main');
    expect(dom.el('menu-slots').classList.contains('hidden')).toBe(true);
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(false);
    dom.el('menu-new-game').click();
    // UI-086: New game opens the picker view inside the menu; Start game starts the game.
    expect(menu.currentView).toBe('newgame');
    expect(dom.el('menu-picker').classList.contains('hidden')).toBe(false);
    expect(dom.el('menu-main').classList.contains('hidden')).toBe(true);
    expect(calls.newGame).toBe(0);
    expect(menu.isOpen).toBe(true);
    findButton(dom.el('menu-picker-root'), 'start-game')!.click();
    expect(calls.newGame).toBe(1);
    expect(menu.isOpen).toBe(false);
    expect(menu.hasActiveGame).toBe(true);
  });

  test('MenuController restores saved settings, reports load failures and supports Escape via backToMain', () => {
    const { storage } = mockStorage();
    setStorage(storage);
    expect(writeMenuSettings({ showHelp: false })).toBe(true);

    const alpha = makeState({ company: 'Corrupt Target', day: 3, money: 100 });
    expect(saveGameToSlot(1, alpha.state).ok).toBe(true);

    const dom = makeFakeDom();
    dom.el('help').classList.remove('hidden');
    (globalThis as { document?: unknown }).document = dom.doc;
    const { calls, callbacks } = makeCallbacks(() => alpha.state);
    const menu = new MenuController(callbacks);

    // Saved showHelp=false hides the help panel and unchecks the setting.
    expect(dom.el('menu-setting-help').checked).toBe(false);
    expect(dom.el('help').classList.contains('hidden')).toBe(true);
    dom.el('menu-settings').click();
    expect(dom.el('menu-setting-help').checked).toBe(false);
    expect(menu.currentView).toBe('settings');
    menu.backToMain();
    expect(menu.currentView).toBe('main');
    expect(dom.el('menu-settings-panel').classList.contains('hidden')).toBe(true);

    // Corrupt slot after the rows are drawn: load shows an error and refreshes the row to empty.
    dom.el('menu-load-game').click();
    const slot1 = findSlotRow(dom.doc, 1);
    expect(findButton(slot1, 'load', 1)).toBeDefined();
    storage.setItem(slotStorageKey(1), '{bad json');
    findButton(slot1, 'load', 1)!.click();
    expect(calls.loads).toHaveLength(0);
    expect(dom.el('menu-slots-message').textContent).toBe('Saved game in slot 1 is not valid.');
    expect(textOf(findSlotRow(dom.doc, 1))).toContain('Empty slot');
    expect(findButton(findSlotRow(dom.doc, 1), 'load', 1)).toBeUndefined();

    // Reloading valid data works from the load view too.
    expect(saveGameToSlot(2, alpha.state).ok).toBe(true);
    menu.backToMain();
    dom.el('menu-load-game').click();
    findButton(findSlotRow(dom.doc, 2), 'load', 2)!.click();
    expect(calls.loads).toHaveLength(1);
    expect(calls.loads[0]!.slot).toBe(2);
    expect(calls.loads[0]!.state.company.name).toBe('Corrupt Target');

    // A menu opened before any game can be shown again without a resume option.
    const freshDom = makeFakeDom();
    (globalThis as { document?: unknown }).document = freshDom.doc;
    setStorage(storage);
    const fresh = new MenuController(makeCallbacks(() => null).callbacks);
    expect(fresh.isOpen).toBe(true);
    expect(fresh.hasActiveGame).toBe(false);
    freshDom.el('btn-menu').click();
    expect(fresh.isOpen).toBe(true);
    expect(freshDom.el('menu-resume').classList.contains('hidden')).toBe(true);
  });

  test('MenuController manages initial focus, Tab trapping and Escape resume', () => {
    const { storage } = mockStorage();
    setStorage(storage);
    const dom = makeFakeDom();
    (globalThis as { document?: unknown }).document = dom.doc;
    const { calls, callbacks } = makeCallbacks(() => makeState().state);
    const menu = new MenuController(callbacks);

    // Startup focus lands on the primary action.
    expect(dom.doc.activeElement).toBe(dom.el('menu-new-game'));

    // Tab cycles inside the visible menu view and wraps in both directions.
    dom.doc.activeElement = dom.el('menu-settings');
    const wrapForward = dom.doc.dispatchKeydown('Tab');
    expect(wrapForward.defaultPrevented).toBe(true);
    expect(dom.doc.activeElement).toBe(dom.el('menu-new-game'));
    dom.doc.activeElement = dom.el('menu-new-game');
    const wrapBackward = dom.doc.dispatchKeydown('Tab', { shiftKey: true });
    expect(wrapBackward.defaultPrevented).toBe(true);
    expect(dom.doc.activeElement).toBe(dom.el('menu-settings'));

    // Opening a subview moves focus into it; Escape returns to main and stops propagation.
    dom.el('menu-load-game').click();
    expect(menu.currentView).toBe('slots');
    expect(dom.doc.activeElement).toBe(dom.el('menu-slots-back'));
    const escapeSub = dom.doc.dispatchKeydown('Escape');
    expect(escapeSub.defaultPrevented).toBe(true);
    expect(escapeSub.propagationStopped).toBe(true);
    expect(menu.currentView).toBe('main');
    expect(dom.doc.activeElement).toBe(dom.el('menu-new-game'));

    // Start a game through the picker, reopen via Menu, then Escape resumes and restores focus.
    dom.el('menu-new-game').click();
    expect(menu.currentView).toBe('newgame');
    findButton(dom.el('menu-picker-root'), 'start-game')!.click();
    expect(menu.isOpen).toBe(false);
    expect(menu.hasActiveGame).toBe(true);
    dom.el('btn-menu').click();
    expect(menu.isOpen).toBe(true);
    expect(dom.doc.activeElement).toBe(dom.el('menu-resume'));
    const escapeResume = dom.doc.dispatchKeydown('Escape');
    expect(escapeResume.defaultPrevented).toBe(true);
    expect(escapeResume.propagationStopped).toBe(true);
    expect(menu.isOpen).toBe(false);
    expect(calls.resumes).toBe(1);
    expect(dom.doc.activeElement).toBe(dom.el('btn-menu'));
  });

  test('index.html, styles and main wiring expose the main menu, save slots and settings', () => {
    const html = read('../../index.html');
    for (const token of [
      'id="main-menu"',
      'id="menu-main"',
      'id="menu-new-game"',
      'id="menu-load-game"',
      'id="menu-save-game"',
      'id="menu-settings"',
      'id="menu-resume"',
      'id="menu-slots"',
      'id="menu-slot-list"',
      'id="menu-slots-back"',
      'id="menu-settings-panel"',
      'id="menu-settings-back"',
      'id="menu-setting-help"',
      'id="menu-picker"',
      'id="menu-picker-root"',
      'id="menu-goals"',
      'id="btn-menu"',
      'src="/src/main.ts"',
    ]) {
      expect(html).toContain(token);
    }
    expect(html.indexOf('id="btn-menu"')).toBeLessThan(html.indexOf('id="btn-save"'));
    expect(html.indexOf('id="main-menu"')).toBeLessThan(html.indexOf('<script type="module"'));

    const css = stripComments(read('../../src/style.css'));
    const ruleBody = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))];
      if (matches.length === 0) throw new Error(`Missing CSS rule for ${selector}`);
      return matches.map((match) => match[1]).join('\n');
    };
    const overlay = ruleBody('.menu-overlay');
    expect(overlay).toMatch(/position:\s*fixed;/);
    expect(overlay).toMatch(/inset:\s*0;/);
    expect(overlay).toMatch(/z-index:\s*20;/);
    expect(overlay).toMatch(/display:\s*flex;/);
    expect(ruleBody('.menu-card')).toMatch(/width:\s*min\(460px,\s*calc\(100vw - 32px\)\);/);
    expect(ruleBody('.menu-card')).toMatch(/background:/);
    expect(ruleBody('.menu-button')).toMatch(/cursor:\s*pointer;/);
    expect(ruleBody('.menu-button.primary')).toMatch(/border-color:/);
    expect(ruleBody('.menu-slot')).toMatch(/border-radius:/);
    expect(ruleBody('.menu-slot-meta')).toMatch(/display:\s*grid;/);
    expect(ruleBody('.menu-setting-row')).toMatch(/cursor:\s*pointer;/);
    expect(css).toContain('.hidden');
    expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);

    const main = stripComments(readMainWithWiring());
    expect(main).toMatch(/import\s*\{\s*MenuController\s*\}\s*from\s*'\.\.\/\.\.\/ui\/panels\/menu';/);
    expect(main).toContain('export let menu: MenuController;');
    expect(main).toContain('wireSaveMenu({');
    expect(main).toContain('new MenuController({');
    for (const token of [
      'onNewGame:',
      'onLoadGame:',
      'onSaveSlot:',
      'onResume:',
      'onQuitToMenu:',
      'menu.isOpen',
      'menu.setInGame(true);',
      'menu.close();',
      'menu.currentView',
      'menu.backToMain();',
      'startLiveScenario({',
      'createLiveNewGameStart(options)',
      'menu.setScenarioGoals(scenarioGoalsText(state));',
      'resetViewForState(',
    ]) {
      expect(main).toContain(token);
    }
    expect(main).toContain('const sim = Simulation.newGame();\nwireAudio(sim);');
    expect(main.match(/\brenderer\.rebuildWorld\(sim\);/g)?.length).toBe(2);
    expect(main).not.toMatch(/localStorage|saveGameToSlot|loadGameFromSlot/);
    expect(main).not.toMatch(/onclick=|innerHTML/);
  });
});
