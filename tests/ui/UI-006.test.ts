import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RAIL_VEHICLE_TYPES } from '../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  TransportKind,
} from '../../src/data/vehicles/types';
import type { UnlockState } from '../../src/sim/fleet/types';
import { createUnlockState, createVehicleRegistry } from '../../src/sim/unlocks/registry';
import { advanceMilestone } from '../../src/sim/unlocks/state';
import {
  DEALERSHIP_DEPOT_KINDS,
  DEALERSHIP_NEEDS_DEPOT,
  DEALERSHIP_TABS,
  DealershipCardsPanel,
  DealershipPanel,
  buildDealershipView,
  createDealershipPanel,
  depotHintFor,
  errorNamesDepotKind,
  humanizeDepotKinds,
  normalizeDealershipBuyError,
  type ConsistBuilderState,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
} from '../../src/ui/panels/dealership';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const testPlane: PlaneVehicleType = {
  id: 'sky_test',
  name: 'Sky Test',
  description: 'Synthetic feeder aircraft for dealership tests.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 7,
  reliability: 0.86,
  capacity: 12,
  speedTilesPerSec: 3.5,
  range: 32,
  minAirport: 'airstrip',
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 10 }], contract: null },
};

const testBoat: BoatVehicleType = {
  id: 'barge_test',
  name: 'Barge Test',
  description: 'Synthetic river barge for dealership tests.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4.5,
  reliability: 0.87,
  capacity: 30,
  speedTilesPerSec: 1.8,
  draft: 0,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x8a5a36,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [{ stat: 'routes', atLeast: 5 }], contract: null },
};

const REGISTRY = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  testPlane,
  testBoat,
]);

// Minimal fake DOM, matching the VEH-004 dealership tests.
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
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

class FakeElement {
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  title = '';
  type = '';
  disabled = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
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

  matches(selector: string): boolean {
    if (selector === 'button[data-action]') {
      return this.tagName === 'BUTTON' && this.dataset.action !== undefined;
    }
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  click(): void {
    if (this.disabled) return;
    const event: FakeEvent = { type: 'click', target: this, currentTarget: this };
    let node: FakeElement | null = this;
    while (node) {
      event.currentTarget = node;
      for (const listener of [...node.listeners]) {
        if (listener.type === 'click') listener.fn(event);
      }
      node = node.parent;
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

function all(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function byClass(root: FakeElement, className: string): FakeElement[] {
  return all(root).filter((node) => node.classList.contains(className));
}

function one(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  expect(found.length).toBe(1);
  return found[0];
}

function cardEl(root: FakeElement, typeId: string): FakeElement {
  const found = byClass(root, 'dealership-card').find((node) => node.dataset.typeId === typeId);
  if (!found) throw new Error(`No card ${typeId}`);
  return found;
}

function buttonEl(
  root: FakeElement,
  action: string,
  opts: { typeId?: string; index?: string; transport?: string } = {},
): FakeElement {
  const found = all(root).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      node.dataset.action === action &&
      (opts.typeId === undefined || node.dataset.typeId === opts.typeId) &&
      (opts.index === undefined || node.dataset.index === opts.index) &&
      (opts.transport === undefined || node.dataset.transport === opts.transport),
  );
  if (!found) throw new Error(`No button ${action}`);
  return found;
}

function currentPanel(root: FakeElement): FakeElement {
  expect(root.children.length).toBe(1);
  return root.children[0];
}

function makeReadyToBuyPanel(
  registry = REGISTRY,
): {
  panel: DealershipPanel;
  root: FakeElement;
  buys: DealershipBuyRequest[];
  tabs: TransportKind[];
  consists: ConsistBuilderState[];
  setOutcome: (outcome: DealershipBuyOutcome | undefined) => void;
  unlock: UnlockState;
} {
  const buys: DealershipBuyRequest[] = [];
  const tabs: TransportKind[] = [];
  const consists: ConsistBuilderState[] = [];
  let currentOutcome: DealershipBuyOutcome | undefined;
  const panel = new DealershipPanel({
    onBuy: (request) => {
      buys.push(request);
      return currentOutcome;
    },
    onTabChange: (transport) => {
      tabs.push(transport);
    },
    onConsistChange: (builder) => {
      consists.push(builder);
    },
  });
  const root = fakeEl();
  panel.mount(root);
  const unlock = advanceMilestone(
    advanceMilestone(createUnlockState(), 'routes', 10),
    'vehiclesOwned',
    4,
  );
  panel.update({ unlockState: unlock, year: 2000, registry });
  return {
    panel,
    root,
    buys,
    tabs,
    consists,
    setOutcome: (outcome) => {
      currentOutcome = outcome;
    },
    unlock,
  };
}

describe('UI-006 dealership UI', () => {
  test('shows transport tabs, available and locked vehicles, stats and unlock needs', () => {
    const panel = createDealershipPanel();
    expect(panel).toBeInstanceOf(DealershipPanel);
    expect(panel.id).toBe('dealership');
    const root = fakeEl();
    panel.mount(root);
    expect(root.children).toHaveLength(0);

    panel.update({
      unlockState: createUnlockState(),
      year: 2000,
      registry: REGISTRY,
    });

    // The dealership opens on the Truck tab with all four transport tabs visible.
    expect(currentPanel(root).classList.contains('dealership-panel')).toBe(true);
    const tabButtons = byClass(currentPanel(root), 'dealership-tab');
    expect(tabButtons.map((node) => node.dataset.transport)).toEqual([
      'truck',
      'train',
      'plane',
      'boat',
    ]);
    expect(tabButtons.map((node) => node.textContent)).toEqual([
      'Truck (1/12)',
      'Train (6/22)',
      'Plane (0/1)',
      'Boat (0/1)',
    ]);
    expect(DEALERSHIP_TABS).toEqual(['truck', 'train', 'plane', 'boat']);
    expect(panel.getTab()).toBe('truck');

    // Available vehicles come first, with stats and the depot hint.
    const cards = byClass(currentPanel(root), 'dealership-card');
    expect(cards[0].dataset.typeId).toBe('small_truck');
    expect(cards[0].classList.contains('available')).toBe(true);
    expect(cards[1].dataset.typeId).toBe('city_van');
    expect(cards[1].classList.contains('locked')).toBe(true);

    const small = cardEl(currentPanel(root), 'small_truck');
    expect(one(small, 'dealership-card-name').textContent).toBe('Small Truck');
    expect(byClass(small, 'dealership-stat').map((node) => node.textContent)).toEqual([
      'Capacity: 10',
      'Top speed: 2.2 tiles/s',
      'Hill: 2',
      'Purchase cost: $3,000',
      'Running cost: $2/day',
      'Reliability: 90%',
      'Cargo classes: general, bulk, chilled',
    ]);
    expect(one(small, 'dealership-depot-hint').textContent).toBe('Needs a road depot.');
    expect(byClass(small, 'dealership-unlock')).toHaveLength(0);
    expect(buttonEl(small, 'buy', { typeId: 'small_truck' }).disabled).toBe(false);

    // Locked vehicles show the year, milestone progress, contract and exact remaining needs.
    const cityVan = cardEl(currentPanel(root), 'city_van');
    expect(cityVan.classList.contains('locked')).toBe(true);
    expect(one(cityVan, 'dealership-unlock-title').textContent).toBe('Locked');
    expect(one(cityVan, 'dealership-unlock-year').textContent).toBe('Year 2000 (met: year 2000)');
    expect(byClass(cityVan, 'dealership-milestone').map((node) => node.textContent)).toEqual([
      'deliveries: 0/1 (1 more needed)',
    ]);
    expect(byClass(cityVan, 'dealership-need').map((node) => node.textContent)).toEqual([
      'deliveries: 0/1 (1 more needed)',
    ]);
    expect(buttonEl(cityVan, 'buy', { typeId: 'city_van' }).disabled).toBe(true);

    // Plane and boat tabs show locked cards with their mode stats and unlock needs.
    buttonEl(currentPanel(root), 'tab', { transport: 'plane' }).click();
    expect(panel.getTab()).toBe('plane');
    const planeCard = cardEl(currentPanel(root), 'sky_test');
    expect(planeCard.classList.contains('locked')).toBe(true);
    expect(byClass(planeCard, 'dealership-stat').map((node) => node.textContent)).toContain(
      'Range: 32 tiles',
    );
    expect(byClass(planeCard, 'dealership-need').map((node) => node.textContent)).toEqual([
      'routes: 0/10 (10 more needed)',
    ]);
    expect(one(planeCard, 'dealership-depot-hint').textContent).toBe('Needs a hangar.');

    buttonEl(currentPanel(root), 'tab', { transport: 'boat' }).click();
    expect(panel.getTab()).toBe('boat');
    const boatCard = cardEl(currentPanel(root), 'barge_test');
    expect(boatCard.classList.contains('locked')).toBe(true);
    expect(byClass(boatCard, 'dealership-stat').map((node) => node.textContent)).toContain(
      'Draft: 0 (shore)',
    );
    expect(byClass(boatCard, 'dealership-need').map((node) => node.textContent)).toEqual([
      'routes: 0/5 (5 more needed)',
    ]);
    expect(one(boatCard, 'dealership-depot-hint').textContent).toBe('Needs a boatyard.');

    expect(panel.getView()?.transport).toBe('boat');
    panel.unmount();
    expect(root.children).toHaveLength(0);
  });

  test('buying calls the action and every error names the needed depot kind', () => {
    const { panel, root, buys, tabs, consists, setOutcome } = makeReadyToBuyPanel();

    // Truck buy calls onBuy with the exact request; success clears any message.
    buttonEl(currentPanel(root), 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toEqual([{ transport: 'truck', typeId: 'small_truck' }]);
    expect(byClass(currentPanel(root), 'dealership-message')).toHaveLength(0);
    expect(panel.getMessage()).toBeNull();

    // Raw action errors with underscore depot kinds are cleaned up.
    setOutcome({ ok: false, error: 'Buying a truck needs a road_depot.' });
    buttonEl(currentPanel(root), 'buy', { typeId: 'small_truck' }).click();
    expect(buys).toHaveLength(2);
    expect(one(currentPanel(root), 'dealership-message').textContent).toBe(
      'Buying a truck needs a road depot.',
    );
    expect(panel.getMessage()).toEqual({
      kind: 'error',
      text: 'Buying a truck needs a road depot.',
    });

    // Errors that do not mention the needed depot kind get the depot hint appended.
    setOutcome({ ok: false, error: 'No depot is available.' });
    buttonEl(currentPanel(root), 'buy', { typeId: 'small_truck' }).click();
    expect(one(currentPanel(root), 'dealership-message').textContent).toBe(
      'No depot is available. Needs a road depot.',
    );
    expect(one(currentPanel(root), 'dealership-message').classList.contains('error')).toBe(true);

    setOutcome({ ok: false });
    buttonEl(currentPanel(root), 'buy', { typeId: 'small_truck' }).click();
    expect(panel.getMessage()?.text).toBe('Purchase failed. Needs a road depot.');
    expect(panel.getMessage()?.text).toContain('road depot');

    // A success clears the message again.
    setOutcome({ ok: true });
    buttonEl(currentPanel(root), 'buy', { typeId: 'small_truck' }).click();
    expect(panel.getMessage()).toBeNull();
    expect(byClass(currentPanel(root), 'dealership-message')).toHaveLength(0);

    // Plane tab: error names the hangar.
    buttonEl(currentPanel(root), 'tab', { transport: 'plane' }).click();
    expect(tabs).toEqual(['plane']);
    buttonEl(currentPanel(root), 'buy', { typeId: 'sky_test' }).click();
    expect(buys.at(-1)).toEqual({ transport: 'plane', typeId: 'sky_test' });
    setOutcome({ ok: false, error: 'Depot 2 is a boatyard.' });
    buttonEl(currentPanel(root), 'buy', { typeId: 'sky_test' }).click();
    expect(panel.getMessage()?.text).toBe('Depot 2 is a boatyard. Needs a hangar.');
    setOutcome({ ok: false, error: 'Buying a plane needs a hangar.' });
    buttonEl(currentPanel(root), 'buy', { typeId: 'sky_test' }).click();
    expect(panel.getMessage()?.text).toBe('Buying a plane needs a hangar.');

    // Boat tab: error names the boatyard.
    buttonEl(currentPanel(root), 'tab', { transport: 'boat' }).click();
    expect(tabs).toEqual(['plane', 'boat']);
    buttonEl(currentPanel(root), 'buy', { typeId: 'barge_test' }).click();
    expect(buys.at(-1)).toEqual({ transport: 'boat', typeId: 'barge_test' });
    setOutcome({ ok: false, error: 'No shipyard on this shore.' });
    buttonEl(currentPanel(root), 'buy', { typeId: 'barge_test' }).click();
    expect(panel.getMessage()?.text).toBe('No shipyard on this shore. Needs a boatyard.');
    setOutcome({ ok: false, error: 'Buying a boat needs a boatyard.' });
    buttonEl(currentPanel(root), 'buy', { typeId: 'barge_test' }).click();
    expect(panel.getMessage()?.text).toBe('Buying a boat needs a boatyard.');

    // Train tab is a consist builder; buying calls the action with the consist and
    // errors name the rail depot.
    buttonEl(currentPanel(root), 'tab', { transport: 'train' }).click();
    expect(tabs).toEqual(['plane', 'boat', 'train']);
    buttonEl(currentPanel(root), 'select-loco', { typeId: 'yard_shunter' }).click();
    expect(panel.getConsist()).toEqual({ locoTypeId: 'yard_shunter', wagonTypeIds: [] });
    expect(consists).toHaveLength(1);
    buttonEl(currentPanel(root), 'add-wagon', { typeId: 'open_wagon' }).click();
    expect(panel.getConsist()).toEqual({
      locoTypeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon'],
    });
    expect(consists).toHaveLength(2);
    one(currentPanel(root), 'dealership-buy-consist').click();
    expect(buys.at(-1)).toEqual({
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon'],
    });
    setOutcome({
      ok: false,
      error: 'Buying a train needs a rail_depot; depot 1 is a road_depot.',
    });
    one(currentPanel(root), 'dealership-buy-consist').click();
    expect(one(currentPanel(root), 'dealership-message').textContent).toBe(
      'Buying a train needs a rail depot; depot 1 is a road depot.',
    );
    setOutcome({ ok: false, error: 'Not enough money for a train.' });
    one(currentPanel(root), 'dealership-buy-consist').click();
    expect(panel.getMessage()?.text).toBe('Not enough money for a train. Needs a rail depot.');
    expect(panel.getConsist().wagonTypeIds).toEqual(['open_wagon']);

    // Direct buy on the train tab buys the built consist and normalizes the error.
    setOutcome({ ok: false, error: 'No depot.' });
    panel.buy('open_wagon');
    expect(buys.at(-1)).toEqual({
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon'],
    });
    expect(panel.getMessage()?.text).toBe('No depot. Needs a rail depot.');
    setOutcome({ ok: false, error: 'No rail depot is open.' });
    panel.buy();
    expect(panel.getMessage()?.text).toBe('No rail depot is open.');
  });

  test('missing, throwing and error-less buy actions still report the depot kind', () => {
    const root = fakeEl();
    const bare = new DealershipPanel();
    bare.mount(root);
    bare.update({ unlockState: createUnlockState(), year: 2000, registry: REGISTRY });
    buttonEl(currentPanel(root), 'buy', { typeId: 'small_truck' }).click();
    expect(one(currentPanel(root), 'dealership-message').textContent).toBe(
      'No buy action is connected. Needs a road depot.',
    );
    expect(bare.getMessage()).toEqual({
      kind: 'error',
      text: 'No buy action is connected. Needs a road depot.',
    });
    bare.unmount();

    const throwRoot = fakeEl();
    let calls = 0;
    const thrower = new DealershipPanel({
      onBuy: () => {
        calls += 1;
        throw new Error('boom');
      },
    });
    thrower.mount(throwRoot);
    thrower.update({ unlockState: createUnlockState(), year: 2000, registry: REGISTRY });
    buttonEl(currentPanel(throwRoot), 'buy', { typeId: 'small_truck' }).click();
    expect(calls).toBe(1);
    expect(one(currentPanel(throwRoot), 'dealership-message').textContent).toBe(
      'boom. Needs a road depot.',
    );
    thrower.unmount();

    const blankRoot = fakeEl();
    const blank = new DealershipPanel({ onBuy: () => ({ ok: false, error: '   ' }) });
    blank.mount(blankRoot);
    blank.update({ unlockState: createUnlockState(), year: 2000, registry: REGISTRY });
    buttonEl(currentPanel(blankRoot), 'buy', { typeId: 'small_truck' }).click();
    expect(blank.getMessage()?.text).toBe('Purchase failed. Needs a road depot.');
    blank.unmount();
  });

  test('error helpers name each depot kind and the panel source stays UI-only', () => {
    expect(DEALERSHIP_DEPOT_KINDS).toEqual({
      truck: 'road_depot',
      train: 'rail_depot',
      plane: 'hangar',
      boat: 'boatyard',
    });
    expect(DEALERSHIP_NEEDS_DEPOT).toEqual({
      truck: 'Needs a road depot.',
      train: 'Needs a rail depot.',
      plane: 'Needs a hangar.',
      boat: 'Needs a boatyard.',
    });
    expect(depotHintFor('truck')).toBe('Needs a road depot.');
    expect(depotHintFor('train')).toBe('Needs a rail depot.');
    expect(depotHintFor('plane')).toBe('Needs a hangar.');
    expect(depotHintFor('boat')).toBe('Needs a boatyard.');

    expect(humanizeDepotKinds('needs a road_depot, not rail_depot')).toBe(
      'needs a road depot, not rail depot',
    );
    expect(humanizeDepotKinds('hangar and boatyard stay')).toBe('hangar and boatyard stay');
    expect(errorNamesDepotKind('truck', 'Needs a road_depot.')).toBe(true);
    expect(errorNamesDepotKind('truck', 'Needs a road depot.')).toBe(true);
    expect(errorNamesDepotKind('truck', 'Needs a hangar.')).toBe(false);
    expect(errorNamesDepotKind('plane', 'Needs a hangar.')).toBe(true);
    expect(errorNamesDepotKind('boat', 'Needs a boatyard.')).toBe(true);
    expect(errorNamesDepotKind('train', 'Needs a rail depot.')).toBe(true);

    expect(normalizeDealershipBuyError('truck', 'Not enough money')).toBe(
      'Not enough money. Needs a road depot.',
    );
    expect(normalizeDealershipBuyError('truck', 'No depot is available.')).toBe(
      'No depot is available. Needs a road depot.',
    );
    expect(normalizeDealershipBuyError('truck', 'Needs a road_depot.')).toBe(
      'Needs a road depot.',
    );
    expect(normalizeDealershipBuyError('truck', 'Needs a road depot.')).toBe(
      'Needs a road depot.',
    );
    expect(normalizeDealershipBuyError('train', 'Buying a train needs a rail_depot.')).toBe(
      'Buying a train needs a rail depot.',
    );
    expect(normalizeDealershipBuyError('train', 'Depot is a hangar.')).toBe(
      'Depot is a hangar. Needs a rail depot.',
    );
    expect(normalizeDealershipBuyError('plane', 'No airport slot.')).toBe(
      'No airport slot. Needs a hangar.',
    );
    expect(normalizeDealershipBuyError('plane', 'Needs a hangar.')).toBe('Needs a hangar.');
    expect(normalizeDealershipBuyError('boat', 'Not enough money')).toBe(
      'Not enough money. Needs a boatyard.',
    );
    expect(normalizeDealershipBuyError('boat', 'Needs a boatyard.')).toBe('Needs a boatyard.');
    expect(normalizeDealershipBuyError('truck', '')).toBe('Purchase failed. Needs a road depot.');
    expect(normalizeDealershipBuyError('truck', undefined)).toBe(
      'Purchase failed. Needs a road depot.',
    );
    expect(normalizeDealershipBuyError('truck', null)).toBe(
      'Purchase failed. Needs a road depot.',
    );
    expect(normalizeDealershipBuyError('truck', '   ')).toBe(
      'Purchase failed. Needs a road depot.',
    );

    // Re-exported card builders stay available from this module.
    expect(DealershipCardsPanel).toBeDefined();
    expect(typeof buildDealershipView).toBe('function');

    const source = read('../../src/ui/panels/dealership.ts');
    expect(source).not.toMatch(/from\s+['"]three['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*\/render\//);
    expect(source).not.toMatch(/\bbuyVehicle\s*\(/);
    expect(source).not.toMatch(/from\s+['"][^'"]*simulation/);
    expect(source).toContain("from './dealershipCards'");
    expect(source).toContain('normalizeDealershipBuyError');
    expect(source).toContain('DEALERSHIP_NEEDS_DEPOT');
    expect(source).not.toMatch(/innerHTML/);
  });
});
