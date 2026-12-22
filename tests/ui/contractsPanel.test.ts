import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CONTRACT_DEFINITIONS, type ContractDefinition } from '../../src/data/economy/contracts';
import type { ContractState } from '../../src/sim/economy/contracts';
import {
  HUD_ALL_PANEL_IDS,
  HUD_ECONOMY_PANEL_IDS,
  HUD_EXTRA_PANEL_IDS,
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_IDS,
  HUD_PANEL_KEY_LABELS,
  HUD_PANEL_TITLES,
  isHudPanelId,
} from '../../src/ui/panels/hudShell';
import {
  ContractsPanel,
  SECONDS_PER_GAME_DAY,
  buildContractsPanelView,
  contractDeadlineSeconds,
  contractUnitLabel,
  formatContractDeadline,
  formatCount,
  formatUnlockName,
} from '../../src/ui/panels/contractsPanel';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  type = '';
  title = '';
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName;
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

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  click(): void {
    for (const listener of this.listeners.get('click') ?? []) {
      listener({ target: this } as unknown as Event);
    }
  }
}

function withFakeDocument<T>(fn: (root: FakeElement) => T): T {
  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
  });
  try {
    return fn(new FakeElement('DIV'));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete (globalThis as { document?: unknown }).document;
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
});

describe('ECO-014 Contracts panel HUD wiring', () => {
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

  test('main.ts registers the Contracts panel, hotkey, load refresh and frame refresh', () => {
    const main = read('../../src/main.ts');
    expect(main).toContain("import { ContractsPanel } from './ui/panels/contractsPanel';");
    expect(main).toContain("import { acceptGameContract, getGameContractState } from './sim/economy/contracts';");
    expect(main).toContain("hudShell.registerPanel('contracts', (body) => {");
    expect(main).toContain('acceptGameContract(sim.state, contractId);');
    expect(main).toContain("errorBoundary.run('contracts.accept', () => {");
    expect(main).toContain('getGameContractState(state)');
    expect(main).toContain("contractsPanel?.update(buildContractsPanelUpdate(sim.state));");
    expect(main).toContain("case 'KeyT':");
    expect(main).toContain("hudShell?.toggle('contracts');");
    expect(main).toContain("if (hudShell?.getActivePanel() === 'contracts') hudShell.open('contracts');");
    expect(main).toContain("errorBoundary.run('frame.contracts', () => {");
    expect(main).toContain("if (hudShell?.getActivePanel() !== 'contracts' || !contractsPanel) return;");
    expect(main).toContain('contractsPanel.update(buildContractsPanelUpdate(sim.state));');
    expect(main).not.toMatch(/innerHTML/);
  });

  test('panel source stays DOM-safe with no innerHTML or HTML strings', () => {
    const source = read('../../src/ui/panels/contractsPanel.ts');
    expect(source).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
    expect(source).not.toMatch(/eval\(|new Function/);
    expect(source).toContain("readonly id = 'contracts';");
    expect(source).toContain("document.createElement(tag)");
  });
});
