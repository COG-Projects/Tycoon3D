import { AIRPORT_KIND_DEFS, isAirportKind } from '../../sim/air/airports';
import type { TransportKind } from '../../sim/fleet/types';
import type { Simulation } from '../../sim/simulation';
import { DOCK_KIND_DEFS, isDockKind } from '../../sim/water/docks';
import { getEffectiveOrders } from '../../sim/routes/plans';
import { deriveHubs, type RouteHub } from '../../sim/routes/hubs';
import type { Route, RouteGroup, RouteOrder } from '../../sim/routes/types';
import type { GameState, TileCoord } from '../../sim/types';

// UI-008 map modes panel. Plain TypeScript and DOM APIs only, no Three.js.
// Map modes switch between normal, flow, catchment and route views. Flow, catchment and route
// modes map to the VIS-026 network overlay modes. The network summary always shows rail,
// water and air routes plus multimodal hubs (FLT-015 amendment).

export type MapMode = 'normal' | 'flow' | 'catchment' | 'route';

export const MAP_MODES: readonly MapMode[] = Object.freeze([
  'normal',
  'flow',
  'catchment',
  'route',
]);

export type MapOverlayMode = 'all' | 'routes' | 'flow' | 'catchment' | 'none';

export interface MapModeInfo {
  readonly mode: MapMode;
  readonly label: string;
  readonly description: string;
  readonly overlay: MapOverlayMode;
}

export const MAP_MODE_INFO: Readonly<Record<MapMode, MapModeInfo>> = Object.freeze({
  normal: Object.freeze({
    mode: 'normal',
    label: 'Normal',
    description: 'Standard map with no network overlay.',
    overlay: 'none',
  }),
  flow: Object.freeze({
    mode: 'flow',
    label: 'Flow',
    description: 'Road traffic flow lines with congestion colors.',
    overlay: 'flow',
  }),
  catchment: Object.freeze({
    mode: 'catchment',
    label: 'Catchment',
    description: 'Stop catchment areas and road reach.',
    overlay: 'catchment',
  }),
  route: Object.freeze({
    mode: 'route',
    label: 'Route',
    description: 'Route lines for truck, rail, water and air networks.',
    overlay: 'routes',
  }),
});

export function isMapMode(value: unknown): value is MapMode {
  return typeof value === 'string' && (MAP_MODES as readonly string[]).includes(value);
}

export function overlayForMapMode(mode: MapMode): MapOverlayMode {
  return MAP_MODE_INFO[mode]?.overlay ?? 'none';
}

export function mapModeForOverlay(overlay: unknown): MapMode {
  if (overlay === 'flow') return 'flow';
  if (overlay === 'catchment') return 'catchment';
  if (overlay === 'routes' || overlay === 'all') return 'route';
  return 'normal';
}

export function nextMapMode(current: unknown): MapMode {
  const mode = isMapMode(current) ? current : 'normal';
  const index = MAP_MODES.indexOf(mode);
  return MAP_MODES[(index + 1) % MAP_MODES.length];
}

// UI-063: the physical key that advances the overlay mode (the live U hotkey).
export const MAP_MODE_CYCLE_KEY = 'KeyU';

// Minimal keydown shape so DOM events and plain test objects both work.
export interface MapModeKeyEvent {
  readonly code?: string;
  readonly key?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  readonly target?: unknown;
  preventDefault?: () => void;
}

export function isMapModeCycleKey(event: MapModeKeyEvent): boolean {
  if (event.code === MAP_MODE_CYCLE_KEY) return true;
  if (typeof event.code === 'string' && event.code.length > 0) return false;
  return event.key === 'u' || event.key === 'U';
}

export function isEditableMapModeTarget(target: unknown): boolean {
  if (!isObj(target)) return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
  return target.isContentEditable === true;
}

export interface MapModeRouteLine {
  readonly id: string;
  readonly routeId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly groupId: number | null;
  readonly color: number;
  readonly points: readonly TileCoord[];
  readonly segments: readonly { readonly from: TileCoord; readonly to: TileCoord }[];
  readonly closed: boolean;
}

export interface MapModeHub {
  readonly hubId: string;
  readonly name: string;
  readonly tile: TileCoord;
  readonly stopIds: readonly number[];
  readonly kinds: readonly string[];
  readonly storeUnits: number;
}

export interface MapModeNetwork {
  readonly routes: readonly MapModeRouteLine[];
  readonly truckRoutes: number;
  readonly railRoutes: number;
  readonly waterRoutes: number;
  readonly airRoutes: number;
  readonly hubs: readonly MapModeHub[];
}

export interface MapModeView {
  readonly mode: MapMode;
  readonly label: string;
  readonly description: string;
  readonly overlay: MapOverlayMode;
  readonly network: MapModeNetwork;
  readonly summary: string;
}

const ROUTE_COLORS: Readonly<Record<TransportKind, number>> = Object.freeze({
  truck: 0x3b82f6,
  train: 0xa855f7,
  plane: 0xf59e0b,
  boat: 0x06b6d4,
});

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function int(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function tileOf(value: unknown): TileCoord | null {
  if (!isObj(value) || !int(value.x) || !int(value.y)) return null;
  return { x: value.x, y: value.y };
}

function recordsOf(raw: unknown, key: string): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw.filter(isObj);
  if (isObj(raw) && Array.isArray(raw[key])) return raw[key].filter(isObj);
  return [];
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function inside(tile: TileCoord, size: number): boolean {
  return tile.x >= 0 && tile.y >= 0 && tile.x < size && tile.y < size;
}

function routeSegments(points: readonly TileCoord[], closed: boolean): Array<{ from: TileCoord; to: TileCoord }> {
  const segments: Array<{ from: TileCoord; to: TileCoord }> = [];
  const seen = new Set<string>();
  const add = (from: TileCoord, to: TileCoord): void => {
    if (from.x === to.x && from.y === to.y) return;
    const key = `${from.x},${from.y}>${to.x},${to.y}`;
    const reverse = `${to.x},${to.y}>${from.x},${from.y}`;
    if (seen.has(key) || seen.has(reverse)) return;
    seen.add(key);
    segments.push({ from: { ...from }, to: { ...to } });
  };
  for (let i = 1; i < points.length; i++) add(points[i - 1], points[i]);
  if (closed && points.length >= 2) add(points[points.length - 1], points[0]);
  return segments;
}

function buildStops(state: GameState): Array<{
  id: number;
  kind: 'truck_stop' | 'rail_station' | 'dock' | 'airport';
  name: string;
  tile: TileCoord;
  tiles: TileCoord[];
  orientation: 0;
  bays: number;
  industryId: number | null;
}> {
  const stops: Array<{
    id: number;
    kind: 'truck_stop' | 'rail_station' | 'dock' | 'airport';
    name: string;
    tile: TileCoord;
    tiles: TileCoord[];
    orientation: 0;
    bays: number;
    industryId: number | null;
  }> = [];
  const push = (id: number, kind: 'truck_stop' | 'rail_station' | 'dock' | 'airport', name: string, tile: TileCoord | null): void => {
    if (!tile || !inside(tile, state.mapSize)) return;
    stops.push({
      id,
      kind,
      name,
      tile: copyTile(tile),
      tiles: [copyTile(tile)],
      orientation: 0,
      bays: 1,
      industryId: null,
    });
  };
  const stations = Array.isArray(state.stations) ? state.stations : [];
  stations.forEach((station, index) => {
    if (!isObj(station)) return;
    const tile = tileOf(station.tile);
    push(int(station.id) && station.id > 0 ? station.id : index + 1, 'truck_stop', 'Truck stop', tile);
  });
  let railIndex = 0;
  for (const record of recordsOf((state as unknown as Record<string, unknown>).railStations, 'stations')) {
    railIndex++;
    const id = int(record.id) && record.id > 0 ? record.id : railIndex;
    push(
      100_000 + id,
      'rail_station',
      typeof record.name === 'string' && record.name.trim() ? record.name : `Rail station ${id}`,
      tileOf(record.tile),
    );
  }
  let dockIndex = 0;
  for (const record of recordsOf((state as unknown as Record<string, unknown>).docks, 'docks')) {
    dockIndex++;
    // Boatyards (dock role 'depot') are vehicle depots, not stops or hub members.
    if (isDockKind(record.kind) && DOCK_KIND_DEFS[record.kind].role === 'depot') continue;
    const id = int(record.id) && record.id > 0 ? record.id : dockIndex;
    push(
      200_000 + id,
      'dock',
      typeof record.name === 'string' && record.name.trim() ? record.name : `Dock ${id}`,
      tileOf(record.tile),
    );
  }
  let airportIndex = 0;
  for (const record of recordsOf((state as unknown as Record<string, unknown>).airports, 'airports')) {
    airportIndex++;
    // Hangars (airport role 'hangar') are vehicle depots, not stops or hub members.
    if (isAirportKind(record.kind) && AIRPORT_KIND_DEFS[record.kind].role === 'hangar') continue;
    const id = int(record.id) && record.id > 0 ? record.id : airportIndex;
    push(
      300_000 + id,
      'airport',
      typeof record.name === 'string' && record.name.trim() ? record.name : `Airport ${id}`,
      tileOf(record.tile),
    );
  }
  return stops;
}

export function collectMapModeNetwork(sim: Simulation): MapModeNetwork {
  const state = sim.state;
  const size = state.mapSize;
  const routes = (Array.isArray(state.routes) ? state.routes : []) as Route[];
  const groups = (Array.isArray(state.groups) ? state.groups : []) as RouteGroup[];
  const groupById = new Map<number, RouteGroup>();
  for (const group of groups) {
    if (isObj(group) && int(group.id)) groupById.set(group.id, group);
  }

  const lines: MapModeRouteLine[] = [];
  for (const route of routes) {
    if (!isObj(route) || !int(route.id)) continue;
    const orders = getEffectiveOrders(route, groups) as RouteOrder[];
    const points: TileCoord[] = [];
    for (const order of orders) {
      if (!isObj(order) || order.status === 'invalid') continue;
      const tile = tileOf(order.tile);
      if (!tile || !inside(tile, size)) continue;
      points.push(tile);
    }
    const transport: TransportKind =
      route.transport === 'train' || route.transport === 'plane' || route.transport === 'boat'
        ? route.transport
        : 'truck';
    const groupId = int(route.groupId) ? route.groupId : null;
    const group = groupId !== null ? groupById.get(groupId) ?? null : null;
    const groupColor =
      group && int(group.color) && group.color >= 0 && group.color <= 0xffffff ? group.color : null;
    const closed = points.length >= 2;
    const frozenPoints = points.map(copyTile);
    lines.push(
      Object.freeze({
        id: `route:${route.id}`,
        routeId: route.id,
        name: typeof route.name === 'string' && route.name.trim() ? route.name : `Route ${route.id}`,
        transport,
        groupId,
        color: groupColor ?? ROUTE_COLORS[transport],
        points: Object.freeze(frozenPoints.map(copyTile)),
        segments: Object.freeze(routeSegments(frozenPoints, closed)),
        closed,
      }),
    );
  }

  const stops = buildStops(state);
  let hubs: RouteHub[] = [];
  try {
    hubs = deriveHubs(stops, []);
  } catch {
    hubs = [];
  }
  const hubViews: MapModeHub[] = hubs.map((hub) =>
    Object.freeze({
      hubId: hub.hubId,
      name: hub.name,
      tile: copyTile(hub.tile),
      stopIds: Object.freeze([...hub.stopIds]),
      kinds: Object.freeze([...hub.kinds]),
      storeUnits: Object.values(hub.store).reduce((sum, amount) => sum + amount, 0),
    }),
  );

  const count = (transport: TransportKind): number =>
    lines.reduce((total, line) => total + (line.transport === transport ? 1 : 0), 0);

  return Object.freeze({
    routes: Object.freeze(lines),
    truckRoutes: count('truck'),
    railRoutes: count('train'),
    waterRoutes: count('boat'),
    airRoutes: count('plane'),
    hubs: Object.freeze(hubViews),
  });
}

export function buildMapModeView(mode: MapMode, sim: Simulation): MapModeView {
  const safeMode = isMapMode(mode) ? mode : 'normal';
  const info = MAP_MODE_INFO[safeMode];
  const network = collectMapModeNetwork(sim);
  const summary =
    `Rail routes ${network.railRoutes} · Water routes ${network.waterRoutes} · ` +
    `Air routes ${network.airRoutes} · Hubs ${network.hubs.length}`;
  return Object.freeze({
    mode: safeMode,
    label: info.label,
    description: info.description,
    overlay: info.overlay,
    network,
    summary,
  });
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export interface MapModesPanelOptions {
  mode?: MapMode;
  // Called when the player picks a mode. Receives the matching VIS-026 overlay mode.
  onMode?: (mode: MapMode, overlay: MapOverlayMode) => void;
  // Optional live overlay setter (for example LiveViewController.setOverlayMode).
  setOverlayMode?: (overlay: MapOverlayMode) => void;
  notify?: (text: string, kind?: 'info' | 'error') => void;
  // Optional keydown target (for example window) that binds the U cycle while
  // mounted. Leave unset when the host already handles KeyU (the live app cycles
  // the overlay in main.ts and calls syncFromOverlay() instead).
  keyTarget?: EventTarget | null;
}

export class MapModesPanel {
  private readonly options: MapModesPanelOptions;
  private mode: MapMode;
  private sim: Simulation | null = null;
  private view: MapModeView | null = null;
  private root: HTMLElement | null = null;
  private buttons: HTMLButtonElement[] = [];
  private currentEl: HTMLElement | null = null;
  private descriptionEl: HTMLElement | null = null;
  private networkEl: HTMLElement | null = null;
  private boundKeyTarget: EventTarget | null = null;

  private readonly onKeyDown = (event: Event): void => {
    this.handleKey(event as unknown as MapModeKeyEvent);
  };

  constructor(options: MapModesPanelOptions = {}) {
    this.options = { ...options };
    this.mode = isMapMode(options.mode) ? options.mode : 'normal';
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Map modes panel needs a root element.');
    }
    if (this.root === root) {
      this.refresh();
      return;
    }
    if (this.root) this.unmount();
    this.root = root;
    this.buildDom();
    this.refresh();
    this.bindKeyTarget();
  }

  unmount(): void {
    this.unbindKeyTarget();
    if (this.root) this.root.replaceChildren();
    this.root = null;
    this.buttons = [];
    this.currentEl = null;
    this.descriptionEl = null;
    this.networkEl = null;
  }

  private buildDom(): void {
    const container = el('div', 'map-modes');
    const row = el('div', 'map-mode-buttons');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Map mode');
    this.buttons = [];
    for (const mode of MAP_MODES) {
      const info = MAP_MODE_INFO[mode];
      const button = el('button', 'map-mode-btn');
      button.type = 'button';
      button.dataset.mapMode = mode;
      button.dataset.overlay = info.overlay;
      button.textContent = info.label;
      button.title = info.description;
      button.addEventListener('click', () => {
        this.setMode(mode);
      });
      row.append(button);
      this.buttons.push(button);
    }
    const current = el('span', 'map-mode-current');
    current.setAttribute('aria-live', 'polite');
    const description = el('p', 'map-mode-description');
    const network = el('div', 'map-mode-network');
    this.currentEl = current;
    this.descriptionEl = description;
    this.networkEl = network;
    container.append(row, current, description, network);
    this.root?.append(container);
  }

  private bindKeyTarget(): void {
    const target = this.options.keyTarget ?? null;
    if (!target || typeof target.addEventListener !== 'function') return;
    if (this.boundKeyTarget === target) return;
    this.unbindKeyTarget();
    target.addEventListener('keydown', this.onKeyDown);
    this.boundKeyTarget = target;
  }

  private unbindKeyTarget(): void {
    if (!this.boundKeyTarget) return;
    this.boundKeyTarget.removeEventListener('keydown', this.onKeyDown);
    this.boundKeyTarget = null;
  }

  getMode(): MapMode {
    return this.mode;
  }

  getOverlayMode(): MapOverlayMode {
    return overlayForMapMode(this.mode);
  }

  getView(): MapModeView | null {
    return this.view;
  }

  update(sim: Simulation): void {
    this.sim = sim;
    this.view = buildMapModeView(this.mode, sim);
    this.refresh();
  }

  setMode(mode: unknown): boolean {
    if (!isMapMode(mode)) return false;
    if (mode === this.mode) return true;
    this.mode = mode;
    const overlay = overlayForMapMode(mode);
    try {
      this.options.setOverlayMode?.(overlay);
    } catch {
      // The overlay host must not stop the panel from switching its own mode.
    }
    this.options.onMode?.(mode, overlay);
    this.refresh();
    return true;
  }

  cycleMode(): MapMode {
    const next = nextMapMode(this.mode);
    this.setMode(next);
    return this.mode;
  }

  // Advance to the next map mode (the U cycle) and return the VIS-026 overlay it selects.
  cycleOverlay(): MapOverlayMode {
    this.setMode(nextMapMode(this.mode));
    return overlayForMapMode(this.mode);
  }

  // Handle a keydown event. KeyU advances to the next overlay mode; returns true when handled.
  handleKey(event: MapModeKeyEvent | null | undefined): boolean {
    if (!event || typeof event !== 'object') return false;
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return false;
    if (isEditableMapModeTarget(event.target)) return false;
    if (!isMapModeCycleKey(event)) return false;
    event.preventDefault?.();
    this.cycleOverlay();
    return true;
  }

  // Follow an overlay change made elsewhere (for example the U overlay hotkey).
  syncFromOverlay(overlay: unknown): MapMode {
    const next = mapModeForOverlay(overlay);
    if (next !== this.mode) {
      this.mode = next;
      this.refresh();
    }
    return this.mode;
  }

  refresh(): void {
    if (this.sim) this.view = buildMapModeView(this.mode, this.sim);
    for (const button of this.buttons) {
      const active = button.dataset.mapMode === this.mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (this.currentEl) {
      const info = MAP_MODE_INFO[this.mode];
      this.currentEl.dataset.mode = this.mode;
      this.currentEl.dataset.overlay = info.overlay;
      this.currentEl.textContent = `Current mode: ${info.label}`;
    }
    if (this.descriptionEl) {
      this.descriptionEl.textContent = `${MAP_MODE_INFO[this.mode].label}: ${MAP_MODE_INFO[this.mode].description}`;
    }
    if (this.networkEl) {
      this.networkEl.replaceChildren();
      const view = this.view;
      if (!view) {
        const empty = el('p', 'map-mode-network-empty');
        empty.textContent = 'No network data yet.';
        this.networkEl.append(empty);
        return;
      }
      const summary = el('p', 'map-mode-network-summary');
      summary.textContent = view.summary;
      this.networkEl.append(summary);
      const counts = el('div', 'map-mode-network-counts');
      const rows: Array<[string, number]> = [
        ['Truck routes', view.network.truckRoutes],
        ['Rail routes', view.network.railRoutes],
        ['Water routes', view.network.waterRoutes],
        ['Air routes', view.network.airRoutes],
        ['Hubs', view.network.hubs.length],
      ];
      for (const [label, count] of rows) {
        const item = el('span', 'map-mode-count');
        item.dataset.networkMetric = label.toLowerCase().replace(/\s+/g, '-');
        item.textContent = `${label}: ${count}`;
        counts.append(item);
      }
      this.networkEl.append(counts);
      const list = el('ul', 'map-mode-route-list');
      for (const route of view.network.routes) {
        if (route.transport === 'truck') continue;
        const item = el('li', `map-mode-route ${route.transport}`);
        item.dataset.transport = route.transport;
        item.dataset.routeId = String(route.routeId);
        item.textContent = `${route.transport === 'train' ? 'Rail' : route.transport === 'boat' ? 'Water' : 'Air'} route: ${route.name} (${route.points.length} stops)`;
        list.append(item);
      }
      if (list.children.length > 0) this.networkEl.append(list);
      const hubList = el('ul', 'map-mode-hub-list');
      for (const hub of view.network.hubs) {
        const item = el('li', 'map-mode-hub');
        item.dataset.hubId = hub.hubId;
        item.textContent = `Hub: ${hub.name} (${hub.kinds.join(' + ')})`;
        hubList.append(item);
      }
      if (hubList.children.length > 0) this.networkEl.append(hubList);
    }
  }
}

export function createMapModesPanel(options: MapModesPanelOptions = {}): MapModesPanel {
  return new MapModesPanel(options);
}

// UI-063 overlay mode controller: the mode row, the visible current-mode label
// and the U cycle. It is MapModesPanel under the card's controller name.
export { MapModesPanel as OverlayModeController };

export function createOverlayModeController(options: MapModesPanelOptions = {}): MapModesPanel {
  return new MapModesPanel(options);
}
