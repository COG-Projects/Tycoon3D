import type { UiPanel } from './contracts';
import { createActions, type SimActions, type SimulationHost } from '../sim/core/actions';
import type {
  EventBus,
  GameEvent,
  GameEventType,
  GameEventListener,
  TypedGameEventListener,
} from '../sim/core/events';
import { getLiveTruckView } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';
import type {
  GameState,
  LoadCondition,
  OrderStatus,
  TileCoord,
  TruckOrder,
  TruckProfit,
  TruckState,
} from '../sim/types';

// Seams between the HTML interface and the simulation (FND-010).
// Panels read frozen narrow snapshots, listen to typed events, and send changes through
// the FND-004 action port. They never write to simulation state.

export type UiTileView = Readonly<TileCoord>;

export interface UiCargoView {
  readonly typeId: string;
  readonly amount: number;
}

export interface UiOrderView {
  readonly id: number;
  readonly stopId: number;
  readonly tile: UiTileView;
  readonly load: LoadCondition;
  readonly status: OrderStatus;
  readonly ghostTicks: number;
  readonly label: string;
  readonly detail: string;
}

export interface UiTruckView {
  readonly id: number;
  readonly name: string;
  readonly typeId: string;
  readonly tile: UiTileView;
  readonly status: TruckState['status'];
  readonly cargo: UiCargoView | null;
  readonly currentOrder: number;
  readonly orderCount: number;
  readonly alert: string | null;
  readonly trips: number;
  readonly incomeTotal: number;
  readonly runningCostTotal: number;
  readonly orders: readonly UiOrderView[];
}

export interface UiCompanyView {
  readonly id: number;
  readonly name: string;
  readonly cash: number;
  readonly debt: number;
  readonly stats: Readonly<Record<string, number>>;
}

export interface UiCounts {
  readonly industries: number;
  readonly depots: number;
  readonly stations: number;
  readonly towns: number;
  readonly vehicles: number;
  readonly routes: number;
}

export interface UiStateSnapshot {
  readonly seed: number;
  readonly mapSize: number;
  readonly day: number;
  readonly tickInDay: number;
  readonly money: number;
  readonly buildSpend: number;
  readonly roadVersion: number;
  readonly structureVersion: number;
  readonly graphVersion: number;
  readonly company: UiCompanyView;
  readonly truck: UiTruckView | null;
  readonly profit: Readonly<TruckProfit> | null;
  readonly counts: UiCounts;
}

// The slice of GameState that the interface can read. Money, date, company, truck and
// counts only; roads, terrain, ledger and fleet internals stay out of the UI seam.
export type UiReadableState = Pick<
  GameState,
  | 'seed'
  | 'mapSize'
  | 'day'
  | 'tickInDay'
  | 'money'
  | 'buildSpend'
  | 'company'
  | 'truck'
  | 'industries'
  | 'depots'
  | 'stations'
  | 'towns'
  | 'vehicles'
  | 'routes'
>;

export interface UiStateSource {
  readonly state: UiReadableState;
  readonly roadVersion?: number;
  readonly structureVersion?: number;
  readonly graphVersion?: number;
  describeOrder?(order: TruckOrder): { label: string; detail: string };
  getTruckProfit?(truck: TruckState): TruckProfit;
}

export interface UiStateReader {
  snapshot(): UiStateSnapshot;
}

function copyStats(stats: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  const copy: Record<string, number> = {};
  for (const key of Object.keys(stats)) copy[key] = stats[key];
  return Object.freeze(copy);
}

function copyTile(tile: TileCoord): UiTileView {
  return Object.freeze({ x: tile.x, y: tile.y });
}

function copyProfit(profit: TruckProfit): Readonly<TruckProfit> {
  return Object.freeze({
    trips: profit.trips,
    incomePerTrip: profit.incomePerTrip,
    incomePerMinute: profit.incomePerMinute,
    runningCostPerMinute: profit.runningCostPerMinute,
    netPerMinute: profit.netPerMinute,
    investedTotal: profit.investedTotal,
    paybackMinutes: profit.paybackMinutes,
    paidBack: profit.paidBack,
  });
}

// Read one fresh, deep-frozen snapshot. Later simulation changes never change an old snapshot.
export function readUiState(source: UiStateSource): UiStateSnapshot {
  const s = source.state;
  const company: UiCompanyView = Object.freeze({
    id: s.company.id,
    name: s.company.name,
    cash: s.company.cash,
    debt: s.company.debt,
    stats: copyStats(s.company.stats),
  });

  let truck: UiTruckView | null = null;
  let profit: Readonly<TruckProfit> | null = null;
  const t = getLiveTruckView(s as GameState);
  if (t) {
    const orders: UiOrderView[] = [];
    for (const order of t.orders) {
      const view = source.describeOrder
        ? source.describeOrder(order)
        : { label: `#${order.id}`, detail: '' };
      orders.push(
        Object.freeze({
          id: order.id,
          stopId: order.stopId,
          tile: copyTile(order.tile),
          load: order.load,
          status: order.status,
          ghostTicks: order.ghostTicks,
          label: view.label,
          detail: view.detail,
        }),
      );
    }
    truck = Object.freeze({
      id: t.id,
      name: t.name,
      typeId: t.typeId,
      tile: copyTile(t.tile),
      status: t.status,
      cargo: t.cargo
        ? Object.freeze({ typeId: t.cargo.typeId, amount: t.cargo.amount })
        : null,
      currentOrder: t.currentOrder,
      orderCount: t.orders.length,
      alert: t.alert,
      trips: t.trips,
      incomeTotal: t.incomeTotal,
      runningCostTotal: t.runningCostTotal,
      orders: Object.freeze(orders),
    });
    if (source.getTruckProfit) profit = copyProfit(source.getTruckProfit(t));
  }

  const counts: UiCounts = Object.freeze({
    industries: s.industries.length,
    depots: s.depots.length,
    stations: s.stations.length,
    towns: s.towns.length,
    vehicles: s.vehicles.length,
    routes: s.routes.length,
  });

  return Object.freeze({
    seed: s.seed,
    mapSize: s.mapSize,
    day: s.day,
    tickInDay: s.tickInDay,
    money: s.money,
    buildSpend: s.buildSpend,
    roadVersion: source.roadVersion ?? 0,
    structureVersion: source.structureVersion ?? 0,
    graphVersion: source.graphVersion ?? 0,
    company,
    truck,
    profit,
    counts,
  });
}

export function createUiStateReader(source: UiStateSource): UiStateReader {
  return Object.freeze({
    snapshot: (): UiStateSnapshot => readUiState(source),
  });
}

// The action methods a UI may call. tick() and the event bus are not part of the UI port.
export const UI_ACTION_METHODS = [
  'checkRoad',
  'checkRoadLine',
  'checkDepot',
  'checkStation',
  'checkBuyTruck',
  'buildRoadLine',
  'removeRoadLine',
  'buildRoad',
  'removeRoad',
  'buildDepot',
  'buildStation',
  'bulldoze',
  'buyTruck',
  'addOrderAt',
  'removeOrder',
  'moveOrder',
  'setOrderLoad',
  'toggleOrderLoad',
  'clearOrders',
  'dispatch',
] as const;

export type UiActionMethod = (typeof UI_ACTION_METHODS)[number];
export type UiActionPort = Readonly<Pick<SimActions, UiActionMethod>>;

export function createUiActionPort(actions: UiActionPort): UiActionPort {
  const port: Record<string, unknown> = {};
  for (const name of UI_ACTION_METHODS) {
    const method = actions[name];
    if (typeof method !== 'function') {
      throw new TypeError(`Missing simulation action method: ${name}.`);
    }
    port[name] = (method as (...args: unknown[]) => unknown).bind(actions);
  }
  return Object.freeze(port) as unknown as UiActionPort;
}

export type UiEventSource = Pick<EventBus, 'subscribe' | 'listenerCount'>;

export interface UiEventPort {
  subscribe(listener: GameEventListener): () => void;
  subscribe<K extends GameEventType>(type: K, listener: TypedGameEventListener<K>): () => void;
  listenerCount(type?: GameEventType): number;
  readonly activeSubscriptions: number;
  dispose(): void;
}

function subscribeTyped(
  source: UiEventSource,
  type: GameEventType,
  listener: (event: GameEvent) => void,
): () => void {
  const typed = source.subscribe as unknown as (
    eventType: GameEventType,
    typedListener: (event: GameEvent) => void,
  ) => () => void;
  return typed.call(source, type, listener);
}

export function createUiEventPort(source: UiEventSource): UiEventPort {
  const stops = new Set<() => void>();
  let disposed = false;

  const track = (stop: () => void): (() => void) => {
    let active = true;
    const off = (): void => {
      if (!active) return;
      active = false;
      stops.delete(off);
      stop();
    };
    stops.add(off);
    return off;
  };

  function subscribe(listener: GameEventListener): () => void;
  function subscribe<K extends GameEventType>(type: K, listener: TypedGameEventListener<K>): () => void;
  function subscribe(first: GameEventType | GameEventListener, second?: unknown): () => void {
    if (disposed) throw new Error('UI event port is disposed.');
    if (typeof first === 'string') {
      if (typeof second !== 'function') {
        throw new TypeError('An event listener function is required.');
      }
      return track(subscribeTyped(source, first, second as (event: GameEvent) => void));
    }
    return track(source.subscribe(first));
  }

  return {
    subscribe,
    listenerCount(type?: GameEventType): number {
      return source.listenerCount(type);
    },
    get activeSubscriptions(): number {
      return stops.size;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const off of [...stops]) off();
      stops.clear();
    },
  };
}

export interface UiPanelRegistryOptions {
  onError?: (error: unknown, panel: UiPanel) => void;
}

export interface UiPanelRegistry {
  readonly size: number;
  register(panel: UiPanel): () => void;
  unregister(id: string): boolean;
  has(id: string): boolean;
  get(id: string): UiPanel | undefined;
  ids(): string[];
  mount(root: HTMLElement): void;
  update(snapshot: UiStateSnapshot): void;
  unmount(): void;
  dispose(): void;
}

export function createUiPanelRegistry(options: UiPanelRegistryOptions = {}): UiPanelRegistry {
  const panels = new Map<string, UiPanel>();
  const mounted = new Set<string>();
  let root: HTMLElement | null = null;
  let disposed = false;

  const report = (error: unknown, panel: UiPanel): void => {
    if (options.onError) {
      try {
        options.onError(error, panel);
      } catch {
        // The error reporter must not stop the other panels.
      }
      return;
    }
    console.error(`UI panel failed for ${panel.id}:`, error);
  };

  const call = (panel: UiPanel, fn: () => void): void => {
    try {
      fn();
    } catch (error) {
      report(error, panel);
    }
  };

  const mountPanel = (panel: UiPanel): void => {
    if (!root || mounted.has(panel.id) || disposed) return;
    mounted.add(panel.id);
    if (panel.mount) {
      const target = root;
      call(panel, () => panel.mount!(target));
    }
  };

  const unmountPanel = (panel: UiPanel): void => {
    if (!mounted.has(panel.id)) return;
    mounted.delete(panel.id);
    if (panel.unmount) call(panel, () => panel.unmount!());
  };

  const unregister = (id: string): boolean => {
    const panel = panels.get(id);
    if (!panel) return false;
    unmountPanel(panel);
    panels.delete(id);
    return true;
  };

  return {
    get size(): number {
      return panels.size;
    },
    register(panel: UiPanel): () => void {
      if (disposed) throw new Error('UI panel registry is disposed.');
      if (!panel || typeof panel.id !== 'string' || panel.id.length === 0) {
        throw new TypeError('A UI panel needs a non-empty id.');
      }
      if (panels.has(panel.id)) throw new Error(`UI panel already registered: ${panel.id}.`);
      panels.set(panel.id, panel);
      mountPanel(panel);
      return (): void => {
        if (panels.get(panel.id) === panel) unregister(panel.id);
      };
    },
    unregister,
    has(id: string): boolean {
      return panels.has(id);
    },
    get(id: string): UiPanel | undefined {
      return panels.get(id);
    },
    ids(): string[] {
      return [...panels.keys()];
    },
    mount(nextRoot: HTMLElement): void {
      if (disposed) return;
      root = nextRoot;
      for (const panel of panels.values()) mountPanel(panel);
    },
    update(snapshot: UiStateSnapshot): void {
      for (const panel of panels.values()) {
        if (panel.update) call(panel, () => panel.update!(snapshot));
      }
    },
    unmount(): void {
      for (const panel of [...panels.values()].reverse()) unmountPanel(panel);
    },
    dispose(): void {
      if (disposed) return;
      for (const panel of [...panels.values()].reverse()) unmountPanel(panel);
      panels.clear();
      mounted.clear();
      root = null;
      disposed = true;
    },
  };
}

export interface UiSeamOptions {
  actions?: SimActions;
  events?: EventBus;
  onPanelError?: (error: unknown, panel: UiPanel) => void;
}

export interface UiSeam {
  readonly state: UiStateReader;
  readonly events: UiEventPort;
  readonly actions: UiActionPort;
  readonly panels: UiPanelRegistry;
  dispose(): void;
}

function actionsFromStateSource(source: UiStateSource): SimActions {
  const host = source as UiStateSource & Partial<SimulationHost>;
  if (
    typeof host.roadVersion !== 'number' ||
    typeof host.structureVersion !== 'number' ||
    typeof host.graphVersion !== 'number'
  ) {
    throw new Error(
      'createUiSeam needs options.actions for a state source without version accessors.',
    );
  }
  return createActions(host as unknown as SimulationHost);
}

const uiSeamCache = new WeakMap<object, UiSeam>();

function buildUiSeam(source: UiStateSource, options: UiSeamOptions, cacheKey?: object): UiSeam {
  const seamActions = options.actions ?? actionsFromStateSource(source);
  const events = createUiEventPort(options.events ?? seamActions.events);
  const panels = createUiPanelRegistry({ onError: options.onPanelError });
  const state = createUiStateReader(source);
  const actions = createUiActionPort(seamActions);
  let disposed = false;

  const seam: UiSeam = {
    state,
    events,
    actions,
    panels,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      events.dispose();
      panels.dispose();
      if (cacheKey && uiSeamCache.get(cacheKey) === seam) uiSeamCache.delete(cacheKey);
    },
  };
  return seam;
}

export function createUiSeam(source: UiStateSource, options: UiSeamOptions = {}): UiSeam {
  return buildUiSeam(source, options);
}

// One seam per live simulation, so all HUD panels share the same snapshot reader and event feed.
export function getUiSeam(sim: Simulation, options: UiSeamOptions = {}): UiSeam {
  const cached = uiSeamCache.get(sim);
  if (cached) return cached;
  const seam = buildUiSeam(sim, options, sim);
  uiSeamCache.set(sim, seam);
  return seam;
}
