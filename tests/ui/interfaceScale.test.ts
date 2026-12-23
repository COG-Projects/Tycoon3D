import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_INTERFACE_SCALE,
  DEFAULT_GAME_SETTINGS,
  INTERFACE_SCALES,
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

let previousDocument: unknown;
let previousStorage: unknown;
let storage: Storage;
let store: Map<string, string>;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const mock = mockStorage();
  storage = mock.storage;
  store = mock.store;
  (globalThis as { localStorage?: unknown }).localStorage = storage;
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
    expect(normalizeInterfaceScale(150)).toBe(150);
    expect(normalizeInterfaceScale(110)).toBe(100);
    expect(normalizeInterfaceScale('125')).toBe(100);
    expect(normalizeInterfaceScale(undefined)).toBe(100);
    expect(normalizeSettings({ interfaceScale: 125 }).interfaceScale).toBe(125);
    expect(normalizeSettings({}).interfaceScale).toBe(100);
  });

  test('persists the scale in the settings record across reloads', () => {
    const settings: GameSettings = { ...createDefaultSettings(), interfaceScale: 125 };
    expect(writeSettings(settings)).toBe(true);
    const raw = JSON.parse(store.get(SETTINGS_STORAGE_KEY) ?? '{}');
    expect(raw.settings.interfaceScale).toBe(125);
    expect(readSettings().interfaceScale).toBe(125);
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
    expect(applyInterfaceScale(77, doc as unknown as Document)).toBe(100);
    expect(doc.documentElement.style['--ui-scale']).toBe('1');

    const measured = new FakeDocument();
    measured.documentElement.classList.add('ui-compact');
    const topBar = measured.add('top-bar');
    (topBar as unknown as { getBoundingClientRect: () => { bottom: number; height: number } }).getBoundingClientRect =
      () => ({ bottom: 120, height: 60 });
    expect(applyInterfaceScale(150, measured as unknown as Document)).toBe(150);
    expect(measured.documentElement.style['--ui-top-offset']).toBe('92px');
  });

  test('offers all scales in the settings page', () => {
    const html = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');
    expect(html).toContain('id="settings-interface-scale"');
    for (const value of ['90', '100', '125', '150']) {
      expect(html).toContain(`<option value="${value}"`);
    }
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
    expect(changes[0]?.initial).toBe(true);
    expect(changes[0]?.scale).toBe(125);

    if (scale) {
      scale.value = '150';
      scale.trigger('change');
    }
    expect(controller.currentSettings.interfaceScale).toBe(150);
    expect(readSettings().interfaceScale).toBe(150);
    expect(doc.documentElement.style['--ui-scale']).toBe('1.5');
    expect(doc.documentElement.style['--ui-scale-inverse']).toBe(String(1 / 1.5));
    expect(doc.documentElement.dataset.uiScale).toBe('150');
    expect(changes.at(-1)?.changed).toEqual(['graphics']);

    doc.getElementById('btn-settings-reset-all')?.trigger('click');
    expect(controller.currentSettings.interfaceScale).toBe(100);
    expect(scale?.value).toBe('100');
    expect(readSettings().interfaceScale).toBe(100);
    expect(doc.documentElement.style['--ui-scale']).toBe('1');
  });

  test('controller stays compatible when the scale select is absent', () => {
    const { doc } = makeSettingsDom(false);
    const controller = new SettingsController({ document: doc as unknown as Document });
    expect(controller.currentSettings.interfaceScale).toBe(100);
    expect(doc.documentElement.style['--ui-scale']).toBe('1');
  });
});
