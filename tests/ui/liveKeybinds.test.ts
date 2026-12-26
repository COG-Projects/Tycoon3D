import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_KEY_LABELS,
  HUD_PANEL_TITLES,
  applyLiveKeybinds,
  buildHelpKeybindText,
} from '../../src/ui/panels/hudShell';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KeybindManager,
  formatKeyCode,
  type KeybindActionId,
} from '../../src/ui/panels/keybinds';
import { SettingsController } from '../../src/ui/panels/settings';
import { wireSettingsCamera } from '../../src/app/wiring/settingsCamera';
import type { Renderer } from '../../src/render/renderer';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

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
    this.write(this.tokens().filter((token) => !names.includes(token)));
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
    if (name === 'title') this.title = String(value);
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

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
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
  const dataAttr = selector.match(/^\[data-([a-z-]+)(?:="([^"]*)")?\]$/);
  if (dataAttr) {
    const key = (dataAttr[1] ?? '').replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    const value = el.dataset[key];
    return dataAttr[2] === undefined ? value !== undefined : value === dataAttr[2];
  }
  return el.tagName === selector.toUpperCase();
}

class FakeWindow {
  devicePixelRatio = 1;
  matchMedia(_query: string): { matches: boolean } {
    return { matches: false };
  }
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

  dispatchKeydown(code: string, options: { shiftKey?: boolean } = {}): FakeEvent {
    const event: FakeEvent = {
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
      if (listener.type === 'keydown') listener.fn(event);
    }
    return event;
  }
}

function addBadge(doc: FakeDocument, button: FakeElement, label: string): FakeElement {
  const badge = doc.createElement('span');
  badge.className = 'key';
  badge.textContent = label;
  button.append(badge);
  return badge;
}

function makeHudDoc(): FakeDocument {
  const doc = new FakeDocument();
  const btnPanels = doc.add('btn-panels', 'button');
  btnPanels.dataset.panel = 'view';
  const btnFinance = doc.add('btn-finance', 'button');
  btnFinance.dataset.panel = 'finance';
  const btnRivals = doc.add('btn-rivals', 'button');
  btnRivals.dataset.panel = 'rivals';
  const btnContracts = doc.add('btn-contracts', 'button');
  btnContracts.dataset.panel = 'contracts';

  const speed = doc.add('speed-controls', 'div');
  const pause = doc.createElement('button');
  pause.dataset.speed = '0';
  pause.title = 'Pause (Space)';
  speed.append(pause);

  const toolbar = doc.add('toolbar', 'nav');
  const tools: Array<[string, string]> = [
    ['view', '1'],
    ['road', '2'],
    ['bulldoze', '3'],
    ['depot', '4'],
    ['station', '5'],
    ['buytruck', '6'],
    ['orders', '7'],
  ];
  for (const [tool, label] of tools) {
    const button = doc.createElement('button');
    button.dataset.tool = tool;
    addBadge(doc, button, label);
    toolbar.append(button);
  }

  const transport = doc.add('transport-toolbar', 'nav');
  for (const [tool, label] of [
    ['rail', '8'],
    ['dock', '9'],
    ['airport', '0'],
  ] as Array<[string, string]>) {
    const button = doc.createElement('button');
    button.dataset.tool = tool;
    addBadge(doc, button, label);
    transport.append(button);
  }

  doc.add('road-mode-build', 'button');
  doc.add('road-mode-remove', 'button');
  doc.add('btn-order-add', 'button');
  doc.add('hud-host-close', 'button');

  const panelBar = doc.add('panel-bar', 'nav');
  for (const [panel, label] of [
    ['fleet', 'F'],
    ['routes', 'L'],
    ['buy', 'V'],
    ['alerts', 'N'],
    ['view', 'O'],
  ] as Array<[string, string]>) {
    const button = doc.createElement('button');
    button.dataset.panel = panel;
    addBadge(doc, button, label);
    panelBar.append(button);
  }

  doc.add('help-keybinds', 'p');
  return doc;
}

function makeSettingsDom(doc: FakeDocument): void {
  doc.add('btn-settings', 'button');
  doc.add('menu-open-settings', 'button');

  const root = doc.add('settings-overlay', 'div', 'settings-overlay hidden');
  root.setAttribute('aria-hidden', 'true');
  const card = doc.add('settings-card', 'div', 'settings-card');
  card.setAttribute('tabindex', '-1');
  root.append(card);
  doc.add('btn-settings-close', 'button');
  doc.add('settings-sound-muted', 'input');
  doc.add('settings-sound-music', 'input');
  doc.add('settings-sound-sfx', 'input');
  doc.add('settings-sound-ambience', 'input');
  doc.add('settings-sound-music-value', 'output');
  doc.add('settings-sound-sfx-value', 'output');
  doc.add('settings-sound-ambience-value', 'output');
  const quality = doc.add('settings-graphics-quality', 'select');
  quality.value = 'high';
  doc.add('settings-graphics-reduced-motion', 'input');
  doc.add('settings-graphics-high-contrast', 'input');
  doc.add('settings-camera-zoom', 'input');
  doc.add('settings-camera-zoom-value', 'output');
  doc.add('settings-camera-fov', 'input');
  doc.add('settings-camera-fov-value', 'output');
  doc.add('settings-camera-invert-zoom', 'input');
  doc.add('settings-labels-visible', 'input');
  doc.add('settings-labels-distant', 'input');
  doc.add('settings-keybind-list', 'div', 'keybind-list');
  doc.add('settings-keybinds-reset', 'button');
  doc.add('settings-keybind-message', 'p');
  doc.add('btn-settings-reset-all', 'button');
  doc.add('settings-message', 'p');
}

function badgeText(button: FakeElement): string {
  return button.querySelector('.key')?.textContent ?? '';
}

function titleOf(el: FakeElement): string {
  return el.getAttribute('title') ?? '';
}

function toolButton(doc: FakeDocument, tool: string): FakeElement {
  const find = (rootId: string): FakeElement | null =>
    doc
      .getElementById(rootId)
      ?.querySelectorAll('[data-tool]')
      .find((button) => button.dataset.tool === tool) ?? null;
  const found = find('toolbar') ?? find('transport-toolbar');
  if (!found) throw new Error(`Missing tool button ${tool}`);
  return found;
}

function panelBarButton(doc: FakeDocument, panel: string): FakeElement {
  const found = doc
    .getElementById('panel-bar')
    ?.querySelectorAll('[data-panel]')
    .find((button) => button.dataset.panel === panel);
  if (!found) throw new Error(`Missing panel button ${panel}`);
  return found;
}

function keybindRow(doc: FakeDocument, action: string): FakeElement {
  const row = doc
    .getElementById('settings-keybind-list')
    ?.querySelectorAll('.keybind-row')
    .find((candidate) => candidate.dataset.action === action);
  if (!row) throw new Error(`Missing keybind row ${action}`);
  return row;
}

function keybindButton(doc: FakeDocument, action: string, kind: 'change' | 'reset'): FakeElement {
  const button = keybindRow(doc, action)
    .querySelectorAll('button')
    .find((candidate) => candidate.classList.contains(`keybind-${kind}`));
  if (!button) throw new Error(`Missing ${kind} button for ${action}`);
  return button;
}

function defaultHelpText(): string {
  return buildHelpKeybindText(new KeybindManager());
}

const stubRenderer = {
  webgl: { setPixelRatio: () => {} },
  resize: () => {},
  rig: { camera: { fov: 45, updateProjectionMatrix: () => {} } },
} as unknown as Renderer;

let previousDocument: unknown;
let previousWindow: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  previousWindow = (globalThis as { window?: unknown }).window;
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { window?: unknown }).window = previousWindow;
});

describe('UI-085 live keybinds in the HUD', () => {
  test('default badges, titles and help text come from the KeybindManager', () => {
    const doc = makeHudDoc();
    const keybinds = new KeybindManager();
    applyLiveKeybinds(keybinds, doc as unknown as Document);

    const view = toolButton(doc, 'view');
    expect(badgeText(view)).toBe('1');
    expect(titleOf(view)).toBe('Shortcut: 1');
    const road = toolButton(doc, 'road');
    expect(badgeText(road)).toBe('2');
    expect(titleOf(road)).toBe('Shortcut: 2 — builds or removes a straight road line');
    expect(badgeText(toolButton(doc, 'bulldoze'))).toBe('3');
    expect(badgeText(toolButton(doc, 'depot'))).toBe('4');
    expect(titleOf(toolButton(doc, 'depot'))).toBe('Shortcut: 4 — R rotates before you place it');
    expect(titleOf(toolButton(doc, 'station'))).toBe('Shortcut: 5 — R rotates before you place it');
    expect(badgeText(toolButton(doc, 'buytruck'))).toBe('6');
    expect(badgeText(toolButton(doc, 'orders'))).toBe('7');

    const rail = toolButton(doc, 'rail');
    expect(badgeText(rail)).toBe('8');
    expect(titleOf(rail)).toBe('Shortcut: 8 — build rail track, bridges, tunnels, stations and depots');
    expect(badgeText(toolButton(doc, 'dock'))).toBe('9');
    const airport = toolButton(doc, 'airport');
    expect(badgeText(airport)).toBe('0');
    expect(titleOf(airport)).toBe('Shortcut: 0 — build airports and hangars on flat land');

    expect(titleOf(doc.getElementById('road-mode-build')!)).toBe('Shortcut: B');
    expect(titleOf(doc.getElementById('road-mode-remove')!)).toBe('Shortcut: M');
    expect(titleOf(doc.getElementById('btn-order-add')!)).toBe('Shortcut: 7');
    expect(titleOf(doc.getElementById('speed-controls')!.querySelector('[data-speed="0"]')!)).toBe('Pause (Space)');
    expect(titleOf(doc.getElementById('hud-host-close')!)).toBe('Close panel (Esc)');

    for (const [panel, title] of [
      ['fleet', 'Fleet manager'],
      ['routes', 'Route manager'],
      ['buy', 'Buy vehicles'],
      ['alerts', 'Alerts'],
      ['view', 'Overview'],
    ] as Array<[string, string]>) {
      const button = panelBarButton(doc, panel);
      expect(badgeText(button)).toBe(HUD_PANEL_KEY_LABELS[panel as keyof typeof HUD_PANEL_KEY_LABELS]);
      expect(titleOf(button)).toBe(`${title} (${HUD_PANEL_KEY_LABELS[panel as keyof typeof HUD_PANEL_KEY_LABELS]})`);
    }

    expect(titleOf(doc.getElementById('btn-panels')!)).toBe('Open the overview panel (O)');
    expect(titleOf(doc.getElementById('btn-finance')!)).toBe('Finance ledger and graphs (G)');
    expect(titleOf(doc.getElementById('btn-rivals')!)).toBe('Rivals leaderboard and market share (J)');
    expect(titleOf(doc.getElementById('btn-contracts')!)).toBe('Contracts: offers, progress and deadlines (T)');

    const help = doc.getElementById('help-keybinds')!.textContent;
    expect(help).toBe(defaultHelpText());
    for (const token of [
      'WASD / arrows: pan',
      'Q / E: rotate.',
      'Z / X: tilt.',
      'I: isometric.',
      'Space: pause',
      'K: keyboard tile cursor.',
      'Enter: place at the tile cursor.',
      '1-7: tools.',
      '8: rail.',
      '9: dock.',
      '0: airport.',
      'B: road build.',
      'M: road remove.',
      'R: rotate building.',
      'F: fleet.',
      'L: routes.',
      'V: buy vehicles.',
      'N: alerts.',
      'O: overview.',
      'G: finance.',
      'T: contracts.',
      'J: rivals.',
      'Esc: cancel or close.',
    ]) {
      expect(help).toContain(token);
    }

    // The static markup holds the same default labels before the script runs.
    const html = read('../../index.html');
    const staticHelp = (html.match(/<p id="help-keybinds">([\s\S]*?)<\/p>/)?.[1] ?? '').replace(/\s+/g, ' ').trim();
    expect(staticHelp).toBe(defaultHelpText());
    expect(html).toContain('title="Rivals leaderboard and market share (J)">Rivals</button>');
  });

  test('rebinding and resetting update badges, titles and help text', () => {
    const doc = makeHudDoc();
    const keybinds = new KeybindManager();
    const roadResult = keybinds.setBinding('toolRoad', 'KeyP');
    expect(roadResult.ok).toBe(true);
    const rotateResult = keybinds.setBinding('rotateBuilding', 'F2');
    expect(rotateResult.ok).toBe(true);
    const fleetResult = keybinds.setBinding('openFleet', 'KeyY');
    expect(fleetResult.ok).toBe(true);
    const financeResult = keybinds.setBinding('openFinance', 'F6');
    expect(financeResult.ok).toBe(true);
    const rivalsResult = keybinds.setBinding('openRivals', 'F7');
    expect(rivalsResult.ok).toBe(true);
    const panResult = keybinds.setBinding('cameraPanUp', 'F8');
    expect(panResult.ok).toBe(true);
    applyLiveKeybinds(keybinds, doc as unknown as Document);

    const road = toolButton(doc, 'road');
    expect(badgeText(road)).toBe('P');
    expect(titleOf(road)).toBe('Shortcut: P — builds or removes a straight road line');
    expect(titleOf(toolButton(doc, 'depot'))).toBe('Shortcut: 4 — F2 rotates before you place it');
    expect(titleOf(toolButton(doc, 'station'))).toBe('Shortcut: 5 — F2 rotates before you place it');
    expect(badgeText(toolButton(doc, 'view'))).toBe('1');
    expect(titleOf(toolButton(doc, 'view'))).toBe('Shortcut: 1');

    const fleet = panelBarButton(doc, 'fleet');
    expect(badgeText(fleet)).toBe('Y');
    expect(titleOf(fleet)).toBe('Fleet manager (Y)');
    expect(badgeText(panelBarButton(doc, 'routes'))).toBe('L');
    expect(titleOf(doc.getElementById('btn-finance')!)).toBe('Finance ledger and graphs (F6)');
    expect(titleOf(doc.getElementById('btn-rivals')!)).toBe('Rivals leaderboard and market share (F7)');

    const help = doc.getElementById('help-keybinds')!.textContent;
    expect(help).toContain('F8 / A / S / D / arrows: pan');
    expect(help).toContain('1: view. P: road. 3: bulldoze. 4: build depot. 5: build truck stop. 6: buy truck. 7: add order.');
    expect(help).not.toContain('1-7: tools.');
    expect(help).toContain('F2: rotate building.');
    expect(help).toContain('Y: fleet.');
    expect(help).not.toContain('F: fleet.');
    expect(help).toContain('F6: finance.');
    expect(help).toContain('F7: rivals.');
    expect(help).toContain('8: rail.');

    // The exported shell defaults stay unchanged for existing callers.
    expect(HUD_PANEL_HOTKEYS.rivals).toBe('KeyR');
    expect(HUD_PANEL_HOTKEYS.contracts).toBe('KeyT');
    expect(HUD_PANEL_TITLES.fleet).toBe('Fleet manager');
    expect(DEFAULT_KEYBINDS.toolRoad).toBe('Digit2');

    keybinds.resetAll();
    applyLiveKeybinds(keybinds, doc as unknown as Document);
    expect(badgeText(toolButton(doc, 'road'))).toBe('2');
    expect(titleOf(toolButton(doc, 'depot'))).toBe('Shortcut: 4 — R rotates before you place it');
    expect(badgeText(panelBarButton(doc, 'fleet'))).toBe('F');
    expect(titleOf(doc.getElementById('btn-rivals')!)).toBe('Rivals leaderboard and market share (J)');
    expect(doc.getElementById('help-keybinds')!.textContent).toBe(defaultHelpText());
  });

  test('applyLiveKeybinds is safe when the document has no HUD elements', () => {
    const doc = new FakeDocument();
    expect(() => applyLiveKeybinds(new KeybindManager(), doc as unknown as Document)).not.toThrow();
  });
});

describe('UI-085 settings and live wiring', () => {
  test('SettingsController and wireSettingsCamera update the live HUD on rebind, conflict and reset', () => {
    const doc = makeHudDoc();
    makeSettingsDom(doc);
    (globalThis as { document?: unknown }).document = doc;
    (globalThis as { window?: unknown }).window = doc.defaultView;
    const keybinds = new KeybindManager();
    const controller = wireSettingsCamera({ renderer: stubRenderer, keybinds });
    expect(controller).toBeInstanceOf(SettingsController);

    // Initial onApply and the SettingsController start show the default keybinds.
    expect(badgeText(toolButton(doc, 'road'))).toBe('2');
    expect(titleOf(panelBarButton(doc, 'fleet'))).toBe('Fleet manager (F)');
    expect(doc.getElementById('help-keybinds')!.textContent).toBe(defaultHelpText());

    controller.open();
    expect(controller.isOpen).toBe(true);

    // Rebind the road tool from 2 to P in the live settings UI.
    keybindButton(doc, 'toolRoad', 'change').click();
    expect(controller.captureActionId).toBe('toolRoad');
    doc.dispatchKeydown('KeyP');
    expect(keybinds.codeFor('toolRoad')).toBe('KeyP');
    expect(doc.getElementById('settings-keybind-message')!.textContent).toBe('Road tool: P.');
    expect(badgeText(toolButton(doc, 'road'))).toBe('P');
    expect(titleOf(toolButton(doc, 'road'))).toBe('Shortcut: P — builds or removes a straight road line');
    expect(doc.getElementById('help-keybinds')!.textContent).toContain('P: road.');

    // Rebind the fleet panel from F to Y and check the panel title and help text.
    keybindButton(doc, 'openFleet', 'change').click();
    doc.dispatchKeydown('KeyY');
    expect(keybinds.codeFor('openFleet')).toBe('KeyY');
    expect(badgeText(panelBarButton(doc, 'fleet'))).toBe('Y');
    expect(titleOf(panelBarButton(doc, 'fleet'))).toBe('Fleet manager (Y)');
    expect(doc.getElementById('help-keybinds')!.textContent).toContain('Y: fleet.');

    // A conflicting rebind keeps the current message and leaves the live DOM unchanged.
    const helpBefore = doc.getElementById('help-keybinds')!.textContent;
    keybindButton(doc, 'openRoutes', 'change').click();
    doc.dispatchKeydown('KeyY');
    expect(keybinds.codeFor('openRoutes')).toBe('KeyL');
    expect(doc.getElementById('settings-keybind-message')!.textContent).toBe('Y is already bound to Fleet panel.');
    expect(badgeText(panelBarButton(doc, 'routes'))).toBe('L');
    expect(titleOf(panelBarButton(doc, 'routes'))).toBe('Route manager (L)');
    expect(doc.getElementById('help-keybinds')!.textContent).toBe(helpBefore);

    // Reset keybinds restores defaults and refreshes the live DOM at once.
    doc.getElementById('settings-keybinds-reset')!.click();
    expect(doc.getElementById('settings-keybind-message')!.textContent).toBe('Keybinds reset to defaults.');
    expect(keybinds.codeFor('toolRoad')).toBe('Digit2');
    expect(keybinds.codeFor('openFleet')).toBe('KeyF');
    expect(badgeText(toolButton(doc, 'road'))).toBe('2');
    expect(titleOf(toolButton(doc, 'road'))).toBe('Shortcut: 2 — builds or removes a straight road line');
    expect(badgeText(panelBarButton(doc, 'fleet'))).toBe('F');
    expect(titleOf(panelBarButton(doc, 'fleet'))).toBe('Fleet manager (F)');
    expect(doc.getElementById('help-keybinds')!.textContent).toBe(defaultHelpText());
  });

  test('SettingsController alone refreshes the live HUD on its initial apply', () => {
    const doc = makeHudDoc();
    makeSettingsDom(doc);
    const keybinds = new KeybindManager({ toolRail: 'KeyJ' });
    new SettingsController({ keybinds, document: doc as unknown as Document });
    expect(badgeText(toolButton(doc, 'rail'))).toBe('J');
    expect(titleOf(toolButton(doc, 'rail'))).toBe('Shortcut: J — build rail track, bridges, tunnels, stations and depots');
    expect(doc.getElementById('help-keybinds')!.textContent).toContain('J: rail.');
  });

  test('every action used by the live HUD labels is a real keybind action', () => {
    const ids = new Set(KEYBIND_ACTIONS.map((action) => action.id));
    const used: KeybindActionId[] = [
      'toolView',
      'toolRoad',
      'toolBulldoze',
      'toolDepot',
      'toolStation',
      'toolBuyTruck',
      'toolOrders',
      'toolRail',
      'toolDock',
      'toolAirport',
      'roadBuild',
      'roadRemove',
      'pause',
      'cancel',
      'rotateBuilding',
      'toggleIsometric',
      'tileCursor',
      'tileCursorApply',
      'openFinance',
      'openFleet',
      'openRoutes',
      'openBuy',
      'openAlerts',
      'openView',
      'openContracts',
      'openRivals',
      'cameraPanUp',
      'cameraPanDown',
      'cameraPanLeft',
      'cameraPanRight',
      'cameraRotateLeft',
      'cameraRotateRight',
      'cameraTiltUp',
      'cameraTiltDown',
    ];
    for (const id of used) expect(ids.has(id)).toBe(true);
    const keybinds = new KeybindManager();
    expect(formatKeyCode(keybinds.codeFor('openRivals'))).toBe('J');
    expect(formatKeyCode(keybinds.codeFor('openContracts'))).toBe('T');
  });
});
