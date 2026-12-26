import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { recordDeliveryIncome, recordRunningCost } from '../../src/sim/economy/ledger';
import { borrowLoan } from '../../src/sim/economy/loans';
import { addVehicle } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import {
  FinancePanel,
  buildFinancePanelView,
  createFinancePanel,
} from '../../src/ui/panels/financePanel';
import {
  HUD_ALL_PANEL_IDS,
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_IDS,
  HUD_PANEL_KEY_LABELS,
  HUD_PANEL_TITLES,
  createHudShell,
  isHudPanelId,
  type HudPanelId,
} from '../../src/ui/panels/hudShell';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_UNBOUND_CODE,
  KeybindManager,
  getKeybindAction,
} from '../../src/ui/panels/keybinds';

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

const money = (value: number): string => `$${Math.abs(Math.round(value)).toLocaleString('en-US')}`;
const signed = (value: number): string => {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${money(rounded)}`;
  if (rounded < 0) return `-${money(rounded)}`;
  return money(0);
};

class FakeClassList {
  constructor(private readonly el: { className: string }) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.el.className = [...new Set(tokens)].join(' ');
  }
  remove(...names: string[]): void {
    this.el.className = this.tokens().filter((name) => !names.includes(name)).join(' ');
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  title = '';
  disabled = false;
  isContentEditable = false;
  focusCount = 0;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList(this);
  private readonly attributes: Record<string, string> = {};

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }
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
  click(): void {
    for (const listener of [...this.listeners]) {
      if (listener.type === 'click') listener.fn({ type: 'click', target: this });
    }
  }
  focus(): void {
    this.focusCount += 1;
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (!selector.includes('button')) return [];
    const found: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.tagName === 'BUTTON' && !child.disabled && !child.classList.contains('hidden')) {
          found.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return found;
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();
  readonly panelButtons: FakeElement[] = [];
  defaultView: FakeWindow | null = null;

  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = new FakeElement(tag.toUpperCase());
    el.className = className;
    this.byId.set(id, el);
    return el;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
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

interface FakeKeyEvent {
  type: string;
  code: string;
  key: string;
  target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

class FakeWindow {
  listeners: Array<{ type: string; fn: (event: FakeKeyEvent) => void; capture?: boolean }> = [];
  addEventListener(type: string, fn: (event: FakeKeyEvent) => void, capture?: boolean): void {
    this.listeners.push({ type, fn, capture });
  }
  removeEventListener(type: string, fn: (event: FakeKeyEvent) => void, capture?: boolean): void {
    this.listeners = this.listeners.filter(
      (listener) => !(listener.type === type && listener.fn === fn && listener.capture === capture),
    );
  }
  dispatchKey(code: string, options: { target?: unknown; key?: string } = {}): {
    prevented: boolean;
    stopped: boolean;
  } {
    let prevented = false;
    let stopped = false;
    const event: FakeKeyEvent = {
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
    for (const listener of [...this.listeners]) {
      if (listener.type === 'keydown') listener.fn(event);
    }
    return { prevented, stopped };
  }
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

interface DomSetup {
  doc: FakeDocument;
  win: FakeWindow;
  host: FakeElement;
  title: FakeElement;
  body: FakeElement;
  close: FakeElement;
  buttons: Record<HudPanelId, FakeElement>;
}

function setupDom(): DomSetup {
  const doc = new FakeDocument();
  const win = new FakeWindow();
  doc.defaultView = win;
  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;
  const host = doc.add('hud-host', 'section', 'panel hidden');
  const title = doc.add('hud-host-title', 'h2');
  title.textContent = 'Panel';
  const body = doc.add('hud-host-body', 'div');
  const close = doc.add('hud-host-close', 'button');
  const buttons = {} as Record<HudPanelId, FakeElement>;
  for (const id of HUD_ALL_PANEL_IDS) {
    const button = doc.add(`btn-${id}`, 'button', 'panel-button');
    button.dataset.panel = id;
    buttons[id] = button;
    doc.panelButtons.push(button);
  }
  return { doc, win, host, title, body, close, buttons };
}

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function nodes(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = [];
  walk(root, (el) => {
    if (predicate(el)) found.push(el);
  });
  return found;
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function setupSim(): Simulation {
  const sim = Simulation.newGame(37);
  sim.state.money = 12_000;
  sim.state.nextId = Math.max(sim.state.nextId, 100);
  const borrowed = borrowLoan(sim.state, { amount: 2000 });
  expect(borrowed.ok).toBe(true);
  sim.state.day = 0;
  recordDeliveryIncome(sim.state, { amount: 1500, refId: 1 });
  sim.state.day = 1;
  recordRunningCost(sim.state, { amount: 400, refId: 1 });
  sim.state.day = 2;
  recordDeliveryIncome(sim.state, { amount: 900, refId: 1 });
  recordRunningCost(sim.state, { amount: 100, refId: 1 });
  addVehicle(
    sim.fleet,
    { name: 'Finance Truck', transport: 'truck', typeId: 'small_truck', routeId: null, tile: { x: 0, y: 0 } },
    () => sim.state.nextId++,
  );
  return sim;
}

function mountFinanceInShell(sim: Simulation): {
  dom: DomSetup;
  shell: ReturnType<typeof createHudShell>;
  panels: FinancePanel[];
} {
  const dom = setupDom();
  const shell = createHudShell();
  const panels: FinancePanel[] = [];
  shell.registerPanel('finance', (body) => {
    const panel = createFinancePanel();
    panels.push(panel);
    panel.mount(body);
    panel.update({ state: sim.state });
    return () => panel.unmount();
  });
  return { dom, shell, panels };
}

describe('UI-037 finance panel in the one-panel host', () => {
  test('Finance button opens the live finance panel, switches with other panels and closes with Escape', () => {
    const sim = setupSim();
    const { dom, shell, panels } = mountFinanceInShell(sim);
    expect(shell.isOpen()).toBe(false);
    expect(panels.length).toBe(0);
    expect(dom.buttons.finance.getAttribute('aria-controls')).toBe('hud-host');
    expect(dom.buttons.finance.getAttribute('aria-expanded')).toBe('false');

    dom.buttons.finance.click();
    expect(shell.isOpen()).toBe(true);
    expect(shell.getActivePanel()).toBe('finance');
    expect(dom.host.dataset.panel).toBe('finance');
    expect(dom.title.textContent).toBe('Finance');
    expect(dom.buttons.finance.getAttribute('aria-expanded')).toBe('true');
    expect(dom.buttons.finance.getAttribute('aria-pressed')).toBe('true');
    expect(dom.buttons.finance.classList.contains('active')).toBe(true);
    expect(dom.buttons.fleet.getAttribute('aria-expanded')).toBe('false');
    expect(panels.length).toBe(1);
    expect(panels[0]?.getView()).not.toBeNull();
    const text = allText(dom.body);
    expect(text).toContain('Finance');
    expect(text).toContain('Cash');
    expect(text).toContain('Debt');

    // Only one panel stays open in the shared host.
    dom.buttons.fleet.click();
    expect(shell.getActivePanel()).toBe('fleet');
    expect(dom.host.dataset.panel).toBe('fleet');
    expect(dom.buttons.finance.getAttribute('aria-expanded')).toBe('false');
    expect(dom.buttons.finance.classList.contains('active')).toBe(false);

    dom.buttons.finance.click();
    expect(shell.getActivePanel()).toBe('finance');
    const escape = dom.win.dispatchKey('Escape');
    expect(escape.prevented).toBe(true);
    expect(escape.stopped).toBe(true);
    expect(shell.isOpen()).toBe(false);
    expect(dom.host.classList.contains('hidden')).toBe(true);
    expect(dom.buttons.finance.focusCount).toBe(1);
  });

  test('shows live cash, debt, income, expenses, profit, company value, loan totals, day rows and charts', () => {
    const sim = setupSim();
    const { dom, shell, panels } = mountFinanceInShell(sim);
    dom.buttons.finance.click();

    const view = panels[0]?.getView();
    expect(view).not.toBeNull();
    if (!view) return;
    const expected = buildFinancePanelView({ state: sim.state });
    expect(view.summary.cash).toBe(sim.state.money);
    expect(view.summary.debt).toBe(2000);
    expect(view.summary.income).toBe(expected.summary.income);
    expect(view.summary.expenses).toBe(expected.summary.expenses);
    expect(view.summary.profit).toBe(expected.summary.profit);
    expect(view.summary.companyValue).toBe(expected.summary.companyValue);

    const stats = nodes(dom.body, (el) => el.classList.contains('finance-stat'));
    const metricText = new Map(stats.map((el) => [el.dataset.metric, allText(el)]));
    for (const metric of ['cash', 'debt', 'income', 'expenses', 'profit', 'company-value']) {
      expect(metricText.has(metric)).toBe(true);
    }
    expect(metricText.get('cash')).toContain(money(view.summary.cash));
    expect(metricText.get('debt')).toContain('$2,000');
    expect(metricText.get('income')).toContain(money(view.summary.income));
    expect(metricText.get('expenses')).toContain(money(view.summary.expenses));
    expect(metricText.get('profit')).toContain(signed(view.summary.profit));
    expect(metricText.get('company-value')).toContain(money(view.summary.companyValue));

    const valueInputs = nodes(dom.body, (el) => el.classList.contains('finance-value-input'));
    expect(valueInputs.map((el) => el.dataset.input)).toEqual([
      'cash',
      'resale',
      'infrastructure',
      'contracts',
      'debt',
      'total',
    ]);

    const loans = nodes(dom.body, (el) => el.classList.contains('finance-loans'))[0];
    expect(loans).toBeDefined();
    const loansText = allText(loans as FakeElement);
    expect(loansText).toContain('Active loans: 1');
    expect(loansText).toContain('Outstanding debt $2,000');
    expect(loansText).toContain('Interest paid');
    expect(loansText).toContain('Fleet vehicles: 1');

    const charts = nodes(dom.body, (el) => el.classList.contains('finance-chart'));
    expect(charts.map((el) => el.dataset.chart)).toEqual(['profit', 'cash']);
    for (const chart of charts) {
      expect(chart.getAttribute('role')).toBe('img');
      expect(chart.getAttribute('aria-label')).toContain('Days 0–2');
    }
    const profitChart = charts[0] as FakeElement;
    const profitPoints = nodes(profitChart, (el) => el.classList.contains('finance-chart-point'));
    expect(profitPoints.length).toBe(3);
    const profitBars = nodes(profitChart, (el) => el.classList.contains('finance-bar'));
    expect(profitBars.length).toBe(9);
    expect(profitBars.slice(0, 3).map((bar) => bar.dataset.series)).toEqual(['income', 'expenses', 'profit']);
    for (const bar of profitBars) {
      expect(bar.style.height ?? '').toMatch(/%$/);
      expect(bar.title).toContain('$');
    }
    const cashChart = charts[1] as FakeElement;
    const cashBars = nodes(cashChart, (el) => el.classList.contains('finance-bar'));
    expect(cashBars.length).toBe(3);
    expect(cashBars.every((bar) => bar.dataset.series === 'cash')).toBe(true);

    const dayRows = nodes(dom.body, (el) => el.classList.contains('finance-day-row'));
    expect(dayRows.length).toBe(view.days.length);
    expect(dayRows.map((row) => row.dataset.day)).toEqual(['0', '1', '2']);
    expect(allText(dayRows[2] as FakeElement)).toContain('Day 2');

    // Live data: a cash change shows when the panel refreshes.
    sim.state.money += 2500;
    shell.open('finance');
    const updated = panels[panels.length - 1];
    expect(updated?.getView()?.summary.cash).toBe(sim.state.money);
    const updatedStats = nodes(dom.body, (el) => el.classList.contains('finance-stat'));
    const updatedCash = updatedStats.find((el) => el.dataset.metric === 'cash');
    expect(allText(updatedCash as FakeElement)).toContain(money(sim.state.money));
  });

  test('finance hotkey opens from the keyboard and can be rebound', () => {
    expect(isHudPanelId('finance')).toBe(true);
    expect(isHudPanelId('other')).toBe(false);
    expect(HUD_PANEL_TITLES.finance).toBe('Finance');
    expect(HUD_PANEL_HOTKEYS.finance).toBe('KeyG');
    expect(HUD_PANEL_KEY_LABELS.finance).toBe('G');
    expect(DEFAULT_KEYBINDS.openFinance).toBe('KeyG');
    expect(getKeybindAction('openFinance').defaultCode).toBe('KeyG');
    expect(getKeybindAction('openFinance').label).toBe('Finance panel');
    expect(getKeybindAction('openFinance').group).toBe('Panels');
    expect(new Set(HUD_ALL_PANEL_IDS.map((id) => HUD_PANEL_HOTKEYS[id])).size).toBe(
      HUD_ALL_PANEL_IDS.length,
    );

    const sim = setupSim();
    const { dom, shell } = mountFinanceInShell(sim);
    const keybinds = new KeybindManager();
    // Mirrors the main.ts keydown handler: resolve the physical code and toggle finance.
    dom.win.addEventListener('keydown', (event) => {
      if (keybinds.resolveCode(event.code) === 'KeyG') shell.toggle('finance');
    });

    expect(dom.win.dispatchKey('KeyG').prevented).toBe(false);
    expect(shell.getActivePanel()).toBe('finance');
    expect(dom.title.textContent).toBe('Finance');
    dom.win.dispatchKey('KeyG');
    expect(shell.isOpen()).toBe(false);

    const rebound = keybinds.setBinding('openFinance', 'KeyP');
    expect(rebound.ok).toBe(true);
    expect(keybinds.resolveCode('KeyG')).toBe(KEYBIND_UNBOUND_CODE);
    expect(keybinds.resolveCode('KeyP')).toBe('KeyG');
    dom.win.dispatchKey('KeyG');
    expect(shell.isOpen()).toBe(false);
    dom.win.dispatchKey('KeyP');
    expect(shell.getActivePanel()).toBe('finance');
    expect(keybinds.resetAll().openFinance).toBe('KeyG');
  });
});

describe('UI-037 HTML, shell and main wiring', () => {
  const html = read('../../index.html');
  const main = readMainWithWiring();

  test('index.html adds the Finance button and help text beside the original panels', () => {
    expect(html).toContain('id="btn-finance" data-panel="finance" aria-pressed="false"');
    expect(html).toContain('title="Finance ledger and graphs (G)">Finance</button>');
    expect(html).toContain('G: finance.');
    expect(html).toContain('F, L, V, N, O and G open panels.');
    expect(html).toContain('id="hud-host"');
    for (const id of HUD_PANEL_IDS) {
      expect(html).toContain(`data-panel="${id}"`);
    }
    // The original UI-019 shell list and five-button panel bar stay stable for older callers.
    expect([...HUD_PANEL_IDS]).toEqual(['fleet', 'routes', 'buy', 'alerts', 'view']);
    const panelBar = html.match(/<nav id="panel-bar"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect([...panelBar.matchAll(/<button\b/g)]).toHaveLength(5);
  });

  test('main.ts mounts the live finance panel, updates it while open and maps KeyG to it', () => {
    expect(main).toMatch(/import \{ createFinancePanel, type FinancePanel \} from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/financePanel';/);
    expect(main).toContain("hudShell.registerPanel('finance', (body) => {");
    expect(main).toContain('const panel = financePanel ?? createFinancePanel();');
    expect(main).toContain('panel.mount(body);');
    expect(main).toContain('panel.update({ state: sim.state });');
    expect(main).toContain("case 'KeyG':");
    expect(main).toContain("hudShell?.toggle('finance');");
    expect(main).toContain("errorBoundary.run('frame.finance', () => {");
    expect(main).toContain("if (hudShell?.getActivePanel() !== 'finance') return;");
    expect(main).toContain('financePanel?.update({ state: sim.state });');
    expect(main).toContain("if (hudShell?.getActivePanel() === 'finance') hudShell.open('finance');");
    expect(main).toContain('G finance');
    expect(main).not.toMatch(/innerHTML/);
  });
});
