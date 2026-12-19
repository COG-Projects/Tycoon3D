import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { MIX_PRESETS, MIX_PRESET_NAMES, type MixPresetName } from '../../src/audio/mixPresets';
// Load the real modules with query specifiers before any mock is installed.
// A normal namespace import is a live binding, so after mock.module it would
// point at the fake module and could not restore the real exports.
const realAmbienceCues = (await import('../../src/audio/ambienceCues.ts?aud016=real')) as typeof import('../../src/audio/ambienceCues');
const realAudioEngine = (await import('../../src/audio/audioEngine.ts?aud016=real')) as typeof import('../../src/audio/audioEngine');
const realMusic = (await import('../../src/audio/music.ts?aud016=real')) as typeof import('../../src/audio/music');
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { Simulation } from '../../src/sim/simulation';

const STORAGE_KEY = 'tycoon3d.sound.v1';
const MUSIC_BUS = { name: 'music-bus' };
const AMBIENCE_BUS = { name: 'ambience-bus' };

// --- Minimal fake DOM -------------------------------------------------------

interface ListenerEntry {
  fn: (event: FakeEvent) => void;
}

class FakeEvent {
  readonly type: string;
  target: unknown;
  currentTarget: unknown = null;
  code = '';
  defaultPrevented = false;
  immediateStopped = false;

  constructor(type: string, init: { target?: unknown; code?: string } = {}) {
    this.type = type;
    this.target = init.target ?? null;
    if (init.code !== undefined) this.code = init.code;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopImmediatePropagation(): void {
    this.immediateStopped = true;
  }
}

function addListener(
  listeners: Map<string, ListenerEntry[]>,
  type: string,
  fn: (event: FakeEvent) => void,
): void {
  const list = listeners.get(type) ?? [];
  list.push({ fn });
  listeners.set(type, list);
}

function invokeListeners(target: { listeners: Map<string, ListenerEntry[]> }, event: FakeEvent): void {
  const entries = target.listeners.get(event.type) ?? [];
  for (const entry of [...entries]) {
    if (event.immediateStopped) break;
    event.currentTarget = target;
    entry.fn(event);
  }
}

function matchesCompound(el: FakeElement, compound: string): boolean {
  let rest = compound;
  const tag = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tag) {
    if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest.length > 0) {
    const cls = /^\.([\w-]+)/.exec(rest);
    if (cls) {
      if (!el.classList.contains(cls[1])) return false;
      rest = rest.slice(cls[0].length);
      continue;
    }
    const id = /^#([\w-]+)/.exec(rest);
    if (id) {
      if (el.id !== id[1]) return false;
      rest = rest.slice(id[0].length);
      continue;
    }
    return false;
  }
  return true;
}

function allDescendants(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const visit = (el: FakeElement): void => {
    for (const child of el.children) {
      out.push(child);
      visit(child);
    }
  };
  visit(root);
  return out;
}

function matchesChain(el: FakeElement, parts: string[]): boolean {
  if (!matchesCompound(el, parts[parts.length - 1])) return false;
  let cur = el.parent;
  let index = parts.length - 2;
  while (index >= 0) {
    if (!cur) return false;
    if (matchesCompound(cur, parts[index])) index--;
    cur = cur.parent;
  }
  return true;
}

function querySelectorAllIn(root: FakeElement, selector: string): FakeElement[] {
  const parts = selector.trim().split(/\s+/);
  return allDescendants(root).filter((el) => matchesChain(el, parts));
}

class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  id = '';
  type = '';
  title = '';
  htmlFor = '';
  value = '';
  textContent = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parent: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, ListenerEntry[]>();
  private classes = new Set<string>();

  readonly classList = {
    add: (...names: string[]): void => {
      for (const name of names) this.classes.add(name);
    },
    remove: (...names: string[]): void => {
      for (const name of names) this.classes.delete(name);
    },
    contains: (name: string): boolean => this.classes.has(name),
    toggle: (name: string, force?: boolean): boolean => {
      const next = force === undefined ? !this.classes.has(name) : force;
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
  };

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get className(): string {
    return [...this.classes].join(' ');
  }

  set className(value: string) {
    this.classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (node.parent) {
        const index = node.parent.children.indexOf(node);
        if (index >= 0) node.parent.children.splice(index, 1);
      }
      node.parent = this;
      this.children.push(node);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: (event: FakeEvent) => void, _options?: unknown): void {
    addListener(this.listeners, type, fn);
  }

  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesCompound(cur, selector.trim())) return cur;
      cur = cur.parent;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return querySelectorAllIn(this, selector);
  }
}

class FakeDocument {
  hidden = false;
  readonly body: FakeElement;
  readonly listeners = new Map<string, ListenerEntry[]>();

  constructor() {
    this.body = new FakeElement('body', this);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  getElementById(id: string): FakeElement | null {
    if (this.body.id === id) return this.body;
    return allDescendants(this.body).find((el) => el.id === id) ?? null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return querySelectorAllIn(this.body, selector);
  }

  addEventListener(type: string, fn: (event: FakeEvent) => void, _options?: unknown): void {
    addListener(this.listeners, type, fn);
  }
}

class FakeWindow {
  readonly listeners = new Map<string, ListenerEntry[]>();

  addEventListener(type: string, fn: (event: FakeEvent) => void, _options?: unknown): void {
    addListener(this.listeners, type, fn);
  }
}

function dispatchElement(el: FakeElement, type: string, init: { code?: string } = {}): FakeEvent {
  const event = new FakeEvent(type, { target: el, code: init.code });
  let cur: FakeElement | null = el;
  while (cur) {
    invokeListeners(cur, event);
    if (event.immediateStopped) return event;
    cur = cur.parent;
  }
  invokeListeners(el.ownerDocument, event);
  return event;
}

function dispatchDocument(
  doc: FakeDocument,
  type: string,
  init: { target?: unknown; code?: string } = {},
): FakeEvent {
  const event = new FakeEvent(type, { target: init.target ?? doc, code: init.code });
  invokeListeners(doc, event);
  return event;
}

function dispatchWindow(
  win: FakeWindow,
  type: string,
  init: { target?: unknown; code?: string } = {},
): FakeEvent {
  const event = new FakeEvent(type, { target: init.target ?? win, code: init.code });
  invokeListeners(win, event);
  return event;
}

// --- Fake audio modules -----------------------------------------------------

class FakeMusicEngine {
  static instances: FakeMusicEngine[] = [];
  muted: boolean[] = [];
  hidden: boolean[] = [];
  attached: Array<{ ctx: unknown; bus: unknown }> = [];
  starts = 0;
  stops = 0;
  pauses: boolean[] = [];

  constructor() {
    FakeMusicEngine.instances.push(this);
  }

  setMuted(value: boolean): void {
    this.muted.push(value);
  }

  setHidden(value: boolean): void {
    this.hidden.push(value);
  }

  attach(ctx: unknown, bus: unknown): void {
    this.attached.push({ ctx, bus });
  }

  start(): void {
    this.starts++;
  }

  stop(): void {
    this.stops++;
  }

  setState(_state: string): void {}

  setPaused(paused: boolean): void {
    this.pauses.push(paused);
  }

  playStinger(_kind: string): void {}
}

interface FakeAmbienceOptions {
  ctx: unknown;
  destination: unknown;
  noise?: unknown;
  muted?: boolean;
  hidden?: boolean;
}

class FakeAmbienceCues {
  static instances: FakeAmbienceCues[] = [];
  readonly options: FakeAmbienceOptions;
  starts = 0;
  stops = 0;
  muted: boolean[] = [];
  hidden: boolean[] = [];
  updates: unknown[] = [];

  constructor(options: FakeAmbienceOptions) {
    this.options = options;
    FakeAmbienceCues.instances.push(this);
  }

  start(): void {
    this.starts++;
  }

  stop(): void {
    this.stops++;
  }

  setMuted(value: boolean): void {
    this.muted.push(value);
  }

  setHidden(value: boolean): void {
    this.hidden.push(value);
  }

  update(world: unknown): void {
    this.updates.push(world);
  }
}

class FakeAudioEngine extends realAudioEngine.AudioEngine {
  static instances: FakeAudioEngine[] = [];
  playCalls: Array<{ name: SoundName; opts: SoundPlayOptions }> = [];
  unlockCalls = 0;
  hiddenCalls: boolean[] = [];
  tickCalls = 0;
  engineCalls: Array<[boolean, boolean]> = [];
  private fakeHidden = false;

  constructor() {
    super();
    FakeAudioEngine.instances.push(this);
  }

  override unlock(): void {
    this.unlockCalls++;
  }

  override play(name: SoundName, opts: SoundPlayOptions = {}): void {
    if (this.isMuted() || this.fakeHidden) return;
    this.playCalls.push({ name, opts });
  }

  override setHidden(hidden: boolean): void {
    this.hiddenCalls.push(hidden);
    this.fakeHidden = hidden;
    super.setHidden(hidden);
  }

  override tick(): void {
    this.tickCalls++;
  }

  override setEngine(active: boolean, loaded: boolean): void {
    this.engineCalls.push([active, loaded]);
  }

  override getMusicDestination(): AudioNode | null {
    return MUSIC_BUS as unknown as AudioNode;
  }

  override getAmbienceDestination(): AudioNode | null {
    return AMBIENCE_BUS as unknown as AudioNode;
  }
}

function mockAudioModules(): void {
  mock.module('../../src/audio/audioEngine', () => ({
    ...realAudioEngine,
    AudioEngine: FakeAudioEngine,
  }));
  mock.module('../../src/audio/music', () => ({
    ...realMusic,
    MusicEngine: FakeMusicEngine,
  }));
  mock.module('../../src/audio/ambienceCues', () => ({
    ...realAmbienceCues,
    AmbienceCues: FakeAmbienceCues,
  }));
}

function restoreAudioModules(): void {
  mock.module('../../src/audio/audioEngine', () => realAudioEngine);
  mock.module('../../src/audio/music', () => realMusic);
  mock.module('../../src/audio/ambienceCues', () => realAmbienceCues);
}

// --- Fake browser environment ----------------------------------------------

interface FakeDom {
  document: FakeDocument;
  window: FakeWindow;
  topBar: FakeElement;
  group: FakeElement;
  outside: FakeElement;
  speed0: FakeElement;
  speed1: FakeElement;
  rafQueue: Array<() => void>;
  store: Map<string, string>;
  restore: () => void;
}

function makeStorage(store: Map<string, string>) {
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function setupFakeDom(store: Map<string, string>): FakeDom {
  FakeAudioEngine.instances.length = 0;
  FakeMusicEngine.instances.length = 0;
  FakeAmbienceCues.instances.length = 0;

  const doc = new FakeDocument();
  const win = new FakeWindow();

  const topBar = doc.createElement('div');
  topBar.id = 'top-bar';
  const groupA = doc.createElement('span');
  groupA.className = 'group';
  const group = doc.createElement('span');
  group.className = 'group';
  topBar.append(groupA, group);
  doc.body.append(topBar);

  const toolbar = doc.createElement('div');
  toolbar.id = 'toolbar';
  const toolBtn = doc.createElement('button');
  toolBtn.className = 'active';
  toolBtn.dataset.tool = 'road';
  toolbar.append(toolBtn);
  doc.body.append(toolbar);

  const roadMode = doc.createElement('button');
  roadMode.id = 'road-mode-build';
  doc.body.append(roadMode);

  const speedControls = doc.createElement('div');
  speedControls.id = 'speed-controls';
  const speed0 = doc.createElement('button');
  speed0.dataset.speed = '0';
  const speed1 = doc.createElement('button');
  speed1.dataset.speed = '1';
  speed1.classList.add('active');
  speedControls.append(speed0, speed1);
  doc.body.append(speedControls);

  const outside = doc.createElement('div');
  outside.id = 'outside';
  doc.body.append(outside);

  const rafQueue: Array<() => void> = [];
  const raf = (cb: () => void): number => {
    rafQueue.push(cb);
    return rafQueue.length;
  };

  const g = globalThis as unknown as {
    window?: unknown;
    document?: unknown;
    localStorage?: unknown;
    requestAnimationFrame?: unknown;
  };
  const previous = {
    window: g.window,
    document: g.document,
    localStorage: g.localStorage,
    requestAnimationFrame: g.requestAnimationFrame,
  };
  g.window = win;
  g.document = doc;
  g.localStorage = makeStorage(store);
  g.requestAnimationFrame = raf;

  return {
    document: doc,
    window: win,
    topBar,
    group,
    outside,
    speed0,
    speed1,
    rafQueue,
    store,
    restore: () => {
      g.window = previous.window;
      g.document = previous.document;
      g.localStorage = previous.localStorage;
      g.requestAnimationFrame = previous.requestAnimationFrame;
    },
  };
}

function makeFakeAudioContext() {
  return {
    sampleRate: 8000,
    createBuffer(channels: number, length: number, _sampleRate: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (channel: number) => data[channel] ?? data[0] };
    },
  };
}

function byId(doc: FakeDocument, id: string): FakeElement {
  const el = doc.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

function rowOutput(input: FakeElement): FakeElement {
  const row = input.parent;
  if (!row) throw new Error('Input row missing');
  const head = row.children.find((child) => child.classList.contains('sound-row-head'));
  const out = head?.children.find((child) => child.classList.contains('sound-value'));
  if (!out) throw new Error('Sound value output missing');
  return out;
}

function savedJson(store: Map<string, string>): Record<string, unknown> {
  return JSON.parse(store.get(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
}

function expectSaved(store: Map<string, string>, expected: Record<string, unknown>): void {
  const saved = savedJson(store);
  expect(saved).toEqual(expected);
  expect(Object.keys(saved).sort()).toEqual(Object.keys(expected).sort());
}

async function loadInstallAudio(tag: string): Promise<(sim: Simulation) => void> {
  const specifier = `../../src/audio/installAudio.ts?aud016=${tag}`;
  const mod = (await import(specifier)) as { installAudio: (sim: Simulation) => void };
  return mod.installAudio;
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mockAudioModules();
});

afterEach(() => {
  restoreAudioModules();
});

// --- Tests ------------------------------------------------------------------

describe('AUD-016 live Sound panel wiring', () => {
  test('Sound button, sliders and preset select drive the live engine, persist to tycoon3d.sound.v1 and restore on reload', async () => {
    const store = new Map<string, string>();
    const first = setupFakeDom(store);
    try {
      const installAudio = await loadInstallAudio('controls');
      const sim = Simulation.newGame(20261217);
      installAudio(sim);
      await flushMicrotasks();

      const doc = first.document;
      const toggle = byId(doc, 'btn-sound');
      const menuBtn = byId(doc, 'btn-sound-menu');
      const panel = byId(doc, 'sound-panel');
      const musicInput = byId(doc, 'sound-music');
      const sfxInput = byId(doc, 'sound-sfx');
      const ambienceInput = byId(doc, 'sound-ambience');
      const presetSelect = byId(doc, 'sound-preset');

      // Controls are added to the last top-bar group in the Sound popover.
      const wrap = first.group.children.find((el) => el.classList.contains('sound-controls'));
      expect(wrap).toBeDefined();
      expect(wrap?.contains(toggle)).toBe(true);
      expect(wrap?.contains(panel)).toBe(true);
      expect(panel.contains(presetSelect)).toBe(true);
      expect(presetSelect.children.map((opt) => opt.value)).toEqual([...MIX_PRESET_NAMES]);
      expect(presetSelect.children.map((opt) => opt.textContent)).toEqual(
        MIX_PRESET_NAMES.map((name) => MIX_PRESETS[name].label),
      );

      // Initial controls match the defaults before any saved settings exist.
      expect(toggle.textContent).toBe('Sound: On');
      expect(toggle.classList.contains('sound-off')).toBe(false);
      expect(musicInput.value).toBe('65');
      expect(sfxInput.value).toBe('80');
      expect(ambienceInput.value).toBe('80');
      expect(rowOutput(musicInput).textContent).toBe('65%');
      expect(rowOutput(sfxInput).textContent).toBe('80%');
      expect(rowOutput(ambienceInput).textContent).toBe('80%');
      expect(presetSelect.value).toBe('balanced');
      expect(panel.classList.contains('hidden')).toBe(true);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('false');
      expect(store.has(STORAGE_KEY)).toBe(false);

      const engine = FakeAudioEngine.instances.at(-1);
      const music = FakeMusicEngine.instances.at(-1);
      if (!engine || !music) throw new Error('Audio modules were not installed');
      expect(engine.getSettings()).toEqual({ muted: false, music: 0.65, sfx: 0.8 });
      expect(engine.getPreset()).toBe('balanced');
      expect(engine.getAmbienceVolume()).toBeCloseTo(0.8, 9);

      // First context wires music and ambience; first enable starts both.
      expect(FakeAmbienceCues.instances).toHaveLength(0);
      const ctx = makeFakeAudioContext();
      engine.onContextCreated?.(ctx as unknown as AudioContext);
      expect(FakeAmbienceCues.instances).toHaveLength(1);
      const ambience = FakeAmbienceCues.instances[0];
      expect(music.muted).toEqual([false]);
      expect(music.hidden).toEqual([false]);
      expect(music.attached).toEqual([{ ctx, bus: MUSIC_BUS }]);
      expect(ambience.options.destination).toBe(AMBIENCE_BUS);
      expect(ambience.options.muted).toBe(false);
      expect(ambience.options.hidden).toBe(false);
      expect(ambience.options.noise).toBeTruthy();
      expect(ambience.starts).toBe(0);
      engine.onEnable?.();
      expect(music.starts).toBe(1);
      expect(ambience.starts).toBe(1);

      // Sound button mutes and unmutes the engine, music and ambience. While
      // preset and ambience are defaults the saved JSON keeps the old 3 keys.
      dispatchElement(toggle, 'click');
      expect(engine.isMuted()).toBe(true);
      expect(toggle.textContent).toBe('Sound: Off');
      expect(toggle.classList.contains('sound-off')).toBe(true);
      expect(music.muted.at(-1)).toBe(true);
      expect(ambience.muted.at(-1)).toBe(true);
      expect(engine.playCalls).toHaveLength(0);
      expectSaved(store, { muted: true, music: 0.65, sfx: 0.8 });

      dispatchElement(toggle, 'click');
      expect(engine.isMuted()).toBe(false);
      expect(toggle.textContent).toBe('Sound: On');
      expect(toggle.classList.contains('sound-off')).toBe(false);
      expect(music.muted.at(-1)).toBe(false);
      expect(ambience.muted.at(-1)).toBe(false);
      expect(engine.playCalls.map((call) => call.name)).toEqual(['uiClick']);
      expectSaved(store, { muted: false, music: 0.65, sfx: 0.8 });

      // Music slider updates the engine, the readout and the saved settings.
      musicInput.value = '40';
      dispatchElement(musicInput, 'input');
      expect(engine.getSettings().music).toBeCloseTo(0.4, 9);
      expect(musicInput.value).toBe('40');
      expect(rowOutput(musicInput).textContent).toBe('40%');
      expectSaved(store, { muted: false, music: 0.4, sfx: 0.8 });

      // Effects slider updates only sfx; default preset and ambience stay omitted.
      sfxInput.value = '55';
      dispatchElement(sfxInput, 'input');
      expect(engine.getSettings().sfx).toBeCloseTo(0.55, 9);
      expect(sfxInput.value).toBe('55');
      expect(rowOutput(sfxInput).textContent).toBe('55%');
      expectSaved(store, { muted: false, music: 0.4, sfx: 0.55 });

      // Ambience slider updates the separate ambience control and is saved.
      ambienceInput.value = '25';
      dispatchElement(ambienceInput, 'input');
      expect(engine.getAmbienceVolume()).toBeCloseTo(0.25, 9);
      expect(ambienceInput.value).toBe('25');
      expect(rowOutput(ambienceInput).textContent).toBe('25%');
      expectSaved(store, { muted: false, music: 0.4, sfx: 0.55, ambience: 0.25 });

      // Preset select changes the live preset, saves it and clicks.
      const playsBeforePreset = engine.playCalls.length;
      presetSelect.value = 'quiet';
      dispatchElement(presetSelect, 'change');
      expect(engine.getPreset()).toBe('quiet');
      expect(presetSelect.value).toBe('quiet');
      expect(engine.playCalls.length).toBe(playsBeforePreset + 1);
      expect(engine.playCalls.at(-1)?.name).toBe('uiClick');
      expectSaved(store, {
        muted: false,
        music: 0.4,
        sfx: 0.55,
        preset: 'quiet',
        ambience: 0.25,
      });

      // Returning preset and ambience to defaults drops them from the save again.
      presetSelect.value = 'balanced';
      dispatchElement(presetSelect, 'change');
      ambienceInput.value = '80';
      dispatchElement(ambienceInput, 'input');
      expect(engine.getPreset()).toBe('balanced');
      expect(engine.getAmbienceVolume()).toBeCloseTo(0.8, 9);
      expectSaved(store, { muted: false, music: 0.4, sfx: 0.55 });

      // Leave a non-default, muted state for the reload check.
      musicInput.value = '35';
      dispatchElement(musicInput, 'input');
      presetSelect.value = 'effectsFocus';
      dispatchElement(presetSelect, 'change');
      ambienceInput.value = '25';
      dispatchElement(ambienceInput, 'input');
      dispatchElement(toggle, 'click');
      expect(engine.isMuted()).toBe(true);
      expectSaved(store, {
        muted: true,
        music: 0.35,
        sfx: 0.55,
        preset: 'effectsFocus',
        ambience: 0.25,
      });
    } finally {
      first.restore();
    }

    // Reload: a new install reads the saved sound settings and restores every
    // control without resetting preset or ambience.
    const second = setupFakeDom(store);
    try {
      const reloadedInstall = await loadInstallAudio('reload');
      const sim = Simulation.newGame(20261217);
      reloadedInstall(sim);
      await flushMicrotasks();

      const engine = FakeAudioEngine.instances.at(-1);
      const music = FakeMusicEngine.instances.at(-1);
      if (!engine || !music) throw new Error('Reloaded audio modules were not installed');
      expect(engine.getSettings()).toEqual({ muted: true, music: 0.35, sfx: 0.55 });
      expect(engine.getPreset()).toBe('effectsFocus');
      expect(engine.getAmbienceVolume()).toBeCloseTo(0.25, 9);

      const doc = second.document;
      const toggle = byId(doc, 'btn-sound');
      const musicInput = byId(doc, 'sound-music');
      const sfxInput = byId(doc, 'sound-sfx');
      const ambienceInput = byId(doc, 'sound-ambience');
      const presetSelect = byId(doc, 'sound-preset');
      expect(toggle.textContent).toBe('Sound: Off');
      expect(toggle.classList.contains('sound-off')).toBe(true);
      expect(musicInput.value).toBe('35');
      expect(rowOutput(musicInput).textContent).toBe('35%');
      expect(sfxInput.value).toBe('55');
      expect(rowOutput(sfxInput).textContent).toBe('55%');
      expect(ambienceInput.value).toBe('25');
      expect(rowOutput(ambienceInput).textContent).toBe('25%');
      expect(presetSelect.value).toBe('effectsFocus');
      expect(byId(doc, 'sound-panel').classList.contains('hidden')).toBe(true);

      // Reloading does not rewrite the saved data.
      expectSaved(store, {
        muted: true,
        music: 0.35,
        sfx: 0.55,
        preset: 'effectsFocus',
        ambience: 0.25,
      });

      // Saved mute and volume state reaches the live music and ambience gates.
      const ctx = makeFakeAudioContext();
      engine.onContextCreated?.(ctx as unknown as AudioContext);
      expect(music.muted).toEqual([true]);
      expect(music.hidden).toEqual([false]);
      const ambience = FakeAmbienceCues.instances.at(-1);
      expect(ambience?.options.muted).toBe(true);
      expect(ambience?.options.hidden).toBe(false);
      expect(ambience?.options.destination).toBe(AMBIENCE_BUS);
    } finally {
      second.restore();
    }
  });

  test('panel opens and closes from the menu button, Escape and outside pointerdown', async () => {
    const store = new Map<string, string>();
    const env = setupFakeDom(store);
    try {
      const installAudio = await loadInstallAudio('panel');
      installAudio(Simulation.newGame(20261217));
      await flushMicrotasks();

      const doc = env.document;
      const menuBtn = byId(doc, 'btn-sound-menu');
      const panel = byId(doc, 'sound-panel');
      const musicInput = byId(doc, 'sound-music');
      const engine = FakeAudioEngine.instances.at(-1);
      if (!engine) throw new Error('Audio engine missing');

      // Starts hidden and opens/closes from the menu button.
      expect(panel.classList.contains('hidden')).toBe(true);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('false');
      dispatchElement(menuBtn, 'click');
      expect(panel.classList.contains('hidden')).toBe(false);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('true');
      dispatchElement(menuBtn, 'click');
      expect(panel.classList.contains('hidden')).toBe(true);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('false');

      // Escape closes an open panel and stops the event before other shortcuts.
      dispatchElement(menuBtn, 'click');
      expect(panel.classList.contains('hidden')).toBe(false);
      const escape = dispatchWindow(env.window, 'keydown', { code: 'Escape' });
      expect(panel.classList.contains('hidden')).toBe(true);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('false');
      expect(escape.defaultPrevented).toBe(true);
      expect(escape.immediateStopped).toBe(true);

      // Escape on a closed panel does nothing; the keydown still counts as the
      // first user gesture that unlocks audio.
      expect(engine.unlockCalls).toBe(0);
      const hiddenEscape = dispatchWindow(env.window, 'keydown', { code: 'Escape' });
      expect(panel.classList.contains('hidden')).toBe(true);
      expect(hiddenEscape.defaultPrevented).toBe(false);
      expect(hiddenEscape.immediateStopped).toBe(false);
      expect(engine.unlockCalls).toBe(1);

      // Outside pointerdown closes the panel; a click inside keeps it open.
      dispatchElement(menuBtn, 'click');
      expect(panel.classList.contains('hidden')).toBe(false);
      dispatchDocument(doc, 'pointerdown', { target: musicInput });
      expect(panel.classList.contains('hidden')).toBe(false);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('true');
      dispatchDocument(doc, 'pointerdown', { target: env.outside });
      expect(panel.classList.contains('hidden')).toBe(true);
      expect(menuBtn.getAttribute('aria-expanded')).toBe('false');

      // A pointerdown on the window still unlocks audio on the first gesture.
      dispatchWindow(env.window, 'pointerdown', { target: env.outside });
      expect(engine.unlockCalls).toBe(2);
    } finally {
      env.restore();
    }
  });

  test('visibilitychange closes and opens the hidden gate, and the frame loop ticks and reads sim state without mutating it', async () => {
    const store = new Map<string, string>();
    const env = setupFakeDom(store);
    try {
      const installAudio = await loadInstallAudio('frame');
      const sim = Simulation.newGame(20261217);
      installAudio(sim);
      await flushMicrotasks();

      const doc = env.document;
      const engine = FakeAudioEngine.instances.at(-1);
      const music = FakeMusicEngine.instances.at(-1);
      if (!engine || !music) throw new Error('Audio modules were not installed');

      const ctx = makeFakeAudioContext();
      engine.onContextCreated?.(ctx as unknown as AudioContext);
      engine.onEnable?.();
      const ambience = FakeAmbienceCues.instances.at(-1);
      if (!ambience) throw new Error('Ambience controller missing');
      expect(music.hidden).toEqual([false]);
      expect(ambience.options.hidden).toBe(false);

      // Hidden tab closes the gates on engine, music and ambience without
      // stopping the music loop or ambience beds. A UI click while hidden stays
      // silent, just like the real AudioEngine mute/hidden gate.
      doc.hidden = true;
      dispatchDocument(doc, 'visibilitychange');
      expect(engine.hiddenCalls).toEqual([true]);
      expect(music.hidden).toEqual([false, true]);
      expect(ambience.hidden).toEqual([true]);
      expect(music.stops).toBe(0);
      expect(ambience.stops).toBe(0);
      const presetSelect = byId(doc, 'sound-preset');
      const playsBeforeHidden = engine.playCalls.length;
      presetSelect.value = 'quiet';
      dispatchElement(presetSelect, 'change');
      expect(engine.getPreset()).toBe('quiet');
      expect(engine.playCalls.length).toBe(playsBeforeHidden);

      // Visible tab opens the gates again.
      doc.hidden = false;
      dispatchDocument(doc, 'visibilitychange');
      expect(engine.hiddenCalls).toEqual([true, false]);
      expect(music.hidden).toEqual([false, true, false]);
      expect(ambience.hidden).toEqual([true, false]);
      expect(music.stops).toBe(0);
      expect(ambience.stops).toBe(0);

      // Each frame ticks the engine, updates the director and passes the live
      // simulation state to ambience, then queues the next frame.
      const stateRef = sim.state;
      const before = JSON.stringify(sim.state);
      expect(env.rafQueue.length).toBe(1);
      for (let i = 0; i < 3; i++) {
        const frame = env.rafQueue.shift();
        expect(frame).toBeDefined();
        const ticksBefore = engine.tickCalls;
        const updatesBefore = ambience.updates.length;
        const engineCallsBefore = engine.engineCalls.length;
        frame?.();
        expect(engine.tickCalls).toBe(ticksBefore + 1);
        expect(engine.engineCalls.length).toBe(engineCallsBefore + 1);
        expect(engine.engineCalls.at(-1)).toEqual([false, false]);
        expect(ambience.updates.length).toBe(updatesBefore + 1);
        expect(ambience.updates.at(-1)).toBe(stateRef);
        expect(sim.state).toBe(stateRef);
        expect(JSON.stringify(sim.state)).toBe(before);
        expect(env.rafQueue.length).toBe(1);
      }

      // The frame loop reads the pause state from the speed buttons.
      env.speed1.classList.remove('active');
      env.speed0.classList.add('active');
      const pausedFrame = env.rafQueue.shift();
      pausedFrame?.();
      expect(music.pauses).toEqual([true]);
      expect(JSON.stringify(sim.state)).toBe(before);

      env.speed0.classList.remove('active');
      env.speed1.classList.add('active');
      const resumedFrame = env.rafQueue.shift();
      resumedFrame?.();
      expect(music.pauses).toEqual([true, false]);
      expect(JSON.stringify(sim.state)).toBe(before);
    } finally {
      env.restore();
    }
  });
});
