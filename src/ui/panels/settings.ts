import {
  KEYBIND_ACTIONS,
  KEYBIND_GROUP_ORDER,
  KeybindManager,
  createDefaultKeybinds,
  formatKeyCode,
  getKeybindAction,
  normalizeKeybinds,
  type KeybindActionId,
  type KeybindMap,
} from './keybinds';
import { applyLiveKeybinds } from './hudShell';

// UI-012 settings and accessibility.
//
// Settings cover sound, graphics/accessibility, camera, labels, keybinds and interface scale.
// All values live in one versioned localStorage record; the top bar sound
// controls (owned by the audio module) stay in sync through DOM events, so the
// audio module keeps its own storage key and behavior.

export const SETTINGS_STORAGE_KEY = 'tycoon3d.settings.v1';
export const SETTINGS_VERSION = 1;

export type GraphicsQuality = 'low' | 'medium' | 'high';
export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = Object.freeze(['low', 'medium', 'high']);

export type InterfaceScale = 90 | 100 | 125 | 150;
export const INTERFACE_SCALES: readonly InterfaceScale[] = Object.freeze([90, 100, 125, 150]);
export const DEFAULT_INTERFACE_SCALE: InterfaceScale = 100;

export interface SoundPreferences {
  muted: boolean;
  music: number;
  sfx: number;
  ambience: number;
}

export interface GraphicsPreferences {
  quality: GraphicsQuality;
  reducedMotion: boolean;
  highContrast: boolean;
}

export interface CameraPreferences {
  zoomSpeed: number;
  invertZoom: boolean;
  fieldOfView: number;
}

export interface LabelPreferences {
  visible: boolean;
  showDistant: boolean;
}

export interface GameSettings {
  sound: SoundPreferences;
  graphics: GraphicsPreferences;
  camera: CameraPreferences;
  labels: LabelPreferences;
  keybinds: KeybindMap;
  interfaceScale: InterfaceScale;
}

export type SettingsSection = 'sound' | 'graphics' | 'camera' | 'labels' | 'keybinds';

export const SETTINGS_SECTIONS: readonly SettingsSection[] = Object.freeze([
  'sound',
  'graphics',
  'camera',
  'labels',
  'keybinds',
]);

export const DEFAULT_GAME_SETTINGS: Readonly<GameSettings> = Object.freeze({
  sound: Object.freeze({ muted: false, music: 0.65, sfx: 0.8, ambience: 0.8 }),
  graphics: Object.freeze({ quality: 'high' as GraphicsQuality, reducedMotion: false, highContrast: false }),
  camera: Object.freeze({ zoomSpeed: 1, invertZoom: false, fieldOfView: 45 }),
  labels: Object.freeze({ visible: true, showDistant: true }),
  keybinds: Object.freeze({ ...createDefaultKeybinds() }) as KeybindMap,
  interfaceScale: DEFAULT_INTERFACE_SCALE,
});

export function createDefaultSettings(): GameSettings {
  return {
    sound: { ...DEFAULT_GAME_SETTINGS.sound },
    graphics: { ...DEFAULT_GAME_SETTINGS.graphics },
    camera: { ...DEFAULT_GAME_SETTINGS.camera },
    labels: { ...DEFAULT_GAME_SETTINGS.labels },
    keybinds: createDefaultKeybinds(),
    interfaceScale: DEFAULT_INTERFACE_SCALE,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeInterfaceScale(value: unknown): InterfaceScale {
  return (INTERFACE_SCALES as readonly unknown[]).includes(value)
    ? (value as InterfaceScale)
    : DEFAULT_INTERFACE_SCALE;
}

export function normalizeSettings(value: unknown): GameSettings {
  const defaults = createDefaultSettings();
  if (!isRecord(value)) return defaults;

  const soundRaw = isRecord(value.sound) ? value.sound : {};
  const sound: SoundPreferences = {
    muted: boolOr(soundRaw.muted, defaults.sound.muted),
    music: clamp(finiteNumber(soundRaw.music, defaults.sound.music), 0, 1),
    sfx: clamp(finiteNumber(soundRaw.sfx, defaults.sound.sfx), 0, 1),
    ambience: clamp(finiteNumber(soundRaw.ambience, defaults.sound.ambience), 0, 1),
  };

  const graphicsRaw = isRecord(value.graphics) ? value.graphics : {};
  const qualityValue = graphicsRaw.quality;
  const quality: GraphicsQuality =
    typeof qualityValue === 'string' && (GRAPHICS_QUALITIES as readonly string[]).includes(qualityValue)
      ? (qualityValue as GraphicsQuality)
      : defaults.graphics.quality;
  const graphics: GraphicsPreferences = {
    quality,
    reducedMotion: boolOr(graphicsRaw.reducedMotion, defaults.graphics.reducedMotion),
    highContrast: boolOr(graphicsRaw.highContrast, defaults.graphics.highContrast),
  };

  const cameraRaw = isRecord(value.camera) ? value.camera : {};
  const camera: CameraPreferences = {
    zoomSpeed: clamp(finiteNumber(cameraRaw.zoomSpeed, defaults.camera.zoomSpeed), 0.5, 2),
    invertZoom: boolOr(cameraRaw.invertZoom, defaults.camera.invertZoom),
    fieldOfView: clamp(finiteNumber(cameraRaw.fieldOfView, defaults.camera.fieldOfView), 30, 75),
  };

  const labelsRaw = isRecord(value.labels) ? value.labels : {};
  const labels: LabelPreferences = {
    visible: boolOr(labelsRaw.visible, defaults.labels.visible),
    showDistant: boolOr(labelsRaw.showDistant, defaults.labels.showDistant),
  };

  const keybinds = normalizeKeybinds(value.keybinds);
  const interfaceScale = normalizeInterfaceScale(value.interfaceScale);
  return { sound, graphics, camera, labels, keybinds, interfaceScale };
}

function storageOrNull(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

// Returns null when nothing valid is stored, so the controller can read existing
// top bar sound state once instead of overwriting it with defaults.
export function readStoredSettings(): GameSettings | null {
  const store = storageOrNull();
  if (!store) return null;
  try {
    const raw = store.getItem(SETTINGS_STORAGE_KEY);
    if (raw === null) return null;
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || data.version !== SETTINGS_VERSION) return null;
    return normalizeSettings(data.settings);
  } catch {
    return null;
  }
}

export function readSettings(): GameSettings {
  return readStoredSettings() ?? createDefaultSettings();
}

export function writeSettings(settings: GameSettings): boolean {
  const store = storageOrNull();
  if (!store) return false;
  try {
    const normalized = normalizeSettings(settings);
    store.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: SETTINGS_VERSION, settings: normalized }),
    );
    return true;
  } catch {
    return false;
  }
}

// Graphics quality maps to WebGL pixel ratio: sharp enough on high-density
// screens without making low-end machines draw millions of pixels.
export function resolveGraphicsPixelRatio(quality: GraphicsQuality, devicePixelRatio = 1): number {
  const dpr =
    typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  if (quality === 'low') return Math.min(dpr, 1);
  if (quality === 'medium') return Math.min(dpr, 1.5);
  return Math.min(dpr, 2);
}

// Label distance limit used by the VIS-008 overlay. Full distance keeps the
// layer's default 90 world units; near-only trims distant industry labels.
export function labelMaxDistance(showDistant: boolean): number {
  return showDistant ? 90 : 55;
}

export function applyCameraFieldOfView(
  camera: { fov: number; updateProjectionMatrix: () => void },
  fieldOfView: number,
): number {
  const next = clamp(finiteNumber(fieldOfView, DEFAULT_GAME_SETTINGS.camera.fieldOfView), 30, 75);
  camera.fov = next;
  camera.updateProjectionMatrix();
  return next;
}

interface StyleLike {
  setProperty?: (name: string, value: string) => void;
  [key: string]: unknown;
}

interface TopBarLike {
  getBoundingClientRect?: () => { bottom: number; height: number };
}

// UI-059 interface scale. Write the scale factor and its inverse as CSS variables on
// <html>; style.css scales the HUD and overlays and lays them out in the inverse
// (unscaled) space so scaled pixels still fit the viewport. The side columns start
// below the top bar, so measure its layout-space bottom edge as the top offset. The
// base tops (66 compact, 84 regular, 92 large) mirror the column tops in
// src/ui/panels/polish.css.
export function applyInterfaceScale(scale: unknown, doc: Document = document): InterfaceScale {
  const next = normalizeInterfaceScale(scale);
  const rootEl = doc?.documentElement as
    | (HTMLElement & { dataset?: DOMStringMap; style?: StyleLike })
    | null
    | undefined;
  if (!rootEl) return next;
  const factor = next / 100;
  if (rootEl.dataset) rootEl.dataset.uiScale = String(next);
  const style = rootEl.style;
  if (style) {
    const write = (name: string, value: string): void => {
      if (typeof style.setProperty === 'function') style.setProperty(name, value);
      else style[name] = value;
    };
    write('--ui-scale', String(factor));
    write('--ui-scale-inverse', String(1 / factor));
    const topBar = doc.getElementById?.('top-bar') as TopBarLike | null;
    if (topBar && typeof topBar.getBoundingClientRect === 'function') {
      const rect = topBar.getBoundingClientRect();
      if (rect && Number.isFinite(rect.bottom) && rect.height > 0) {
        const baseTop = rootEl.classList?.contains('ui-compact')
          ? 66
          : rootEl.classList?.contains('ui-large')
            ? 92
            : 84;
        const offset = Math.max(baseTop, Math.ceil(rect.bottom / factor + 12));
        write('--ui-top-offset', `${offset}px`);
      }
    }
  }
  return next;
}

// --- Sound bridge to the top bar controls owned by the audio module. -------

function soundDom(doc: Document, id: string): HTMLElement | null {
  return doc.getElementById(id) as HTMLElement | null;
}

function readPercent(el: HTMLInputElement | null, fallback: number): number {
  if (!el) return fallback;
  const value = Number(el.value);
  return Number.isFinite(value) ? clamp(value / 100, 0, 1) : fallback;
}

function isDomMuted(toggle: HTMLElement | null): boolean {
  if (!toggle) return DEFAULT_GAME_SETTINGS.sound.muted;
  return toggle.classList.contains('sound-off') || toggle.textContent === 'Sound: Off';
}

export function readSoundSettingsFromDom(doc: Document = document): SoundPreferences | null {
  const toggle = soundDom(doc, 'btn-sound');
  const musicEl = soundDom(doc, 'sound-music') as HTMLInputElement | null;
  const sfxEl = soundDom(doc, 'sound-sfx') as HTMLInputElement | null;
  const ambienceEl = soundDom(doc, 'sound-ambience') as HTMLInputElement | null;
  if (!toggle && !musicEl && !sfxEl && !ambienceEl) return null;
  const defaults = DEFAULT_GAME_SETTINGS.sound;
  return {
    muted: isDomMuted(toggle),
    music: readPercent(musicEl, defaults.music),
    sfx: readPercent(sfxEl, defaults.sfx),
    ambience: readPercent(ambienceEl, defaults.ambience),
  };
}

function fireDomEvent(el: HTMLElement, type: string): void {
  const event = typeof Event === 'function' ? new Event(type, { bubbles: true }) : ({ type } as Event);
  el.dispatchEvent(event);
}

function setRangeValue(el: HTMLInputElement | null, value: number): void {
  if (!el) return;
  const next = String(Math.round(clamp(value, 0, 1) * 100));
  if (el.value === next) return;
  el.value = next;
  fireDomEvent(el, 'input');
}

export function applySoundSettingsToDom(sound: SoundPreferences, doc: Document = document): void {
  setRangeValue(soundDom(doc, 'sound-music') as HTMLInputElement | null, sound.music);
  setRangeValue(soundDom(doc, 'sound-sfx') as HTMLInputElement | null, sound.sfx);
  setRangeValue(soundDom(doc, 'sound-ambience') as HTMLInputElement | null, sound.ambience);
  const toggle = soundDom(doc, 'btn-sound') as HTMLButtonElement | null;
  if (toggle && isDomMuted(toggle) !== sound.muted) toggle.click();
}

interface SettingsElements {
  root: HTMLElement;
  card: HTMLElement;
  closeBtn: HTMLButtonElement;
  soundMuted: HTMLInputElement;
  soundMusic: HTMLInputElement;
  soundSfx: HTMLInputElement;
  soundAmbience: HTMLInputElement;
  soundMusicValue: HTMLElement;
  soundSfxValue: HTMLElement;
  soundAmbienceValue: HTMLElement;
  graphicsQuality: HTMLSelectElement;
  interfaceScale: HTMLSelectElement | null;
  reducedMotion: HTMLInputElement;
  highContrast: HTMLInputElement;
  cameraZoom: HTMLInputElement;
  cameraZoomValue: HTMLElement;
  cameraFov: HTMLInputElement;
  cameraFovValue: HTMLElement;
  cameraInvertZoom: HTMLInputElement;
  labelsVisible: HTMLInputElement;
  labelsDistant: HTMLInputElement;
  keybindList: HTMLElement;
  keybindsReset: HTMLButtonElement;
  keybindMessage: HTMLElement;
  resetAll: HTMLButtonElement;
  message: HTMLElement;
}

export interface SettingsCallbacks {
  onApply?: (settings: GameSettings, changed: readonly SettingsSection[], initial: boolean) => void;
  onOpen?: () => void;
  onClose?: () => void;
}

export interface SettingsWindowLike {
  matchMedia?: (query: string) => { matches: boolean };
}

export interface SettingsControllerOptions {
  callbacks?: SettingsCallbacks;
  keybinds?: KeybindManager;
  document?: Document;
  window?: SettingsWindowLike | null;
}

export interface KeyEventLike {
  code: string;
  shiftKey?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface KeybindRowRefs {
  readonly change: HTMLButtonElement;
  readonly reset: HTMLButtonElement;
  readonly key: HTMLElement;
}

function soundEqual(a: SoundPreferences, b: SoundPreferences): boolean {
  return a.muted === b.muted && a.music === b.music && a.sfx === b.sfx && a.ambience === b.ambience;
}

export class SettingsController {
  readonly keybinds: KeybindManager;

  private readonly doc: Document;
  private readonly win: SettingsWindowLike | null;
  private readonly callbacks: SettingsCallbacks;
  private readonly els: SettingsElements;
  private readonly keybindRows = new Map<KeybindActionId, KeybindRowRefs>();

  private settings: GameSettings;
  private captureAction: KeybindActionId | null = null;
  private lastFocused: HTMLElement | null = null;
  private applyingSound = false;
  private layoutObserver: { observe?: (target: Element) => void; disconnect?: () => void } | null = null;

  constructor(options: SettingsControllerOptions = {}) {
    this.doc = options.document ?? document;
    this.callbacks = options.callbacks ?? {};
    this.keybinds = options.keybinds ?? new KeybindManager();
    const docWindow = (this.doc as Document & { defaultView?: SettingsWindowLike | null }).defaultView;
    this.win =
      options.window ??
      docWindow ??
      (typeof window !== 'undefined' ? (window as unknown as SettingsWindowLike) : null);

    this.els = {
      root: this.byId('settings-overlay'),
      card: this.byId('settings-card'),
      closeBtn: this.byId('btn-settings-close'),
      soundMuted: this.byId('settings-sound-muted'),
      soundMusic: this.byId('settings-sound-music'),
      soundSfx: this.byId('settings-sound-sfx'),
      soundAmbience: this.byId('settings-sound-ambience'),
      soundMusicValue: this.byId('settings-sound-music-value'),
      soundSfxValue: this.byId('settings-sound-sfx-value'),
      soundAmbienceValue: this.byId('settings-sound-ambience-value'),
      graphicsQuality: this.byId('settings-graphics-quality'),
      interfaceScale: (this.doc.getElementById('settings-interface-scale') as HTMLSelectElement | null) ?? null,
      reducedMotion: this.byId('settings-graphics-reduced-motion'),
      highContrast: this.byId('settings-graphics-high-contrast'),
      cameraZoom: this.byId('settings-camera-zoom'),
      cameraZoomValue: this.byId('settings-camera-zoom-value'),
      cameraFov: this.byId('settings-camera-fov'),
      cameraFovValue: this.byId('settings-camera-fov-value'),
      cameraInvertZoom: this.byId('settings-camera-invert-zoom'),
      labelsVisible: this.byId('settings-labels-visible'),
      labelsDistant: this.byId('settings-labels-distant'),
      keybindList: this.byId('settings-keybind-list'),
      keybindsReset: this.byId('settings-keybinds-reset'),
      keybindMessage: this.byId('settings-keybind-message'),
      resetAll: this.byId('btn-settings-reset-all'),
      message: this.byId('settings-message'),
    };

    const stored = readStoredSettings();
    const initial = stored ?? createDefaultSettings();
    if (!stored) {
      const domSound = readSoundSettingsFromDom(this.doc);
      if (domSound) initial.sound = domSound;
      if (this.prefersReducedMotion()) {
        initial.graphics = { ...initial.graphics, reducedMotion: true };
      }
      if (options.keybinds) initial.keybinds = this.keybinds.bindings;
    }
    this.keybinds.replaceAll(initial.keybinds);
    initial.keybinds = this.keybinds.bindings;
    this.settings = initial;

    this.bind();
    this.renderAll();
    this.applyDocumentPreferences();
    this.applySoundToDom();
    this.watchLayout();
    // UI-085: show the live keybinds on the toolbar badges, titles and help text at start.
    applyLiveKeybinds(this.keybinds, this.doc);
    this.callbacks.onApply?.(this.snapshotSettings(), SETTINGS_SECTIONS, true);
  }

  get isOpen(): boolean {
    return !this.els.root.classList.contains('hidden');
  }

  get currentSettings(): GameSettings {
    return this.snapshotSettings();
  }

  get captureActionId(): KeybindActionId | null {
    return this.captureAction;
  }

  open(): void {
    if (this.isOpen) return;
    const active = this.doc.activeElement as HTMLElement | null;
    this.lastFocused = active && typeof active.focus === 'function' ? active : null;
    this.syncSoundFromDom(false);
    this.renderAll();
    this.els.root.classList.remove('hidden');
    this.els.root.setAttribute('aria-hidden', 'false');
    this.callbacks.onOpen?.();
    this.els.closeBtn.focus();
  }

  close(): void {
    if (!this.isOpen) return;
    const hadCapture = this.captureAction !== null;
    this.captureAction = null;
    if (hadCapture) this.renderKeybinds();
    this.els.root.classList.add('hidden');
    this.els.root.setAttribute('aria-hidden', 'true');
    this.callbacks.onClose?.();
    const target = this.lastFocused;
    this.lastFocused = null;
    if (target && typeof target.focus === 'function') target.focus();
  }

  private byId<T extends HTMLElement>(id: string): T {
    const element = this.doc.getElementById(id);
    if (!element) throw new Error(`Missing element #${id}`);
    return element as T;
  }

  private prefersReducedMotion(): boolean {
    try {
      if (!this.win || typeof this.win.matchMedia !== 'function') return false;
      return this.win.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
    } catch {
      return false;
    }
  }

  private snapshotSettings(): GameSettings {
    const s = this.settings;
    return Object.freeze({
      sound: Object.freeze({ ...s.sound }),
      graphics: Object.freeze({ ...s.graphics }),
      camera: Object.freeze({ ...s.camera }),
      labels: Object.freeze({ ...s.labels }),
      keybinds: this.keybinds.bindings,
      interfaceScale: s.interfaceScale,
    });
  }

  private bind(): void {
    const on = (el: HTMLElement | null, type: string, handler: (event: Event) => void): void => {
      if (el) el.addEventListener(type, handler as EventListener);
    };
    on(this.doc.getElementById('btn-settings'), 'click', () => this.open());
    on(this.doc.getElementById('menu-open-settings'), 'click', () => this.open());
    on(this.els.closeBtn, 'click', () => this.close());
    on(this.els.root, 'click', (event) => {
      if (event.target === this.els.root) this.close();
    });

    on(this.els.soundMuted, 'change', () => this.onSoundControlChanged());
    for (const input of [this.els.soundMusic, this.els.soundSfx, this.els.soundAmbience]) {
      on(input, 'input', () => this.onSoundControlChanged());
      on(input, 'change', () => this.onSoundControlChanged());
    }
    on(this.els.graphicsQuality, 'change', () => this.onGraphicsControlChanged());
    on(this.els.interfaceScale, 'change', () => this.onInterfaceScaleChanged());
    on(this.els.reducedMotion, 'change', () => this.onGraphicsControlChanged());
    on(this.els.highContrast, 'change', () => this.onGraphicsControlChanged());

    for (const input of [this.els.cameraZoom, this.els.cameraFov]) {
      on(input, 'input', () => this.onCameraControlChanged());
      on(input, 'change', () => this.onCameraControlChanged());
    }
    on(this.els.cameraInvertZoom, 'change', () => this.onCameraControlChanged());

    on(this.els.labelsVisible, 'change', () => this.onLabelsControlChanged());
    on(this.els.labelsDistant, 'change', () => this.onLabelsControlChanged());

    on(this.els.keybindsReset, 'click', () => this.resetKeybinds());
    on(this.els.resetAll, 'click', () => this.resetAllSettings());

    // Keep model and audio module in sync when the top bar Sound popover changes.
    for (const id of ['sound-music', 'sound-sfx', 'sound-ambience']) {
      on(this.doc.getElementById(id), 'input', () => this.syncSoundFromDom(true));
    }
    on(this.doc.getElementById('sound-preset'), 'change', () => this.syncSoundFromDom(true));
    on(this.doc.getElementById('btn-sound'), 'click', () => this.syncSoundFromDom(true));

    const keydown = (event: Event): void => this.onKeydown(event as unknown as KeyEventLike);
    this.doc.addEventListener('keydown', keydown as EventListener, true);
  }

  private persist(successMessage = 'Settings saved.'): boolean {
    const saved = writeSettings(this.settings);
    this.els.message.textContent = saved ? successMessage : 'Settings changed for this session.';
    return saved;
  }

  private notify(changed: readonly SettingsSection[]): void {
    this.callbacks.onApply?.(this.snapshotSettings(), changed, false);
  }

  private applySoundToDom(): void {
    if (this.applyingSound) return;
    this.applyingSound = true;
    try {
      applySoundSettingsToDom(this.settings.sound, this.doc);
    } finally {
      this.applyingSound = false;
    }
  }

  private syncSoundFromDom(notify: boolean): void {
    if (this.applyingSound) return;
    const dom = readSoundSettingsFromDom(this.doc);
    if (!dom || soundEqual(dom, this.settings.sound)) return;
    this.settings = { ...this.settings, sound: dom };
    this.renderSoundControls();
    writeSettings(this.settings);
    if (notify) this.notify(['sound']);
  }

  private onSoundControlChanged(): void {
    this.settings = {
      ...this.settings,
      sound: {
        muted: !!this.els.soundMuted.checked,
        music: clamp(Number(this.els.soundMusic.value) / 100, 0, 1),
        sfx: clamp(Number(this.els.soundSfx.value) / 100, 0, 1),
        ambience: clamp(Number(this.els.soundAmbience.value) / 100, 0, 1),
      },
    };
    this.renderSoundControls();
    this.persist();
    this.applySoundToDom();
    this.notify(['sound']);
  }

  private onGraphicsControlChanged(): void {
    const rawQuality = this.els.graphicsQuality.value;
    const quality: GraphicsQuality = (GRAPHICS_QUALITIES as readonly string[]).includes(rawQuality)
      ? (rawQuality as GraphicsQuality)
      : DEFAULT_GAME_SETTINGS.graphics.quality;
    this.settings = {
      ...this.settings,
      graphics: {
        quality,
        reducedMotion: !!this.els.reducedMotion.checked,
        highContrast: !!this.els.highContrast.checked,
      },
    };
    this.persist();
    this.applyDocumentPreferences();
    this.notify(['graphics']);
  }

  private onInterfaceScaleChanged(): void {
    if (!this.els.interfaceScale) return;
    this.settings = {
      ...this.settings,
      interfaceScale: normalizeInterfaceScale(Number(this.els.interfaceScale.value)),
    };
    this.renderGraphicsControls();
    this.persist();
    this.applyDocumentPreferences();
    this.notify(['graphics']);
  }

  private onCameraControlChanged(): void {
    const zoomSpeed = clamp(Number(this.els.cameraZoom.value) / 100, 0.5, 2);
    const fieldOfView = clamp(Number(this.els.cameraFov.value), 30, 75);
    this.settings = {
      ...this.settings,
      camera: {
        zoomSpeed,
        invertZoom: !!this.els.cameraInvertZoom.checked,
        fieldOfView,
      },
    };
    this.renderCameraControls();
    this.persist();
    this.notify(['camera']);
  }

  private onLabelsControlChanged(): void {
    this.settings = {
      ...this.settings,
      labels: {
        visible: !!this.els.labelsVisible.checked,
        showDistant: !!this.els.labelsDistant.checked,
      },
    };
    this.persist();
    this.notify(['labels']);
  }

  private renderAll(): void {
    this.renderSoundControls();
    this.renderGraphicsControls();
    this.renderCameraControls();
    this.renderLabelControls();
    this.renderKeybinds();
  }

  private renderSoundControls(): void {
    const sound = this.settings.sound;
    const musicPct = Math.round(sound.music * 100);
    const sfxPct = Math.round(sound.sfx * 100);
    const ambiencePct = Math.round(sound.ambience * 100);
    this.els.soundMuted.checked = sound.muted;
    this.els.soundMusic.value = String(musicPct);
    this.els.soundSfx.value = String(sfxPct);
    this.els.soundAmbience.value = String(ambiencePct);
    this.els.soundMusicValue.textContent = `${musicPct}%`;
    this.els.soundSfxValue.textContent = `${sfxPct}%`;
    this.els.soundAmbienceValue.textContent = `${ambiencePct}%`;
  }

  private renderGraphicsControls(): void {
    const graphics = this.settings.graphics;
    this.els.graphicsQuality.value = graphics.quality;
    if (this.els.interfaceScale) {
      this.els.interfaceScale.value = String(this.settings.interfaceScale);
    }
    this.els.reducedMotion.checked = graphics.reducedMotion;
    this.els.highContrast.checked = graphics.highContrast;
  }

  private renderCameraControls(): void {
    const camera = this.settings.camera;
    const zoomPct = Math.round(camera.zoomSpeed * 100);
    const fov = Math.round(camera.fieldOfView);
    this.els.cameraZoom.value = String(zoomPct);
    this.els.cameraFov.value = String(fov);
    this.els.cameraZoomValue.textContent = `${zoomPct}%`;
    this.els.cameraFovValue.textContent = `${fov}°`;
    this.els.cameraInvertZoom.checked = camera.invertZoom;
  }

  private renderLabelControls(): void {
    const labels = this.settings.labels;
    this.els.labelsVisible.checked = labels.visible;
    this.els.labelsDistant.checked = labels.showDistant;
  }

  private reapplyInterfaceScale(): void {
    applyInterfaceScale(this.settings.interfaceScale, this.doc);
  }

  // Keep the measured top-bar offset in step with window resizes and with top-bar
  // wrapping when the interface scale changes.
  private watchLayout(): void {
    if (this.layoutObserver) return;
    const resizeTarget = this.win as
      | (SettingsWindowLike & { addEventListener?: (type: string, listener: () => void) => void })
      | null;
    resizeTarget?.addEventListener?.('resize', () => this.reapplyInterfaceScale());
    const Observer = (
      globalThis as {
        ResizeObserver?: new (callback: () => void) => {
          observe?: (target: Element) => void;
          disconnect?: () => void;
        };
      }
    ).ResizeObserver;
    const topBar = this.doc.getElementById?.('top-bar');
    if (typeof Observer === 'function' && topBar) {
      const observer = new Observer(() => this.reapplyInterfaceScale());
      observer.observe?.(topBar as Element);
      this.layoutObserver = observer;
    }
  }

  private applyDocumentPreferences(): void {
    const rootEl = this.doc.documentElement;
    if (!rootEl) return;
    rootEl.classList.toggle('reduce-motion', this.settings.graphics.reducedMotion);
    rootEl.classList.toggle('high-contrast', this.settings.graphics.highContrast);
    if (rootEl.dataset) {
      rootEl.dataset.reduceMotion = this.settings.graphics.reducedMotion ? 'true' : 'false';
      rootEl.dataset.contrast = this.settings.graphics.highContrast ? 'high' : 'normal';
    }
    applyInterfaceScale(this.settings.interfaceScale, this.doc);
  }

  private renderKeybinds(): void {
    this.keybindRows.clear();
    const nodes: HTMLElement[] = [];
    for (const group of KEYBIND_GROUP_ORDER) {
      const actions = KEYBIND_ACTIONS.filter((action) => action.group === group);
      if (actions.length === 0) continue;
      const heading = this.doc.createElement('div');
      heading.className = 'keybind-group-title';
      heading.textContent = group;
      nodes.push(heading);
      for (const action of actions) {
        const row = this.doc.createElement('div');
        row.className = 'keybind-row';
        row.dataset.action = action.id;

        const label = this.doc.createElement('span');
        label.className = 'keybind-label';
        label.textContent = action.label;

        const key = this.doc.createElement('kbd');
        key.className = 'keybind-key';
        const current = this.keybinds.codeFor(action.id);
        key.textContent = formatKeyCode(current);

        const buttons = this.doc.createElement('span');
        buttons.className = 'keybind-actions';

        const capturing = this.captureAction === action.id;
        const change = this.doc.createElement('button');
        change.type = 'button';
        change.className = 'keybind-change';
        change.dataset.action = action.id;
        change.textContent = capturing ? 'Press a key…' : 'Change';
        change.classList.toggle('capturing', capturing);
        change.setAttribute('aria-label', `Change shortcut for ${action.label}`);
        change.addEventListener('click', () => this.startCapture(action.id));

        const reset = this.doc.createElement('button');
        reset.type = 'button';
        reset.className = 'keybind-reset';
        reset.dataset.action = action.id;
        reset.textContent = 'Reset';
        reset.setAttribute('aria-label', `Reset shortcut for ${action.label}`);
        reset.disabled = current === action.defaultCode;
        reset.addEventListener('click', () => this.resetKeybind(action.id));

        buttons.append(change, reset);
        row.append(label, key, buttons);
        nodes.push(row);
        this.keybindRows.set(action.id, { change, reset, key });
      }
    }
    this.els.keybindList.replaceChildren(...nodes);
  }

  private startCapture(action: KeybindActionId): void {
    if (!this.isOpen) return;
    this.captureAction = action;
    this.els.keybindMessage.textContent = `Press a key for ${getKeybindAction(action).label}. Escape cancels.`;
    this.renderKeybinds();
    this.keybindRows.get(action)?.change.focus();
  }

  private cancelKeyCapture(): void {
    if (!this.captureAction) return;
    const action = this.captureAction;
    this.captureAction = null;
    this.els.keybindMessage.textContent = 'Key change cancelled.';
    this.renderKeybinds();
    this.keybindRows.get(action)?.change.focus();
  }

  private onKeydown(event: KeyEventLike): void {
    if (!this.isOpen) return;

    if (this.captureAction) {
      if (event.code === 'Escape') {
        event.preventDefault?.();
        event.stopPropagation?.();
        this.cancelKeyCapture();
        return;
      }
      if (event.code !== 'Tab') {
        event.preventDefault?.();
        event.stopPropagation?.();
        const action = this.captureAction;
        this.captureAction = null;
        const result = this.keybinds.setBinding(action, event.code);
        this.renderKeybinds();
        this.keybindRows.get(action)?.change.focus();
        if (result.ok) {
          this.settings = { ...this.settings, keybinds: this.keybinds.bindings };
          this.persist();
          this.els.keybindMessage.textContent = `${getKeybindAction(action).label}: ${formatKeyCode(event.code)}.`;
          this.notify(['keybinds']);
        } else {
          this.els.keybindMessage.textContent = result.error;
        }
        return;
      }
      // Tab while capturing cancels capture and moves focus as usual.
      const action = this.captureAction;
      this.captureAction = null;
      this.els.keybindMessage.textContent = 'Key change cancelled.';
      this.renderKeybinds();
      this.keybindRows.get(action)?.change.focus();
    }

    if (event.code === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      this.close();
      return;
    }
    if (event.code === 'Tab') {
      this.trapFocus(event);
    }
  }

  private focusableElements(): HTMLElement[] {
    if (typeof this.els.root.querySelectorAll !== 'function') return [];
    const all = Array.from(
      this.els.root.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    );
    return all.filter((el) => !(el as HTMLButtonElement).disabled && !this.isHiddenWithin(el));
  }

  private isHiddenWithin(el: HTMLElement): boolean {
    let node: HTMLElement | null = el;
    while (node) {
      if (node.classList?.contains('hidden')) return true;
      if ((node as HTMLElement).hidden) return true;
      const parent: HTMLElement | null = node.parentElement ?? null;
      node = parent;
    }
    return false;
  }

  private trapFocus(event: KeyEventLike): void {
    const focusables = this.focusableElements();
    if (focusables.length === 0) {
      event.preventDefault?.();
      return;
    }
    const active = this.doc.activeElement as HTMLElement | null;
    let index = active ? focusables.indexOf(active) : -1;
    if (index === -1) index = event.shiftKey ? 0 : focusables.length - 1;
    const nextIndex = event.shiftKey
      ? (index - 1 + focusables.length) % focusables.length
      : (index + 1) % focusables.length;
    event.preventDefault?.();
    focusables[nextIndex]?.focus();
  }

  private resetKeybind(action: KeybindActionId): void {
    const result = this.keybinds.resetAction(action);
    if (!result.ok) {
      this.els.keybindMessage.textContent = result.error;
      return;
    }
    this.captureAction = null;
    this.settings = { ...this.settings, keybinds: this.keybinds.bindings };
    this.persist();
    this.renderKeybinds();
    const refs = this.keybindRows.get(action);
    if (refs) (refs.reset.disabled ? refs.change : refs.reset).focus();
    this.els.keybindMessage.textContent = `${getKeybindAction(action).label}: ${formatKeyCode(this.keybinds.codeFor(action))}.`;
    this.notify(['keybinds']);
  }

  private resetKeybinds(): void {
    this.captureAction = null;
    this.keybinds.resetAll();
    this.settings = { ...this.settings, keybinds: this.keybinds.bindings };
    this.persist();
    this.renderKeybinds();
    this.els.keybindMessage.textContent = 'Keybinds reset to defaults.';
    this.notify(['keybinds']);
  }

  private resetAllSettings(): void {
    const defaults = createDefaultSettings();
    this.captureAction = null;
    this.keybinds.replaceAll(defaults.keybinds);
    defaults.keybinds = this.keybinds.bindings;
    this.settings = defaults;
    this.renderAll();
    this.applyDocumentPreferences();
    this.persist('Defaults restored.');
    this.applySoundToDom();
    this.notify(SETTINGS_SECTIONS);
  }
}
