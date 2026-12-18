import { SETTINGS } from '../data/settings';
import { createActions, type SimActions } from '../sim/core/actions';
import type { Simulation } from '../sim/simulation';
import type { SoundName, SoundPlayOptions } from './synth';

// Fleet event hooks for Tycoon 3D (AUD-003).
//
// FND-004 emits typed simulation events on an EventBus. This module maps the
// six fleet event classes (buy, sell, route, order, delivery and alerts) to the
// existing Director cues, resolves the event source for the live simulation,
// bridges live facade actions to that source and owns the de-dupe ledger shared
// by the event path and the frame-diff path in Director.
//
// The hooks only read simulation state. They never call simulation actions or
// write to GameState except through the app wiring bridge, which forwards
// facade calls to the FND-004 action seam unchanged.

export type EventCueClass = 'buy' | 'sell' | 'route' | 'order' | 'delivery' | 'alert';

export const EVENT_CUE_CLASSES: readonly EventCueClass[] = [
  'buy',
  'sell',
  'route',
  'order',
  'delivery',
  'alert',
];

// Every event type the hooks map, grouped by cue class. FND-004 defines
// vehicleBought, orderAdded, orderRemoved, orderMoved, orderLoadChanged,
// ordersCleared and deliveryPaid. The other names cover the sell, route and
// alert events that fleet cards add to the same bus. Unknown event types are
// ignored, so road and building events keep their frame-diff cues.
export const EVENT_TYPES_BY_CLASS: Readonly<Record<EventCueClass, readonly string[]>> = {
  buy: ['vehicleBought', 'vehiclePurchased', 'truckBought'],
  sell: ['vehicleSold', 'vehicleResold', 'truckSold'],
  route: [
    'routeAssigned',
    'routeSet',
    'routeChanged',
    'vehicleRouteAssigned',
    'vehicleRouteChanged',
    'routeCleared',
    'routeRemoved',
    'routeUnassigned',
    'vehicleRouteCleared',
    'routeRecovered',
    'vehicleRouteRecovered',
    'vehicleDeparted',
    'vehicleStarted',
    'truckDeparted',
    'vehicleArrived',
    'truckArrived',
    'vehicleDwelling',
  ],
  order: [
    'orderAdded',
    'orderRemoved',
    'orderMoved',
    'orderLoadChanged',
    'ordersCleared',
    'orderGhosted',
    'orderGhost',
    'ghostOrder',
    'orderRebuilt',
    'orderRestored',
    'stopRebuilt',
  ],
  delivery: ['deliveryPaid', 'deliveryCompleted'],
  alert: ['alertRaised', 'alert', 'vehicleAlert', 'vehicleStuck', 'stuckAlert'],
};

const CLASS_BY_TYPE = new Map<string, EventCueClass>();
for (const cls of EVENT_CUE_CLASSES) {
  for (const type of EVENT_TYPES_BY_CLASS[cls]) CLASS_BY_TYPE.set(type, cls);
}

// Cue class for one event type, or null when the event has no fleet hook.
export function eventCueClass(type: string): EventCueClass | null {
  return CLASS_BY_TYPE.get(type) ?? null;
}

// Removal events (AUD-026) sit outside the six fleet cue classes so existing
// fleet mappings stay unchanged. Road removal plays roadRemove; depot and
// station removal play bulldoze. The frame diff uses the same split.
export type RemovalCueKind = 'road' | 'building';

export const REMOVAL_EVENT_TYPES: Readonly<Record<string, RemovalCueKind>> = {
  roadRemoved: 'road',
  depotBulldozed: 'building',
  stationBulldozed: 'building',
};

export function removalCueKindFor(type: string): RemovalCueKind | null {
  return REMOVAL_EVENT_TYPES[type] ?? null;
}

export function playRemovalCue(
  engine: { play(name: SoundName, opts?: SoundPlayOptions): void },
  kind: RemovalCueKind,
): void {
  engine.play(kind === 'road' ? 'roadRemove' : 'bulldoze');
}

// The synth set has no dedicated sell sound: a low coin marks the resale. The
// cue lives here so cargo delivery keeps its own CargoCuePlayer path in Director.
export function playSellCue(engine: {
  play(name: SoundName, opts?: SoundPlayOptions): void;
}): void {
  engine.play('coin', { pitch: 0.9 });
}

// One place for the de-dupe keys shared by the event path and the frame-diff
// path. Changing a key here changes both sides together.
export const cueKeys = {
  buy: (vehicleId: number): string => `buy:${vehicleId}`,
  sell: (vehicleId: number): string => `sell:${vehicleId}`,
  delivery: (vehicleId: number, trips: number): string => `delivery:${vehicleId}:${trips}`,
  deliveryEvent: (
    vehicleId: number,
    orderId: number | null,
    stamp: number,
    amount: number,
  ): string => `delivery:${vehicleId}:${orderId ?? '-'}:${stamp}:${amount}`,
  orderAdd: (orderId: number): string => `order:add:${orderId}`,
  orderRemove: (orderId: number): string => `order:remove:${orderId}`,
  orderClear: (stamp: number): string => `orders:clear:${stamp}`,
  orderLoad: (orderId: number, load: string): string => `order:load:${orderId}:${load}`,
  orderMove: (vehicleId: number, signature: string): string =>
    `order:move:${vehicleId}:${signature}:`,
  orderGhost: (orderId: number): string => `order:ghost:${orderId}`,
  orderRebuilt: (orderId: number): string => `order:rebuilt:${orderId}`,
  move: (vehicleId: number, fromStatus: string, toStatus: string): string =>
    `move:${vehicleId}:${fromStatus}->${toStatus}:`,
  routeSet: (vehicleId: number, routeId: string, stamp: number): string =>
    `route:set:${vehicleId}:${routeId}:${stamp}`,
  routeClear: (vehicleId: number, routeId: string, stamp: number): string =>
    `route:clear:${vehicleId}:${routeId}:${stamp}`,
  // Window claims shared by the frame diff and live removal events. One
  // multi-tile removal is one cue, whichever path sees it first.
  removalRoad: (): string => 'removal:road',
  removalBuilding: (): string => 'removal:building',
} as const;

// A structural view of a simulation event. FND-004 GameEvent fits directly.
export interface SimEventLike {
  readonly type: string;
  readonly tick?: number;
  readonly sequence?: number;
  readonly payload?: unknown;
}

export interface SimEventSource {
  subscribe(listener: (event: SimEventLike) => void): () => void;
}

export interface SimEventConnection {
  readonly source: SimEventSource;
  // FND-004 action wrapper whose bus feeds the audio hooks, or null when the
  // simulation already exposes its own event bus.
  readonly actions: SimActions | null;
}

const connections = new WeakMap<object, SimEventConnection>();
const bridgedSims = new WeakSet<object>();

function sourceFrom(value: unknown): SimEventSource | null {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return null;
  const candidate = value as { subscribe?: unknown };
  return typeof candidate.subscribe === 'function' ? (value as SimEventSource) : null;
}

// A simulation may expose its own bus (events, actions.events or eventBus).
// A native bus wins so app wiring and audio share one feed.
function nativeSource(sim: object): SimEventSource | null {
  const record = sim as {
    events?: unknown;
    eventBus?: unknown;
    actions?: { events?: unknown } | null;
  };
  return (
    sourceFrom(record.events) ??
    sourceFrom(record.actions?.events) ??
    sourceFrom(record.eventBus)
  );
}

// Resolve the event source for one simulation. When the simulation has no bus
// of its own, the audio layer keeps one FND-004 action wrapper per simulation
// and listens on its bus. getSimActions(sim) returns that wrapper so callers
// can run actions and emit events on the same feed.
export function connectSimEvents(sim: Simulation | null | undefined): SimEventConnection | null {
  if (!sim || typeof sim !== 'object') return null;
  const native = nativeSource(sim);
  if (native) {
    const existing = connections.get(sim);
    if (existing && existing.source === native) return existing;
    const connection: SimEventConnection = { source: native, actions: null };
    connections.set(sim, connection);
    return connection;
  }
  const cached = connections.get(sim);
  if (cached) return cached;
  try {
    const actions = createActions(sim);
    const connection: SimEventConnection = {
      source: actions.events as unknown as SimEventSource,
      actions,
    };
    connections.set(sim, connection);
    return connection;
  } catch {
    return null;
  }
}

export function resolveSimEventSource(sim: Simulation | null | undefined): SimEventSource | null {
  return connectSimEvents(sim)?.source ?? null;
}

export function getSimActions(sim: Simulation | null | undefined): SimActions | null {
  return connectSimEvents(sim)?.actions ?? null;
}

// Simulation facade methods that change simulation state. Live UI calls hit
// these facade methods. Routing them through the connected FND-004 wrapper
// emits typed events on the same bus the Director listens to, with the same
// core systems, costs and validation.
const BRIDGED_METHODS = [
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
  'tick',
] as const;

// Connect the live Simulation facade to its FND-004 action wrapper once.
// Methods that do not exist on the object (fake sims in tests) are skipped.
// Only sim.* facade calls need this bridge; getSimActions(sim) returns the same
// wrapper so future app wiring can call the actions seam directly.
export function bridgeSimEventActions(
  sim: Simulation | null | undefined,
  connection: SimEventConnection | null,
): boolean {
  if (!sim || typeof sim !== 'object') return false;
  if (!connection || !connection.actions) return false;
  if (bridgedSims.has(sim)) return true;
  const actions = connection.actions;
  const target = sim as unknown as Record<string, unknown>;
  const wrappers: Array<[string, (...args: unknown[]) => unknown]> = [];
  for (const name of BRIDGED_METHODS) {
    if (typeof target[name] !== 'function') continue;
    const method = actions[name] as unknown as (...args: unknown[]) => unknown;
    if (typeof method !== 'function') continue;
    wrappers.push([
      name,
      (...args: unknown[]) => {
        const result = method.apply(actions, args);
        // Simulation.clearOrders returns void; keep the facade contract.
        return name === 'clearOrders' ? undefined : result;
      },
    ]);
  }
  if (wrappers.length === 0) return false;
  bridgedSims.add(sim);
  for (const [name, wrapper] of wrappers) target[name] = wrapper;
  return true;
}

// Fixed simulation clock used for de-dupe ticks. Fake test states without
// tickInDay fall back to the day part instead of NaN.
export function simClockTick(state: unknown): number {
  if (!state || typeof state !== 'object') return 0;
  const record = state as { day?: unknown; tickInDay?: unknown };
  const day = typeof record.day === 'number' && Number.isFinite(record.day) ? record.day : 0;
  const tickInDay =
    typeof record.tickInDay === 'number' && Number.isFinite(record.tickInDay)
      ? record.tickInDay
      : 0;
  return day * SETTINGS.ticksPerDay + tickInDay;
}

export const EVENT_KEY_LIMIT = 256;
export const EVENT_KEY_TTL_TICKS = 64;
export const CLAIM_LIMIT = 512;
export const CLAIM_TTL_TICKS = 400;
// The alert one-shot repeats no faster than the engine's 8 s alert cooldown.
export const ALERT_REPEAT_TICKS = SETTINGS.ticksPerSecond * 8;

export type ClaimOrigin = 'event' | 'frame';

// Shared de-dupe ledger. The event path records event identities and state
// claims; the frame-diff path claims the same state facts, so the first path
// that sees a change plays it and the second one stays silent.
export class CueLedger {
  private readonly claims = new Map<string, number>();
  private readonly windowClaims = new Map<string, number>();
  private readonly eventKeys = new Map<string, number>();
  private readonly eventContents = new Map<string, number>();
  private baselineTick: number | null = null;
  private version = 0;

  // Goes up on every load reset. Claims from an older state are gone.
  get generation(): number {
    return this.version;
  }

  get baseline(): number | null {
    return this.baselineTick;
  }

  get claimCount(): number {
    return this.claims.size;
  }

  get eventKeyCount(): number {
    return this.eventKeys.size;
  }

  // Clear all claims and window claims, bump the generation and set the load
  // tick. Events before that tick are stale replays and stay silent. Consumed
  // event identities survive the reset (bounded) so a replay of an event from
  // an abandoned later timeline stays silent too.
  reset(baselineTick: number | null = null): void {
    this.claims.clear();
    this.windowClaims.clear();
    this.baselineTick = baselineTick;
    this.version += 1;
  }

  // True when an event tick is older than the loaded state. Events at the
  // loaded tick are allowed: a paused player can act right after a load
  // without the game clock moving, and the retained event keys still block
  // replays of events already consumed before the load.
  isStaleTick(tick: number | undefined): boolean {
    if (typeof tick !== 'number' || !Number.isFinite(tick)) return false;
    return this.baselineTick !== null && tick < this.baselineTick;
  }

  // Event replay guard. Returns true when this event identity was already
  // consumed; the first call records the key and returns false. An event
  // without a bus sequence also checks lookupContent against the content keys
  // recorded for earlier events, so a stripped replay stays silent. Events
  // with a sequence skip that check: a real repeated action at the same tick
  // has new content-identical payload but its own sequence.
  seenEvent(
    key: string,
    now: number,
    lookupContent: string | null = null,
    recordContent?: string,
  ): boolean {
    this.pruneEvents(now);
    if (this.eventKeys.has(key)) return true;
    if (lookupContent !== null && this.eventContents.has(lookupContent)) return true;
    this.eventKeys.set(key, now);
    while (this.eventKeys.size > EVENT_KEY_LIMIT) {
      const oldest = this.eventKeys.keys().next().value;
      if (oldest === undefined) break;
      this.eventKeys.delete(oldest);
    }
    if (recordContent !== undefined) {
      this.eventContents.set(recordContent, now);
      while (this.eventContents.size > EVENT_KEY_LIMIT) {
        const oldest = this.eventContents.keys().next().value;
        if (oldest === undefined) break;
        this.eventContents.delete(oldest);
      }
    }
    return false;
  }

  // Shared exact claim. The first caller wins and plays the cue.
  claim(key: string, stamp: number): boolean {
    if (this.claims.has(key)) return false;
    this.claims.set(key, stamp);
    this.pruneClaims(stamp);
    return true;
  }

  hasClaim(key: string): boolean {
    return this.claims.has(key);
  }

  release(key: string): void {
    this.claims.delete(key);
  }

  // True when any exact claim under prefix was made in the inclusive stamp
  // window. Used by the alert cooldown, which is shared by both paths.
  hasClaimSince(prefix: string, from: number, to: number): boolean {
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    for (const [key, stamp] of this.claims) {
      if (key.startsWith(prefix) && stamp >= lo && stamp <= hi) return true;
    }
    return false;
  }

  // Claim a state transition for one path ('event' or 'frame'). The claim is
  // taken unless the other path already claimed the same prefix inside the
  // frame clock window from..stamp. A path never suppresses itself, so two
  // real same-tick transitions (for example order moves while paused) both
  // play, while the second path for one transition stays silent.
  claimWindow(
    prefix: string,
    stamp: number,
    origin: ClaimOrigin,
    from: number,
  ): boolean {
    const other: ClaimOrigin = origin === 'event' ? 'frame' : 'event';
    if (this.hasWindowClaim(prefix, other, from, stamp)) return false;
    this.windowClaims.set(`${prefix}|${origin}`, stamp);
    this.pruneWindowClaims(stamp);
    return true;
  }

  // True when the given path claimed this transition prefix in the inclusive
  // clock window.
  hasWindowClaim(prefix: string, origin: ClaimOrigin, from: number, to: number): boolean {
    const stamp = this.windowClaims.get(`${prefix}|${origin}`);
    if (stamp === undefined) return false;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    return stamp >= lo && stamp <= hi;
  }

  // Alert one-shot shared by the event and frame paths. A new alert text (or
  // a new vehicle) has its own key; the same alert repeats at most once per
  // ALERT_REPEAT_TICKS of game time.
  claimAlert(vehicleId: number, alertKey: string, tick: number): boolean {
    const prefix = `alert:${vehicleId}:${alertKey}:`;
    if (this.hasClaimSince(prefix, tick - ALERT_REPEAT_TICKS + 1, tick)) return false;
    return this.claim(
      `${prefix}${Math.floor(Math.max(0, tick) / ALERT_REPEAT_TICKS)}`,
      tick,
    );
  }

  private pruneEvents(now: number): void {
    const cutoff = now - EVENT_KEY_TTL_TICKS;
    for (const [key, stamp] of this.eventKeys) {
      if (stamp < cutoff) this.eventKeys.delete(key);
    }
    for (const [key, stamp] of this.eventContents) {
      if (stamp < cutoff) this.eventContents.delete(key);
    }
  }

  private pruneClaims(now: number): void {
    const cutoff = now - CLAIM_TTL_TICKS;
    for (const [key, stamp] of this.claims) {
      if (stamp < cutoff) this.claims.delete(key);
    }
    while (this.claims.size > CLAIM_LIMIT) {
      const oldest = this.claims.keys().next().value;
      if (oldest === undefined) break;
      this.claims.delete(oldest);
    }
  }

  private pruneWindowClaims(now: number): void {
    const cutoff = now - CLAIM_TTL_TICKS;
    for (const [key, stamp] of this.windowClaims) {
      if (stamp < cutoff) this.windowClaims.delete(key);
    }
    while (this.windowClaims.size > CLAIM_LIMIT) {
      const oldest = this.windowClaims.keys().next().value;
      if (oldest === undefined) break;
      this.windowClaims.delete(oldest);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stableValue(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${key}:${stableValue(value[key])}`)
      .join(',')}}`;
  }
  return '';
}

const SUBJECT_KEYS = [
  'vehicleId',
  'vehicleTypeId',
  'routeId',
  'groupId',
  'orderId',
  'stopId',
  'depotId',
  'stationId',
  'index',
  'from',
  'to',
  'amount',
  'payment',
  'count',
  'load',
  'alert',
  'key',
  'message',
  'reason',
  'cargoTypeId',
  'name',
  'tile',
  'orderIds',
] as const;

function eventSubject(payload: unknown): string {
  if (payload === undefined) return '';
  if (!isRecord(payload)) return stableValue(payload).slice(0, 160);
  const parts: string[] = [];
  for (const key of SUBJECT_KEYS) {
    if (payload[key] !== undefined) parts.push(`${key}=${stableValue(payload[key])}`);
  }
  return parts.length > 0 ? parts.join('&').slice(0, 160) : stableValue(payload).slice(0, 160);
}

function eventTickKey(event: SimEventLike): string {
  return typeof event.tick === 'number' && Number.isFinite(event.tick) ? String(event.tick) : '-';
}

// Identity used by the event replay guard. It keeps the bus sequence when
// present, so a replayed recorded event matches while two real same-tick
// actions with the same payload (each with its own sequence) stay distinct.
// Events without a sequence fall back to type, tick and payload subjects.
export function eventIdentityKey(event: SimEventLike): string {
  const sequence =
    typeof event.sequence === 'number' && Number.isFinite(event.sequence)
      ? event.sequence
      : '-';
  return `${event.type}|${eventTickKey(event)}|${sequence}|${eventSubject(event.payload)}`;
}

// Identity without the bus sequence, recorded alongside every event identity
// so a stripped replay (no sequence) of a consumed event stays silent.
export function eventContentKey(event: SimEventLike): string {
  return `${event.type}|${eventTickKey(event)}|${eventSubject(event.payload)}`;
}
