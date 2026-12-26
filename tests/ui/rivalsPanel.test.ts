import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createRivalCompany } from '../../src/sim/rivals/company';
import {
  buildLiveLeaderboardCompanies,
  buildLiveMarketShare,
  buildLiveRivalsView,
} from '../../src/sim/rivals/leaderboard';
import {
  createRivalMarketState,
  recordMarketDelivery,
  type RivalMarketState,
} from '../../src/sim/rivals/market';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, LedgerEntry } from '../../src/sim/types';
import {
  HUD_EXTRA_PANEL_IDS,
  HUD_PANEL_HOTKEYS,
  HUD_PANEL_IDS,
  HUD_PANEL_KEY_LABELS,
  HUD_PANEL_TITLES,
  isHudPanelId,
} from '../../src/ui/panels/hudShell';
import {
  RivalsPanel,
  formatMarketShareLine,
  formatSharePercent,
} from '../../src/ui/panels/rivals';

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

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  readonly dataset: Record<string, string> = {};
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

function ledgerEntry(id: number, category: string, amount: number): LedgerEntry {
  return { id, day: 0, category, amount, refId: null, note: category };
}

function liveState(): GameState {
  const sim = Simulation.newGame(7);
  const state = sim.state;
  state.day = 3;
  state.company.name = 'Player Co';
  state.company.debt = 5_000;
  state.money = 40_000;
  state.ledger = [
    ledgerEntry(state.nextId++, 'road_build', -10_000),
    ledgerEntry(state.nextId++, 'delivery', 11_200),
  ];

  const north = createRivalCompany({ id: 2, name: 'Rival North', startingCash: 60_000 });
  north.ledger = [
    ledgerEntry(north.nextId++, 'delivery', 2_500),
    ledgerEntry(north.nextId++, 'running_cost', -1_300),
  ];
  const south = createRivalCompany({
    id: 3,
    name: 'Rival South',
    startingCash: 30_000,
    startingDebt: 1_000,
  });
  south.ledger = [
    ledgerEntry(south.nextId++, 'delivery', 500),
    ledgerEntry(south.nextId++, 'running_cost', -800),
  ];
  state.rivals = [north, south];

  let market: RivalMarketState = createRivalMarketState(
    [
      { id: 1, name: 'Player Co', isPlayer: true },
      { id: 2, name: 'Rival North', isPlayer: false },
      { id: 3, name: 'Rival South', isPlayer: false },
    ],
    {
      day: 3,
      regions: [{ id: 'r1', name: 'Region 1', minX: 0, minY: 0, maxX: 100, maxY: 100 }],
    },
  );
  market = recordMarketDelivery(market, { companyId: 1, cargoId: 'grain', regionId: 'r1', units: 300 });
  market = recordMarketDelivery(market, { companyId: 2, cargoId: 'grain', regionId: 'r1', units: 300 });
  market = recordMarketDelivery(market, { companyId: 1, cargoId: 'coal', regionId: 'r1', units: 200 });
  market = recordMarketDelivery(market, { companyId: 3, cargoId: 'coal', regionId: 'r1', units: 800 });
  market.awards.push(
    {
      contractId: 'c1',
      companyId: 2,
      price: 1_000,
      deliveryDays: 5,
      awardedDay: 0,
      status: 'completed',
      resolvedDay: 4,
    },
    {
      contractId: 'c2',
      companyId: 1,
      price: 1_000,
      deliveryDays: 5,
      awardedDay: 1,
      status: 'active',
      resolvedDay: null,
    },
    {
      contractId: 'c3',
      companyId: 3,
      price: 900,
      deliveryDays: 4,
      awardedDay: 2,
      status: 'failed',
      resolvedDay: 3,
    },
  );
  state.rivalMarket = market;
  return state;
}

describe('RIV-015 live rivals data', () => {
  test('ranks the player and every rival with live value, profit, cargo and contracts', () => {
    const state = liveState();
    const companies = buildLiveLeaderboardCompanies(state);
    expect(companies.map((company) => [company.id, company.name, company.isPlayer])).toEqual([
      [1, 'Player Co', true],
      [2, 'Rival North', false],
      [3, 'Rival South', false],
    ]);
    // Value uses ECO-003: cash + infrastructure build spend - debt.
    expect(companies.map((company) => company.infrastructure)).toEqual([10_000, 0, 0]);
    expect(companies.map((company) => company.profit)).toEqual([1_200, 1_200, -300]);
    expect(companies.map((company) => company.cargoDelivered)).toEqual([500, 300, 800]);
    expect(companies.map((company) => company.contractsCompleted)).toEqual([0, 1, 0]);

    const view = buildLiveRivalsView(state);
    expect(view.day).toBe(3);
    expect(view.leaderboards.value.entries.map((entry) => [entry.companyId, entry.value, entry.rank])).toEqual([
      [2, 60_000, 1],
      [1, 45_000, 2],
      [3, 29_000, 3],
    ]);
    expect(view.leaderboards.profit.entries.map((entry) => [entry.companyId, entry.profit, entry.rank, entry.tied])).toEqual([
      [1, 1_200, 1, true],
      [2, 1_200, 1, true],
      [3, -300, 3, false],
    ]);
    expect(view.leaderboards.cargo.entries.map((entry) => [entry.companyId, entry.cargoDelivered, entry.rank])).toEqual([
      [3, 800, 1],
      [1, 500, 2],
      [2, 300, 3],
    ]);
    expect(view.leaderboards.contracts.entries.map((entry) => [entry.companyId, entry.contractsCompleted, entry.rank, entry.tied])).toEqual([
      [2, 1, 1, false],
      [1, 0, 2, true],
      [3, 0, 2, true],
    ]);
  });

  test('builds market share by cargo for each company with zero-unit companies included', () => {
    const state = liveState();
    const share = buildLiveMarketShare(state);
    expect(share.map((cargo) => [cargo.cargoId, cargo.totalUnits])).toEqual([
      ['coal', 1_000],
      ['grain', 600],
    ]);
    const coal = share[0]!;
    expect(coal.rows.map((row) => [row.companyId, row.companyName, row.isPlayer, row.units, row.sharePercent])).toEqual([
      [3, 'Rival South', false, 800, 80],
      [1, 'Player Co', true, 200, 20],
      [2, 'Rival North', false, 0, 0],
    ]);
    const grain = share[1]!;
    expect(grain.rows.map((row) => [row.companyId, row.units, row.sharePercent])).toEqual([
      [1, 300, 50],
      [2, 300, 50],
      [3, 0, 0],
    ]);
  });

  test('handles a game state without rivals or a market state', () => {
    const state = Simulation.newGame(11).state;
    const view = buildLiveRivalsView(state);
    expect(view.companies).toHaveLength(1);
    expect(view.companies[0]!.isPlayer).toBe(true);
    expect(view.leaderboards.value.entries).toHaveLength(1);
    expect(view.marketShare).toEqual([]);
  });
});

describe('RIV-015 Rivals panel market share and day refresh', () => {
  test('formats share rows and shows every company for each cargo', () => {
    expect(formatSharePercent(50)).toBe('50%');
    expect(formatSharePercent(60.606)).toBe('60.61%');
    expect(formatMarketShareLine({ companyName: 'Rival South', units: 800, sharePercent: 80 })).toBe(
      'Rival South — 800 units (80%)',
    );

    const state = liveState();
    const view = buildLiveRivalsView(state);
    const panel = new RivalsPanel();
    panel.update({
      leaderboards: view.leaderboards,
      marketShare: view.marketShare,
      day: view.day,
    });
    expect(panel.getView()?.day).toBe(3);
    expect(panel.getMarketShare()).toHaveLength(2);

    withFakeDocument((root) => {
      panel.mount(root as unknown as HTMLElement);
      expect(root.children).toHaveLength(6);
      expect(root.children[0]!.textContent).toBe('Rivals · Day 3');
      const section = root.children[5]!;
      expect(section.className).toBe('rivals-market-share');
      expect(section.children[0]!.className).toBe('rivals-market-heading');
      expect(section.children[0]!.textContent).toBe('Market share by cargo');
      expect(section.children).toHaveLength(3);

      const coal = section.children[1]!;
      expect(coal.className).toBe('rivals-market-cargo');
      expect(coal.dataset.cargoId).toBe('coal');
      expect(coal.children[0]!.textContent).toBe('Coal');
      expect(coal.children.slice(1).map((row) => row.dataset.companyId)).toEqual(['3', '1', '2']);
      expect(coal.children[1]!.textContent).toBe('Rival South — 800 units (80%)');
      expect(coal.children[2]!.className).toContain('is-player');
      expect(coal.children[3]!.textContent).toBe('Rival North — 0 units (0%)');

      const grain = section.children[2]!;
      expect(grain.dataset.cargoId).toBe('grain');
      expect(grain.children.slice(1).map((row) => row.dataset.companyId)).toEqual(['1', '2', '3']);
      expect(grain.children[1]!.textContent).toBe('Player Co — 300 units (50%)');

      // Same day and same data does not rebuild the DOM or count as a refresh.
      const sectionBefore = root.children[5];
      const rendersBefore = panel.getRenderCount();
      expect(panel.getRefreshCount()).toBe(1);
      panel.update({
        leaderboards: view.leaderboards,
        marketShare: view.marketShare,
        day: 3,
      });
      expect(panel.getRenderCount()).toBe(rendersBefore + 1);
      expect(panel.getRefreshCount()).toBe(1);
      expect(root.children[5]).toBe(sectionBefore);

      // A day rollover refreshes the panel even when the numbers did not change.
      panel.update({
        leaderboards: view.leaderboards,
        marketShare: view.marketShare,
        day: 4,
      });
      expect(panel.getRefreshCount()).toBe(2);
      expect(root.children[5]).not.toBe(sectionBefore);
      expect(root.children[0]!.textContent).toBe('Rivals · Day 4');
      expect(panel.getView()?.day).toBe(4);
    });
  });

  test('keeps the old five-block layout when market share is omitted and validates new fields', () => {
    const state = liveState();
    const view = buildLiveRivalsView(state);
    const panel = new RivalsPanel();
    expect(() => panel.update({ leaderboards: view.leaderboards, marketShare: null as never })).toThrow();
    expect(() => panel.update({ leaderboards: view.leaderboards, day: Number.NaN })).toThrow();
    expect(() =>
      panel.update({
        leaderboards: view.leaderboards,
        marketShare: [{ cargoId: 'coal', cargoName: 'Coal', rows: [{ companyId: 1 }] }] as never,
      }),
    ).toThrow();
    withFakeDocument((root) => {
      panel.update({ leaderboards: view.leaderboards });
      panel.mount(root as unknown as HTMLElement);
      expect(root.children).toHaveLength(5);
      expect(panel.getMarketShare()).toEqual([]);
      expect(panel.getDay()).toBeNull();
    });
  });

  test('market share section shows an empty message when no cargo was delivered', () => {
    const state = Simulation.newGame(13).state;
    const view = buildLiveRivalsView(state);
    const panel = new RivalsPanel();
    panel.update({ leaderboards: view.leaderboards, marketShare: view.marketShare, day: view.day });
    withFakeDocument((root) => {
      panel.mount(root as unknown as HTMLElement);
      expect(root.children).toHaveLength(6);
      const empty = root.children[5]!.children[1]!;
      expect(empty.className).toBe('rivals-market-empty');
      expect(empty.textContent).toBe('No cargo delivered yet.');
    });
  });
});

describe('RIV-015 Rivals mount and refresh wiring', () => {
  const html = read('../../index.html');
  const main = readMainWithWiring();

  test('adds the Rivals panel to the HUD shell without changing the original five panels', () => {
    expect([...HUD_PANEL_IDS]).toEqual(['fleet', 'routes', 'buy', 'alerts', 'view']);
    expect([...HUD_EXTRA_PANEL_IDS]).toEqual(['finance', 'rivals']);
    expect(isHudPanelId('rivals')).toBe(true);
    expect(HUD_PANEL_TITLES.rivals).toBe('Rivals');
    expect(HUD_PANEL_HOTKEYS.rivals.length).toBeGreaterThan(0);
    expect(HUD_PANEL_KEY_LABELS.rivals.length).toBe(1);
  });

  test('index.html has a Rivals button that opens the shared panel host', () => {
    expect(html).toContain('id="btn-rivals" data-panel="rivals" aria-pressed="false"');
    expect(html).toContain('title="Rivals leaderboard and market share (J)">Rivals</button>');
    expect(html).toContain('id="hud-host"');
  });

  test('main.ts mounts the live Rivals panel and refreshes it on day rollover only', () => {
    expect(main).toMatch(/import \{ RivalsPanel \} from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/rivals';/);
    expect(main).toMatch(/import \{ buildLiveRivalsView \} from '(?:\.\.\/\.\.\/|\.\/)sim\/rivals\/leaderboard';/);
    expect(main).toContain("hudShell.registerPanel('rivals', (body) => {");
    expect(main).toContain('panel.update(buildRivalsUpdateFor(sim.state));');
    expect(main).toContain("if (hudShell?.getActivePanel() === 'rivals') hudShell.open('rivals');");
    expect(main).toContain("errorBoundary.run('frame.rivals', () => {");
    expect(main).toContain("if (hudShell?.getActivePanel() !== 'rivals' || !rivalsPanel) return;");
    expect(main).toContain('const day = Math.floor(sim.state.day);');
    expect(main).toContain('if (day === lastRivalsDay) return;');
    expect(main).toContain('rivalsPanel.update(buildRivalsUpdateFor(sim.state));');
    expect(main).not.toMatch(/setInterval\([^)]*rivals/i);
    expect(main).not.toMatch(/rivals[^\n]*setInterval/i);
    expect(main).not.toMatch(/innerHTML/);
  });
});
