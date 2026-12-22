import { getOrientation } from '../data/orientation';
import { createActions, type SimActions, type SimulationHost } from '../sim/core/actions';
import type {
  EventBus,
  GameEvent,
  GameEventType,
  GameEventListener,
  TypedGameEventListener,
} from '../sim/core/events';
import { findTruckMirror } from '../sim/fleet/state';
import type { VehicleState } from '../sim/fleet/types';
import type { Simulation } from '../sim/simulation';
import type {
  DepotState,
  GameState,
  IndustryState,
  StationState,
  TileCoord,
  TownBuilding,
  TownState,
} from '../sim/types';
import type { RenderLayer } from './contracts';
import { readVehicleTilePose } from './core/cameraFollow';

// Seams between the renderer layers and the simulation (FND-010).
// Layers read a narrow read-only view, drain frozen simulation events once per frame and
// register in the layer registry. They never write to simulation state.

export type RenderTileView = Readonly<TileCoord>;

export interface RenderTruckPose {
  readonly x: number;
  readonly y: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly from: RenderTileView;
  readonly to: RenderTileView;
  readonly progress: number;
}

export interface RenderTruckView {
  readonly id: number;
  readonly typeId: string;
  readonly tile: RenderTileView;
  readonly cargoTypeId: string | null;
  readonly cargoAmount: number;
  readonly alert: string | null;
  readonly pose: RenderTruckPose | null;
}

export interface RenderCompanyView {
  readonly id: number;
  readonly name: string;
  readonly cash: number;
  readonly debt: number;
  // Saved v8 company livery, validated by the renderer's livery helper.
  readonly livery: unknown;
}

// The slice of GameState that the renderer can read. Money flow, ledger, fleet bookkeeping
// and orders stay out of the render seam.
export type RenderReadableState = Pick<
  GameState,
  | 'seed'
  | 'mapSize'
  | 'heights'
  | 'roads'
  | 'industries'
  | 'depots'
  | 'stations'
  | 'towns'
  | 'vehicles'
  | 'company'
>;

export interface RenderStateSource {
  readonly state: RenderReadableState;
  readonly roadVersion?: number;
  readonly structureVersion?: number;
  readonly graphVersion?: number;
  isDepotActive?(depot: DepotState): boolean;
  isStationActive?(station: StationState): boolean;
  inBounds?(x: number, y: number): boolean;
  hasStructureAt?(x: number, y: number): boolean;
  townBuildingAt?(x: number, y: number): { town: TownState; building: TownBuilding } | null;
  adjacentIndustry?(x: number, y: number): IndustryState | null;
}

export interface RenderStateView {
  readonly seed: number;
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly roads: readonly boolean[];
  readonly roadVersion: number;
  readonly structureVersion: number;
  readonly graphVersion: number;
  readonly industries: readonly IndustryState[];
  readonly depots: readonly DepotState[];
  readonly stations: readonly StationState[];
  readonly towns: readonly TownState[];
  readonly company: RenderCompanyView;
  readonly truck: RenderTruckView | null;
  inBounds(x: number, y: number): boolean;
  hasStructureAt(x: number, y: number): boolean;
  townBuildingAt(x: number, y: number): { town: TownState; building: TownBuilding } | null;
  adjacentIndustry(x: number, y: number): IndustryState | null;
  isDepotActive(depot: DepotState): boolean;
  isStationActive(station: StationState): boolean;
  truckPose(): RenderTruckPose | null;
}

const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function hasRoadIn(state: RenderReadableState, x: number, y: number): boolean {
  const size = state.mapSize;
  return x >= 0 && y >= 0 && x < size && y < size && state.roads[y * size + x] === true;
}

function fallbackHasStructureAt(state: RenderReadableState, x: number, y: number): boolean {
  if (state.industries.some((ind) => ind.tiles.some((t) => t.x === x && t.y === y))) return true;
  if (state.depots.some((d) => d.tile.x === x && d.tile.y === y)) return true;
  return state.stations.some((st) => st.tile.x === x && st.tile.y === y);
}

function fallbackTownBuildingAt(
  state: RenderReadableState,
  x: number,
  y: number,
): { town: TownState; building: TownBuilding } | null {
  for (const town of state.towns) {
    for (const building of town.buildings) {
      if (building.tile.x === x && building.tile.y === y) return { town, building };
    }
  }
  return null;
}

function fallbackAdjacentIndustry(
  state: RenderReadableState,
  x: number,
  y: number,
): IndustryState | null {
  for (const [dx, dy] of NEIGHBOR_OFFSETS) {
    const tx = x + dx;
    const ty = y + dy;
    const ind = state.industries.find((entry) =>
      entry.tiles.some((t) => t.x === tx && t.y === ty),
    );
    if (ind) return ind;
  }
  return null;
}

function fallbackDepotActive(state: RenderReadableState, depot: DepotState): boolean {
  const o = getOrientation(depot.orientation);
  return hasRoadIn(state, depot.tile.x + o.dx, depot.tile.y + o.dy);
}

function fallbackStationActive(state: RenderReadableState, station: StationState): boolean {
  const o = getOrientation(station.orientation);
  return hasRoadIn(state, station.tile.x + o.dx, station.tile.y + o.dy);
}

// The live truck vehicle comes from fleet state (no legacy truck mirror reads).
function readLiveTruck(state: RenderReadableState): VehicleState | null {
  if (!Array.isArray(state.vehicles)) return null;
  return findTruckMirror(state as unknown as GameState);
}

function readTruckPose(source: RenderStateSource): RenderTruckPose | null {
  const truck = readLiveTruck(source.state);
  if (!truck) return null;
  const pose = readVehicleTilePose(truck);
  return Object.freeze({
    x: pose.x,
    y: pose.y,
    dirX: pose.dirX,
    dirY: pose.dirY,
    from: Object.freeze({ x: pose.from.x, y: pose.from.y }),
    to: Object.freeze({ x: pose.to.x, y: pose.to.y }),
    progress: pose.progress,
  });
}

function readTruck(source: RenderStateSource): RenderTruckView | null {
  const t = readLiveTruck(source.state);
  if (!t) return null;
  const cargo = t.units[0]?.cargo ?? null;
  return Object.freeze({
    id: t.id,
    typeId: t.typeId,
    tile: Object.freeze({ x: t.tile.x, y: t.tile.y }),
    cargoTypeId: cargo ? cargo.typeId : null,
    cargoAmount: cargo ? cargo.amount : 0,
    alert: t.alert ?? null,
    pose: readTruckPose(source),
  });
}

function readCompany(source: RenderStateSource): RenderCompanyView {
  const company = source.state.company as {
    readonly id: number;
    readonly name: string;
    readonly cash: number;
    readonly debt: number;
    readonly livery?: unknown;
  };
  return Object.freeze({
    id: company.id,
    name: company.name,
    cash: company.cash,
    debt: company.debt,
    livery: company.livery,
  });
}

// Build the frozen narrow view over a live or fake simulation source. Properties read the
// current values on access, so the view stays live without exposing GameState itself.
export function readRenderState(source: RenderStateSource): RenderStateView {
  const view: RenderStateView = {
    get seed(): number {
      return source.state.seed;
    },
    get mapSize(): number {
      return source.state.mapSize;
    },
    get heights(): readonly number[] {
      return source.state.heights;
    },
    get roads(): readonly boolean[] {
      return source.state.roads;
    },
    get roadVersion(): number {
      return source.roadVersion ?? 0;
    },
    get structureVersion(): number {
      return source.structureVersion ?? 0;
    },
    get graphVersion(): number {
      return source.graphVersion ?? 0;
    },
    get industries(): readonly IndustryState[] {
      return source.state.industries;
    },
    get depots(): readonly DepotState[] {
      return source.state.depots;
    },
    get stations(): readonly StationState[] {
      return source.state.stations;
    },
    get towns(): readonly TownState[] {
      return source.state.towns;
    },
    get company(): RenderCompanyView {
      return readCompany(source);
    },
    get truck(): RenderTruckView | null {
      return readTruck(source);
    },
    inBounds(x: number, y: number): boolean {
      if (source.inBounds) return source.inBounds(x, y);
      const size = source.state.mapSize;
      return x >= 0 && y >= 0 && x < size && y < size;
    },
    hasStructureAt(x: number, y: number): boolean {
      return source.hasStructureAt
        ? source.hasStructureAt(x, y)
        : fallbackHasStructureAt(source.state, x, y);
    },
    townBuildingAt(x: number, y: number): { town: TownState; building: TownBuilding } | null {
      return source.townBuildingAt
        ? source.townBuildingAt(x, y)
        : fallbackTownBuildingAt(source.state, x, y);
    },
    adjacentIndustry(x: number, y: number): IndustryState | null {
      return source.adjacentIndustry
        ? source.adjacentIndustry(x, y)
        : fallbackAdjacentIndustry(source.state, x, y);
    },
    isDepotActive(depot: DepotState): boolean {
      return source.isDepotActive
        ? source.isDepotActive(depot)
        : fallbackDepotActive(source.state, depot);
    },
    isStationActive(station: StationState): boolean {
      return source.isStationActive
        ? source.isStationActive(station)
        : fallbackStationActive(source.state, station);
    },
    truckPose(): RenderTruckPose | null {
      return readTruckPose(source);
    },
  };
  return Object.freeze(view);
}

export type RenderEventSource = Pick<EventBus, 'subscribe'>;

export interface RenderEventQueueOptions {
  // Event types kept in the queue. All types when omitted.
  types?: readonly GameEventType[];
  // Maximum events kept between drains. Oldest events drop first. Default: 512.
  limit?: number;
}

export interface RenderEventQueue {
  subscribe(listener: GameEventListener): () => void;
  subscribe<K extends GameEventType>(type: K, listener: TypedGameEventListener<K>): () => void;
  drain(): readonly GameEvent[];
  readonly pending: number;
  readonly dropped: number;
  dispose(): void;
}

export const RENDER_EVENT_QUEUE_LIMIT = 512;

function subscribeToSource(
  source: RenderEventSource,
  type: GameEventType | null,
  listener: (event: GameEvent) => void,
): () => void {
  if (type === null) return source.subscribe(listener);
  const typed = source.subscribe as unknown as (
    eventType: GameEventType,
    typedListener: (event: GameEvent) => void,
  ) => () => void;
  return typed.call(source, type, listener);
}

// Queue frozen simulation events for the renderer frame loop and notify live listeners.
export function createRenderEventQueue(
  source: RenderEventSource,
  options: RenderEventQueueOptions = {},
): RenderEventQueue {
  const limit = options.limit ?? RENDER_EVENT_QUEUE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError('Render event queue limit must be a positive integer.');
  }
  const allowed = options.types ? new Set<GameEventType>(options.types) : null;
  const queue: GameEvent[] = [];
  const stops = new Set<() => void>();
  let dropped = 0;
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

  track(
    source.subscribe((event) => {
      if (disposed) return;
      if (allowed && !allowed.has(event.type)) return;
      if (queue.length >= limit) {
        queue.shift();
        dropped += 1;
      }
      queue.push(event);
    }),
  );

  function subscribe(listener: GameEventListener): () => void;
  function subscribe<K extends GameEventType>(type: K, listener: TypedGameEventListener<K>): () => void;
  function subscribe(first: GameEventType | GameEventListener, second?: unknown): () => void {
    if (disposed) throw new Error('Render event queue is disposed.');
    if (typeof first === 'string') {
      if (typeof second !== 'function') {
        throw new TypeError('An event listener function is required.');
      }
      return track(subscribeToSource(source, first, second as (event: GameEvent) => void));
    }
    return track(subscribeToSource(source, null, first));
  }

  return {
    subscribe,
    drain(): readonly GameEvent[] {
      return Object.freeze(queue.splice(0, queue.length));
    },
    get pending(): number {
      return queue.length;
    },
    get dropped(): number {
      return dropped;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const off of [...stops]) off();
      stops.clear();
      queue.length = 0;
    },
  };
}

export interface RenderLayerRegistryOptions {
  onError?: (error: unknown, layer: RenderLayer) => void;
}

export interface RenderLayerRegistry {
  readonly size: number;
  register(layer: RenderLayer): () => void;
  unregister(id: string): boolean;
  has(id: string): boolean;
  get(id: string): RenderLayer | undefined;
  ids(): string[];
  init(context: unknown): void;
  update(context: unknown, dt: number): void;
  dispose(): void;
}

export function createRenderLayerRegistry(
  options: RenderLayerRegistryOptions = {},
): RenderLayerRegistry {
  const layers: RenderLayer[] = [];
  const initialized = new Set<RenderLayer>();
  let disposed = false;

  const report = (error: unknown, layer: RenderLayer): void => {
    if (options.onError) {
      try {
        options.onError(error, layer);
      } catch {
        // The error reporter must not stop the other layers.
      }
      return;
    }
    console.error(`Render layer failed for ${layer.id}:`, error);
  };

  const call = (layer: RenderLayer, fn: () => void): void => {
    try {
      fn();
    } catch (error) {
      report(error, layer);
    }
  };

  const sorted = (): RenderLayer[] => {
    return layers
      .map((layer, index) => ({ layer, index }))
      .sort((a, b) => {
        const orderDiff = (a.layer.order ?? 0) - (b.layer.order ?? 0);
        return orderDiff !== 0 ? orderDiff : a.index - b.index;
      })
      .map((entry) => entry.layer);
  };

  const disposeLayer = (layer: RenderLayer): void => {
    if (!initialized.delete(layer)) return;
    if (layer.dispose) call(layer, () => layer.dispose!());
  };

  const detach = (layer: RenderLayer): boolean => {
    const index = layers.indexOf(layer);
    if (index < 0) return false;
    layers.splice(index, 1);
    disposeLayer(layer);
    return true;
  };

  const unregister = (id: string): boolean => {
    const layer = layers.find((entry) => entry.id === id);
    return layer ? detach(layer) : false;
  };

  return {
    get size(): number {
      return layers.length;
    },
    register(layer: RenderLayer): () => void {
      if (disposed) throw new Error('Render layer registry is disposed.');
      if (!layer || typeof layer.id !== 'string' || layer.id.length === 0) {
        throw new TypeError('A render layer needs a non-empty id.');
      }
      if (layers.some((entry) => entry.id === layer.id)) {
        throw new Error(`Render layer already registered: ${layer.id}.`);
      }
      layers.push(layer);
      return (): void => {
        detach(layer);
      };
    },
    unregister,
    has(id: string): boolean {
      return layers.some((layer) => layer.id === id);
    },
    get(id: string): RenderLayer | undefined {
      return layers.find((layer) => layer.id === id);
    },
    ids(): string[] {
      return layers.map((layer) => layer.id);
    },
    init(context: unknown): void {
      if (disposed) return;
      for (const layer of sorted()) {
        if (initialized.has(layer)) continue;
        initialized.add(layer);
        if (layer.init) call(layer, () => layer.init!(context));
      }
    },
    update(context: unknown, dt: number): void {
      if (disposed) return;
      for (const layer of sorted()) {
        if (layer.update) call(layer, () => layer.update!(context, dt));
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const layer of [...layers].reverse()) disposeLayer(layer);
      layers.length = 0;
    },
  };
}

export interface RenderSeamOptions {
  actions?: SimActions;
  eventSource?: RenderEventSource;
  queue?: RenderEventQueueOptions;
  onLayerError?: (error: unknown, layer: RenderLayer) => void;
}

export interface RenderSeam {
  readonly state: RenderStateView;
  readonly events: RenderEventQueue;
  readonly layers: RenderLayerRegistry;
  subscribe(listener: GameEventListener): () => void;
  subscribe<K extends GameEventType>(type: K, listener: TypedGameEventListener<K>): () => void;
  dispose(): void;
}

function actionsFromRenderSource(source: RenderStateSource): SimActions {
  const host = source as RenderStateSource & Partial<SimulationHost>;
  if (
    typeof host.roadVersion !== 'number' ||
    typeof host.structureVersion !== 'number' ||
    typeof host.graphVersion !== 'number'
  ) {
    throw new Error(
      'createRenderSeam needs options.actions or options.eventSource for a source without version accessors.',
    );
  }
  return createActions(host as unknown as SimulationHost);
}

const renderSeamCache = new WeakMap<object, RenderSeam>();

function buildRenderSeam(source: RenderStateSource, options: RenderSeamOptions, cacheKey?: object): RenderSeam {
  let eventSource: RenderEventSource;
  if (options.eventSource) eventSource = options.eventSource;
  else {
    const seamActions = options.actions ?? actionsFromRenderSource(source);
    eventSource = seamActions.events;
  }
  const state = readRenderState(source);
  const events = createRenderEventQueue(eventSource, options.queue);
  const layers = createRenderLayerRegistry({ onError: options.onLayerError });
  let disposed = false;

  const seam: RenderSeam = {
    state,
    events,
    layers,
    subscribe: events.subscribe,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      events.dispose();
      layers.dispose();
      if (cacheKey && renderSeamCache.get(cacheKey) === seam) renderSeamCache.delete(cacheKey);
    },
  };
  return seam;
}

export function createRenderSeam(
  source: RenderStateSource,
  options: RenderSeamOptions = {},
): RenderSeam {
  return buildRenderSeam(source, options);
}

// One seam per live simulation, so all renderer layers share the same view and event queue.
export function getRenderSeam(sim: Simulation, options: RenderSeamOptions = {}): RenderSeam {
  const cached = renderSeamCache.get(sim);
  if (cached) return cached;
  const seam = buildRenderSeam(sim, options, sim);
  renderSeamCache.set(sim, seam);
  return seam;
}
