import type { TransportKind } from '../../sim/fleet/types';
import type { Simulation } from '../../sim/simulation';
import type { TileCoord } from '../../sim/types';

// UI-008 minimap panel. Plain TypeScript and DOM APIs only, no Three.js.
// The minimap data view shows roads, towns, industries, trucks/vehicles and alerts. The canvas
// draws the same data at a fixed pixel size so 256x256 maps stay readable. Clicking the canvas
// navigates to the matching tile through the onNavigate callback.

export type MinimapMarkerKind = 'town' | 'industry' | 'truck' | 'vehicle' | 'alert';

export interface MinimapMarker {
  readonly id: string;
  readonly kind: MinimapMarkerKind;
  readonly tile: TileCoord;
  readonly label: string;
  readonly color: string;
  readonly transport?: TransportKind;
  readonly alert?: string;
}

export interface MinimapViewportInput {
  readonly center: TileCoord;
  readonly spanTiles: number;
}

export interface MinimapViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MinimapTown {
  readonly id: number;
  readonly name: string;
  readonly tile: TileCoord;
}

export interface MinimapIndustry {
  readonly id: number;
  readonly typeId: string;
  readonly tile: TileCoord;
}

export interface MinimapVehicle {
  readonly id: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly tile: TileCoord;
  readonly alert: string | null;
  readonly routeId: number | null;
}

export interface MinimapAlert {
  readonly id: string;
  readonly vehicleId: number;
  readonly name: string;
  readonly message: string;
  readonly tile: TileCoord;
}

export interface MinimapInput {
  readonly sim: Simulation;
  readonly viewport?: MinimapViewportInput;
}

export interface MinimapView {
  readonly mapSize: number;
  readonly roadCount: number;
  readonly roads: readonly TileCoord[];
  readonly roadsSampled: boolean;
  readonly towns: readonly MinimapTown[];
  readonly industries: readonly MinimapIndustry[];
  readonly vehicles: readonly MinimapVehicle[];
  readonly alerts: readonly MinimapAlert[];
  readonly markers: readonly MinimapMarker[];
  readonly viewport: MinimapViewportRect | null;
  readonly counts: {
    readonly roads: number;
    readonly towns: number;
    readonly industries: number;
    readonly vehicles: number;
    readonly trucks: number;
    readonly alerts: number;
  };
}

const MAX_ROAD_TILES = 8000;
const MARKER_COLORS: Readonly<Record<MinimapMarkerKind, string>> = Object.freeze({
  town: '#f4d35e',
  industry: '#f28c28',
  truck: '#4ade80',
  vehicle: '#60a5fa',
  alert: '#ff4d4d',
});
const ROAD_COLOR = '#8b98a5';
const ALERT_COLOR = '#ff4d4d';
const VIEWPORT_COLOR = '#ffffff';
const BACKGROUND_COLOR = '#15221a';

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function int(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function tileOf(value: unknown): TileCoord | null {
  return isObj(value) && int(value.x) && int(value.y) ? { x: value.x, y: value.y } : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function readRoads(state: Simulation['state']): { roads: TileCoord[]; roadCount: number; sampled: boolean } {
  const size = state.mapSize;
  const raw = Array.isArray(state.roads) ? state.roads : [];
  const roadCount = raw.reduce((total, value) => total + (value ? 1 : 0), 0);
  if (roadCount === 0) return { roads: [], roadCount: 0, sampled: false };
  const stride = roadCount > MAX_ROAD_TILES ? Math.ceil(roadCount / MAX_ROAD_TILES) : 1;
  const roads: TileCoord[] = [];
  let seen = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      if (!raw[index]) continue;
      if (seen % stride === 0 && roads.length < MAX_ROAD_TILES) roads.push({ x, y });
      seen++;
    }
  }
  return { roads, roadCount, sampled: stride > 1 };
}

function viewportRect(input: MinimapViewportInput | undefined, mapSize: number): MinimapViewportRect | null {
  if (!input || !isObj(input.center) || !int(input.center.x) || !int(input.center.y)) return null;
  if (typeof input.spanTiles !== 'number' || !Number.isFinite(input.spanTiles) || input.spanTiles <= 0) {
    return null;
  }
  const span = Math.min(input.spanTiles, mapSize * 2);
  const half = span / 2;
  const x0 = clamp(Math.floor(input.center.x - half), 0, mapSize);
  const y0 = clamp(Math.floor(input.center.y - half), 0, mapSize);
  const x1 = clamp(Math.ceil(input.center.x + half), 0, mapSize);
  const y1 = clamp(Math.ceil(input.center.y + half), 0, mapSize);
  return Object.freeze({
    x: x0,
    y: y0,
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0),
  });
}

export function buildMinimapView(input: MinimapInput): MinimapView {
  if (!input || typeof input !== 'object' || !input.sim) {
    throw new TypeError('Minimap needs a simulation.');
  }
  const sim = input.sim;
  const state = sim.state;
  const mapSize = state.mapSize;
  const { roads, roadCount, sampled } = readRoads(state);

  const towns: MinimapTown[] = [];
  for (const town of Array.isArray(state.towns) ? state.towns : []) {
    if (!isObj(town)) continue;
    const tile = tileOf(town.tile);
    if (!tile || !int(town.id)) continue;
    towns.push(
      Object.freeze({
        id: town.id,
        name: typeof town.name === 'string' && town.name.trim() ? town.name : `Town ${town.id}`,
        tile: copyTile(tile),
      }),
    );
  }

  const industries: MinimapIndustry[] = [];
  for (const industry of Array.isArray(state.industries) ? state.industries : []) {
    if (!isObj(industry)) continue;
    const tile = tileOf(industry.tile);
    if (!tile || !int(industry.id)) continue;
    industries.push(
      Object.freeze({
        id: industry.id,
        typeId: typeof industry.typeId === 'string' ? industry.typeId : 'industry',
        tile: copyTile(tile),
      }),
    );
  }

  const vehicles: MinimapVehicle[] = [];
  let fleetVehicles: readonly unknown[] = [];
  try {
    fleetVehicles = sim.fleet.vehicles;
  } catch {
    fleetVehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
  }
  for (const raw of fleetVehicles) {
    if (!isObj(raw) || !int(raw.id)) continue;
    const tile = tileOf(raw.tile);
    if (!tile) continue;
    const transport: TransportKind =
      raw.transport === 'train' || raw.transport === 'plane' || raw.transport === 'boat'
        ? raw.transport
        : 'truck';
    const alert = typeof raw.alert === 'string' && raw.alert.trim().length > 0 ? raw.alert.trim() : null;
    vehicles.push(
      Object.freeze({
        id: raw.id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : `Vehicle ${raw.id}`,
        transport,
        tile: copyTile(tile),
        alert,
        routeId: int(raw.routeId) ? raw.routeId : null,
      }),
    );
  }

  const alerts: MinimapAlert[] = [];
  for (const vehicle of vehicles) {
    if (!vehicle.alert) continue;
    alerts.push(
      Object.freeze({
        id: `alert:${vehicle.id}`,
        vehicleId: vehicle.id,
        name: vehicle.name,
        message: vehicle.alert,
        tile: copyTile(vehicle.tile),
      }),
    );
  }

  const markers: MinimapMarker[] = [];
  for (const town of towns) {
    markers.push(
      Object.freeze({
        id: `town:${town.id}`,
        kind: 'town',
        tile: copyTile(town.tile),
        label: town.name,
        color: MARKER_COLORS.town,
      }),
    );
  }
  for (const industry of industries) {
    markers.push(
      Object.freeze({
        id: `industry:${industry.id}`,
        kind: 'industry',
        tile: copyTile(industry.tile),
        label: industry.typeId,
        color: MARKER_COLORS.industry,
      }),
    );
  }
  for (const vehicle of vehicles) {
    const isTruck = vehicle.transport === 'truck';
    markers.push(
      Object.freeze({
        id: `vehicle:${vehicle.id}`,
        kind: isTruck ? 'truck' : 'vehicle',
        tile: copyTile(vehicle.tile),
        label: vehicle.name,
        color: isTruck ? MARKER_COLORS.truck : MARKER_COLORS.vehicle,
        transport: vehicle.transport,
      }),
    );
  }
  for (const alert of alerts) {
    markers.push(
      Object.freeze({
        id: alert.id,
        kind: 'alert',
        tile: copyTile(alert.tile),
        label: alert.message,
        color: MARKER_COLORS.alert,
        alert: alert.message,
      }),
    );
  }

  const trucks = vehicles.reduce((count, vehicle) => count + (vehicle.transport === 'truck' ? 1 : 0), 0);
  return Object.freeze({
    mapSize,
    roadCount,
    roads: Object.freeze(roads.map(copyTile)),
    roadsSampled: sampled,
    towns: Object.freeze(towns),
    industries: Object.freeze(industries),
    vehicles: Object.freeze(vehicles),
    alerts: Object.freeze(alerts),
    markers: Object.freeze(markers),
    viewport: viewportRect(input.viewport, mapSize),
    counts: Object.freeze({
      roads: roadCount,
      towns: towns.length,
      industries: industries.length,
      vehicles: vehicles.length,
      trucks,
      alerts: alerts.length,
    }),
  });
}

export interface MinimapCallbacks {
  onNavigate?: (tile: TileCoord) => void;
  // UI-063 camera pan callback: called with the tile when the player clicks the minimap.
  onPan?: (tile: TileCoord) => void;
}

export interface MinimapOptions extends MinimapCallbacks {
  canvasSize?: number;
}

export class MinimapController {
  readonly canvasSize: number;
  private readonly callbacks: MinimapCallbacks;
  private root: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private legendEl: HTMLElement | null = null;
  private alertEl: HTMLElement | null = null;
  private view: MinimapView | null = null;
  private lastInput: MinimapInput | null = null;

  constructor(options: MinimapOptions = {}) {
    this.callbacks = { onNavigate: options.onNavigate, onPan: options.onPan };
    const size = options.canvasSize;
    this.canvasSize = typeof size === 'number' && Number.isFinite(size) && size > 0 ? Math.round(size) : 160;
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Minimap needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) this.unmount();
    this.root = root;
    const container = document.createElement('div');
    container.className = 'minimap-panel';

    const canvas = document.createElement('canvas');
    canvas.className = 'minimap-canvas';
    canvas.width = this.canvasSize;
    canvas.height = this.canvasSize;
    if (typeof canvas.setAttribute === 'function') {
      canvas.setAttribute('aria-label', 'Minimap');
      canvas.setAttribute('role', 'img');
    }
    canvas.addEventListener('click', (event: Event) => this.handleCanvasClick(event));
    const legend = document.createElement('div');
    legend.className = 'minimap-legend';
    const alertList = document.createElement('div');
    alertList.className = 'minimap-alerts';
    container.append(canvas, legend, alertList);
    root.append(container);
    this.canvas = canvas;
    this.legendEl = legend;
    this.alertEl = alertList;
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
    this.canvas = null;
    this.legendEl = null;
    this.alertEl = null;
  }

  getView(): MinimapView | null {
    return this.view;
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  update(input: MinimapInput): void {
    this.lastInput = input;
    this.view = buildMinimapView(input);
    this.render();
  }

  refresh(): void {
    if (this.lastInput) this.update(this.lastInput);
  }

  tileAtPixel(px: number, py: number): TileCoord | null {
    const view = this.view;
    if (!view || this.canvasSize <= 0) return null;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    const x = clamp(Math.floor((px / this.canvasSize) * view.mapSize), 0, view.mapSize - 1);
    const y = clamp(Math.floor((py / this.canvasSize) * view.mapSize), 0, view.mapSize - 1);
    return { x, y };
  }

  navigateTo(tileX: number, tileY: number): boolean {
    const view = this.view;
    if (!view || !Number.isInteger(tileX) || !Number.isInteger(tileY)) return false;
    if (tileX < 0 || tileY < 0 || tileX >= view.mapSize || tileY >= view.mapSize) return false;
    this.callbacks.onNavigate?.({ x: tileX, y: tileY });
    this.callbacks.onPan?.({ x: tileX, y: tileY });
    return true;
  }

  private handleCanvasClick(event: Event): void {
    if (!this.canvas) return;
    const mouse = event as Event & {
      clientX?: number;
      clientY?: number;
      offsetX?: number;
      offsetY?: number;
    };
    let px: number | null = null;
    let py: number | null = null;
    // CSS-scaled canvases (for example the Overview panel) need the bounding rect to map
    // client pixels to canvas pixels. Prefer it when it has a positive size.
    if (typeof this.canvas.getBoundingClientRect === 'function') {
      const rect = this.canvas.getBoundingClientRect();
      if (
        rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        typeof mouse.clientX === 'number' &&
        typeof mouse.clientY === 'number'
      ) {
        px = ((mouse.clientX - rect.left) / rect.width) * this.canvasSize;
        py = ((mouse.clientY - rect.top) / rect.height) * this.canvasSize;
      }
    }
    // Fall back to canvas offset pixels when the rect is missing or not meaningful.
    if (px === null || py === null) {
      px = typeof mouse.offsetX === 'number' ? mouse.offsetX : null;
      py = typeof mouse.offsetY === 'number' ? mouse.offsetY : null;
    }
    if (px === null || py === null) return;
    const tile = this.tileAtPixel(px, py);
    if (tile) this.navigateTo(tile.x, tile.y);
  }

  private render(): void {
    const view = this.view;
    if (!view) return;
    this.draw(view);
    if (this.legendEl) {
      this.legendEl.replaceChildren();
      const rows: Array<[string, number, string]> = [
        ['Roads', view.counts.roads, ROAD_COLOR],
        ['Towns', view.counts.towns, MARKER_COLORS.town],
        ['Industries', view.counts.industries, MARKER_COLORS.industry],
        ['Trucks', view.counts.trucks, MARKER_COLORS.truck],
        ['Alerts', view.counts.alerts, ALERT_COLOR],
      ];
      for (const [label, count, color] of rows) {
        const row = document.createElement('span');
        row.className = 'minimap-legend-item';
        row.dataset.layer = label.toLowerCase();
        row.dataset.count = String(count);
        row.textContent = `${label}: ${count}`;
        row.style.color = color;
        this.legendEl.append(row);
      }
      const extra = document.createElement('span');
      extra.className = 'minimap-legend-item vehicles';
      extra.dataset.layer = 'vehicles';
      extra.dataset.count = String(view.counts.vehicles);
      extra.textContent = `Vehicles: ${view.counts.vehicles}`;
      this.legendEl.append(extra);
      if (view.roadsSampled) {
        const note = document.createElement('span');
        note.className = 'minimap-legend-note';
        note.textContent = `Roads sampled: showing ${view.roads.length} of ${view.counts.roads}`;
        this.legendEl.append(note);
      }
    }
    if (this.alertEl) {
      this.alertEl.replaceChildren();
      if (view.alerts.length === 0) {
        const none = document.createElement('span');
        none.className = 'minimap-alert-empty';
        none.textContent = 'No vehicle alerts.';
        this.alertEl.append(none);
      } else {
        for (const alert of view.alerts.slice(0, 8)) {
          const row = document.createElement('span');
          row.className = 'minimap-alert';
          row.dataset.vehicleId = String(alert.vehicleId);
          row.textContent = `${alert.name}: ${alert.message}`;
          row.style.color = ALERT_COLOR;
          this.alertEl.append(row);
        }
        if (view.alerts.length > 8) {
          const more = document.createElement('span');
          more.className = 'minimap-alert-more';
          more.textContent = `+${view.alerts.length - 8} more alerts`;
          this.alertEl.append(more);
        }
      }
    }
  }

  private draw(view: MinimapView): void {
    const canvas = this.canvas;
    if (!canvas || typeof canvas.getContext !== 'function') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = this.canvasSize;
    const scale = size / view.mapSize;
    ctx.save?.();
    ctx.clearRect?.(0, 0, size, size);
    ctx.fillStyle = BACKGROUND_COLOR;
    ctx.fillRect(0, 0, size, size);

    const tilePx = Math.max(1, Math.ceil(scale));
    ctx.fillStyle = ROAD_COLOR;
    for (const tile of view.roads) {
      ctx.fillRect(Math.floor(tile.x * scale), Math.floor(tile.y * scale), tilePx, tilePx);
    }

    // Towns: small square anchored at the town center.
    ctx.fillStyle = MARKER_COLORS.town;
    for (const town of view.towns) {
      const cx = (town.tile.x + 0.5) * scale;
      const cy = (town.tile.y + 0.5) * scale;
      ctx.fillRect(Math.round(cx - 2), Math.round(cy - 2), 4, 4);
    }

    // Industries: small diamond/dot.
    ctx.fillStyle = MARKER_COLORS.industry;
    for (const industry of view.industries) {
      const cx = (industry.tile.x + 0.5) * scale;
      const cy = (industry.tile.y + 0.5) * scale;
      ctx.beginPath?.();
      ctx.arc?.(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill?.();
    }

    // Vehicles: truck dots green, other transport dots blue.
    for (const vehicle of view.vehicles) {
      const cx = (vehicle.tile.x + 0.5) * scale;
      const cy = (vehicle.tile.y + 0.5) * scale;
      ctx.fillStyle = vehicle.transport === 'truck' ? MARKER_COLORS.truck : MARKER_COLORS.vehicle;
      ctx.beginPath?.();
      ctx.arc?.(cx, cy, 2.4, 0, Math.PI * 2);
      ctx.fill?.();
    }

    // Alerts: red ring around the vehicle tile.
    ctx.strokeStyle = ALERT_COLOR;
    ctx.lineWidth = 2;
    for (const alert of view.alerts) {
      const cx = (alert.tile.x + 0.5) * scale;
      const cy = (alert.tile.y + 0.5) * scale;
      ctx.beginPath?.();
      ctx.arc?.(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.stroke?.();
    }

    if (view.viewport) {
      ctx.strokeStyle = VIEWPORT_COLOR;
      ctx.lineWidth = 1;
      ctx.strokeRect?.(
        view.viewport.x * scale,
        view.viewport.y * scale,
        view.viewport.width * scale,
        view.viewport.height * scale,
      );
    }
    ctx.restore?.();
  }
}

export function createMinimapController(options: MinimapOptions = {}): MinimapController {
  return new MinimapController(options);
}
