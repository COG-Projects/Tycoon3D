import * as THREE from 'three';
import { CARGO_TYPES } from '../../../data/cargoTypes';
import {
  getIndustryType,
  type IndustryKind,
  type IndustryModel,
  type IndustryType,
} from '../../../data/industries';
import type { IndustryEventKind, IndustryEventWorld } from '../../../sim/cargo/events';
import type { GameState, IndustryState } from '../../../sim/types';

// VIS-006 industry visual states. Visual-only: reads data-driven industry types and live
// industry state, and never writes simulation state.
//
// Every industry gets a visual state with its data-driven type identity (kind, model,
// colors, cargo names) and two things the base model cannot show:
// - a stock gauge showing the output stock fraction (producers and processors) and,
//   for processors and consumers, a second gauge for the input stock fraction;
// - an event marker showing the latest industry event (CRG-006) and a closed state.
//
// The gauges and marker attach to an industry model group in local tile units, above
// the anchor tile, so the renderer can mount them on any industry group.

export type IndustryStockLevel = 'empty' | 'low' | 'medium' | 'high' | 'full';
export type IndustryEventVisualKind = 'none' | IndustryEventKind;
export type IndustryEventShape = 'none' | 'ring' | 'cross' | 'arrow_up' | 'arrow_down' | 'diamond';

export const INDUSTRY_STOCK_THRESHOLDS = Object.freeze({
  low: 0.25,
  medium: 0.75,
  full: 1,
});

// Latest event notices stay highlighted for this many days.
export const INDUSTRY_EVENT_HIGHLIGHT_DAYS = 3;

export const INDUSTRY_STATE_VISUAL_STYLE = Object.freeze({
  gaugeY: 2.05,
  gaugeHeight: 0.44,
  gaugeWidth: 0.14,
  gaugeGap: 0.08,
  gaugeDepth: 0.05,
  gaugePadding: 0.04,
  fillInset: 0.012,
  baseHeight: 0.045,
  eventY: 2.73,
  trackColor: 0x1e293b,
  closedColor: 0xef4444,
});

export interface IndustryEventVisualInput {
  // False when the industry closed. Default true.
  readonly open?: boolean;
  // Latest CRG-006 event kind, or null when the industry has no events yet.
  readonly lastEvent?: IndustryEventKind | null;
  // Game day of the latest event, or null when unknown.
  readonly lastEventDay?: number | null;
  // Current game day. Used to highlight recent events.
  readonly currentDay?: number | null;
}

export interface IndustryEventVisualState {
  // Effective visual state: 'close' when the industry is closed, otherwise the latest event kind.
  readonly kind: IndustryEventVisualKind;
  readonly open: boolean;
  readonly closed: boolean;
  // True when the marker is highlighted: a recent event or a closed industry.
  readonly active: boolean;
  readonly label: string;
  readonly color: number;
  readonly shape: IndustryEventShape;
  readonly daysSince: number | null;
}

export interface IndustryStockVisualState {
  readonly cargoId: string | null;
  readonly cargoName: string;
  readonly amount: number;
  readonly cap: number;
  readonly fraction: number;
  readonly level: IndustryStockLevel;
  readonly fillColor: number;
  readonly trackColor: number;
  readonly empty: boolean;
}

export interface IndustryVisualState {
  readonly industryId: number;
  readonly typeId: string;
  readonly typeName: string;
  readonly kind: IndustryKind;
  readonly model: IndustryModel;
  readonly wallColor: number;
  readonly roofColor: number;
  readonly accentColor: number;
  readonly description: string;
  readonly productionPerDay: number;
  // Output stock gauge, for producers and processors. Null for consumers.
  readonly output: IndustryStockVisualState | null;
  // Input stock gauge, for processors and consumers. Null for producers.
  readonly input: IndustryStockVisualState | null;
  readonly event: IndustryEventVisualState;
}

export type IndustryVisualSource = Pick<IndustryState, 'id' | 'typeId' | 'stock' | 'inputStock'>;

export type IndustryEventLookup =
  | ReadonlyMap<string, IndustryEventVisualInput>
  | Readonly<Record<string, IndustryEventVisualInput | undefined>>;

// A render state source: the live simulation or a plain game state snapshot.
export interface IndustryRenderSource {
  readonly state: Pick<GameState, 'industries'>;
}

interface EventStyle {
  readonly label: string;
  readonly color: number;
  readonly shape: IndustryEventShape;
}

// One distinct shape and color per event state, so the state reads without color alone.
const EVENT_STYLES: Readonly<Record<IndustryEventVisualKind, EventStyle>> = Object.freeze({
  none: Object.freeze({ label: 'Running', color: 0x94a3b8, shape: 'none' as const }),
  open: Object.freeze({ label: 'Opened', color: 0x22c55e, shape: 'ring' as const }),
  close: Object.freeze({ label: 'Closed', color: 0xef4444, shape: 'cross' as const }),
  expand: Object.freeze({ label: 'Expanded', color: 0x38bdf8, shape: 'arrow_up' as const }),
  shrink: Object.freeze({ label: 'Shrunk', color: 0xf59e0b, shape: 'arrow_down' as const }),
  recipes: Object.freeze({ label: 'New recipes', color: 0xa78bfa, shape: 'diamond' as const }),
});

function isEventKind(value: unknown): value is IndustryEventKind {
  return value === 'open' || value === 'close' || value === 'expand' || value === 'shrink' || value === 'recipes';
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(1, value);
}

function cargoColor(cargoId: string | null, fallback: number): number {
  if (!cargoId) return fallback;
  const cargo = CARGO_TYPES.find((entry) => entry.id === cargoId);
  return cargo ? cargo.color : fallback;
}

function cargoName(cargoId: string | null): string {
  if (!cargoId) return 'None';
  const cargo = CARGO_TYPES.find((entry) => entry.id === cargoId);
  return cargo ? cargo.name : cargoId;
}

// Stock level from a clamped 0..1 fraction: empty at 0, low under 25%, medium under 75%,
// high under 100%, full at 100%.
export function getIndustryStockLevel(fraction: number): IndustryStockLevel {
  const value = clampFraction(fraction);
  if (value <= 0) return 'empty';
  if (value < INDUSTRY_STOCK_THRESHOLDS.low) return 'low';
  if (value < INDUSTRY_STOCK_THRESHOLDS.medium) return 'medium';
  if (value < INDUSTRY_STOCK_THRESHOLDS.full - 1e-9) return 'high';
  return 'full';
}

function createStockVisual(
  cargoId: string | null,
  rawAmount: number,
  rawCap: number,
  fallbackColor: number,
): IndustryStockVisualState {
  const cap = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 0;
  const amount = Number.isFinite(rawAmount) ? Math.max(0, Math.min(cap, rawAmount)) : 0;
  const fraction = cap > 0 ? amount / cap : 0;
  return Object.freeze({
    cargoId,
    cargoName: cargoName(cargoId),
    amount,
    cap,
    fraction,
    level: getIndustryStockLevel(fraction),
    fillColor: cargoColor(cargoId, fallbackColor),
    trackColor: INDUSTRY_STATE_VISUAL_STYLE.trackColor,
    empty: amount <= 0,
  });
}

// Derive the event marker state from an optional event input. A closed industry always
// shows the closed marker; otherwise the latest event is highlighted until it is older
// than INDUSTRY_EVENT_HIGHLIGHT_DAYS days. Recent events without a day stay highlighted.
export function getIndustryEventVisual(input?: IndustryEventVisualInput | null): IndustryEventVisualState {
  const open = input?.open !== false;
  const lastEvent = input && isEventKind(input.lastEvent) ? input.lastEvent : null;
  const kind: IndustryEventVisualKind = open ? (lastEvent ?? 'none') : 'close';
  const style = EVENT_STYLES[kind];

  const lastEventDay = input?.lastEventDay;
  const currentDay = input?.currentDay;
  let daysSince: number | null = null;
  if (
    typeof lastEventDay === 'number' &&
    Number.isFinite(lastEventDay) &&
    typeof currentDay === 'number' &&
    Number.isFinite(currentDay)
  ) {
    daysSince = Math.max(0, currentDay - lastEventDay);
  }

  let active: boolean;
  if (!open) {
    active = true;
  } else if (kind === 'none') {
    active = false;
  } else if (daysSince === null) {
    active = true;
  } else {
    active = daysSince <= INDUSTRY_EVENT_HIGHLIGHT_DAYS;
  }

  return Object.freeze({
    kind,
    open,
    closed: !open,
    active,
    label: style.label,
    color: style.color,
    shape: style.shape,
    daysSince,
  });
}

// Pure visual state for one industry. Malformed stock values clamp to 0..cap so a bad save
// cannot overfill or reverse a gauge. Reads data only and never mutates the inputs.
export function getIndustryVisualState(
  type: IndustryType | string,
  industry: IndustryVisualSource,
  event?: IndustryEventVisualInput | null,
): IndustryVisualState {
  const resolved = typeof type === 'string' ? getIndustryType(type) : type;
  const hasOutput = resolved.outputCargoId !== null && resolved.kind !== 'consumer';
  const hasInput = resolved.inputCargoId !== null && resolved.kind !== 'producer';

  const output = hasOutput
    ? createStockVisual(resolved.outputCargoId, industry.stock, resolved.maxStock, resolved.accentColor)
    : null;
  const input = hasInput
    ? createStockVisual(resolved.inputCargoId, industry.inputStock, resolved.inputCap, resolved.accentColor)
    : null;

  return Object.freeze({
    industryId: industry.id,
    typeId: resolved.id,
    typeName: resolved.name,
    kind: resolved.kind,
    model: resolved.model,
    wallColor: resolved.wallColor,
    roofColor: resolved.roofColor,
    accentColor: resolved.accentColor,
    description: resolved.description,
    productionPerDay: resolved.productionPerDay,
    output,
    input,
    event: getIndustryEventVisual(event),
  });
}

function lookupEvent(
  lookup: IndustryEventLookup | undefined,
  key: string,
): IndustryEventVisualInput | undefined {
  if (!lookup) return undefined;
  if (lookup instanceof Map) return lookup.get(key);
  return (lookup as Readonly<Record<string, IndustryEventVisualInput | undefined>>)[key];
}

// Read the visual state of every live industry from the simulation state. The optional
// event lookup is keyed by String(industry.id). The source state is never changed.
export function readIndustryVisualStates(
  source: IndustryRenderSource,
  events?: IndustryEventLookup,
): readonly IndustryVisualState[] {
  const states: IndustryVisualState[] = [];
  for (const industry of source.state.industries) {
    states.push(
      getIndustryVisualState(
        getIndustryType(industry.typeId),
        industry,
        lookupEvent(events, String(industry.id)),
      ),
    );
  }
  return Object.freeze(states);
}

// Event input for one industry from a CRG-006 event world. Matches the event industry by
// its id (or by the String of a numeric id) and uses its latest notice as the last event.
export function industryEventInput(
  world: Pick<IndustryEventWorld, 'day' | 'industries' | 'notices'>,
  industryKey: string,
  currentDay: number = world.day,
): IndustryEventVisualInput {
  const eventIndustry = world.industries.find(
    (entry) => entry.id === industryKey || String(entry.id) === industryKey,
  );
  if (!eventIndustry) {
    return Object.freeze({ open: true, lastEvent: null, lastEventDay: null, currentDay });
  }
  let latest: IndustryEventWorld['notices'][number] | null = null;
  for (const notice of world.notices) {
    if (String(notice.industryId) !== String(eventIndustry.id)) continue;
    if (!latest || notice.atDay >= latest.atDay) latest = notice;
  }
  return Object.freeze({
    open: eventIndustry.open,
    lastEvent: latest ? latest.kind : null,
    lastEventDay: latest ? latest.atDay : null,
    currentDay,
  });
}

// --- Three.js overlay -------------------------------------------------------------

interface StockGaugeNodes {
  readonly group: THREE.Group;
  readonly track: THREE.Mesh;
  readonly fill: THREE.Mesh;
  readonly fillMaterial: THREE.MeshLambertMaterial;
}

interface EventMarkerNodes {
  readonly group: THREE.Group;
  readonly material: THREE.MeshLambertMaterial;
  shape: IndustryEventShape;
}

interface StateVisualNodes {
  readonly stock: StockGaugeNodes;
  readonly input: StockGaugeNodes;
  readonly base: THREE.Mesh;
  readonly baseMaterial: THREE.MeshLambertMaterial;
  readonly event: EventMarkerNodes;
}

const VISUAL_STATES = new WeakMap<THREE.Group, StateVisualNodes>();

function createStockGauge(name: string): StockGaugeNodes {
  const style = INDUSTRY_STATE_VISUAL_STYLE;
  const group = new THREE.Group();
  group.name = name;

  const track = new THREE.Mesh(
    new THREE.BoxGeometry(style.gaugeWidth, style.gaugeHeight, style.gaugeDepth),
    new THREE.MeshLambertMaterial({ color: style.trackColor }),
  );
  track.name = `${name}-track`;
  group.add(track);

  const fillMaterial = new THREE.MeshLambertMaterial({ color: style.trackColor });
  const fill = new THREE.Mesh(
    new THREE.BoxGeometry(style.gaugeWidth - style.fillInset * 2, 1, style.gaugeDepth + 0.02),
    fillMaterial,
  );
  fill.name = `${name}-fill`;
  fill.visible = false;
  group.add(fill);

  group.visible = false;
  return { group, track, fill, fillMaterial };
}

function createEventMarker(): EventMarkerNodes {
  const group = new THREE.Group();
  group.name = 'industry-state-event';
  group.position.set(0, INDUSTRY_STATE_VISUAL_STYLE.eventY, 0);
  group.visible = false;
  return {
    group,
    material: new THREE.MeshLambertMaterial({ color: EVENT_STYLES.none.color }),
    shape: 'none',
  };
}

function disposeEventShapes(marker: EventMarkerNodes): void {
  for (const child of [...marker.group.children]) {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) mesh.geometry.dispose();
    marker.group.remove(child);
  }
}

function buildEventShape(marker: EventMarkerNodes, shape: IndustryEventShape): void {
  if (marker.shape === shape) return;
  disposeEventShapes(marker);
  marker.shape = shape;
  const material = marker.material;
  switch (shape) {
    case 'none':
      break;
    case 'ring': {
      const mesh = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.035, 6, 18), material);
      mesh.name = 'industry-state-event-ring';
      marker.group.add(mesh);
      break;
    }
    case 'cross': {
      for (const sign of [-1, 1]) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.075, 0.06), material);
        mesh.name = sign < 0 ? 'industry-state-event-cross-a' : 'industry-state-event-cross-b';
        mesh.rotation.z = sign * (Math.PI / 4);
        marker.group.add(mesh);
      }
      break;
    }
    case 'arrow_up':
    case 'arrow_down': {
      const mesh = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.27, 4), material);
      mesh.name = shape === 'arrow_up' ? 'industry-state-event-arrow-up' : 'industry-state-event-arrow-down';
      if (shape === 'arrow_down') mesh.rotation.z = Math.PI;
      marker.group.add(mesh);
      break;
    }
    case 'diamond': {
      const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), material);
      mesh.name = 'industry-state-event-diamond';
      marker.group.add(mesh);
      break;
    }
  }
}

// Build a state overlay group. Add it as a child of an industry model group and call
// updateIndustryStateVisual to show the live stock and event state.
export function createIndustryStateVisual(): THREE.Group {
  const style = INDUSTRY_STATE_VISUAL_STYLE;
  const group = new THREE.Group();
  group.name = 'industry-state';

  const baseMaterial = new THREE.MeshLambertMaterial({ color: 0x64748b });
  const base = new THREE.Mesh(new THREE.BoxGeometry(1, style.baseHeight, style.gaugeDepth + 0.05), baseMaterial);
  base.name = 'industry-state-base';
  base.position.set(0, style.gaugeY - 0.035, 0);
  base.visible = false;
  group.add(base);

  const stock = createStockGauge('industry-state-stock');
  const input = createStockGauge('industry-state-input');
  group.add(stock.group);
  group.add(input.group);

  const event = createEventMarker();
  group.add(event.group);

  group.visible = false;
  group.userData = {};
  VISUAL_STATES.set(group, { stock, input, base, baseMaterial, event });
  return group;
}

function applyGauge(gauge: StockGaugeNodes, visual: IndustryStockVisualState | null, x: number): boolean {
  if (!visual) {
    gauge.group.visible = false;
    gauge.group.userData = {};
    return false;
  }
  const style = INDUSTRY_STATE_VISUAL_STYLE;
  const innerHeight = style.gaugeHeight - style.fillInset * 2;
  const height = visual.fraction * innerHeight;
  const baseY = -style.gaugeHeight / 2 + style.fillInset;
  gauge.group.visible = true;
  gauge.group.position.set(x, style.gaugeY + style.gaugeHeight / 2, 0);
  gauge.fill.visible = visual.fraction > 0;
  gauge.fill.scale.y = height;
  gauge.fill.position.set(0, baseY + height / 2, style.gaugeDepth / 2 + 0.006);
  gauge.fillMaterial.color.setHex(visual.fillColor);
  gauge.group.userData = visual;
  return true;
}

// Update an overlay group from data-driven industry type and live industry state.
// Returns the derived visual state and stores it in group.userData.
export function updateIndustryStateVisual(
  visual: THREE.Group,
  type: IndustryType | string,
  industry: IndustryVisualSource,
  event?: IndustryEventVisualInput | null,
): IndustryVisualState {
  const nodes = VISUAL_STATES.get(visual);
  if (!nodes) throw new Error('Industry state visual was not created by createIndustryStateVisual.');

  const state = getIndustryVisualState(type, industry, event);
  const style = INDUSTRY_STATE_VISUAL_STYLE;
  const gauges: Array<{ gauge: StockGaugeNodes; data: IndustryStockVisualState }> = [];
  if (state.output) gauges.push({ gauge: nodes.stock, data: state.output });
  if (state.input) gauges.push({ gauge: nodes.input, data: state.input });

  const count = gauges.length;
  for (let i = 0; i < count; i++) {
    const entry = gauges[i]!;
    const x = (i - (count - 1) / 2) * (style.gaugeWidth + style.gaugeGap);
    applyGauge(entry.gauge, entry.data, x);
  }
  if (!gauges.some((entry) => entry.gauge === nodes.stock)) applyGauge(nodes.stock, null, 0);
  if (!gauges.some((entry) => entry.gauge === nodes.input)) applyGauge(nodes.input, null, 0);

  if (count > 0) {
    const panelWidth = count * style.gaugeWidth + (count - 1) * style.gaugeGap + style.gaugePadding * 2;
    nodes.base.visible = true;
    nodes.base.scale.x = panelWidth;
    nodes.baseMaterial.color.setHex(state.accentColor);
    nodes.base.userData = { typeId: state.typeId, accentColor: state.accentColor };
  } else {
    nodes.base.visible = false;
    nodes.base.userData = {};
  }

  buildEventShape(nodes.event, state.event.shape);
  nodes.event.group.visible = state.event.shape !== 'none';
  nodes.event.material.color.setHex(state.event.color);
  nodes.event.group.userData = state.event;

  visual.visible = true;
  visual.userData = state;
  return state;
}

// Convenience: mount a new overlay on an industry model group and update it once.
export function mountIndustryStateVisual(
  target: THREE.Object3D,
  type: IndustryType | string,
  industry: IndustryVisualSource,
  event?: IndustryEventVisualInput | null,
): THREE.Group {
  const visual = createIndustryStateVisual();
  updateIndustryStateVisual(visual, type, industry, event);
  target.add(visual);
  return visual;
}

// Free every geometry and material in an overlay group and detach it from its parent.
export function disposeIndustryStateVisual(visual: THREE.Group | null | undefined): void {
  if (!visual) return;
  VISUAL_STATES.delete(visual);
  visual.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  visual.clear();
  visual.removeFromParent();
}
