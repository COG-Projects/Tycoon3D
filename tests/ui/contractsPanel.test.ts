import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createErrorBoundary } from '../../src/app/errorBoundary';
import { CONTRACT_DEFINITIONS, type ContractDefinition } from '../../src/data/economy/contracts';
import type { ContractState } from '../../src/sim/economy/contracts';
import { Simulation } from '../../src/sim/simulation';
import {
  HUD_ALL_PANEL_IDS,
  HUD_ECONOMY_PANEL_IDS,
  HUD_EXTRA_PANEL_IDS,
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_IDS,
  HUD_PANEL_KEY_LABELS,
  HUD_PANEL_TITLES,
  createHudShell,
  isHudPanelId,
} from '../../src/ui/panels/hudShell';
import {
  CONTRACTS_PANEL_REFRESH_MS,
  ContractsPanel,
  SECONDS_PER_GAME_DAY,
  buildContractsPanelUpdate,
  buildContractsPanelView,
  contractDeadlineSeconds,
  contractUnitLabel,
  formatContractDeadline,
  formatCount,
  formatUnlockName,
  wireContractsPanel,
} from '../../src/ui/panels/contractsPanel';

// The only tracked file this test reads as text is index.html (static markup, not src code).
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

class FakeClassList {
  constructor(private readonly el: { className: string }) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(...names: string[]): void {
    this.el.className = [...new Set([...this.tokens(), ...names])].join(' ');
  }
  remove(...names: string[]): void {
    this.el.className = this.tokens()
      .filter((name) => !names.includes(name))
      .join(' ');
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
  readonly tagName: string;
  className = '';
  textContent = '';
  type = '';
  title = '';
  disabled = false;
  isContentEditable = false;
  focusCount = 0;
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  /** Every HTML-string write is recorded so tests can prove text-only rendering. */
  readonly htmlWrites: string[] = [];
  readonly children: FakeElement[] = [];
  readonly classList = new FakeClassList(this);
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get innerHTML(): string {
    return '';
  }

  set innerHTML(value: string) {
    this.htmlWrites.push(String(value));
  }

  get outerHTML(): string {
    return '';
  }

  set outerHTML(value: string) {
    this.htmlWrites.push(String(value));
  }

  insertAdjacentHTML(_position: string, html: string): void {
    this.htmlWrites.push(String(html));
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  click(): void {
    for (const listener of [...(this.listeners.get('click') ?? [])]) {
      listener({ target: this } as unknown as Event);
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
    return selector === '[data-panel]' ? this.panelButtons : [];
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

function withFakeDocument<T>(fn: (root: FakeElement) => T): T {
  const fakeDocument = new FakeDocument();
  (globalThis as { document?: unknown }).document = fakeDocument;
  try {
    return fn(new FakeElement('DIV'));
  } finally {
    (globalThis as { document?: unknown }).document = previousDocument;
  }
}

function findAll(root: FakeElement, className: string): FakeElement[] {
  const found: FakeElement[] = [];
  const visit = (node: FakeElement): void => {
    if (node.className.split(/\s+/).includes(className)) found.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

function allText(root: FakeElement): string {
  const parts: string[] = [];
  const visit = (node: FakeElement): void => {
    if (node.textContent.trim().length > 0) parts.push(node.textContent);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return parts.join(' | ');
}

function collectHtmlWrites(root: FakeElement): string[] {
  const writes: string[] = [...root.htmlWrites];
  for (const child of root.children) writes.push(...collectHtmlWrites(child));
  return writes;
}

function collectTags(root: FakeElement): string[] {
  const tags: string[] = [];
  const visit = (node: FakeElement): void => {
    for (const child of node.children) {
      tags.push(child.tagName);
      visit(child);
    }
  };
  visit(root);
  return tags;
}

// Starter accepted on day 30 (deadline day 45, 1/3 delivered on day 34), rail_haul completed,
// and sea_delivery failed on expiry so it is offered again with a Retry button.
function sampleContracts(): ContractState {
  return {
    version: 1,
    active: [{ id: 'starter_contract', acceptedDay: 30, deadlineDay: 45, delivered: 1 }],
    completed: ['rail_haul'],
    failed: ['sea_delivery'],
  };
}

describe('ECO-014 Contracts panel view', () => {
  test('builds active progress, offers and completed lists from contract state', () => {
    const view = buildContractsPanelView(sampleContracts(), 34, CONTRACT_DEFINITIONS);
    expect(view.day).toBe(34);
    expect(view.completed).toEqual(['rail_haul']);
    expect(view.failed).toEqual(['sea_delivery']);

    expect(view.active).toEqual([
      {
        id: 'starter_contract',
        name: 'First Grain Run',
        description: 'Deliver 3 units of grain to prove the company can keep a promise.',
        goalLabel: 'Deliver cargo',
        unitLabel: 'units',
        delivered: 1,
        amount: 3,
        acceptedDay: 30,
        deadlineDay: 45,
        daysLeft: 11,
        secondsLeft: 22,
        reward: 2_500,
        unlock: null,
      },
    ]);

    // Active and completed contracts are not offers; failed contracts are offers marked for retry.
    expect(view.offers.map((offer) => offer.id)).toEqual([
      'fuel_run',
      'chem_run',
      'clean_fuel',
      'sea_delivery',
    ]);
    const sea = view.offers.find((offer) => offer.id === 'sea_delivery')!;
    expect(sea.failed).toBe(true);
    expect(sea).toMatchObject({
      goalLabel: 'Sea deliveries',
      unitLabel: 'deliveries',
      amount: 5,
      deadlineDays: 30,
      deadlineSeconds: 60,
      reward: 7_000,
      unlock: null,
    });
    const fuel = view.offers.find((offer) => offer.id === 'fuel_run')!;
    expect(fuel.failed).toBe(false);
    expect(fuel).toMatchObject({
      amount: 80,
      deadlineDays: 150,
      deadlineSeconds: 300,
      reward: 6_000,
      unlock: 'fuel_tanker',
    });
    const chem = view.offers.find((offer) => offer.id === 'chem_run')!;
    expect(chem.unitLabel).toBe('units');
    expect(chem.deadlineDays).toBe(60);
  });

  test('handles empty, missing and custom definition input', () => {
    const empty = buildContractsPanelView(undefined, 0);
    expect(empty.active).toEqual([]);
    expect(empty.completed).toEqual([]);
    expect(empty.failed).toEqual([]);
    expect(empty.offers).toHaveLength(CONTRACT_DEFINITIONS.length);

    const custom: ContractDefinition[] = [
      {
        id: 'custom',
        name: 'Custom Run',
        description: 'Custom description',
        goal: 'cargo',
        cargo: 'mail',
        amount: 10,
        deadlineDays: 5,
        reward: 100,
        unlock: null,
      },
    ];
    const view = buildContractsPanelView(
      {
        active: [{ id: 'custom', acceptedDay: 0, deadlineDay: 5, delivered: 4 }],
        completed: [],
        failed: [],
      },
      2,
      custom,
    );
    expect(view.active).toHaveLength(1);
    expect(view.active[0]).toMatchObject({ name: 'Custom Run', delivered: 4, amount: 10, daysLeft: 3 });
    expect(view.offers).toEqual([]);

    // An active contract without a matching definition is hidden, never a crash.
    const unknown = buildContractsPanelView(
      { active: [{ id: 'missing', acceptedDay: 0, deadlineDay: 5, delivered: 1 }], completed: [], failed: [] },
      1,
      custom,
    );
    expect(unknown.active).toEqual([]);
    expect(unknown.offers.map((offer) => offer.id)).toEqual(['custom']);

    expect(() => buildContractsPanelView(undefined, Number.NaN)).toThrow(TypeError);
    expect(() => buildContractsPanelView(undefined, 0, null as never)).toThrow(TypeError);
  });

  test('formats counts, deadlines, units and unlock names', () => {
    expect(SECONDS_PER_GAME_DAY).toBe(2);
    expect(formatCount(2500)).toBe('2,500');
    expect(formatCount(80)).toBe('80');
    expect(contractDeadlineSeconds(15)).toBe(30);
    expect(contractDeadlineSeconds(150)).toBe(300);
    expect(formatContractDeadline(1)).toBe('1 day (2 s at 1x)');
    expect(formatContractDeadline(150)).toBe('150 days (300 s at 1x)');
    expect(contractUnitLabel('cargo')).toBe('units');
    expect(contractUnitLabel('rail_units')).toBe('units');
    expect(contractUnitLabel('sea_deliveries')).toBe('deliveries');
    expect(formatUnlockName('fuel_tanker')).toBe('Fuel Tanker');
    expect(formatUnlockName(null)).toBe('');
  });
});

describe('ECO-014 Contracts panel rendering and callbacks', () => {
  test('renders offers, active progress, deadlines and completed contracts in the DOM', () => {
    withFakeDocument((root) => {
      const panel = new ContractsPanel();
      panel.update({ contracts: sampleContracts(), day: 34 });
      panel.mount(root);
      expect(panel.id).toBe('contracts');
      expect(panel.getRenderCount()).toBeGreaterThanOrEqual(1);

      const heading = findAll(root, 'contracts-heading')[0]!;
      expect(heading.textContent).toBe('Contracts · Day 34');
      const summary = findAll(root, 'contracts-summary')[0]!;
      expect(summary.textContent).toBe('1 active · 4 offers · 1 completed');

      // Active contract rows show progress, deadline and 2-second-day time left.
      const activeRows = findAll(root, 'contract-active');
      expect(activeRows).toHaveLength(1);
      expect(activeRows[0]!.dataset).toMatchObject({
        contractId: 'starter_contract',
        status: 'active',
        delivered: '1',
        amount: '3',
        deadlineDay: '45',
        daysLeft: '11',
        secondsLeft: '22',
      });
      expect(allText(activeRows[0]!)).toContain('First Grain Run — 1/3 units');
      expect(allText(activeRows[0]!)).toContain('Deadline: day 45 (11 days left, 22 s at 1x)');
      expect(allText(activeRows[0]!)).toContain('Reward: $2,500');

      // Offers list goals, deadlines in days and seconds, rewards and vehicle unlocks.
      const offerRows = findAll(root, 'contract-offer');
      expect(offerRows.map((row) => row.dataset.contractId)).toEqual([
        'fuel_run',
        'chem_run',
        'clean_fuel',
        'sea_delivery',
      ]);
      const fuelRow = offerRows[0]!;
      expect(fuelRow.dataset).toMatchObject({
        contractId: 'fuel_run',
        status: 'offer',
        amount: '80',
        deadlineDays: '150',
        deadlineSeconds: '300',
        unlock: 'fuel_tanker',
      });
      expect(allText(fuelRow)).toContain('Fuel Run — Deliver cargo: 80 units');
      expect(allText(fuelRow)).toContain('Deadline: 150 days (300 s at 1x)');
      expect(allText(fuelRow)).toContain('Reward: $6,000');
      expect(allText(fuelRow)).toContain('Unlocks: Fuel Tanker');

      // Failed offers stay listed with a Retry button.
      const failedRow = offerRows.find((row) => row.dataset.contractId === 'sea_delivery')!;
      expect(failedRow.className).toContain('is-failed');
      expect(failedRow.dataset.status).toBe('failed');
      const retryButton = findAll(failedRow, 'contract-accept-btn')[0]!;
      expect(retryButton.textContent).toBe('Retry');
      expect(retryButton.dataset.action).toBe('retry');

      const acceptButton = findAll(fuelRow, 'contract-accept-btn')[0]!;
      expect(acceptButton.tagName).toBe('BUTTON');
      expect(acceptButton.type).toBe('button');
      expect(acceptButton.textContent).toBe('Accept');
      expect(acceptButton.dataset.action).toBe('accept');
      expect(acceptButton.dataset.contractId).toBe('fuel_run');
      expect(acceptButton.attributes['aria-label']).toBe('Accept contract: Fuel Run');

      // Completed contracts are listed by name.
      const completedRows = findAll(root, 'contract-done');
      expect(completedRows).toHaveLength(1);
      expect(completedRows[0]!.dataset).toMatchObject({ contractId: 'rail_haul', status: 'completed' });
      expect(completedRows[0]!.textContent).toBe('Rail Haul');
      expect(allText(root)).toContain('Completed contracts');
    });
  });

  test('accept and retry buttons send the contract id to onAccept only', () => {
    withFakeDocument((root) => {
      const accepted: string[] = [];
      const panel = new ContractsPanel({ onAccept: (contractId) => accepted.push(contractId) });
      const contracts = sampleContracts();
      const before = JSON.stringify(contracts);
      panel.update({ contracts, day: 34 });
      panel.mount(root);

      const buttons = findAll(root, 'contract-accept-btn');
      expect(buttons).toHaveLength(4);
      buttons.find((button) => button.dataset.contractId === 'fuel_run')!.click();
      buttons.find((button) => button.dataset.contractId === 'sea_delivery')!.click();
      buttons.find((button) => button.dataset.contractId === 'chem_run')!.click();
      expect(accepted).toEqual(['fuel_run', 'sea_delivery', 'chem_run']);
      // Clicking never mutates the contract data passed in.
      expect(JSON.stringify(contracts)).toBe(before);
    });
  });

  test('skips identical renders, refreshes on day and progress changes, and unmounts cleanly', () => {
    withFakeDocument((root) => {
      const panel = new ContractsPanel();
      const contracts = sampleContracts();
      panel.update({ contracts, day: 34 });
      panel.mount(root);
      const countAfterMount = panel.getRenderCount();
      const activeRow = findAll(root, 'contract-active')[0]!;
      const detailBefore = activeRow.children[1]!.textContent;

      // Same day and same progress: render count rises but the DOM is not rebuilt.
      panel.update({ contracts, day: 34 });
      expect(panel.getRenderCount()).toBe(countAfterMount + 1);
      expect(findAll(root, 'contract-active')[0]).toBe(activeRow);

      // A new day updates days left and seconds left.
      panel.update({ contracts, day: 35 });
      expect(panel.getDay()).toBe(35);
      const activeAfterDay = findAll(root, 'contract-active')[0]!;
      expect(activeAfterDay).not.toBe(activeRow);
      expect(activeAfterDay.dataset.daysLeft).toBe('10');
      expect(activeAfterDay.dataset.secondsLeft).toBe('20');
      expect(activeAfterDay.children[1]!.textContent).not.toBe(detailBefore);
      expect(activeAfterDay.children[1]!.textContent).toContain('10 days left, 20 s at 1x');

      // Delivery progress changes the row and its signature.
      const progressed: ContractState = {
        ...contracts,
        active: [{ id: 'starter_contract', acceptedDay: 30, deadlineDay: 45, delivered: 2 }],
      };
      panel.update({ contracts: progressed, day: 35 });
      const activeProgress = findAll(root, 'contract-active')[0]!;
      expect(activeProgress.dataset.delivered).toBe('2');
      expect(activeProgress.children[0]!.textContent).toBe('First Grain Run — 2/3 units');

      panel.unmount();
      expect(root.children).toHaveLength(0);
      panel.update({ contracts: progressed, day: 36 });
      expect(root.children).toHaveLength(0);

      // Mounting again renders the current data.
      panel.mount(root);
      expect(findAll(root, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 36');
      expect(panel.getView().active[0]).toMatchObject({ delivered: 2, daysLeft: 9 });
    });
  });

  test('validates update input and starts with an empty day-zero view', () => {
    withFakeDocument((root) => {
      const panel = new ContractsPanel();
      expect(panel.getView().day).toBe(0);
      expect(panel.getView().offers).toHaveLength(CONTRACT_DEFINITIONS.length);
      expect(() => panel.update(null as never)).toThrow(TypeError);
      expect(() => panel.update({ contracts: 'bad' as never })).toThrow(TypeError);
      expect(() => panel.update({ day: Number.POSITIVE_INFINITY })).toThrow(TypeError);
      expect(() => panel.update({ definitions: 'bad' as never })).toThrow(TypeError);

      panel.update({});
      panel.mount(root);
      expect(findAll(root, 'contract-active')).toHaveLength(0);
      expect(allText(root)).toContain('No active contracts. Accept an offer below.');
      expect(findAll(root, 'contract-offer')).toHaveLength(CONTRACT_DEFINITIONS.length);
      expect(() => panel.mount(null as never)).toThrow(TypeError);
    });
  });

  test('renders contract names and descriptions as plain text, never as HTML', () => {
    withFakeDocument((root) => {
      const markup = '<img src=x onerror="window.__contractsXss=1">';
      const definitions: ContractDefinition[] = [
        {
          id: 'markup_active',
          name: `Run ${markup}`,
          description: `Active <script>alert("active")</script>`,
          goal: 'cargo',
          cargo: 'grain',
          amount: 2,
          deadlineDays: 5,
          reward: 1_500,
          unlock: 'fuel_tanker',
        },
        {
          id: 'markup_offer',
          name: `Offer ${markup}`,
          description: `Offer <b>bold</b>`,
          goal: 'sea_deliveries',
          cargo: null,
          amount: 4,
          deadlineDays: 10,
          reward: 3_000,
          unlock: null,
        },
      ];
      const panel = new ContractsPanel();
      panel.update({
        contracts: {
          version: 1,
          active: [{ id: 'markup_active', acceptedDay: 1, deadlineDay: 6, delivered: 1 }],
          completed: [],
          failed: ['markup_offer'],
        },
        day: 2,
        definitions,
      });
      panel.mount(root);

      const activeRow = findAll(root, 'contract-active')[0]!;
      expect(activeRow.children[0]!.textContent).toBe(`Run ${markup} — 1/2 units`);
      expect(activeRow.children[1]!.textContent).toContain('Reward: $1,500');
      expect(activeRow.children[1]!.textContent).toContain('Unlocks: Fuel Tanker');
      expect(activeRow.children).toHaveLength(2);

      const offerRow = findAll(root, 'contract-offer')[0]!;
      expect(offerRow.children[0]!.textContent).toBe(`Offer ${markup} — Sea deliveries: 4 deliveries`);
      expect(offerRow.children[1]!.textContent).toContain('Offer <b>bold</b>');
      const button = findAll(offerRow, 'contract-accept-btn')[0]!;
      expect(button.textContent).toBe('Retry');
      expect(button.attributes['aria-label']).toBe(`Retry contract: Offer ${markup}`);
      expect(offerRow.children).toHaveLength(3);

      // No element was created from the markup, and no HTML string reached the DOM.
      const tags = collectTags(root);
      expect(tags).toContain('BUTTON');
      expect(tags).not.toContain('IMG');
      expect(tags).not.toContain('SCRIPT');
      expect(tags).not.toContain('B');
      expect(collectHtmlWrites(root)).toEqual([]);
      expect((globalThis as { __contractsXss?: unknown }).__contractsXss).toBeUndefined();
    });
  });
});

interface HudSetup {
  doc: FakeDocument;
  win: FakeWindow;
  host: FakeElement;
  title: FakeElement;
  body: FakeElement;
  close: FakeElement;
  buttons: Record<string, FakeElement>;
}

function setupHud(): HudSetup {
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
  const buttons: Record<string, FakeElement> = {};
  for (const id of HUD_ALL_PANEL_IDS) {
    const button = doc.add(`btn-${id}`, 'button', 'panel-button');
    button.dataset.panel = id;
    buttons[id] = button;
    doc.panelButtons.push(button);
  }
  return { doc, win, host, title, body, close, buttons };
}

// Wire the real Contracts panel into a real HudShell, with the same hooks main.ts passes:
// a state getter (sim.state can be replaced by a load) and a guarded runner (errorBoundary.run).
function mountLiveContracts(initial: { day: number; contracts?: ContractState }) {
  const dom = setupHud();
  const shell = createHudShell();
  const boundary = createErrorBoundary({ notify: () => {}, log: () => {} });
  let current = initial;
  const wiring = wireContractsPanel({
    shell,
    getState: () => current,
    run: (label, fn) => boundary.run(label, fn),
  });
  return {
    ...dom,
    shell,
    boundary,
    wiring,
    // Mirrors sim.state: a tick mutates the object in place, a load replaces the object.
    get state() {
      return current;
    },
    setState(next: { day: number; contracts?: ContractState }) {
      current = next;
    },
  };
}

describe('ECO-014 Contracts panel in the live HUD shell', () => {
  test('keeps the original panel lists and adds contracts as an economy HUD panel', () => {
    expect(HUD_PANEL_IDS).toEqual(['fleet', 'routes', 'buy', 'alerts', 'view']);
    expect(HUD_EXTRA_PANEL_IDS).toEqual(['finance', 'rivals']);
    expect(HUD_ECONOMY_PANEL_IDS).toEqual(['contracts']);
    expect(HUD_ALL_PANEL_IDS).toEqual(['fleet', 'routes', 'buy', 'alerts', 'view', 'finance', 'rivals', 'contracts']);
    expect(isHudPanelId('contracts')).toBe(true);
    expect(isHudPanelId('missing')).toBe(false);
    expect(HUD_PANEL_TITLES.contracts).toBe('Contracts');
    expect(HUD_PANEL_HOTKEYS.contracts).toBe('KeyT');
    expect(HUD_PANEL_KEY_LABELS.contracts).toBe('T');
    // Every HUD panel hotkey and key label stays unique.
    const hotkeys = HUD_ALL_PANEL_IDS.map((id) => HUD_PANEL_HOTKEYS[id]);
    expect(new Set(hotkeys).size).toBe(HUD_ALL_PANEL_IDS.length);
    const labels = HUD_ALL_PANEL_IDS.map((id) => HUD_PANEL_KEY_LABELS[id]);
    expect(new Set(labels).size).toBe(HUD_ALL_PANEL_IDS.length);
    expect(HUD_PANEL_HOTKEYS['fleet' as keyof typeof HUD_PANEL_HOTKEYS]).toBe('KeyF');
    expect(HUD_PANEL_KEY_LABELS['alerts' as keyof typeof HUD_PANEL_KEY_LABELS]).toBe('N');
  });

  test('button, hotkey and Escape open, close and reuse one live Contracts panel', () => {
    const ctx = mountLiveContracts({ day: 34, contracts: sampleContracts() });
    expect(ctx.shell.isOpen()).toBe(false);
    expect(ctx.wiring.getPanel()).toBeNull();

    // The shell wires the Contracts button (data-panel="contracts") to the registered panel.
    expect(ctx.buttons.contracts.getAttribute('aria-controls')).toBe('hud-host');
    ctx.buttons.contracts.click();
    expect(ctx.shell.isOpen()).toBe(true);
    expect(ctx.shell.getActivePanel()).toBe('contracts');
    expect(ctx.host.dataset.panel).toBe('contracts');
    expect(ctx.title.textContent).toBe('Contracts');
    expect(ctx.buttons.contracts.getAttribute('aria-expanded')).toBe('true');
    expect(ctx.buttons.contracts.classList.contains('active')).toBe(true);

    const panel = ctx.wiring.getPanel();
    expect(panel).not.toBeNull();
    expect(findAll(ctx.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 34');
    expect(findAll(ctx.body, 'contracts-summary')[0]!.textContent).toBe('1 active · 4 offers · 1 completed');
    expect(findAll(ctx.body, 'contract-active')).toHaveLength(1);
    expect(findAll(ctx.body, 'contract-offer')).toHaveLength(4);

    // Escape closes the panel, clears the host body and returns focus to the button.
    const escape = ctx.win.dispatchKey('Escape');
    expect(escape.prevented).toBe(true);
    expect(ctx.shell.isOpen()).toBe(false);
    expect(ctx.body.children).toHaveLength(0);
    expect(ctx.buttons.contracts.focusCount).toBe(1);
    expect(ctx.buttons.contracts.getAttribute('aria-expanded')).toBe('false');

    // The KeyT hotkey toggles the same panel; a blocked overlay (save, onboarding) ignores it.
    expect(ctx.wiring.handleHotkey(false)).toBe(true);
    expect(ctx.shell.getActivePanel()).toBe('contracts');
    expect(ctx.wiring.getPanel()).toBe(panel);
    expect(findAll(ctx.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 34');
    expect(ctx.wiring.handleHotkey(true)).toBe(false);
    expect(ctx.shell.getActivePanel()).toBe('contracts');
    expect(ctx.wiring.handleHotkey(false)).toBe(false);
    expect(ctx.shell.isOpen()).toBe(false);
    expect(ctx.shell.getActivePanel()).toBeNull();
  });

  test('Accept and Retry buttons mutate the live game state and refresh the panel at once', () => {
    const ctx = mountLiveContracts({ day: 34, contracts: sampleContracts() });
    ctx.buttons.contracts.click();

    // Accept a fresh offer: the contract starts on the current day and becomes active.
    const fuelRow = findAll(ctx.body, 'contract-offer').find((row) => row.dataset.contractId === 'fuel_run')!;
    const acceptFuel = findAll(fuelRow, 'contract-accept-btn')[0]!;
    expect(acceptFuel.textContent).toBe('Accept');
    acceptFuel.click();
    expect(ctx.state.contracts?.active).toEqual([
      { id: 'starter_contract', acceptedDay: 30, deadlineDay: 45, delivered: 1 },
      { id: 'fuel_run', acceptedDay: 34, deadlineDay: 184, delivered: 0 },
    ]);
    expect(findAll(ctx.body, 'contract-active').map((row) => row.dataset.contractId)).toEqual([
      'starter_contract',
      'fuel_run',
    ]);
    expect(findAll(ctx.body, 'contract-offer').some((row) => row.dataset.contractId === 'fuel_run')).toBe(false);
    expect(findAll(ctx.body, 'contracts-summary')[0]!.textContent).toBe('2 active · 3 offers · 1 completed');
    expect(ctx.boundary.failures).toBe(0);

    // Retry a failed contract: the same button accepts it again from the current day.
    const seaRow = findAll(ctx.body, 'contract-offer').find((row) => row.dataset.contractId === 'sea_delivery')!;
    expect(seaRow.dataset.status).toBe('failed');
    const retrySea = findAll(seaRow, 'contract-accept-btn')[0]!;
    expect(retrySea.textContent).toBe('Retry');
    retrySea.click();
    expect(ctx.state.contracts?.active.find((contract) => contract.id === 'sea_delivery')).toEqual({
      id: 'sea_delivery',
      acceptedDay: 34,
      deadlineDay: 64,
      delivered: 0,
    });
    expect(findAll(ctx.body, 'contract-offer').some((row) => row.dataset.contractId === 'sea_delivery')).toBe(false);
    expect(findAll(ctx.body, 'contracts-summary')[0]!.textContent).toBe('3 active · 2 offers · 1 completed');

    // A stale click on the removed Fuel Run button is guarded: the boundary reports the error,
    // the click does not throw and the contract state stays as it was.
    const before = JSON.stringify(ctx.state.contracts);
    expect(() => acceptFuel.click()).not.toThrow();
    expect(JSON.stringify(ctx.state.contracts)).toBe(before);
    expect(ctx.boundary.failures).toBe(1);
    expect(ctx.boundary.reports).toBe(1);
    expect(findAll(ctx.body, 'contract-active')).toHaveLength(3);
  });

  test('frame refresh keeps the open panel live at the throttled cadence', () => {
    const ctx = mountLiveContracts({
      day: 30,
      contracts: {
        version: 1,
        active: [{ id: 'starter_contract', acceptedDay: 30, deadlineDay: 45, delivered: 0 }],
        completed: [],
        failed: [],
      },
    });
    // Before the panel opens there is nothing to refresh.
    expect(ctx.wiring.refreshFrame(0)).toBe(false);
    ctx.buttons.contracts.click();
    expect(findAll(ctx.body, 'contract-active')[0]!.dataset.daysLeft).toBe('15');

    // First frame tick updates the panel; a tick inside the interval is skipped.
    expect(CONTRACTS_PANEL_REFRESH_MS).toBe(500);
    expect(ctx.wiring.refreshFrame(1000)).toBe(true);
    ctx.state.day = 31;
    expect(ctx.wiring.refreshFrame(1200)).toBe(false);
    expect(findAll(ctx.body, 'contract-active')[0]!.dataset.daysLeft).toBe('15');

    // After the interval the day rollover shows: days left and 2-second-day seconds left.
    expect(ctx.wiring.refreshFrame(1000 + CONTRACTS_PANEL_REFRESH_MS)).toBe(true);
    expect(findAll(ctx.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 31');
    const dayRow = findAll(ctx.body, 'contract-active')[0]!;
    expect(dayRow.dataset.daysLeft).toBe('14');
    expect(dayRow.dataset.secondsLeft).toBe('28');

    // Live delivery progress during the simulation tick shows on the next refresh.
    ctx.state.contracts = {
      version: 1,
      active: [{ id: 'starter_contract', acceptedDay: 30, deadlineDay: 45, delivered: 2 }],
      completed: [],
      failed: [],
    };
    expect(ctx.wiring.refreshFrame(1000 + 2 * CONTRACTS_PANEL_REFRESH_MS)).toBe(true);
    expect(findAll(ctx.body, 'contract-active')[0]!.children[0]!.textContent).toBe('First Grain Run — 2/3 units');

    // A closed panel is never refreshed and its body stays empty.
    expect(ctx.wiring.handleHotkey(false)).toBe(false);
    expect(ctx.wiring.refreshFrame(10_000)).toBe(false);
    expect(ctx.body.children).toHaveLength(0);
    expect(ctx.boundary.failures).toBe(0);
  });

  test('refreshAfterLoad and Accept follow a replaced state object after a load', () => {
    const initial: { day: number; contracts?: ContractState } = { day: 10 };
    const ctx = mountLiveContracts(initial);
    expect(buildContractsPanelUpdate(ctx.state)).toEqual({
      contracts: { version: 1, active: [], completed: [], failed: [] },
      day: 10,
    });

    // Closed panel: a load does not open it.
    ctx.wiring.refreshAfterLoad();
    expect(ctx.shell.isOpen()).toBe(false);

    ctx.buttons.contracts.click();
    expect(findAll(ctx.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 10');
    expect(findAll(ctx.body, 'contract-offer')).toHaveLength(CONTRACT_DEFINITIONS.length);

    // A load replaces the state object (Simulation.loadState assigns ctx.state = state).
    // The active panel must show the loaded data, not the pre-load object.
    const loaded: { day: number; contracts?: ContractState } = {
      day: 12,
      contracts: {
        version: 1,
        active: [{ id: 'starter_contract', acceptedDay: 12, deadlineDay: 27, delivered: 1 }],
        completed: ['rail_haul'],
        failed: [],
      },
    };
    ctx.setState(loaded);
    ctx.wiring.refreshAfterLoad();
    expect(ctx.shell.getActivePanel()).toBe('contracts');
    expect(findAll(ctx.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 12');
    const activeRow = findAll(ctx.body, 'contract-active')[0]!;
    expect(activeRow.dataset.contractId).toBe('starter_contract');
    expect(activeRow.dataset.delivered).toBe('1');
    expect(activeRow.dataset.daysLeft).toBe('15');
    expect(findAll(ctx.body, 'contract-done')).toHaveLength(1);

    // Accept writes into the loaded state object; the pre-load object stays untouched.
    const fuelRow = findAll(ctx.body, 'contract-offer').find((row) => row.dataset.contractId === 'fuel_run')!;
    findAll(fuelRow, 'contract-accept-btn')[0]!.click();
    expect(loaded.contracts?.active).toEqual([
      { id: 'starter_contract', acceptedDay: 12, deadlineDay: 27, delivered: 1 },
      { id: 'fuel_run', acceptedDay: 12, deadlineDay: 162, delivered: 0 },
    ]);
    expect(initial).toEqual({ day: 10 });
    expect(ctx.state).toBe(loaded);
    expect(findAll(ctx.body, 'contract-active').map((row) => row.dataset.contractId)).toEqual([
      'starter_contract',
      'fuel_run',
    ]);
    expect(findAll(ctx.body, 'contracts-summary')[0]!.textContent).toBe('2 active · 3 offers · 1 completed');
    expect(ctx.boundary.failures).toBe(0);

    // A second load (a new object again) is picked up by the frame refresh as well.
    const reloaded: { day: number; contracts?: ContractState } = {
      day: 20,
      contracts: {
        version: 1,
        active: [{ id: 'starter_contract', acceptedDay: 20, deadlineDay: 35, delivered: 2 }],
        completed: [],
        failed: [],
      },
    };
    ctx.setState(reloaded);
    expect(ctx.wiring.refreshFrame(2000)).toBe(true);
    expect(findAll(ctx.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 20');
    expect(findAll(ctx.body, 'contract-active')[0]!.dataset.delivered).toBe('2');
    expect(findAll(ctx.body, 'contract-active')[0]!.dataset.daysLeft).toBe('15');
    expect(initial).toEqual({ day: 10 });
    expect(loaded.contracts?.active).toHaveLength(2);
  });

  test('follows the live Simulation state across loadState, like main.ts getState: () => sim.state', () => {
    const dom = setupHud();
    const shell = createHudShell();
    const boundary = createErrorBoundary({ notify: () => {}, log: () => {} });
    const sim = Simulation.newGame(11);
    sim.state.day = 5;
    const wiring = wireContractsPanel({
      shell,
      getState: () => sim.state,
      run: (label, fn) => boundary.run(label, fn),
    });
    dom.buttons.contracts.click();
    expect(findAll(dom.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 5');

    // Simulation.loadState replaces the state object, as New game, Load and slot import do.
    const source = Simulation.newGame(12);
    source.state.day = 40;
    const before = sim.state;
    sim.loadState(source.state);
    expect(sim.state).not.toBe(before);

    wiring.refreshAfterLoad();
    expect(findAll(dom.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 40');
    const fuelRow = findAll(dom.body, 'contract-offer').find((row) => row.dataset.contractId === 'fuel_run')!;
    findAll(fuelRow, 'contract-accept-btn')[0]!.click();
    expect(sim.state.contracts?.active).toEqual([
      { id: 'fuel_run', acceptedDay: 40, deadlineDay: 190, delivered: 0 },
    ]);
    expect(before.contracts).toBeUndefined();
    expect(boundary.failures).toBe(0);
  });

  test('a failing state getter is caught by the guard and refreshFrame returns false', () => {
    const dom = setupHud();
    const shell = createHudShell();
    const boundary = createErrorBoundary({ notify: () => {}, log: () => {} });
    const live = { day: 7 };
    let broken = false;
    const wiring = wireContractsPanel({
      shell,
      getState: () => {
        if (broken) throw new Error('state unavailable');
        return live;
      },
      run: (label, fn) => boundary.run(label, fn),
    });
    dom.buttons.contracts.click();
    expect(findAll(dom.body, 'contracts-heading')[0]!.textContent).toBe('Contracts · Day 7');
    broken = true;
    expect(wiring.refreshFrame(1000)).toBe(false);
    expect(boundary.failures).toBe(1);
    // The throttle still applies after the failed refresh.
    expect(wiring.refreshFrame(1100)).toBe(false);
    expect(boundary.failures).toBe(1);
  });

  test('rejects a missing shell, getter, state or invalid refresh interval', () => {
    const shell = { registerPanel: () => undefined, getActivePanel: () => null, open: () => false, toggle: () => false };
    expect(() => wireContractsPanel(null as never)).toThrow(TypeError);
    expect(() => wireContractsPanel({ shell: null as never, getState: () => ({ day: 0 }) })).toThrow(TypeError);
    expect(() => wireContractsPanel({ shell, getState: null as never })).toThrow(TypeError);
    expect(() => wireContractsPanel({ shell, getState: () => ({ day: 0 }), refreshMs: -1 })).toThrow(TypeError);
    expect(() => wireContractsPanel({ shell, getState: () => ({ day: 0 }), refreshMs: Number.NaN })).toThrow(TypeError);

    // A getter that stops returning a state object fails with a TypeError when the panel opens.
    let renderer: ((body: HTMLElement) => void | (() => void)) | null = null;
    const capture = {
      registerPanel: (
        _panelId: 'contracts',
        fn: (body: HTMLElement) => void | (() => void),
      ): unknown => {
        renderer = fn;
      },
      getActivePanel: () => 'contracts',
      open: () => true,
      toggle: () => true,
    };
    const bad = wireContractsPanel({ shell: capture, getState: () => null as never });
    expect(() => renderer!(new FakeElement('DIV') as unknown as HTMLElement)).toThrow(TypeError);
    expect(bad.getPanel()?.getRenderCount()).toBe(0);
  });
});

describe('ECO-014 Contracts button in index.html', () => {
  test('index.html adds a Contracts button without touching the five-button panel bar', () => {
    const html = read('../../index.html');
    expect(html).toContain('id="btn-contracts" data-panel="contracts" aria-pressed="false"');
    expect(html).toContain('title="Contracts: offers, progress and deadlines (T)">Contracts</button>');
    const barStart = html.indexOf('id="panel-bar"');
    const barEnd = html.indexOf('id="road-panel"', barStart);
    expect(barStart).toBeGreaterThan(-1);
    expect(barEnd).toBeGreaterThan(barStart);
    const panelBar = html.slice(barStart, barEnd);
    expect((panelBar.match(/<button/g) ?? []).length).toBe(5);
    for (const id of HUD_PANEL_IDS) {
      expect(panelBar).toContain(`data-panel="${id}"`);
    }
    expect(panelBar).not.toContain('contracts');
    // Existing help and finance copy stay untouched.
    expect(html).toContain('F, L, V, N, O and G open panels.');
    expect(html).toContain('G: finance.');
  });
});
