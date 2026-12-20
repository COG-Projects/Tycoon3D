import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { recordDeliveryIncome, recordRunningCost } from '../../src/sim/economy/ledger';
import { createRivalCompany } from '../../src/sim/rivals/company';
import {
  leaderboardInputsFromState,
  marketShareFromState,
  rivalsDataFromState,
} from '../../src/sim/rivals/leaderboard';
import {
  marketCargoName,
  recordMarketDelivery,
  type ContractAward,
  type RivalMarketView,
} from '../../src/sim/rivals/market';
import { attachRivalWorld } from '../../src/sim/rivals/runtime';
import { Simulation } from '../../src/sim/simulation';
import {
  HUD_ALL_PANEL_IDS,
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_IDS,
  HUD_PANEL_TITLES,
  createHudShell,
  isHudPanelId,
  type HudPanelId,
} from '../../src/ui/panels/hudShell';
import {
  RivalsPanel,
  createRivalsPanel,
  formatSharePercent,
  formatLeaderboardEntry,
} from '../../src/ui/panels/rivals';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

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
  type = '';
  title = '';
  disabled = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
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
  dispatchKey(code: string): { prevented: boolean; stopped: boolean } {
    let prevented = false;
    let stopped = false;
    const event: FakeKeyEvent = {
      type: 'keydown',
      code,
      key: '',
      target: null,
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

function makeAward(
  contractId: string,
  companyId: number,
  status: ContractAward['status'],
): ContractAward {
  return {
    contractId,
    companyId,
    price: 500,
    deliveryDays: 3,
    awardedDay: 0,
    status,
    resolvedDay: status === 'active' ? null : 2,
  };
}

function setupLiveSim(): Simulation {
  const sim = Simulation.newGame(41);
  sim.state.money = 50_000;
  sim.state.company.cash = 50_000;
  sim.state.company.debt = 5_000;
  sim.state.nextId = Math.max(sim.state.nextId, 100);
  sim.state.day = 0;
  recordDeliveryIncome(sim.state, { amount: 1500, refId: 1 });
  sim.state.day = 1;
  recordRunningCost(sim.state, { amount: 400, refId: 1 });
  sim.state.day = 2;
  const rivals = [
    createRivalCompany({ id: 2, name: 'Rival North', startingCash: 60_000 }),
    createRivalCompany({ id: 3, name: 'Rival South', startingCash: 30_000, startingDebt: 10_000 }),
  ];
  rivals[0]!.ledger.push(
    { id: 1, day: 0, category: 'delivery', amount: 1500, refId: null, note: '' },
    { id: 2, day: 1, category: 'running_cost', amount: -300, refId: null, note: '' },
  );
  rivals[1]!.ledger.push({
    id: 1,
    day: 0,
    category: 'running_cost',
    amount: -300,
    refId: null,
    note: '',
  });
  rivals[0]!.nextId = 10;
  rivals[1]!.nextId = 10;
  attachRivalWorld(sim.state, rivals, 'normal');
  let market = sim.state.rivalMarket!;
  market = recordMarketDelivery(market, { companyId: 1, cargoId: 'grain', regionId: 'ne', units: 300, day: 2 });
  market = recordMarketDelivery(market, { companyId: 2, cargoId: 'grain', regionId: 'ne', units: 200, day: 2 });
  market = recordMarketDelivery(market, { companyId: 3, cargoId: 'grain', regionId: 'ne', units: 100, day: 2 });
  market.awards.push(
    makeAward('grain_run', 1, 'completed'),
    makeAward('grain_run', 2, 'completed'),
    makeAward('milk_run', 2, 'completed'),
    makeAward('milk_run', 3, 'failed'),
  );
  sim.state.rivalMarket = market;
  return sim;
}

function mountRivalsInShell(sim: Simulation): {
  dom: DomSetup;
  shell: ReturnType<typeof createHudShell>;
  panels: RivalsPanel[];
} {
  const dom = setupDom();
  const shell = createHudShell();
  const panels: RivalsPanel[] = [];
  shell.registerPanel('rivals', (body) => {
    const panel = createRivalsPanel();
    panels.push(panel);
    const data = rivalsDataFromState(sim.state);
    panel.update({ leaderboards: data.leaderboards, market: data.market });
    panel.mount(body);
    return () => panel.unmount();
  });
  return { dom, shell, panels };
}

describe('RIV-015 live rivals data', () => {
  test('builds leaderboard inputs and boards from live player, rival and market state', () => {
    const sim = setupLiveSim();
    const data = rivalsDataFromState(sim.state);
    expect(data.playerCompanyId).toBe(1);
    expect(data.inputs.map((input) => input.id)).toEqual([1, 2, 3]);
    expect(data.inputs.map((input) => input.name)).toEqual([
      'Tycoon Transport',
      'Rival North',
      'Rival South',
    ]);
    expect(data.inputs.map((input) => input.isPlayer)).toEqual([true, false, false]);

    const byId = new Map(data.inputs.map((input) => [input.id, input]));
    expect(byId.get(1)?.value).toBe(46_100); // 51,100 cash (50,000 + 1,500 - 400) - 5,000 debt
    expect(byId.get(2)?.value).toBe(60_000);
    expect(byId.get(3)?.value).toBe(20_000); // 30,000 cash - 10,000 debt
    expect(byId.get(1)?.profit).toBe(1100); // 1500 - 400
    expect(byId.get(2)?.profit).toBe(1200); // 1500 - 300
    expect(byId.get(3)?.profit).toBe(-300);
    expect(byId.get(1)?.cargoDelivered).toBe(300);
    expect(byId.get(2)?.cargoDelivered).toBe(200);
    expect(byId.get(3)?.cargoDelivered).toBe(100);
    expect(byId.get(1)?.contractsCompleted).toBe(1);
    expect(byId.get(2)?.contractsCompleted).toBe(2);
    expect(byId.get(3)?.contractsCompleted).toBe(0);

    expect(data.leaderboards.value.entries.map((entry) => [entry.companyId, entry.value, entry.rank])).toEqual([
      [2, 60_000, 1],
      [1, 46_100, 2],
      [3, 20_000, 3],
    ]);
    expect(data.leaderboards.profit.entries.map((entry) => [entry.companyId, entry.profit, entry.rank])).toEqual([
      [2, 1200, 1],
      [1, 1100, 2],
      [3, -300, 3],
    ]);
    expect(data.leaderboards.cargo.entries.map((entry) => [entry.companyId, entry.cargoDelivered, entry.rank])).toEqual([
      [1, 300, 1],
      [2, 200, 2],
      [3, 100, 3],
    ]);
    expect(
      data.leaderboards.contracts.entries.map((entry) => [entry.companyId, entry.contractsCompleted, entry.rank]),
    ).toEqual([
      [2, 2, 1],
      [1, 1, 2],
      [3, 0, 3],
    ]);

    expect(data.market).not.toBeNull();
    const grain = data.market?.cargoTotals.filter((row) => row.cargoId === 'grain') ?? [];
    expect(grain.map((row) => [row.companyId, row.companyName, row.units, row.sharePercent])).toEqual([
      [1, 'Tycoon Transport', 300, 50],
      [2, 'Rival North', 200, 33.33],
      [3, 'Rival South', 100, 16.67],
    ]);
    expect(formatSharePercent(50)).toBe('50%');
    expect(formatSharePercent(33.33)).toBe('33.33%');
  });

  test('handles a new game with no rivals or market state', () => {
    const sim = Simulation.newGame(7);
    const data = rivalsDataFromState(sim.state);
    expect(data.inputs).toHaveLength(1);
    expect(data.inputs[0]?.id).toBe(1);
    expect(data.inputs[0]?.isPlayer).toBe(true);
    expect(data.market).toBeNull();
    for (const metric of ['value', 'profit', 'cargo', 'contracts'] as const) {
      expect(data.leaderboards[metric].entries).toHaveLength(1);
      expect(data.leaderboards[metric].entries[0]?.companyId).toBe(1);
    }
    expect(marketShareFromState(sim.state)).toBeNull();
    expect(leaderboardInputsFromState(sim.state)).toHaveLength(1);
  });
});

describe('RIV-015 rivals panel in the live HUD', () => {
  test('Rivals button opens the live panel with leaderboard rows and market share', () => {
    const sim = setupLiveSim();
    const { dom, shell, panels } = mountRivalsInShell(sim);
    expect(shell.isOpen()).toBe(false);
    expect(dom.buttons.rivals.getAttribute('aria-controls')).toBe('hud-host');

    dom.buttons.rivals.click();
    expect(shell.getActivePanel()).toBe('rivals');
    expect(dom.host.dataset.panel).toBe('rivals');
    expect(dom.title.textContent).toBe('Rivals');
    expect(dom.buttons.rivals.getAttribute('aria-expanded')).toBe('true');
    expect(dom.buttons.rivals.classList.contains('active')).toBe(true);
    expect(panels).toHaveLength(1);

    const view = panels[0]?.getView();
    expect(view?.activeMetric).toBe('value');
    expect(view?.comparison.playerRank).toBe(2);
    const text = allText(dom.body);
    expect(text).toContain('Rivals');
    expect(text).toContain('Tycoon Transport');
    expect(text).toContain('Rival North');
    expect(text).toContain('Rival South');
    expect(text).toContain('Market share by cargo');

    const rows = nodes(dom.body, (el) => el.classList.contains('rivals-row'));
    expect(rows.map((row) => row.dataset.companyId)).toEqual(['2', '1', '3']);
    expect(rows[0]?.textContent).toBe(
      formatLeaderboardEntry(view!.leaderboards.value.entries[0]!, 'value'),
    );
    expect(rows[0]?.textContent).toContain('Rival North');
    expect(rows[0]?.textContent).toContain('$60,000');
    expect(rows[1]?.textContent).toContain('Tycoon Transport');
    expect(rows[1]?.textContent).toContain('$46,100');

    const market = nodes(dom.body, (el) => el.classList.contains('rivals-market'))[0];
    expect(market).toBeDefined();
    const marketRows = nodes(market as FakeElement, (el) => el.classList.contains('rivals-market-row'));
    expect(marketRows.map((row) => row.dataset.cargo)).toEqual(['grain']);
    const marketText = allText(market as FakeElement);
    expect(marketText).toContain('Market share by cargo');
    expect(marketText).toContain(marketCargoName('grain'));
    expect(marketText).toContain('Tycoon Transport 50% (300 units)');
    expect(marketText).toContain('Rival North 33.33% (200 units)');
    expect(marketText).toContain('Rival South 16.67% (100 units)');

    // Metric tabs rank by profit, cargo and contracts with the live numbers.
    const metricButtons = nodes(dom.body, (el) => el.classList.contains('rivals-metric-btn'));
    expect(metricButtons.map((button) => button.dataset.metric)).toEqual([
      'value',
      'profit',
      'cargo',
      'contracts',
    ]);
    metricButtons[1]!.click();
    expect(panels[0]?.getActiveMetric()).toBe('profit');
    const profitRows = nodes(dom.body, (el) => el.classList.contains('rivals-row'));
    expect(profitRows.map((row) => row.dataset.companyId)).toEqual(['2', '1', '3']);
    expect(profitRows[0]?.textContent).toContain('$1,200');
    metricButtons[2]!.click();
    expect(panels[0]?.getActiveMetric()).toBe('cargo');
    expect(
      nodes(dom.body, (el) => el.classList.contains('rivals-row')).map((row) => row.dataset.companyId),
    ).toEqual(['1', '2', '3']);
    metricButtons[3]!.click();
    expect(panels[0]?.getActiveMetric()).toBe('contracts');
    const contractRows = nodes(dom.body, (el) => el.classList.contains('rivals-row'));
    expect(contractRows.map((row) => row.dataset.companyId)).toEqual(['2', '1', '3']);
    expect(contractRows[0]?.textContent).toContain('2 contracts');
    expect(contractRows[1]?.textContent).toContain('1 contracts');

    // Only one panel stays open in the shared host and Escape closes it.
    dom.buttons.fleet.click();
    expect(shell.getActivePanel()).toBe('fleet');
    expect(dom.buttons.rivals.getAttribute('aria-expanded')).toBe('false');
    dom.buttons.rivals.click();
    expect(shell.getActivePanel()).toBe('rivals');
    const escape = dom.win.dispatchKey('Escape');
    expect(escape.prevented).toBe(true);
    expect(shell.isOpen()).toBe(false);
    expect(dom.buttons.rivals.focusCount).toBe(1);
  });

  test('panel shows market share, refreshes when market data changes and stays stable without changes', () => {
    const sim = setupLiveSim();
    const dom = setupDom();
    const root = dom.body;
    const panel = createRivalsPanel();
    expect(panel).toBeInstanceOf(RivalsPanel);
    const data = rivalsDataFromState(sim.state);
    panel.update({ leaderboards: data.leaderboards, market: data.market });
    panel.mount(root as unknown as HTMLElement);
    expect(root.children).toHaveLength(6);
    expect(root.children[5]?.className).toBe('rivals-market');
    expect(panel.getView()?.market?.cargoTotals.length).toBeGreaterThan(0);

    // Same data does not rebuild the DOM.
    const boardBefore = root.children[3];
    panel.update({ leaderboards: data.leaderboards, market: data.market });
    expect(root.children[3]).toBe(boardBefore);

    // Day rollover: new deliveries change market share and rebuild the market section.
    let market = sim.state.rivalMarket!;
    market = recordMarketDelivery(market, { companyId: 2, cargoId: 'grain', regionId: 'ne', units: 200, day: 3 });
    sim.state.rivalMarket = market;
    sim.state.day = 3;
    const next = rivalsDataFromState(sim.state);
    panel.update({ leaderboards: next.leaderboards, market: next.market });
    expect(root.children[3]).not.toBe(boardBefore);
    const marketText = allText(root.children[5] as FakeElement);
    expect(marketText).toContain('Rival North 50% (400 units)');
    expect(marketText).toContain('Tycoon Transport 37.5% (300 units)');
    expect(panel.getView()?.market?.cargoTotals.find((row) => row.companyId === 2)?.units).toBe(400);

    // No market deliveries shows a clear empty message in the market section.
    const emptyMarket: RivalMarketView = {
      day: 3,
      cells: [],
      rows: [],
      cargoTotals: [],
      regionTotals: [],
      regions: [],
      awards: [],
    };
    panel.update({ leaderboards: next.leaderboards, market: emptyMarket });
    expect(allText(root.children[5] as FakeElement)).toContain('No cargo deliveries yet.');

    // Without market data the panel keeps the original five sections.
    panel.update({ leaderboards: next.leaderboards });
    expect(root.children).toHaveLength(5);
    expect(panel.getView()?.market).toBeNull();
    expect(() => panel.update({ leaderboards: next.leaderboards, market: { cargoTotals: 'bad' } as never })).toThrow(
      TypeError,
    );
    expect(() =>
      panel.update({
        leaderboards: next.leaderboards,
        market: { cargoTotals: [{ cargoId: 1 }] } as never,
      }),
    ).toThrow(TypeError);

    panel.unmount();
    expect(root.children).toHaveLength(0);
  });
});

describe('RIV-015 HTML, shell and main wiring', () => {
  const html = read('../../index.html');
  const main = read('../../src/main.ts');

  test('index.html adds the Rivals button in the top bar and keeps the five-button panel bar', () => {
    expect(html).toContain('id="btn-rivals" data-panel="rivals" aria-pressed="false"');
    expect(html).toContain('title="Rivals leaderboard and market share">Rivals</button>');
    expect(html).toContain('the top bar opens the Rivals panel.');
    expect(html).toContain('Rivals: top bar button.');
    expect(html).toContain('id="hud-host"');
    // Original UI-019 list and five-button panel bar stay stable.
    expect([...HUD_PANEL_IDS]).toEqual(['fleet', 'routes', 'buy', 'alerts', 'view']);
    expect(isHudPanelId('rivals')).toBe(true);
    expect(isHudPanelId('other')).toBe(false);
    expect(HUD_PANEL_TITLES.rivals).toBe('Rivals');
    expect(HUD_PANEL_HOTKEYS.rivals).toBe('');
    const panelBar = html.match(/<nav id="panel-bar"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect([...panelBar.matchAll(/<button\b/g)]).toHaveLength(5);
    for (const id of HUD_PANEL_IDS) {
      expect(html).toContain(`data-panel="${id}"`);
    }
  });

  test('main.ts mounts the live rivals panel and refreshes it on day rollover only', () => {
    expect(main).toContain("import { createRivalsPanel, type RivalsPanel } from './ui/panels/rivals';");
    expect(main).toContain("import { rivalsDataFromState } from './sim/rivals/leaderboard';");
    expect(main).toContain('function refreshRivalsPanel(): void {');
    expect(main).toContain('const data = rivalsDataFromState(sim.state);');
    expect(main).toContain('panel.update({ leaderboards: data.leaderboards, market: data.market });');
    expect(main).toContain('lastRivalsDay = sim.state.day;');
    expect(main).toContain("hudShell.registerPanel('rivals', (body) => {");
    expect(main).toContain('const panel = rivalsPanel ?? createRivalsPanel();');
    expect(main).toContain('panel.mount(body);');
    expect(main).toContain('refreshRivalsPanel();');
    expect(main).toContain("errorBoundary.run('frame.rivals', () => {");
    expect(main).toContain("if (hudShell?.getActivePanel() !== 'rivals') return;");
    expect(main).toContain('if (sim.state.day === lastRivalsDay) return;');
    expect(main).toContain("if (hudShell?.getActivePanel() === 'rivals') hudShell.open('rivals');");
    expect(main).not.toMatch(/innerHTML/);
  });
});
