import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_IDS,
  HUD_PANEL_KEY_LABELS,
  HUD_PANEL_TITLES,
  HudShell,
  createHudShell,
  isHudPanelId,
  type HudPanelId,
} from '../../src/ui/panels/hudShell';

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

class FakeClassList {
  private tokens = new Set<string>();
  add(...names: string[]): void {
    for (const name of names) this.tokens.add(name);
  }
  remove(...names: string[]): void {
    for (const name of names) this.tokens.delete(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.tokens.has(name) : !!force;
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    return next;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  tagName = 'DIV';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList();
  focusCount = 0;
  disabled = false;
  isContentEditable = false;

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn));
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  click(): void {
    for (const l of [...this.listeners]) if (l.type === 'click') l.fn({ type: 'click', target: this });
  }

  focus(): void {
    this.focusCount += 1;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector.includes('button') || selector.includes('[tabindex]')) {
      return this.children.filter((child) => child.tagName === 'BUTTON');
    }
    return [];
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();
  readonly panelButtons: FakeElement[] = [];

  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = new FakeElement();
    el.tagName = tag.toUpperCase();
    el.className = className;
    for (const token of className.split(/\s+/).filter(Boolean)) el.classList.add(token);
    this.byId.set(id, el);
    return el;
  }

  createElement(tag: string): FakeElement {
    const el = new FakeElement();
    el.tagName = tag.toUpperCase();
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  getElementsByTagName(_tag: string): FakeElement[] {
    return [];
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[data-panel]') return this.panelButtons;
    return [];
  }
}

interface FakeWindow {
  listeners: Array<{ type: string; fn: (event: unknown) => void; capture?: boolean }>;
  innerWidth: number;
  innerHeight: number;
  addEventListener(type: string, fn: (event: unknown) => void, capture?: boolean): void;
  removeEventListener(type: string, fn: (event: unknown) => void, capture?: boolean): void;
  dispatchKey(code: string, options?: { target?: unknown; key?: string }): {
    prevented: boolean;
    stopped: boolean;
  };
}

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

function makeWindow(): FakeWindow {
  const win: FakeWindow = {
    listeners: [],
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn, capture) {
      win.listeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, capture) {
      win.listeners = win.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
    },
    dispatchKey(code, options = {}) {
      let prevented = false;
      let stopped = false;
      const event = {
        type: 'keydown',
        code,
        key: options.key ?? '',
        target: options.target ?? null,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      for (const l of [...win.listeners]) {
        if (l.type === 'keydown') l.fn(event);
      }
      return { prevented, stopped };
    },
  };
  return win;
}

function setup() {
  const doc = new FakeDocument();
  const host = doc.add('hud-host', 'section', 'panel hidden');
  const title = doc.add('hud-host-title', 'h2');
  title.textContent = 'Panel';
  const body = doc.add('hud-host-body', 'div');
  const close = doc.add('hud-host-close', 'button');
  const buttons: Record<HudPanelId, FakeElement> = {} as Record<HudPanelId, FakeElement>;
  for (const id of HUD_PANEL_IDS) {
    const button = doc.add(`btn-${id}`, 'button', 'panel-button');
    button.tagName = 'BUTTON';
    button.dataset.panel = id;
    buttons[id] = button;
    doc.panelButtons.push(button);
  }
  // Second trigger with the same panel id (top bar Panels button).
  const topBarPanels = doc.add('btn-panels', 'button', 'panel-button');
  topBarPanels.tagName = 'BUTTON';
  topBarPanels.dataset.panel = 'view';
  doc.panelButtons.push(topBarPanels);
  const input = doc.add('panel-filter', 'input');
  input.tagName = 'INPUT';

  const win = makeWindow();
  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;
  return { doc, host, title, body, close, buttons, topBarPanels, input, win };
}

function mountShell(renderers: Partial<Record<HudPanelId, (body: HTMLElement, id: HudPanelId) => void | (() => void)>> = {}) {
  const dom = setup();
  const opened: string[] = [];
  const closed: string[] = [];
  const shell = createHudShell({
    onOpen: (id) => opened.push(id),
    onClose: (id) => closed.push(id),
  });
  for (const id of HUD_PANEL_IDS) {
    shell.registerPanel(id, (body, panelId) => {
      const p = dom.doc.createElement('p');
      p.className = 'hud-shell-summary';
      p.textContent = `Content for ${panelId}`;
      (body as unknown as FakeElement).append(p);
      return renderers[id]?.(body, panelId);
    });
  }
  return { ...dom, shell, opened, closed };
}

describe('UI-019 shell constants and helpers', () => {
  test('offers fleet, routes, buy, alerts and view panels with unique hotkeys', () => {
    expect([...HUD_PANEL_IDS]).toEqual(['fleet', 'routes', 'buy', 'alerts', 'view']);
    const keys = HUD_PANEL_IDS.map((id) => HUD_PANEL_HOTKEYS[id]);
    expect(new Set(keys).size).toBe(keys.length);
    for (const id of HUD_PANEL_IDS) {
      expect(HUD_PANEL_TITLES[id].length).toBeGreaterThan(0);
      expect(HUD_PANEL_KEY_LABELS[id].length).toBe(1);
      expect(isHudPanelId(id)).toBe(true);
    }
    expect(isHudPanelId('other')).toBe(false);
    expect(isHudPanelId(null)).toBe(false);
  });

  test('needs the panel host elements', () => {
    const win = makeWindow();
    (globalThis as { window?: unknown }).window = win;
    (globalThis as { document?: unknown }).document = new FakeDocument();
    expect(() => new HudShell()).toThrow(/#hud-host/);
  });
});

describe('UI-019 single panel host behaviour', () => {
  test('starts closed with hidden host and collapsed buttons', () => {
    const { host, buttons, shell, title } = mountShell();
    expect(host.classList.contains('hidden')).toBe(true);
    expect(shell.isOpen()).toBe(false);
    expect(shell.getActivePanel()).toBeNull();
    for (const id of HUD_PANEL_IDS) {
      expect(buttons[id].attrs['aria-controls']).toBe('hud-host');
      expect(buttons[id].attrs['aria-expanded']).toBe('false');
      expect(buttons[id].classList.contains('active')).toBe(false);
    }
    expect(title.textContent).toBe('Panel');
  });

  test('toolbar buttons open panels in one host and only one panel at a time', () => {
    const { host, title, body, buttons, shell, opened, closed } = mountShell();
    buttons.fleet.click();
    expect(host.classList.contains('hidden')).toBe(false);
    expect(host.dataset.panel).toBe('fleet');
    expect(title.textContent).toBe('Fleet manager');
    expect((body as unknown as FakeElement).children[0].textContent).toBe('Content for fleet');
    expect(shell.getActivePanel()).toBe('fleet');
    expect(buttons.fleet.attrs['aria-expanded']).toBe('true');
    expect(buttons.fleet.classList.contains('active')).toBe(true);
    expect(opened).toEqual(['fleet']);

    buttons.alerts.click();
    expect(shell.getActivePanel()).toBe('alerts');
    expect(host.dataset.panel).toBe('alerts');
    expect(title.textContent).toBe('Alerts');
    expect((body as unknown as FakeElement).children.length).toBe(1);
    expect((body as unknown as FakeElement).children[0].textContent).toBe('Content for alerts');
    expect(buttons.fleet.attrs['aria-expanded']).toBe('false');
    expect(buttons.alerts.attrs['aria-expanded']).toBe('true');
    expect(closed).toEqual(['fleet']);
    expect(opened).toEqual(['fleet', 'alerts']);

    buttons.fleet.click();
    buttons.fleet.click();
    expect(shell.isOpen()).toBe(false);
    expect(host.classList.contains('hidden')).toBe(true);
  });

  test('top bar button and close button work, and focus returns to the opener', () => {
    const { host, close, topBarPanels, shell, opened, closed } = mountShell();
    topBarPanels.click();
    expect(shell.getActivePanel()).toBe('view');
    expect(host.dataset.panel).toBe('view');
    expect(topBarPanels.focusCount).toBe(0);
    close.click();
    expect(shell.isOpen()).toBe(false);
    expect(topBarPanels.focusCount).toBe(1);
    expect(closed).toEqual(['view']);
    expect(opened).toEqual(['view']);
  });

  test('hotkeys toggle panels, open one at a time and ignore typing targets', () => {
    const { shell, win, input } = mountShell();
    const f = win.dispatchKey('KeyF');
    expect(f.prevented).toBe(true);
    expect(f.stopped).toBe(true);
    expect(shell.getActivePanel()).toBe('fleet');
    win.dispatchKey('KeyL');
    expect(shell.getActivePanel()).toBe('routes');
    win.dispatchKey('KeyL');
    expect(shell.isOpen()).toBe(false);

    win.dispatchKey('KeyV');
    expect(shell.getActivePanel()).toBe('buy');
    // Typing in an input does not toggle or close the panel.
    const typed = win.dispatchKey('Escape', { target: input });
    expect(typed.prevented).toBe(false);
    expect(shell.getActivePanel()).toBe('buy');
    const typedHotkey = win.dispatchKey('KeyN', { target: input });
    expect(typedHotkey.prevented).toBe(false);
    expect(shell.getActivePanel()).toBe('buy');
  });

  test('Escape closes the open panel and stops the keydown from reaching game tools', () => {
    const { shell, win, buttons } = mountShell();
    buttons.alerts.click();
    const escape = win.dispatchKey('Escape');
    expect(escape.prevented).toBe(true);
    expect(escape.stopped).toBe(true);
    expect(shell.isOpen()).toBe(false);
    // Escape with no panel open is left to the game.
    const idle = win.dispatchKey('Escape');
    expect(idle.prevented).toBe(false);
  });

  test('isBlocked stops hotkeys and Escape while the menu or settings are open', () => {
    const dom = setup();
    let blocked = true;
    const shell = new HudShell({ isBlocked: () => blocked });
    shell.registerPanel('fleet', () => {});
    expect(dom.win.dispatchKey('KeyF').prevented).toBe(false);
    expect(shell.isOpen()).toBe(false);
    blocked = false;
    shell.open('fleet');
    blocked = true;
    expect(dom.win.dispatchKey('Escape').prevented).toBe(false);
    expect(shell.isOpen()).toBe(true);
  });

  test('renderers can clean up when switching or closing; unknown panels are refused', () => {
    const cleaned: string[] = [];
    const { shell, buttons } = mountShell({
      fleet: (_body, id) => () => cleaned.push(`fleet:${id}`),
      routes: () => () => cleaned.push('routes'),
    });
    buttons.fleet.click();
    buttons.routes.click();
    expect(cleaned).toEqual(['fleet:fleet']);
    shell.close();
    expect(cleaned).toEqual(['fleet:fleet', 'routes']);
    expect(shell.open('nope')).toBe(false);
    expect(shell.toggle('nope')).toBe(false);
    expect(() => shell.registerPanel('nope' as HudPanelId, () => {})).toThrow(TypeError);
    expect(() => shell.registerPanel('fleet', 'bad' as unknown as () => void)).toThrow(TypeError);
  });

  test('unregistered panel shows a non-empty message and destroy removes the key listener', () => {
    const dom = setup();
    const shell = new HudShell();
    shell.open('view');
    const body = dom.body as unknown as FakeElement;
    expect(body.children.length).toBe(1);
    expect(body.children[0].textContent).toContain('not ready');
    shell.destroy();
    expect(shell.isOpen()).toBe(false);
    expect(dom.win.dispatchKey('KeyF').prevented).toBe(false);
  });
});

describe('UI-019 HTML, CSS and main wiring', () => {
  const html = read('../../index.html');
  const css = read('../../src/ui/panels/hudShell.css');
  const main = readMainWithWiring();

  test('title, menu subtitle and help text cover trucks, trains, planes and boats', () => {
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
    const subtitle = html.match(/<p class="menu-subtitle">([\s\S]*?)<\/p>/)?.[1] ?? '';
    const helpBody = html.match(/<div id="help-body">([\s\S]*?)<\/div>/)?.[1] ?? '';
    for (const mode of ['truck', 'train', 'plane', 'boat']) {
      expect(title.toLowerCase()).toContain(mode);
      expect(subtitle.toLowerCase()).toContain(mode);
      expect(helpBody.toLowerCase()).toContain(mode);
    }
  });

  test('toolbar and menu buttons with hotkeys open the five panels in one host', () => {
    expect(html).toContain('id="panel-bar"');
    for (const id of HUD_PANEL_IDS) {
      expect(html).toContain(`data-panel="${id}"`);
      expect(html).toContain(`(${HUD_PANEL_KEY_LABELS[id]})`);
    }
    expect(html).toContain('id="btn-panels"');
    expect(html).toContain('id="hud-host"');
    expect(html).toContain('id="hud-host-title"');
    expect(html).toContain('id="hud-host-body"');
    expect(html).toContain('id="hud-host-close"');
    expect(html).toContain('aria-label="Panel host"');
    // Existing tools stay in place.
    for (const tool of ['view', 'road', 'bulldoze', 'depot', 'station', 'buytruck', 'orders']) {
      expect(html).toContain(`data-tool="${tool}"`);
    }
  });

  test('shell styles keep the host hidden class compatible and balanced', () => {
    expect(css).toContain('#hud-host');
    expect(css).toContain('#panel-bar');
    expect(css).toContain('.panel-bar-grid');
    expect(css).toContain('.panel-button.active');
    expect(css).toContain('z-index: 6');
    expect(css).toContain('@media (max-width: 900px)');
    expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);
    expect(html).toContain('id="hud-host" class="panel hidden"');
  });

  test('main wires the shell and keeps the legacy tool shortcuts', () => {
    expect(main).toMatch(/from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/hudShell'/);
    expect(main).toContain('new HudShell({');
    expect(main).toContain('registerShellPanels(hudShell)');
    expect(main).toContain("isBlocked: () => menu.isOpen || settingsController?.isOpen === true");
    expect(main).toContain('renderShellPanel');
    for (const code of ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7']) {
      expect(main).toContain(`case '${code}':`);
    }
    expect(main).toContain("case 'Space':");
    expect(main).toContain("case 'Escape':");
    expect(main).not.toMatch(/innerHTML/);
  });
});
