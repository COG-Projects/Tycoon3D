import type { SimEvent } from '../../contracts/sim';
import type { Orientation } from '../../data/orientation';
import type { LoadCondition, TileCoord } from '../types';

// Typed simulation events. UI, render and audio modules subscribe to these events and read
// simulation state. They never mutate state. Payloads are copied and frozen before delivery.

export type EventTile = Readonly<TileCoord>;

export interface RoadBuiltPayload {
  readonly tiles: readonly EventTile[];
  readonly cost: number;
  readonly money: number;
}

export interface RoadRemovedPayload {
  readonly tiles: readonly EventTile[];
}

export interface DepotBuiltPayload {
  readonly depotId: number;
  readonly tile: EventTile;
  readonly orientation: Orientation;
  readonly cost: number;
  readonly money: number;
}

export interface DepotBulldozedPayload {
  readonly depotId: number;
  readonly tile: EventTile;
  readonly orientation: Orientation;
}

export interface StationBuiltPayload {
  readonly stationId: number;
  readonly tile: EventTile;
  readonly orientation: Orientation;
  readonly industryId: number | null;
  readonly cost: number;
  readonly money: number;
}

export interface StationBulldozedPayload {
  readonly stationId: number;
  readonly tile: EventTile;
  readonly orientation: Orientation;
  readonly industryId: number | null;
}

export interface VehicleBoughtPayload {
  readonly vehicleId: number;
  readonly name: string;
  readonly vehicleTypeId: string;
  readonly tile: EventTile;
  readonly cost: number;
  readonly money: number;
}

export interface OrderAddedPayload {
  readonly orderId: number;
  readonly stopId: number;
  readonly tile: EventTile;
  readonly index: number;
  readonly load: LoadCondition;
}

export interface OrderRemovedPayload {
  readonly orderId: number;
  readonly stopId: number;
  readonly tile: EventTile;
  readonly index: number;
}

export interface OrderMovedPayload {
  readonly orderId: number;
  readonly stopId: number;
  readonly from: number;
  readonly to: number;
}

export interface OrderLoadChangedPayload {
  readonly orderId: number;
  readonly stopId: number;
  readonly index: number;
  readonly load: LoadCondition;
}

export interface OrdersClearedPayload {
  readonly count: number;
}

export interface DeliveryPaidPayload {
  readonly vehicleId: number;
  readonly vehicleTypeId: string;
  readonly cargoTypeId: string;
  readonly amount: number;
  readonly payment: number;
  readonly money: number;
  readonly day: number;
  readonly orderId: number | null;
  readonly stopId: number | null;
  readonly industryId: number | null;
  readonly tile: EventTile;
}

// One payload entry for each event type. Add a key here when a new typed event is added.
export interface GameEventPayloads {
  roadBuilt: RoadBuiltPayload;
  roadRemoved: RoadRemovedPayload;
  depotBuilt: DepotBuiltPayload;
  depotBulldozed: DepotBulldozedPayload;
  stationBuilt: StationBuiltPayload;
  stationBulldozed: StationBulldozedPayload;
  vehicleBought: VehicleBoughtPayload;
  orderAdded: OrderAddedPayload;
  orderRemoved: OrderRemovedPayload;
  orderMoved: OrderMovedPayload;
  orderLoadChanged: OrderLoadChangedPayload;
  ordersCleared: OrdersClearedPayload;
  deliveryPaid: DeliveryPaidPayload;
}

export type GameEventType = keyof GameEventPayloads;

export type GameEventFor<K extends GameEventType> = SimEvent<GameEventPayloads[K]> & {
  readonly type: K;
  readonly tick: number;
  readonly sequence: number;
  readonly payload: GameEventPayloads[K];
};

export type GameEvent = { [K in GameEventType]: GameEventFor<K> }[GameEventType];

export type GameEventListener = (event: GameEvent) => void;
export type TypedGameEventListener<K extends GameEventType> = (
  event: GameEventFor<K>,
) => void;

export interface EventBusOptions {
  // Tick number that events get when the caller does not pass one. Default: 0.
  tick?: number | (() => number);
  // Called when a subscriber throws. Listener errors never stop the simulation or other listeners.
  onError?: (error: unknown, event: GameEvent) => void;
}

export interface EventBus {
  // Emit a typed event. The optional tick overrides the bus tick provider.
  emit<K extends GameEventType>(
    type: K,
    payload: GameEventPayloads[K],
    tick?: number,
  ): GameEventFor<K>;
  // Subscribe to all events.
  subscribe(listener: GameEventListener): () => void;
  // Subscribe to one event type.
  subscribe<K extends GameEventType>(type: K, listener: TypedGameEventListener<K>): () => void;
  // Count active listeners. With a type, wildcard listeners are included.
  listenerCount(type?: GameEventType): number;
}

interface Subscription {
  type: GameEventType | null;
  listener: GameEventListener;
  active: boolean;
}

// Copy JSON-like event data so subscribers get their own frozen snapshot. The simulation state
// and the caller's payload object are never frozen or exposed.
function cloneAndFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const copy = value.map((entry) => cloneAndFreeze(entry));
    return Object.freeze(copy) as unknown as T;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = cloneAndFreeze(entry);
  }
  return Object.freeze(copy) as T;
}

export function createEventBus(options: EventBusOptions = {}): EventBus {
  const subscriptions: Subscription[] = [];
  let sequence = 0;

  const tickFor = (override?: number): number => {
    if (override !== undefined) return override;
    const provider = options.tick;
    return typeof provider === 'function' ? provider() : provider ?? 0;
  };

  const emit = <K extends GameEventType>(
    type: K,
    payload: GameEventPayloads[K],
    tick?: number,
  ): GameEventFor<K> => {
    sequence += 1;
    const event = Object.freeze({
      type,
      tick: tickFor(tick),
      sequence,
      payload: cloneAndFreeze(payload),
    }) as unknown as GameEventFor<K>;

    // Snapshot the list so subscribe and unsubscribe calls inside a listener are safe.
    for (const subscription of [...subscriptions]) {
      if (!subscription.active) continue;
      if (subscription.type !== null && subscription.type !== type) continue;
      try {
        subscription.listener(event as GameEvent);
      } catch (error) {
        if (options.onError) {
          try {
            options.onError(error, event as GameEvent);
          } catch {
            // An error reporter must not stop the simulation either.
          }
        } else {
          console.error(`Sim event listener failed for ${type}:`, error);
        }
      }
    }
    return event;
  };

  function subscribe(listener: GameEventListener): () => void;
  function subscribe<K extends GameEventType>(
    type: K,
    listener: TypedGameEventListener<K>,
  ): () => void;
  function subscribe(first: GameEventType | GameEventListener, second?: unknown): () => void {
    let type: GameEventType | null;
    let listener: GameEventListener;
    if (typeof first === 'string') {
      if (typeof second !== 'function') {
        throw new TypeError('An event listener function is required.');
      }
      type = first as GameEventType;
      listener = second as GameEventListener;
    } else {
      type = null;
      listener = first;
    }
    const subscription: Subscription = { type, listener, active: true };
    subscriptions.push(subscription);
    return () => {
      if (!subscription.active) return;
      subscription.active = false;
      const index = subscriptions.indexOf(subscription);
      if (index >= 0) subscriptions.splice(index, 1);
    };
  }

  return {
    emit,
    subscribe,
    listenerCount(type?: GameEventType): number {
      return subscriptions.filter(
        (subscription) =>
          subscription.active &&
          (type === undefined || subscription.type === null || subscription.type === type),
      ).length;
    },
  };
}

export interface EventRecorder {
  readonly events: readonly GameEvent[];
  stop(): void;
}

// Subscribe a recorder to a bus. The event list keeps events in emit order for tests and replays.
export function recordEvents(events: EventBus): EventRecorder {
  const recorded: GameEvent[] = [];
  const stop = events.subscribe((event) => {
    recorded.push(event);
  });
  return { events: recorded, stop };
}
