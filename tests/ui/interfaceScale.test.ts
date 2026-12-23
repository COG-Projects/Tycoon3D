import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_GAME_SETTINGS,
  DEFAULT_INTERFACE_SCALE,
  INTERFACE_SCALES,
  SETTINGS_SECTIONS,
  SETTINGS_STORAGE_KEY,
  SettingsController,
  applyInterfaceScale,
  createDefaultSettings,
  normalizeInterfaceScale,
  normalizeSettings,
  readSettings,
  writeSettings,
  type GameSettings,
} from '../../src/ui/panels/settings';

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(name: string): void {
    if (!this.tokens().includes(name)) this.el.className = [...this.tokens(), name].join(' ');
  }
  remove(name: string): void {
    this.el.className = this.tokens().filter((token) => token !== name).join(' ');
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
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Array<() => void>>();
  disabled = false;
  value = '';
  checked = false;
  getBoundingClientRect?: () => { bottom: number; height: number };
  readonly classList = new FakeClassList(this);
  private readonly attrs = new Map<string, string>();

  constructor(readonly tagName: string) {}

  addEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  trigger(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [];
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  focus(): void {}
  querySelectorAll(): FakeElement[] {
    return [];
  }
}

class FakeDocument {
  readonly documentElement: FakeElement = new FakeElement('HTML');
  readonly defaultView = { matchMedia: () => ({ matches: false }) };
  private readonly byId = new Map<string, FakeElement>();

  constructor() {
    this.documentElement.className = '';
  }

  add(id: string, tag = 'div'): FakeElement {
    const el = new FakeElement(tag.toUpperCase());
    el.id = id;
    this.byId.set(id, el);
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }

  addEventListener(): void {}
}

function makeSettingsDom(includeScale = true): { doc: FakeDocument; scale: FakeElement | null } {
  const doc = new FakeDocument();
  doc.add('settings-overlay');
  doc.add('settings-card');
  doc.add('btn-settings-close', 'button');
  doc.add('settings-sound-muted', 'input');
  doc.add('settings-sound-music', 'input');
  doc.add('settings-sound-sfx', 'input');
  doc.add('settings-sound-ambience', 'input');
  doc.add('settings-sound-music-value');
  doc.add('settings-sound-sfx-value');
  doc.add('settings-sound-ambience-value');
  doc.add('settings-graphics-quality', 'select');
  const scale = includeScale ? doc.add('settings-interface-scale', 'select') : null;
  doc.add('settings-graphics-reduced-motion', 'input');
  doc.add('settings-graphics-high-contrast', 'input');
  doc.add('settings-camera-zoom', 'input');
  doc.add('settings-camera-zoom-value');
  doc.add('settings-camera-fov', 'input');
  doc.add('settings-camera-fov-value');
  doc.add('settings-camera-invert-zoom', 'input');
  doc.add('settings-labels-visible', 'input');
  doc.add('settings-labels-distant', 'input');
  doc.add('settings-keybind-list');
  doc.add('settings-keybinds-reset', 'button');
  doc.add('settings-keybind-message');
  doc.add('btn-settings-reset-all', 'button');
  doc.add('settings-message');
  return { doc, scale };
}

function mockStorage(): { store: Map<string, string>; storage: Storage } {
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => store.delete(key),
    setItem: (key: string, value: string) => store.set(key, String(value)),
  } as Storage;
  return { store, storage };
}

interface FakeWindowLike {
  matchMedia: (query: string) => { matches: boolean };
  addEventListener: (type: string, listener: () => void) => void;
}

function makeFakeWindow(): { win: FakeWindowLike; emit: (type: string) => void } {
  const listeners = new Map<string, Array<() => void>>();
  const win: FakeWindowLike = {
    matchMedia: () => ({ matches: false }),
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
  };
  return {
    win,
    emit: (type) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
  };
}

let previousDocument: unknown;
let previousStorage: unknown;
let store: Map<string, string>;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const mock = mockStorage();
  store = mock.store;
  (globalThis as { localStorage?: unknown }).localStorage = mock.storage;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { localStorage?: unknown }).localStorage = previousStorage;
});

describe('UI-059 interface scale setting', () => {
  test('defaults to 100% and accepts only the four supported scales', () => {
    expect([...INTERFACE_SCALES]).toEqual([90, 100, 125, 150]);
    expect(DEFAULT_INTERFACE_SCALE).toBe(100);
    expect(createDefaultSettings().interfaceScale).toBe(100);
    expect(DEFAULT_GAME_SETTINGS.interfaceScale).toBe(100);
    expect(normalizeInterfaceScale(90)).toBe(90);
    expect(normalizeInterfaceScale(100)).toBe(100);
    expect(normalizeInterfaceScale(125)).toBe(125);
    expect(normalizeInterfaceScale(150)).toBe(150);
    expect(normalizeInterfaceScale(110)).toBe(100);
    expect(normalizeInterfaceScale('125')).toBe(100);
    expect(normalizeInterfaceScale(null)).toBe(100);
    expect(normalizeInterfaceScale(undefined)).toBe(100);
    expect(normalizeSettings({ interfaceScale: 125 }).interfaceScale).toBe(125);
    expect(normalizeSettings({ interfaceScale: 130 }).interfaceScale).toBe(100);
    expect(normalizeSettings({}).interfaceScale).toBe(100);
  });

  test('persists the scale in the settings record across reloads', () => {
    const settings: GameSettings = { ...createDefaultSettings(), interfaceScale: 125 };
    expect(writeSettings(settings)).toBe(true);
    const raw = JSON.parse(store.get(SETTINGS_STORAGE_KEY) ?? '{}');
    expect(raw.version).toBe(1);
    expect(raw.settings.interfaceScale).toBe(125);
    expect(readSettings().interfaceScale).toBe(125);

    const { doc, scale } = makeSettingsDom();
    const controller = new SettingsController({ document: doc as unknown as Document });
    expect(controller.currentSettings.interfaceScale).toBe(125);
    expect(scale?.value).toBe('125');
    expect(doc.documentElement.dataset.uiScale).toBe('125');
    expect(doc.documentElement.style['--ui-scale']).toBe('1.25');
    expect(doc.documentElement.style['--ui-scale-inverse']).toBe('0.8');
  });

  test('an unsupported stored scale falls back to 100% on reload', () => {
    store.set(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: 1, settings: { ...createDefaultSettings(), interfaceScale: 130 } }),
    );
    expect(readSettings().interfaceScale).toBe(100);
    const { doc, scale } = makeSettingsDom();
    const controller = new SettingsController({ document: doc as unknown as Document });
    expect(controller.currentSettings.interfaceScale).toBe(100);
    expect(scale?.value).toBe('100');
    expect(doc.documentElement.style['--ui-scale']).toBe('1');
  });

  test('applyInterfaceScale writes scale and inverse CSS variables plus a data attribute', () => {
    const doc = new FakeDocument();
    expect(applyInterfaceScale(125, doc as unknown as Document)).toBe(125);
    expect(doc.documentElement.style['--ui-scale']).toBe('1.25');
    expect(doc.documentElement.style['--ui-scale-inverse']).toBe('0.8');
    expect(doc.documentElement.dataset.uiScale).toBe('125');

    const setCalls: Array<[string, string]> = [];
    const styled = {
      documentElement: {
        dataset: {},
        style: { setProperty: (name: string, value: string) => setCalls.push([name, value]) },
      },
    };
    expect(applyInterfaceScale(150, styled as unknown as Document)).toBe(150);
    expect(setCalls).toEqual([
      ['--ui-scale', '1.5'],
      ['--ui-scale-inverse', String(1 / 1.5)],
    ]);

    expect(applyInterfaceScale(90, doc as unknown as Document)).toBe(90);
    expect(doc.documentElement.style['--ui-scale']).toBe('0.9');
    expect(doc.documentElement.style['--ui-scale-inverse']).toBe(String(1 / 0.9));

    expect(applyInterfaceScale(77, doc as unknown as Document)).toBe(100);
    expect(doc.documentElement.style['--ui-scale']).toBe('1');
    expect(doc.documentElement.dataset.uiScale).toBe('100');
  });

  test('applyInterfaceScale measures the top bar so side columns start below it', () => {
    const measured = new FakeDocument();
    measured.documentElement.classList.add('ui-compact');
    const topBar = measured.add('top-bar');
    topBar.getBoundingClientRect = () => ({ bottom: 120, height: 60 });
    expect(applyInterfaceScale(150, measured as unknown as Document)).toBe(150);
    expect(measured.documentElement.style['--ui-top-offset']).toBe('92px');

    // A wrapped top bar pushes the offset below the compact base, while large keeps its base.
    const wrapped = new FakeDocument();
    const wrappedBar = wrapped.add('top-bar');
    wrappedBar.getBoundingClientRect = () => ({ bottom: 180, height: 78 });
    applyInterfaceScale(150, wrapped as unknown as Document);
    expect(wrapped.documentElement.style['--ui-top-offset']).toBe('132px');

    const large = new FakeDocument();
    large.documentElement.classList.add('ui-large');
    const largeBar = large.add('top-bar');
    largeBar.getBoundingClientRect = () => ({ bottom: 20, height: 20 });
    applyInterfaceScale(150, large as unknown as Document);
    expect(large.documentElement.style['--ui-top-offset']).toBe('92px');

    const hidden = new FakeDocument();
    const zeroBar = hidden.add('top-bar');
    zeroBar.getBoundingClientRect = () => ({ bottom: 0, height: 0 });
    applyInterfaceScale(125, hidden as unknown as Document);
    expect(hidden.documentElement.style['--ui-top-offset']).toBeUndefined();
  });

  test('offers all scales in the settings page', () => {
    const html = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');
    expect(html).toContain('for="settings-interface-scale"');
    expect(html).toContain('id="settings-interface-scale"');
    for (const value of ['90', '100', '125', '150']) {
      expect(html).toContain(`<option value="${value}"`);
    }
    expect(html).toContain('<option value="100" selected>100%</option>');
  });

  test('controller restores the stored scale, applies changes, and resets to 100%', () => {
    writeSettings({ ...createDefaultSettings(), interfaceScale: 125 });
    const { doc, scale } = makeSettingsDom();
    const changes: Array<{ changed: readonly string[]; initial: boolean; scale: number }> = [];
    const controller = new SettingsController({
      document: doc as unknown as Document,
      callbacks: {
        onApply: (settings, changed, initial) => {
          changes.push({ changed, initial, scale: settings.interfaceScale });
        },
      },
    });

    expect(scale?.value).toBe('125');
    expect(doc.documentElement.style['--ui-scale']).toBe('1.25');
    expect(doc.documentElement.style['--ui-scale-inverse']).toBe('0.8');
    expect(doc.documentElement.dataset.uiScale).toBe('125');
    expect(controller.currentSettings.interfaceScale).toBe(125);
    expect(changes[0]).toEqual({ changed: SETTINGS_SECTIONS, initial: true, scale: 125 });

    if (scale) {
      scale.value = '150';
      scale.trigger('change');
    }
    expect(controller.currentSettings.interfaceScale).toBe(150);
    expect(readSettings().interfaceScale).toBe(150);
    expect(JSON.parse(store.get(SETTINGS_STORAGE_KEY) ?? '{}').settings.interfaceScale).toBe(150);
    expect(doc.documentElement.style['--ui-scale']).toBe('1.5');
    expect(doc.documentElement.style['--ui-scale-inverse']).toBe(String(1 / 1.5));
    expect(doc.documentElement.dataset.uiScale).toBe('150');
    expect(changes.at(-1)?.changed).toEqual(['graphics']);
    expect(changes.at(-1)?.initial).toBe(false);

    if (scale) {
      scale.value = '90';
      scale.trigger('change');
    }
    expect(controller.currentSettings.interfaceScale).toBe(90);
    expect(readSettings().interfaceScale).toBe(90);
    expect(doc.documentElement.style['--ui-scale']).toBe('0.9');
    expect(doc.documentElement.dataset.uiScale).toBe('90');

    doc.getElementById('btn-settings-reset-all')?.trigger('click');
    expect(controller.currentSettings.interfaceScale).toBe(100);
    expect(scale?.value).toBe('100');
    expect(readSettings().interfaceScale).toBe(100);
    expect(doc.documentElement.style['--ui-scale']).toBe('1');
    expect(doc.documentElement.dataset.uiScale).toBe('100');
  });

  test('resize re-measures the top bar offset for the active scale', () => {
    writeSettings({ ...createDefaultSettings(), interfaceScale: 125 });
    const { doc } = makeSettingsDom();
    doc.documentElement.classList.add('ui-compact');
    const topBar = doc.add('top-bar');
    let bottom = 60;
    topBar.getBoundingClientRect = () => ({ bottom, height: 40 });
    const { win, emit } = makeFakeWindow();
    const controller = new SettingsController({
      document: doc as unknown as Document,
      window: win as unknown as Window,
    });
    expect(controller.currentSettings.interfaceScale).toBe(125);
    expect(doc.documentElement.style['--ui-top-offset']).toBe('66px');

    // The top bar wraps to a second row: the offset follows its measured bottom edge.
    bottom = 110;
    emit('resize');
    expect(doc.documentElement.style['--ui-top-offset']).toBe('100px');
    expect(doc.documentElement.style['--ui-scale']).toBe('1.25');
  });

  test('controller stays compatible when the scale select is absent', () => {
    const { doc } = makeSettingsDom(false);
    const controller = new SettingsController({ document: doc as unknown as Document });
    expect(controller.currentSettings.interfaceScale).toBe(100);
    expect(doc.documentElement.style['--ui-scale']).toBe('1');
    expect(doc.documentElement.dataset.uiScale).toBe('100');
  });
});
