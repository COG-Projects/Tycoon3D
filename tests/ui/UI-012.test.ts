import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KEYBIND_GROUP_ORDER,
  KEYBIND_UNBOUND_CODE,
  KeybindManager,
  createDefaultKeybinds,
  formatKeyCode,
  getKeybindAction,
  isBindableCode,
  normalizeKeybinds,
} from '../../src/ui/panels/keybinds';
import {
  DEFAULT_GAME_SETTINGS,
  SETTINGS_SECTIONS,
  SETTINGS_STORAGE_KEY,
  SETTINGS_VERSION,
  SettingsController,
  applyCameraFieldOfView,
  applySoundSettingsToDom,
  createDefaultSettings,
  labelMaxDistance,
  normalizeSettings,
  readSettings,
  readSoundSettingsFromDom,
  readStoredSettings,
  resolveGraphicsPixelRatio,
  writeSettings,
  type GameSettings,
  type SettingsSection,
} from '../../src/ui/panels/settings';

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

interface FakeEvent {
  type: string;
  bubbles: boolean;
  target: FakeElement | null;
  currentTarget: FakeElement | FakeDocument | null;
  shiftKey?: boolean;
  code?: string;
  defaultPrevented?: boolean;
  propagationStopped?: boolean;
  immediateStopped?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
  stopImmediatePropagation?: () => void;
}

class FakeElement {
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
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

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentElement = null;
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

  click(): void {
    if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName)) this.focus();
    this.dispatchEvent({ type: 'click', bubbles: true, target: this });
  }

  trigger(type: string): void {
    this.dispatchEvent({ type, bubbles: true, target: this });
  }

  dispatchEvent(rawEvent: {
    type: string;
    bubbles?: boolean;
    target?: FakeElement | null;
    [key: string]: unknown;
  }): FakeEvent {
    const event: FakeEvent = {
      type: rawEvent.type,
      bubbles: rawEvent.bubbles !== false,
      target: rawEvent.target ?? this,
      currentTarget: this,
      shiftKey: !!rawEvent.shiftKey,
      code: typeof rawEvent.code === 'string' ? rawEvent.code : '',
      defaultPrevented: false,
      propagationStopped: false,
      immediateStopped: false,
    };
    event.preventDefault = () => {
      event.defaultPrevented = true;
    };
    event.stopPropagation = () => {
      event.propagationStopped = true;
    };
    event.stopImmediatePropagation = () => {
      event.immediateStopped = true;
    };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
      for (const listener of [...node.listeners]) {
        if (listener.type !== event.type) continue;
        listener.fn(event);
        if (event.immediateStopped) break;
      }
      if (event.immediateStopped || event.propagationStopped || !event.bubbles) break;
      node = node.parentElement;
    }
    return event;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const selectors = selector.split(',').map((part) => part.trim());
    const out: FakeElement[] = [];
    const walk = (parent: FakeElement): void => {
      for (const child of parent.children) {
        if (selectors.some((part) => matchesSelector(child, part))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function matchesSelector(el: FakeElement, selector: string): boolean {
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

class FakeWindow {
  prefersReducedMotion = false;
  matchMedia(query: string): { matches: boolean } {
    return { matches: query.includes('prefers-reduced-motion') ? this.prefersReducedMotion : false };
  }
}

interface FakeKeyEvent extends FakeEvent {
  defaultPrevented: boolean;
  propagationStopped: boolean;
  immediateStopped: boolean;
}

class FakeDocument {
  readonly documentElement: FakeElement;
  readonly defaultView = new FakeWindow();
  readonly listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  activeElement: FakeElement | null = null;
  private readonly byId = new Map<string, FakeElement>();

  constructor() {
    this.documentElement = this.createElement('html');
  }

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

  dispatchKeydown(code: string, options: { shiftKey?: boolean } = {}): FakeKeyEvent {
    const event: FakeKeyEvent = {
      type: 'keydown',
      bubbles: true,
      target: this.activeElement,
      currentTarget: this,
      code,
      shiftKey: !!options.shiftKey,
      defaultPrevented: false,
      propagationStopped: false,
      immediateStopped: false,
    };
    event.preventDefault = () => {
      event.defaultPrevented = true;
    };
    event.stopPropagation = () => {
      event.propagationStopped = true;
    };
    event.stopImmediatePropagation = () => {
      event.immediateStopped = true;
    };
    for (const listener of [...this.listeners]) {
      if (listener.type !== 'keydown') continue;
      listener.fn(event);
      if (event.immediateStopped) break;
    }
    return event;
  }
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

interface FakeAudioControls {
  toggle: FakeElement;
  music: FakeElement;
  sfx: FakeElement;
  ambience: FakeElement;
  preset: FakeElement;
  clicks: { count: number };
  inputEvents: Array<{ id: string; value: string }>;
}

function addAudioControls(doc: FakeDocument): FakeAudioControls {
  const toggle = doc.add('btn-sound', 'button');
  toggle.textContent = 'Sound: On';
  const makeRange = (id: string, value: string): FakeElement => {
    const input = doc.add(id, 'input');
    input.type = 'range';
    input.value = value;
    return input;
  };
  const music = makeRange('sound-music', '65');
  const sfx = makeRange('sound-sfx', '80');
  const ambience = makeRange('sound-ambience', '80');
  const preset = doc.add('sound-preset', 'select');
  preset.value = 'balanced';
  const clicks = { count: 0 };
  const inputEvents: Array<{ id: string; value: string }> = [];
  toggle.addEventListener('click', () => {
    clicks.count += 1;
    const off = !toggle.classList.contains('sound-off');
    toggle.classList.toggle('sound-off', off);
    toggle.textContent = off ? 'Sound: Off' : 'Sound: On';
  });
  for (const [id, input] of [
    ['sound-music', music],
    ['sound-sfx', sfx],
    ['sound-ambience', ambience],
  ] as const) {
    input.addEventListener('input', () => {
      inputEvents.push({ id, value: input.value });
    });
  }
  return { toggle, music, sfx, ambience, preset, clicks, inputEvents };
}

interface SettingsDom {
  doc: FakeDocument;
  el: (id: string) => FakeElement;
  audio: FakeAudioControls;
  btnSettings: FakeElement;
  menuOpenSettings: FakeElement;
}

function makeSettingsDom(): SettingsDom {
  const doc = new FakeDocument();
  doc.documentElement.className = '';
  const btnSettings = doc.add('btn-settings', 'button');
  btnSettings.textContent = 'Settings';
  const menuOpenSettings = doc.add('menu-open-settings', 'button');
  menuOpenSettings.textContent = 'All settings…';
  const labelLayer = doc.add('label-layer');
  labelLayer.className = '';
  const audio = addAudioControls(doc);

  const root = doc.add('settings-overlay', 'div', 'settings-overlay hidden');
  root.setAttribute('aria-hidden', 'true');
  const card = doc.add('settings-card', 'div', 'settings-card');
  card.setAttribute('tabindex', '-1');
  root.append(card);

  const head = doc.createElement('div');
  card.append(head);
  const title = doc.add('settings-title', 'h2');
  title.textContent = 'Settings';
  const closeBtn = doc.add('btn-settings-close', 'button', 'menu-back');
  closeBtn.textContent = 'Close';
  head.append(title, closeBtn);

  const section = (headingId: string, headingText: string): FakeElement => {
    const sec = doc.createElement('section');
    sec.className = 'settings-section';
    const heading = doc.add(headingId, 'h3');
    heading.textContent = headingText;
    sec.append(heading);
    card.append(sec);
    return sec;
  };

  const soundSec = section('settings-sound-heading', 'Sound');
  const soundMuted = doc.add('settings-sound-muted', 'input');
  soundMuted.type = 'checkbox';
  soundSec.append(soundMuted);
  const addRow = (sec: FakeElement, label: string, inputId: string, valueId: string): void => {
    const labelEl = doc.createElement('label');
    labelEl.textContent = label;
    const input = doc.add(inputId, 'input');
    input.type = 'range';
    const out = doc.add(valueId, 'output');
    sec.append(labelEl, input, out);
  };
  addRow(soundSec, 'Music volume', 'settings-sound-music', 'settings-sound-music-value');
  addRow(soundSec, 'Effects volume', 'settings-sound-sfx', 'settings-sound-sfx-value');
  addRow(soundSec, 'Ambience volume', 'settings-sound-ambience', 'settings-sound-ambience-value');

  const graphicsSec = section('settings-graphics-heading', 'Graphics and accessibility');
  const quality = doc.add('settings-graphics-quality', 'select');
  quality.value = 'high';
  graphicsSec.append(quality);
  const reduced = doc.add('settings-graphics-reduced-motion', 'input');
  reduced.type = 'checkbox';
  const contrast = doc.add('settings-graphics-high-contrast', 'input');
  contrast.type = 'checkbox';
  graphicsSec.append(reduced, contrast);

  const cameraSec = section('settings-camera-heading', 'Camera');
  addRow(cameraSec, 'Zoom speed', 'settings-camera-zoom', 'settings-camera-zoom-value');
  addRow(cameraSec, 'Field of view', 'settings-camera-fov', 'settings-camera-fov-value');
  const invert = doc.add('settings-camera-invert-zoom', 'input');
  invert.type = 'checkbox';
  cameraSec.append(invert);

  const labelsSec = section('settings-labels-heading', 'Labels');
  const labelsVisible = doc.add('settings-labels-visible', 'input');
  labelsVisible.type = 'checkbox';
  const labelsDistant = doc.add('settings-labels-distant', 'input');
  labelsDistant.type = 'checkbox';
  labelsSec.append(labelsVisible, labelsDistant);

  const keybindsSec = section('settings-keybinds-heading', 'Keybinds');
  const keybindList = doc.add('settings-keybind-list', 'div', 'keybind-list');
  const keybindsReset = doc.add('settings-keybinds-reset', 'button', 'settings-secondary');
  const keybindMessage = doc.add('settings-keybind-message', 'p', 'settings-message');
  keybindsSec.append(keybindList, keybindsReset, keybindMessage);

  const footer = doc.createElement('div');
  footer.className = 'settings-footer';
  const resetAll = doc.add('btn-settings-reset-all', 'button', 'settings-secondary');
  const message = doc.add('settings-message', 'p', 'settings-message');
  footer.append(resetAll, message);
  card.append(footer);

  return {
    doc,
    el: (id) => {
      const el = doc.getElementById(id);
      if (!el) throw new Error(`Missing fake element #${id}`);
      return el;
    },
    audio,
    btnSettings,
    menuOpenSettings,
  };
}

function keybindRows(dom: SettingsDom): FakeElement[] {
  return dom.el('settings-keybind-list').querySelectorAll('.keybind-row');
}

function keybindRow(dom: SettingsDom, action: string): FakeElement {
  const row = keybindRows(dom).find((candidate) => candidate.dataset.action === action);
  if (!row) throw new Error(`Missing keybind row ${action}`);
  return row;
}

function keybindControl(dom: SettingsDom, action: string, kind: 'change' | 'reset'): FakeElement {
  const row = keybindRow(dom, action);
  const button = row
    .querySelectorAll('button')
    .find((candidate) => candidate.classList.contains(`keybind-${kind}`));
  if (!button) throw new Error(`Missing ${kind} button for ${action}`);
  return button;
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
  delete (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { localStorage?: unknown }).localStorage = previousStorage;
});

function setStorage(storage: Storage | undefined): void {
  (globalThis as { localStorage?: unknown }).localStorage = storage;
}

function customSettings(): GameSettings {
  return {
    sound: { muted: true, music: 0.25, sfx: 0.5, ambience: 0.75 },
    graphics: { quality: 'low', reducedMotion: true, highContrast: true },
    camera: { zoomSpeed: 1.5, invertZoom: true, fieldOfView: 60 },
    labels: { visible: false, showDistant: false },
    keybinds: { ...createDefaultKeybinds(), rotateBuilding: 'KeyP' },
  };
}

describe('UI-012 settings, keybinds and accessibility', () => {
  test('defaults cover sound, graphics, camera, labels and keybinds and normalize bad data', () => {
    const defaults = createDefaultSettings();
    expect(defaults.sound).toEqual({ muted: false, music: 0.65, sfx: 0.8, ambience: 0.8 });
    expect(defaults.graphics).toEqual({ quality: 'high', reducedMotion: false, highContrast: false });
    expect(defaults.camera).toEqual({ zoomSpeed: 1, invertZoom: false, fieldOfView: 45 });
    expect(defaults.labels).toEqual({ visible: true, showDistant: true });
    expect(defaults.keybinds).toEqual(createDefaultKeybinds());
    expect(Object.isFrozen(DEFAULT_GAME_SETTINGS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_GAME_SETTINGS.sound)).toBe(true);
    expect(SETTINGS_SECTIONS).toEqual(['sound', 'graphics', 'camera', 'labels', 'keybinds']);

    defaults.sound.music = 0.1;
    defaults.graphics.quality = 'low';
    defaults.labels.visible = false;
    defaults.keybinds.pause = 'KeyP';
    const fresh = createDefaultSettings();
    expect(fresh.sound.music).toBe(0.65);
    expect(fresh.graphics.quality).toBe('high');
    expect(fresh.labels.visible).toBe(true);
    expect(fresh.keybinds.pause).toBe('Space');

    expect(normalizeSettings(null)).toEqual(createDefaultSettings());
    expect(normalizeSettings('bad')).toEqual(createDefaultSettings());
    const normalized = normalizeSettings({
      sound: { muted: true, music: 2, sfx: -0.5, ambience: 'bad' },
      graphics: { quality: 'ultra', reducedMotion: true, highContrast: 'yes' },
      camera: { zoomSpeed: 99, invertZoom: true, fieldOfView: 10 },
      labels: { visible: false, showDistant: 'no' },
      keybinds: { toolRoad: 'KeyP', pause: 'KeyP', rotateBuilding: 'Tab' },
    });
    expect(normalized.sound).toEqual({ muted: true, music: 1, sfx: 0, ambience: 0.8 });
    expect(normalized.graphics).toEqual({ quality: 'high', reducedMotion: true, highContrast: false });
    expect(normalized.camera).toEqual({ zoomSpeed: 2, invertZoom: true, fieldOfView: 30 });
    expect(normalized.labels).toEqual({ visible: false, showDistant: true });
    expect(normalized.keybinds.toolRoad).toBe('KeyP');
    expect(normalized.keybinds.pause).toBe('Space');
    expect(normalized.keybinds.rotateBuilding).toBe('KeyR');
    expect(new Set(Object.values(normalized.keybinds)).size).toBe(KEYBIND_ACTIONS.length);

    const swapped = normalizeSettings({ keybinds: { rotateBuilding: 'KeyB', roadBuild: 'KeyR' } });
    expect(swapped.keybinds.rotateBuilding).toBe('KeyB');
    expect(swapped.keybinds.roadBuild).toBe('KeyR');
  });

  test('graphics ratio, label distance, camera FOV and sound DOM bridge work', () => {
    expect(resolveGraphicsPixelRatio('low', 3)).toBe(1);
    expect(resolveGraphicsPixelRatio('medium', 3)).toBe(1.5);
    expect(resolveGraphicsPixelRatio('high', 3)).toBe(2);
    expect(resolveGraphicsPixelRatio('high', 1)).toBe(1);
    expect(resolveGraphicsPixelRatio('high', 0)).toBe(1);
    expect(resolveGraphicsPixelRatio('medium', Number.NaN)).toBe(1);
    expect(resolveGraphicsPixelRatio('low', 0.75)).toBe(0.75);
    expect(labelMaxDistance(true)).toBe(90);
    expect(labelMaxDistance(false)).toBe(55);

    let projectionUpdates = 0;
    const camera = {
      fov: 45,
      updateProjectionMatrix: () => {
        projectionUpdates += 1;
      },
    };
    expect(applyCameraFieldOfView(camera, 60)).toBe(60);
    expect(camera.fov).toBe(60);
    expect(projectionUpdates).toBe(1);
    expect(applyCameraFieldOfView(camera, 5)).toBe(30);
    expect(applyCameraFieldOfView(camera, 999)).toBe(75);
    expect(applyCameraFieldOfView(camera, Number.NaN)).toBe(45);

    const doc = new FakeDocument();
    const audio = addAudioControls(doc);
    expect(readSoundSettingsFromDom(doc as unknown as Document)).toEqual({
      muted: false,
      music: 0.65,
      sfx: 0.8,
      ambience: 0.8,
    });
    expect(readSoundSettingsFromDom(new FakeDocument() as unknown as Document)).toBeNull();

    applySoundSettingsToDom({ muted: true, music: 0.3, sfx: 0.4, ambience: 0.5 }, doc as unknown as Document);
    expect(audio.music.value).toBe('30');
    expect(audio.sfx.value).toBe('40');
    expect(audio.ambience.value).toBe('50');
    expect(audio.toggle.classList.contains('sound-off')).toBe(true);
    expect(audio.toggle.textContent).toBe('Sound: Off');
    expect(audio.clicks.count).toBe(1);
    expect(audio.inputEvents).toEqual([
      { id: 'sound-music', value: '30' },
      { id: 'sound-sfx', value: '40' },
      { id: 'sound-ambience', value: '50' },
    ]);

    // Re-applying the same values does not fire extra events or clicks.
    applySoundSettingsToDom({ muted: true, music: 0.3, sfx: 0.4, ambience: 0.5 }, doc as unknown as Document);
    expect(audio.clicks.count).toBe(1);
    expect(audio.inputEvents).toHaveLength(3);

    applySoundSettingsToDom({ muted: false, music: 0.3, sfx: 0.4, ambience: 0.5 }, doc as unknown as Document);
    expect(audio.clicks.count).toBe(2);
    expect(audio.toggle.classList.contains('sound-off')).toBe(false);
    expect(readSoundSettingsFromDom(doc as unknown as Document)).toEqual({
      muted: false,
      music: 0.3,
      sfx: 0.4,
      ambience: 0.5,
    });
  });

  test('settings persist across sessions and fall back safely on corrupt or missing storage', () => {
    const { store, storage } = mockStorage();
    setStorage(storage);
    expect(readStoredSettings()).toBeNull();
    expect(readSettings()).toEqual(createDefaultSettings());

    const settings = customSettings();
    expect(writeSettings(settings)).toBe(true);
    const raw = JSON.parse(store.get(SETTINGS_STORAGE_KEY)!) as {
      version: number;
      settings: GameSettings;
    };
    expect(raw.version).toBe(SETTINGS_VERSION);
    expect(raw.settings.sound).toEqual(settings.sound);
    expect(raw.settings.graphics.quality).toBe('low');
    expect(raw.settings.keybinds.rotateBuilding).toBe('KeyP');

    const loaded = readSettings();
    expect(loaded.sound).toEqual(settings.sound);
    expect(loaded.graphics).toEqual(settings.graphics);
    expect(loaded.camera).toEqual(settings.camera);
    expect(loaded.labels).toEqual(settings.labels);
    expect(loaded.keybinds.rotateBuilding).toBe('KeyP');
    expect(loaded.keybinds.pause).toBe('Space');
    expect(readStoredSettings()).toEqual(loaded);

    store.set(SETTINGS_STORAGE_KEY, '{broken');
    expect(readStoredSettings()).toBeNull();
    expect(readSettings()).toEqual(createDefaultSettings());
    store.set(SETTINGS_STORAGE_KEY, JSON.stringify({ version: 99, settings: {} }));
    expect(readStoredSettings()).toBeNull();
    store.set(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: SETTINGS_VERSION,
        settings: { sound: { music: 5 }, graphics: { quality: 'bogus' } },
      }),
    );
    const partial = readSettings();
    expect(partial.sound.music).toBe(1);
    expect(partial.sound.sfx).toBe(0.8);
    expect(partial.graphics.quality).toBe('high');
    expect(partial.camera).toEqual(DEFAULT_GAME_SETTINGS.camera);
    expect(partial.keybinds).toEqual(DEFAULT_KEYBINDS);

    setStorage(throwingStorage());
    expect(readStoredSettings()).toBeNull();
    expect(readSettings()).toEqual(createDefaultSettings());
    expect(writeSettings(createDefaultSettings())).toBe(false);
    setStorage(undefined);
    expect(readStoredSettings()).toBeNull();
    expect(writeSettings(createDefaultSettings())).toBe(false);
  });

  test('keybind manager remaps shortcuts, rejects conflicts and resolves canonical codes', () => {
    expect(KEYBIND_ACTIONS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(KEYBIND_ACTIONS.map((action) => action.defaultCode)).size).toBe(KEYBIND_ACTIONS.length);
    for (const group of KEYBIND_GROUP_ORDER) {
      expect(KEYBIND_ACTIONS.some((action) => action.group === group)).toBe(true);
    }
    for (const action of KEYBIND_ACTIONS) {
      expect(isBindableCode(action.defaultCode)).toBe(true);
      expect(formatKeyCode(action.defaultCode).length).toBeGreaterThan(0);
      expect(getKeybindAction(action.id)).toBe(action);
    }
    expect(formatKeyCode('KeyT')).toBe('T');
    expect(formatKeyCode('Digit1')).toBe('1');
    expect(formatKeyCode('Space')).toBe('Space');
    expect(formatKeyCode('Escape')).toBe('Esc');
    expect(formatKeyCode('ArrowUp')).toBe('↑');
    expect(formatKeyCode('ArrowDown')).toBe('↓');
    expect(formatKeyCode('ArrowLeft')).toBe('←');
    expect(formatKeyCode('ArrowRight')).toBe('→');
    expect(formatKeyCode('Numpad4')).toBe('Num 4');
    expect(formatKeyCode('F2')).toBe('F2');
    expect(formatKeyCode('Unknown')).toBe('Unknown');
    expect(isBindableCode('Tab')).toBe(false);
    expect(isBindableCode('ShiftLeft')).toBe(false);
    expect(isBindableCode('NotAKey')).toBe(false);
    expect(isBindableCode('')).toBe(false);

    expect(Object.isFrozen(DEFAULT_KEYBINDS)).toBe(true);
    const normalized = normalizeKeybinds({
      rotateBuilding: 'KeyP',
      roadBuild: 'KeyP',
      pause: 'Tab',
      cameraPanUp: 'ArrowUp',
    });
    expect(normalized.roadBuild).toBe('KeyP');
    expect(normalized.rotateBuilding).toBe('KeyR');
    expect(normalized.pause).toBe('Space');
    expect(normalized.cameraPanUp).toBe('ArrowUp');
    expect(new Set(Object.values(normalized)).size).toBe(KEYBIND_ACTIONS.length);

    const swapped = new KeybindManager({ rotateBuilding: 'KeyB', roadBuild: 'KeyR' });
    expect(swapped.codeFor('rotateBuilding')).toBe('KeyB');
    expect(swapped.codeFor('roadBuild')).toBe('KeyR');
    expect(swapped.resolveCode('KeyB')).toBe('KeyR');
    expect(swapped.resolveCode('KeyR')).toBe('KeyB');

    const manager = new KeybindManager();
    expect(manager.resolveCode('Digit2')).toBe('Digit2');
    expect(manager.resolveCode('KeyW')).toBe('KeyW');
    expect(manager.resolveCode('ArrowUp')).toBe('ArrowUp');
    expect(manager.resolveCode('F5')).toBe('F5');
    expect(manager.actionFor('KeyR')).toBe('rotateBuilding');
    expect(manager.actionFor('KeyT')).toBe('openContracts');
    expect(manager.actionFor('KeyJ')).toBe('openRivals');

    const contractConflict = manager.setBinding('rotateBuilding', 'KeyT');
    expect(contractConflict.ok).toBe(false);
    if (!contractConflict.ok) expect(contractConflict.error).toBe('T is already bound to Contracts panel.');

    const res = manager.setBinding('rotateBuilding', 'KeyP');
    expect(res.ok).toBe(true);
    expect(manager.codeFor('rotateBuilding')).toBe('KeyP');
    expect(manager.resolveCode('KeyP')).toBe('KeyR');
    expect(manager.resolveCode('KeyR')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.actionFor('KeyR')).toBeNull();
    expect(manager.actionFor('KeyP')).toBe('rotateBuilding');

    const conflict = manager.setBinding('rotateBuilding', 'Digit2');
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.error).toContain('Road tool');
      expect(conflict.error).toContain('2');
    }
    expect(manager.codeFor('rotateBuilding')).toBe('KeyP');
    expect(manager.setBinding('rotateBuilding', 'Tab')).toEqual({
      ok: false,
      error: 'Tab is reserved for keyboard navigation.',
    });
    expect(manager.setBinding('rotateBuilding', 'ShiftLeft').ok).toBe(false);
    expect(manager.setBinding('rotateBuilding', 'KeyP').ok).toBe(true);

    expect(manager.setBinding('roadBuild', 'KeyR').ok).toBe(true);
    const resetConflict = manager.resetAction('rotateBuilding');
    expect(resetConflict.ok).toBe(false);
    if (!resetConflict.ok) expect(resetConflict.error).toContain('Road build mode');
    expect(manager.codeFor('rotateBuilding')).toBe('KeyP');
    expect(manager.resetAction('roadBuild').ok).toBe(true);
    expect(manager.codeFor('roadBuild')).toBe('KeyB');
    expect(manager.resetAction('rotateBuilding').ok).toBe(true);
    expect(manager.codeFor('rotateBuilding')).toBe('KeyR');
    expect(manager.resetAll()).toEqual(DEFAULT_KEYBINDS);
    expect(manager.bindings).toEqual(DEFAULT_KEYBINDS);

    manager.replaceAll({ pause: 'KeyP', cancel: 'KeyB' });
    expect(manager.codeFor('pause')).toBe('KeyP');
    expect(manager.codeFor('cancel')).toBe('KeyB');
    expect(new Set(Object.values(manager.bindings)).size).toBe(KEYBIND_ACTIONS.length);
    expect(getKeybindAction('pause').label).toBe('Pause / resume');
    expect(() => getKeybindAction('bogus' as never)).toThrow();
  });

  test('controller reads existing sound state, renders all categories and opens/closes accessibly', () => {
    const dom = makeSettingsDom();
    dom.audio.music.value = '40';
    dom.audio.sfx.value = '70';
    dom.audio.ambience.value = '60';
    dom.audio.toggle.classList.add('sound-off');
    dom.audio.toggle.textContent = 'Sound: Off';

    const applications: Array<{
      settings: GameSettings;
      changed: readonly SettingsSection[];
      initial: boolean;
    }> = [];
    let opens = 0;
    let closes = 0;
    const keybinds = new KeybindManager();
    const controller = new SettingsController({
      document: dom.doc as unknown as Document,
      window: dom.doc.defaultView,
      keybinds,
      callbacks: {
        onApply: (settings, changed, initial) => applications.push({ settings, changed, initial }),
        onOpen: () => {
          opens += 1;
        },
        onClose: () => {
          closes += 1;
        },
      },
    });

    expect(applications).toHaveLength(1);
    expect(applications[0]!.initial).toBe(true);
    expect(applications[0]!.changed).toEqual(SETTINGS_SECTIONS);
    expect(applications[0]!.settings.sound).toEqual({ muted: true, music: 0.4, sfx: 0.7, ambience: 0.6 });
    expect(controller.keybinds).toBe(keybinds);
    expect(controller.isOpen).toBe(false);
    expect(controller.captureActionId).toBeNull();
    expect(dom.el('settings-overlay').classList.contains('hidden')).toBe(true);
    expect(dom.el('settings-overlay').getAttribute('aria-hidden')).toBe('true');
    expect(dom.audio.clicks.count).toBe(0);
    expect(dom.audio.inputEvents).toHaveLength(0);

    expect(controller.currentSettings.sound).toEqual({ muted: true, music: 0.4, sfx: 0.7, ambience: 0.6 });
    expect(controller.currentSettings.graphics).toEqual(DEFAULT_GAME_SETTINGS.graphics);
    expect(controller.currentSettings.camera).toEqual(DEFAULT_GAME_SETTINGS.camera);
    expect(controller.currentSettings.labels).toEqual(DEFAULT_GAME_SETTINGS.labels);
    expect(dom.el('settings-sound-muted').checked).toBe(true);
    expect(dom.el('settings-sound-music').value).toBe('40');
    expect(dom.el('settings-sound-music-value').textContent).toBe('40%');
    expect(dom.el('settings-sound-sfx-value').textContent).toBe('70%');
    expect(dom.el('settings-sound-ambience-value').textContent).toBe('60%');
    expect(dom.el('settings-graphics-quality').value).toBe('high');
    expect(dom.el('settings-graphics-reduced-motion').checked).toBe(false);
    expect(dom.el('settings-graphics-high-contrast').checked).toBe(false);
    expect(dom.el('settings-camera-zoom').value).toBe('100');
    expect(dom.el('settings-camera-zoom-value').textContent).toBe('100%');
    expect(dom.el('settings-camera-fov').value).toBe('45');
    expect(dom.el('settings-camera-fov-value').textContent).toBe('45°');
    expect(dom.el('settings-camera-invert-zoom').checked).toBe(false);
    expect(dom.el('settings-labels-visible').checked).toBe(true);
    expect(dom.el('settings-labels-distant').checked).toBe(true);
    expect(dom.doc.documentElement.classList.contains('high-contrast')).toBe(false);
    expect(dom.doc.documentElement.classList.contains('reduce-motion')).toBe(false);
    expect(dom.doc.documentElement.dataset.contrast).toBe('normal');
    expect(dom.doc.documentElement.dataset.reduceMotion).toBe('false');

    expect(keybindRows(dom)).toHaveLength(KEYBIND_ACTIONS.length);
    expect(dom.el('settings-keybind-list').querySelectorAll('.keybind-group-title')).toHaveLength(
      KEYBIND_GROUP_ORDER.length,
    );
    const pauseRow = keybindRow(dom, 'pause');
    expect(pauseRow.querySelectorAll('.keybind-label')[0]!.textContent).toBe('Pause / resume');
    expect(pauseRow.querySelectorAll('.keybind-key')[0]!.textContent).toBe('Space');
    expect(keybindControl(dom, 'pause', 'change').textContent).toBe('Change');
    expect(keybindControl(dom, 'pause', 'reset').disabled).toBe(true);

    dom.btnSettings.click();
    expect(controller.isOpen).toBe(true);
    expect(opens).toBe(1);
    expect(dom.el('settings-overlay').classList.contains('hidden')).toBe(false);
    expect(dom.el('settings-overlay').getAttribute('aria-hidden')).toBe('false');
    expect(dom.doc.activeElement).toBe(dom.el('btn-settings-close'));

    dom.el('btn-settings-close').click();
    expect(controller.isOpen).toBe(false);
    expect(closes).toBe(1);
    expect(dom.el('settings-overlay').classList.contains('hidden')).toBe(true);
    expect(dom.doc.activeElement).toBe(dom.btnSettings);

    // System reduced motion applies on first load when no settings are stored.
    const fresh = makeSettingsDom();
    fresh.doc.defaultView.prefersReducedMotion = true;
    const reduceController = new SettingsController({
      document: fresh.doc as unknown as Document,
      window: fresh.doc.defaultView,
      keybinds: new KeybindManager(),
    });
    expect(reduceController.currentSettings.graphics.reducedMotion).toBe(true);
    expect(fresh.doc.documentElement.classList.contains('reduce-motion')).toBe(true);
    expect(fresh.doc.documentElement.dataset.reduceMotion).toBe('true');
  });

  test('controller changes persist and apply sound, graphics, camera and labels across sessions', () => {
    const { storage } = mockStorage();
    setStorage(storage);
    const dom = makeSettingsDom();
    const applications: Array<{ settings: GameSettings; changed: readonly SettingsSection[] }> = [];
    const keybinds = new KeybindManager();
    const controller = new SettingsController({
      document: dom.doc as unknown as Document,
      window: dom.doc.defaultView,
      keybinds,
      callbacks: {
        onApply: (settings, changed, initial) => {
          if (!initial) applications.push({ settings, changed });
        },
      },
    });
    dom.btnSettings.click();

    // Sound controls update the model, local storage and the existing top bar audio controls.
    dom.el('settings-sound-music').value = '42';
    dom.el('settings-sound-music').trigger('input');
    expect(controller.currentSettings.sound.music).toBe(0.42);
    expect(dom.audio.music.value).toBe('42');
    expect(dom.audio.inputEvents).toEqual([{ id: 'sound-music', value: '42' }]);
    expect(readSettings().sound.music).toBe(0.42);
    expect(dom.el('settings-message').textContent).toBe('Settings saved.');
    expect(applications.at(-1)?.changed).toEqual(['sound']);

    dom.el('settings-sound-muted').checked = true;
    dom.el('settings-sound-muted').trigger('change');
    expect(controller.currentSettings.sound.muted).toBe(true);
    expect(dom.audio.toggle.classList.contains('sound-off')).toBe(true);
    expect(dom.audio.toggle.textContent).toBe('Sound: Off');
    expect(dom.audio.clicks.count).toBe(1);
    expect(readSettings().sound.muted).toBe(true);

    // External top bar sound changes flow back into the settings model and panel.
    dom.audio.music.value = '25';
    dom.audio.music.dispatchEvent({ type: 'input', bubbles: true });
    expect(controller.currentSettings.sound.music).toBe(0.25);
    expect(dom.el('settings-sound-music').value).toBe('25');
    expect(dom.el('settings-sound-music-value').textContent).toBe('25%');
    expect(readSettings().sound.music).toBe(0.25);

    dom.audio.toggle.click();
    expect(dom.audio.toggle.classList.contains('sound-off')).toBe(false);
    expect(controller.currentSettings.sound.muted).toBe(false);
    expect(dom.el('settings-sound-muted').checked).toBe(false);
    expect(readSettings().sound.muted).toBe(false);
    expect(dom.audio.clicks.count).toBe(2);

    // Graphics and accessibility.
    dom.el('settings-graphics-quality').value = 'low';
    dom.el('settings-graphics-quality').trigger('change');
    expect(controller.currentSettings.graphics.quality).toBe('low');
    expect(readSettings().graphics.quality).toBe('low');
    expect(applications.at(-1)?.changed).toEqual(['graphics']);

    dom.el('settings-graphics-high-contrast').checked = true;
    dom.el('settings-graphics-high-contrast').trigger('change');
    expect(dom.doc.documentElement.classList.contains('high-contrast')).toBe(true);
    expect(dom.doc.documentElement.dataset.contrast).toBe('high');
    expect(readSettings().graphics.highContrast).toBe(true);

    dom.el('settings-graphics-reduced-motion').checked = true;
    dom.el('settings-graphics-reduced-motion').trigger('change');
    expect(dom.doc.documentElement.classList.contains('reduce-motion')).toBe(true);
    expect(dom.doc.documentElement.dataset.reduceMotion).toBe('true');
    expect(readSettings().graphics.reducedMotion).toBe(true);

    // Camera.
    dom.el('settings-camera-zoom').value = '150';
    dom.el('settings-camera-zoom').trigger('input');
    expect(controller.currentSettings.camera.zoomSpeed).toBe(1.5);
    expect(dom.el('settings-camera-zoom-value').textContent).toBe('150%');
    expect(readSettings().camera.zoomSpeed).toBe(1.5);

    dom.el('settings-camera-fov').value = '60';
    dom.el('settings-camera-fov').trigger('input');
    expect(controller.currentSettings.camera.fieldOfView).toBe(60);
    expect(dom.el('settings-camera-fov-value').textContent).toBe('60°');

    dom.el('settings-camera-invert-zoom').checked = true;
    dom.el('settings-camera-invert-zoom').trigger('change');
    expect(controller.currentSettings.camera.invertZoom).toBe(true);
    expect(readSettings().camera).toEqual({ zoomSpeed: 1.5, invertZoom: true, fieldOfView: 60 });
    expect(applications.at(-1)?.changed).toEqual(['camera']);

    // Labels.
    dom.el('settings-labels-visible').checked = false;
    dom.el('settings-labels-visible').trigger('change');
    dom.el('settings-labels-distant').checked = false;
    dom.el('settings-labels-distant').trigger('change');
    expect(controller.currentSettings.labels).toEqual({ visible: false, showDistant: false });
    expect(readSettings().labels).toEqual({ visible: false, showDistant: false });
    expect(applications.at(-1)?.changed).toEqual(['labels']);

    // A new session starts from the stored record and reapplies it to fresh controls.
    const fresh = makeSettingsDom();
    fresh.doc.defaultView.prefersReducedMotion = true;
    const next = new SettingsController({
      document: fresh.doc as unknown as Document,
      window: fresh.doc.defaultView,
      keybinds: new KeybindManager(),
    });
    expect(next.currentSettings.sound).toEqual({ muted: false, music: 0.25, sfx: 0.8, ambience: 0.8 });
    expect(next.currentSettings.graphics).toEqual({ quality: 'low', reducedMotion: true, highContrast: true });
    expect(next.currentSettings.camera).toEqual({ zoomSpeed: 1.5, invertZoom: true, fieldOfView: 60 });
    expect(next.currentSettings.labels).toEqual({ visible: false, showDistant: false });
    expect(fresh.el('settings-sound-music').value).toBe('25');
    expect(fresh.el('settings-graphics-quality').value).toBe('low');
    expect(fresh.el('settings-camera-zoom').value).toBe('150');
    expect(fresh.el('settings-camera-fov').value).toBe('60');
    expect(fresh.el('settings-labels-visible').checked).toBe(false);
    expect(fresh.doc.documentElement.classList.contains('high-contrast')).toBe(true);
    expect(fresh.doc.documentElement.classList.contains('reduce-motion')).toBe(true);
    expect(fresh.audio.music.value).toBe('25');
    expect(fresh.audio.inputEvents).toEqual([{ id: 'sound-music', value: '25' }]);
    expect(fresh.audio.clicks.count).toBe(0);
  });

  test('controller supports focus trap, Escape, keybind capture, conflict errors and resets', () => {
    const { storage } = mockStorage();
    setStorage(storage);
    const dom = makeSettingsDom();
    dom.doc.defaultView.prefersReducedMotion = true;
    let opens = 0;
    let closes = 0;
    const applications: Array<{ settings: GameSettings; changed: readonly SettingsSection[] }> = [];
    const keybinds = new KeybindManager();
    const controller = new SettingsController({
      document: dom.doc as unknown as Document,
      window: dom.doc.defaultView,
      keybinds,
      callbacks: {
        onOpen: () => {
          opens += 1;
        },
        onClose: () => {
          closes += 1;
        },
        onApply: (settings, changed, initial) => {
          if (!initial) applications.push({ settings, changed });
        },
      },
    });

    dom.btnSettings.click();
    expect(opens).toBe(1);
    const closeBtn = dom.el('btn-settings-close');
    const resetAll = dom.el('btn-settings-reset-all');
    expect(dom.doc.activeElement).toBe(closeBtn);

    // Tab and Shift+Tab cycle inside the dialog, including wrap-around.
    dom.doc.activeElement = resetAll;
    const forwardWrap = dom.doc.dispatchKeydown('Tab');
    expect(forwardWrap.defaultPrevented).toBe(true);
    expect(dom.doc.activeElement).toBe(closeBtn);

    dom.doc.activeElement = closeBtn;
    const backwardWrap = dom.doc.dispatchKeydown('Tab', { shiftKey: true });
    expect(backwardWrap.defaultPrevented).toBe(true);
    expect(dom.doc.activeElement).toBe(resetAll);

    dom.doc.activeElement = closeBtn;
    dom.doc.dispatchKeydown('Tab');
    expect(dom.doc.activeElement).toBe(dom.el('settings-sound-muted'));
    dom.doc.dispatchKeydown('Tab', { shiftKey: true });
    expect(dom.doc.activeElement).toBe(closeBtn);

    // Keybind capture: click Change, press a new key.
    keybindControl(dom, 'rotateBuilding', 'change').click();
    expect(controller.captureActionId).toBe('rotateBuilding');
    expect(keybindControl(dom, 'rotateBuilding', 'change').textContent).toBe('Press a key…');
    expect(keybindControl(dom, 'rotateBuilding', 'change').classList.contains('capturing')).toBe(true);
    expect(dom.el('settings-keybind-message').textContent).toContain('Rotate building');
    expect(dom.doc.activeElement).toBe(keybindControl(dom, 'rotateBuilding', 'change'));

    const captureEvent = dom.doc.dispatchKeydown('KeyP');
    expect(captureEvent.defaultPrevented).toBe(true);
    expect(controller.captureActionId).toBeNull();
    expect(controller.keybinds.codeFor('rotateBuilding')).toBe('KeyP');
    expect(controller.currentSettings.keybinds.rotateBuilding).toBe('KeyP');
    expect(readSettings().keybinds.rotateBuilding).toBe('KeyP');
    expect(dom.el('settings-keybind-message').textContent).toBe('Rotate building: P.');
    expect(keybindRow(dom, 'rotateBuilding').querySelectorAll('.keybind-key')[0]!.textContent).toBe('P');
    expect(keybindControl(dom, 'rotateBuilding', 'reset').disabled).toBe(false);
    expect(applications.at(-1)?.changed).toEqual(['keybinds']);
    expect(controller.isOpen).toBe(true);

    // Conflict error names the other action and keeps the old binding.
    keybindControl(dom, 'rotateBuilding', 'change').click();
    dom.doc.dispatchKeydown('Digit2');
    expect(controller.captureActionId).toBeNull();
    expect(controller.keybinds.codeFor('rotateBuilding')).toBe('KeyP');
    expect(readSettings().keybinds.rotateBuilding).toBe('KeyP');
    expect(dom.el('settings-keybind-message').textContent).toContain('Road tool');
    expect(dom.el('settings-keybind-message').textContent).toContain('2');
    expect(keybindControl(dom, 'rotateBuilding', 'change').textContent).toBe('Change');

    // Escape cancels capture without closing the dialog.
    keybindControl(dom, 'rotateBuilding', 'change').click();
    const cancelEvent = dom.doc.dispatchKeydown('Escape');
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(cancelEvent.propagationStopped).toBe(true);
    expect(controller.captureActionId).toBeNull();
    expect(controller.isOpen).toBe(true);
    expect(dom.el('settings-keybind-message').textContent).toBe('Key change cancelled.');
    expect(controller.keybinds.codeFor('rotateBuilding')).toBe('KeyP');

    // Single reset and reset all.
    keybindControl(dom, 'rotateBuilding', 'reset').click();
    expect(controller.keybinds.codeFor('rotateBuilding')).toBe('KeyR');
    expect(readSettings().keybinds.rotateBuilding).toBe('KeyR');
    expect(keybindControl(dom, 'rotateBuilding', 'reset').disabled).toBe(true);
    expect(dom.doc.activeElement).toBe(keybindControl(dom, 'rotateBuilding', 'change'));
    expect(dom.el('settings-keybind-message').textContent).toBe('Rotate building: R.');

    keybindControl(dom, 'pause', 'change').click();
    dom.doc.dispatchKeydown('KeyP');
    expect(controller.keybinds.codeFor('pause')).toBe('KeyP');
    expect(readSettings().keybinds.pause).toBe('KeyP');
    dom.el('settings-keybinds-reset').click();
    expect(controller.keybinds.bindings).toEqual(DEFAULT_KEYBINDS);
    expect(readSettings().keybinds).toEqual(DEFAULT_KEYBINDS);
    expect(dom.el('settings-keybind-message').textContent).toBe('Keybinds reset to defaults.');

    // Escape closes the dialog and restores focus to the opener.
    const escapeEvent = dom.doc.dispatchKeydown('Escape');
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(escapeEvent.propagationStopped).toBe(true);
    expect(controller.isOpen).toBe(false);
    expect(controller.captureActionId).toBeNull();
    expect(closes).toBe(1);
    expect(dom.el('settings-overlay').classList.contains('hidden')).toBe(true);
    expect(dom.el('settings-overlay').getAttribute('aria-hidden')).toBe('true');
    expect(dom.doc.activeElement).toBe(dom.btnSettings);

    // The menu button opens it too, and a backdrop click closes it.
    dom.menuOpenSettings.click();
    expect(controller.isOpen).toBe(true);
    expect(opens).toBe(2);
    dom.el('settings-overlay').dispatchEvent({
      type: 'click',
      bubbles: false,
      target: dom.el('settings-overlay'),
    });
    expect(controller.isOpen).toBe(false);
    expect(closes).toBe(2);
    expect(dom.doc.activeElement).toBe(dom.menuOpenSettings);

    // Restore defaults resets every category, DOM classes, sound controls and stored record.
    dom.btnSettings.click();
    dom.el('settings-sound-music').value = '20';
    dom.el('settings-sound-music').trigger('input');
    dom.el('settings-graphics-high-contrast').checked = true;
    dom.el('settings-graphics-high-contrast').trigger('change');
    dom.el('settings-graphics-reduced-motion').checked = true;
    dom.el('settings-graphics-reduced-motion').trigger('change');
    dom.el('settings-labels-visible').checked = false;
    dom.el('settings-labels-visible').trigger('change');
    keybindControl(dom, 'rotateBuilding', 'change').click();
    dom.doc.dispatchKeydown('KeyP');
    expect(dom.doc.documentElement.classList.contains('high-contrast')).toBe(true);
    expect(dom.doc.documentElement.classList.contains('reduce-motion')).toBe(true);

    dom.el('btn-settings-reset-all').click();
    expect(controller.currentSettings).toEqual(createDefaultSettings());
    expect(dom.el('settings-sound-music').value).toBe('65');
    expect(dom.el('settings-sound-music-value').textContent).toBe('65%');
    expect(dom.el('settings-graphics-high-contrast').checked).toBe(false);
    expect(dom.el('settings-graphics-reduced-motion').checked).toBe(false);
    expect(dom.el('settings-labels-visible').checked).toBe(true);
    expect(controller.keybinds.bindings).toEqual(DEFAULT_KEYBINDS);
    expect(readSettings()).toEqual(createDefaultSettings());
    expect(dom.doc.documentElement.classList.contains('high-contrast')).toBe(false);
    expect(dom.doc.documentElement.classList.contains('reduce-motion')).toBe(false);
    expect(dom.doc.documentElement.dataset.contrast).toBe('normal');
    expect(dom.doc.documentElement.dataset.reduceMotion).toBe('false');
    expect(dom.audio.music.value).toBe('65');
    expect(dom.el('settings-message').textContent).toBe('Defaults restored.');
    expect(applications.at(-1)?.changed).toEqual(SETTINGS_SECTIONS);
  });

  test('index.html, styles and main wiring include settings, keybinds, labels and accessibility', () => {
    const html = read('../../index.html');
    for (const id of [
      'label-layer',
      'btn-settings',
      'menu-open-settings',
      'settings-overlay',
      'settings-card',
      'settings-title',
      'btn-settings-close',
      'settings-sound-heading',
      'settings-sound-muted',
      'settings-sound-music',
      'settings-sound-music-value',
      'settings-sound-sfx',
      'settings-sound-sfx-value',
      'settings-sound-ambience',
      'settings-sound-ambience-value',
      'settings-graphics-heading',
      'settings-graphics-quality',
      'settings-graphics-reduced-motion',
      'settings-graphics-high-contrast',
      'settings-camera-heading',
      'settings-camera-zoom',
      'settings-camera-zoom-value',
      'settings-camera-fov',
      'settings-camera-fov-value',
      'settings-camera-invert-zoom',
      'settings-labels-heading',
      'settings-labels-visible',
      'settings-labels-distant',
      'settings-keybinds-heading',
      'settings-keybind-list',
      'settings-keybinds-reset',
      'settings-keybind-message',
      'btn-settings-reset-all',
      'settings-message',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('id="settings-card" tabindex="-1"');
    expect(html.indexOf('id="settings-overlay"')).toBeLessThan(html.indexOf('<script type="module"'));
    expect(html.indexOf('id="main-menu"')).toBeLessThan(html.indexOf('id="settings-overlay"'));

    const css = stripComments(read('../../src/style.css'));
    const ruleBody = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))];
      if (matches.length === 0) throw new Error(`Missing CSS rule for ${selector}`);
      return matches.map((match) => match[1]).join('\n');
    };
    expect(ruleBody('.settings-overlay')).toMatch(/position:\s*fixed;/);
    expect(ruleBody('.settings-overlay')).toMatch(/z-index:\s*30;/);
    expect(ruleBody('.settings-card')).toMatch(/max-height:\s*calc\(100vh - 32px\);/);
    expect(css).toContain('button:focus-visible');
    expect(css).toContain('outline: 3px solid var(--focus-ring, #fde047);');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain(':root.reduce-motion *');
    expect(css).toContain(':root.high-contrast');
    expect(css).toContain('.keybind-change.capturing');
    expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);

    const main = stripComments(readMainWithWiring());
    expect(main).toMatch(/import\s*\{\s*KeybindManager\s*\}\s*from\s*'\.\/ui\/panels\/keybinds';/);
    expect(main).toMatch(/import\s*\{[\s\S]*?SettingsController[\s\S]*?\}\s*from\s*'\.\.\/\.\.\/ui\/panels\/settings';/);
    expect(main).toContain('wireSettingsCamera({ renderer, keybinds });');
    expect(main).toContain('export function labelOverlayForFrame(): LabelOverlay | null {');
    expect(main).toMatch(/import\s*\{\s*createLabelOverlay,\s*type LabelOverlay\s*\}\s*from\s*'\.\.\/\.\.\/render\/layers\/labels';/);
    for (const token of [
      'new SettingsController({',
      'onApply:',
      'applyGraphicsSettings(',
      'applyCameraSettings(',
      'applyLabelSettings(',
      'resolveGraphicsPixelRatio(',
      'applyCameraFieldOfView(',
      'labelMaxDistance(',
      'cameraSettings.zoomSpeed',
      'cameraSettings.invertZoom',
      'keybinds.resolveCode(event.code)',
      'settingsController?.isOpen',
      'labelOverlay?.update(',
      'createLabelOverlay(',
      'renderer.webgl.setPixelRatio(',
    ]) {
      expect(main).toContain(token);
    }
    for (const token of [
      "case 'Space':",
      "case 'Digit1':",
      "case 'Digit2':",
      "case 'Digit3':",
      "case 'Digit4':",
      "case 'Digit5':",
      "case 'Digit6':",
      "case 'Digit7':",
      "case 'KeyI':",
      "case 'KeyR':",
      "case 'KeyB':",
      "case 'KeyM':",
      "case 'Escape':",
    ]) {
      expect(main).toContain(token);
    }
    for (const call of [
      'hud.setSpeed(speed);',
      'hud.setTool(tool);',
      'hud.setRoadPanel(tool',
      'hud.setRoadMode(roadMode);',
      'hud.setLoadAvailable(hasSave());',
      'hud.showCursorInfo(',
      'hud.hideCursorInfo();',
      'hud.toast(',
      'hud.update(sim);',
    ]) {
      expect(main).toContain(call);
    }
    expect(main).toContain('const sim = Simulation.newGame();\nwireAudio(sim);');
    expect(main.match(/\bwireAudio\s*\(/g)?.length).toBe(1);
    expect(main.match(/\brenderer\.rebuildWorld\(sim\);/g)?.length).toBe(2);
    expect(main).not.toMatch(/localStorage|saveGameToSlot|loadGameFromSlot/);
    expect(main).not.toMatch(/installAudio/);
  });
});
