import { CARGO_CATALOG, type CargoClass } from '../../data/cargo/catalog';
import type { SoundName, SoundPlayOptions } from '../synth';

// Cargo pickup and delivery cue layers for Tycoon 3D.
//
// Every live cargo type gets its class from the cargo catalog (general, bulk,
// liquid, chilled, heavy or mail). Each class has a base pickup layer and a
// base delivery layer plus a full-load accent layer. The amount scales the
// unit count and pitch, and the accent layers play only when the load is full.
// The tracker turns cargo snapshots into one pickup or delivery event per real
// change, and the player gates those events through pause, mute and hidden
// checks before calling AudioEngine.play (which enforces the per-sound voice
// and cooldown limits).

export type CargoCueKind = 'pickup' | 'delivery';

export interface CargoCueLayer {
  sound: SoundName;
  pitch: number;
  delay: number;
  // True when the layer plays only for a full load (amount >= capacity).
  fullOnly: boolean;
}

export interface CargoCueProfile {
  cargoClass: CargoClass;
  pickup: readonly CargoCueLayer[];
  delivery: readonly CargoCueLayer[];
}

export interface CargoCueRequest {
  cargoTypeId: string;
  amount: number;
  capacity: number;
  startUnit?: number;
  full?: boolean;
}

export interface CargoCuePlan {
  kind: CargoCueKind;
  cargoTypeId: string;
  cargoClass: CargoClass;
  amount: number;
  capacity: number;
  full: boolean;
  layers: CargoCueLayer[];
  plays: Array<{ sound: SoundName; opts: SoundPlayOptions }>;
}

export interface CargoCueSnapshot {
  cargoTypeId: string | null;
  cargoAmount: number;
  capacity: number;
  trips: number;
}

export interface CargoCueEvent {
  kind: CargoCueKind;
  cargoTypeId: string;
  amount: number;
  capacity: number;
  startUnit: number;
  full: boolean;
  // Optional vehicle id: each vehicle gets its own cooldown key so two vehicles
  // picking up the same cargo in one frame both play their cue.
  vehicleId?: number;
}

export interface CargoCueEngine {
  play(name: SoundName, opts?: SoundPlayOptions): void;
  isMuted?: () => boolean;
  isHidden?: () => boolean;
}

export interface CargoCuePlayerOptions {
  cooldownMs?: number;
  maxLayers?: number;
  now?: () => number;
}

// One cue never schedules more than two layers, and repeated cues for the same
// cargo type and kind wait for the cooldown before they can play again.
export const CARGO_CUE_COOLDOWN_MS = 80;
export const CARGO_CUE_MAX_LAYERS = 2;

interface ClassCueConfig {
  basePitch: number;
  pickupAccent: SoundName;
  pickupAccentPitch: number;
  pickupAccentDelay: number;
  deliveryAccent: SoundName;
  deliveryAccentPitch: number;
  deliveryAccentDelay: number;
}

const CLASS_CUE_CONFIG: Record<CargoClass, ClassCueConfig> = {
  general: {
    basePitch: 1.0,
    pickupAccent: 'orderLoad',
    pickupAccentPitch: 1.0,
    pickupAccentDelay: 0.03,
    deliveryAccent: 'uiClick',
    deliveryAccentPitch: 1.0,
    deliveryAccentDelay: 0.05,
  },
  bulk: {
    basePitch: 0.82,
    pickupAccent: 'orderLoad',
    pickupAccentPitch: 0.8,
    pickupAccentDelay: 0.03,
    deliveryAccent: 'uiClick',
    deliveryAccentPitch: 0.8,
    deliveryAccentDelay: 0.05,
  },
  liquid: {
    basePitch: 1.12,
    pickupAccent: 'orderLoad',
    pickupAccentPitch: 1.1,
    pickupAccentDelay: 0.03,
    deliveryAccent: 'uiClick',
    deliveryAccentPitch: 1.1,
    deliveryAccentDelay: 0.05,
  },
  chilled: {
    basePitch: 1.28,
    pickupAccent: 'uiClick',
    pickupAccentPitch: 1.2,
    pickupAccentDelay: 0.04,
    deliveryAccent: 'uiClick',
    deliveryAccentPitch: 1.25,
    deliveryAccentDelay: 0.05,
  },
  heavy: {
    basePitch: 0.68,
    pickupAccent: 'orderLoad',
    pickupAccentPitch: 0.65,
    pickupAccentDelay: 0.05,
    deliveryAccent: 'orderLoad',
    deliveryAccentPitch: 0.7,
    deliveryAccentDelay: 0.08,
  },
  mail: {
    basePitch: 1.45,
    pickupAccent: 'uiClick',
    pickupAccentPitch: 1.4,
    pickupAccentDelay: 0.03,
    deliveryAccent: 'uiClick',
    deliveryAccentPitch: 1.5,
    deliveryAccentDelay: 0.07,
  },
};

function buildProfile(cargoClass: CargoClass): CargoCueProfile {
  const config = CLASS_CUE_CONFIG[cargoClass];
  return {
    cargoClass,
    pickup: [
      { sound: 'cargoLoad', pitch: config.basePitch, delay: 0, fullOnly: false },
      {
        sound: config.pickupAccent,
        pitch: config.pickupAccentPitch,
        delay: config.pickupAccentDelay,
        fullOnly: true,
      },
    ],
    delivery: [
      { sound: 'coin', pitch: config.basePitch, delay: 0, fullOnly: false },
      {
        sound: config.deliveryAccent,
        pitch: config.deliveryAccentPitch,
        delay: config.deliveryAccentDelay,
        fullOnly: true,
      },
    ],
  };
}

export const CARGO_CUE_PROFILES: Readonly<Record<CargoClass, CargoCueProfile>> = {
  general: buildProfile('general'),
  bulk: buildProfile('bulk'),
  liquid: buildProfile('liquid'),
  chilled: buildProfile('chilled'),
  heavy: buildProfile('heavy'),
  mail: buildProfile('mail'),
};

// Live cargo types get their class from the catalog; unknown ids fall back to
// the general profile so a stale save cannot break the cue path.
export function cargoClassFor(cargoTypeId: string): CargoClass {
  const cargo = CARGO_CATALOG.find((entry) => entry.id === cargoTypeId);
  return cargo?.cargoClass ?? 'general';
}

export function cargoCueProfileFor(cargoTypeId: string): CargoCueProfile {
  return CARGO_CUE_PROFILES[cargoClassFor(cargoTypeId)];
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

// Build the cue layers for one pickup or delivery. The amount scales the unit
// count and pitch; full loads add the class accent layer.
export function planCargoCue(kind: CargoCueKind, request: CargoCueRequest): CargoCuePlan {
  const cargoClass = cargoClassFor(request.cargoTypeId);
  const profile = CARGO_CUE_PROFILES[cargoClass];
  const amount = clampInt(request.amount, 0, Number.MAX_SAFE_INTEGER);
  const capacity = clampInt(request.capacity, 0, Number.MAX_SAFE_INTEGER);
  const full = request.full ?? (capacity > 0 && amount >= capacity);
  const layers =
    amount > 0
      ? (kind === 'pickup' ? profile.pickup : profile.delivery).filter(
          (layer) => !layer.fullOnly || full,
        )
      : [];
  const amountPitch = 1 + Math.min(1, amount / Math.max(1, capacity)) * 0.04;
  const startUnit = clampInt(request.startUnit ?? 1, 1, 10);
  const plays: Array<{ sound: SoundName; opts: SoundPlayOptions }> = [];
  for (const layer of layers) {
    const opts: SoundPlayOptions = { pitch: layer.pitch * amountPitch };
    if (layer.delay > 0) opts.delay = layer.delay;
    if (layer.sound === 'cargoLoad') {
      opts.count = Math.min(12, amount);
      opts.start = startUnit;
    }
    plays.push({ sound: layer.sound, opts });
  }
  return {
    kind,
    cargoTypeId: request.cargoTypeId,
    cargoClass,
    amount,
    capacity,
    full,
    layers: [...layers],
    plays,
  };
}

function normalizeSnapshot(snapshot: CargoCueSnapshot): CargoCueSnapshot {
  return {
    cargoTypeId: snapshot.cargoTypeId,
    cargoAmount: clampInt(snapshot.cargoAmount, 0, Number.MAX_SAFE_INTEGER),
    capacity: clampInt(snapshot.capacity, 0, Number.MAX_SAFE_INTEGER),
    trips: clampInt(snapshot.trips, 0, Number.MAX_SAFE_INTEGER),
  };
}

// Diffs cargo snapshots so each real pickup or delivery produces one event.
// Repeated snapshots produce nothing, and a type swap starts at unit 1.
export class CargoCueTracker {
  private prev: CargoCueSnapshot;

  constructor(initial: CargoCueSnapshot) {
    this.prev = normalizeSnapshot(initial);
  }

  reset(snapshot: CargoCueSnapshot): void {
    this.prev = normalizeSnapshot(snapshot);
  }

  update(snapshot: CargoCueSnapshot): CargoCueEvent[] {
    const prev = this.prev;
    const next = normalizeSnapshot(snapshot);
    const events: CargoCueEvent[] = [];

    // Delivery first: a trip increment means the previous cargo load was delivered.
    if (next.trips > prev.trips && prev.cargoTypeId !== null && prev.cargoAmount > 0) {
      const delivered = prev.cargoAmount;
      events.push({
        kind: 'delivery',
        cargoTypeId: prev.cargoTypeId,
        amount: delivered,
        capacity: prev.capacity,
        startUnit: 1,
        full: prev.capacity > 0 && delivered >= prev.capacity,
      });
    }

    // Pickup: the amount grew, or the cargo type changed (processor stop swap).
    const typeChanged = next.cargoTypeId !== null && prev.cargoTypeId !== next.cargoTypeId;
    if (next.cargoTypeId !== null && (typeChanged || next.cargoAmount > prev.cargoAmount)) {
      const fromUnits = typeChanged ? 0 : prev.cargoAmount;
      const added = Math.max(0, next.cargoAmount - fromUnits);
      if (added > 0) {
        events.push({
          kind: 'pickup',
          cargoTypeId: next.cargoTypeId,
          amount: added,
          capacity: next.capacity,
          startUnit: fromUnits + 1,
          full: next.capacity > 0 && next.cargoAmount >= next.capacity,
        });
      }
    }

    this.prev = next;
    return events;
  }
}

// Plays planned cargo cues through the audio engine with pause, mute, hidden,
// cooldown and layer-cap gates. AudioEngine.play still enforces the per-sound
// voice and cooldown limits.
export class CargoCuePlayer {
  private readonly cooldownMs: number;
  private readonly maxLayers: number;
  private readonly now: () => number;
  private readonly lastPlayed = new Map<string, number>();
  private paused = false;

  constructor(
    private readonly engine: CargoCueEngine,
    options: CargoCuePlayerOptions = {},
  ) {
    this.cooldownMs = options.cooldownMs ?? CARGO_CUE_COOLDOWN_MS;
    this.maxLayers = options.maxLayers ?? CARGO_CUE_MAX_LAYERS;
    this.now = options.now ?? (() => performance.now());
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  reset(): void {
    this.lastPlayed.clear();
  }

  play(events: readonly CargoCueEvent[], paused: boolean = this.paused): CargoCuePlan[] {
    if (paused) return [];
    const plans: CargoCuePlan[] = [];
    for (const event of events) {
      const plan = this.playEvent(event);
      if (plan) plans.push(plan);
    }
    return plans;
  }

  playEvent(event: CargoCueEvent): CargoCuePlan | null {
    if (this.paused) return null;
    if (this.engine.isMuted?.() || this.engine.isHidden?.()) return null;
    if (event.amount <= 0) return null;

    const vehicleKey = event.vehicleId === undefined ? '' : `${event.vehicleId}:`;
    const key = `${vehicleKey}${event.kind}:${event.cargoTypeId}`;
    const now = this.now();
    const last = this.lastPlayed.get(key);
    if (last !== undefined && now - last < this.cooldownMs) return null;

    const plan = planCargoCue(event.kind, event);
    if (plan.plays.length === 0) return null;
    const plays = plan.plays.slice(0, this.maxLayers);
    const layers = plan.layers.slice(0, this.maxLayers);
    for (const play of plays) this.engine.play(play.sound, play.opts);
    this.lastPlayed.set(key, now);
    return { ...plan, layers, plays };
  }
}
