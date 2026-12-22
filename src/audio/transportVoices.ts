// Transport voices for trains, ships and aircraft (AUD-015).
//
// Pure, deterministic voice model: it maps a transport and vehicle class to an
// engine loop profile or a cue, turns simulation events into depart, arrive and
// stuck cue requests, and caps voices with per-vehicle cooldowns and a global
// voice budget. It never touches Web Audio, the DOM, timers or simulation
// state, and it never mutates the objects passed in.

export type TransportFamily = 'train' | 'ship' | 'aircraft';
export type EngineLoopKind = 'train-clack' | 'ship-low-engine' | 'aircraft-prop' | 'aircraft-jet';
export type TransportCueKind = 'depart' | 'arrive' | 'stuck';
export type TransportCueId =
  | 'train-horn'
  | 'train-bell'
  | 'train-clank'
  | 'ship-horn'
  | 'ship-bell'
  | 'ship-clank'
  | 'aircraft-prop-buzz'
  | 'aircraft-jet-whoosh'
  | 'aircraft-chime'
  | 'aircraft-warning';

export interface EngineLoopProfile {
  readonly kind: EngineLoopKind;
  readonly family: TransportFamily;
  readonly vehicleClass: string;
  // Bed of partials and noise modulation, all relative to baseHz.
  readonly baseHz: number;
  readonly harmonics: readonly number[];
  readonly rateHz: number;
  readonly noiseLevel: number;
  readonly gain: number;
}

export interface TransportCueDef {
  readonly id: TransportCueId;
  readonly kind: TransportCueKind;
  readonly family: TransportFamily;
  readonly vehicleClass: string;
  readonly freqs: readonly number[];
  readonly durationSeconds: number;
  readonly gain: number;
  readonly cooldownSeconds: number;
}

export const TRANSPORT_FAMILIES: readonly TransportFamily[] = ['train', 'ship', 'aircraft'];
export const TRANSPORT_CUE_KINDS: readonly TransportCueKind[] = ['depart', 'arrive', 'stuck'];

export const TRANSPORT_VOICE_BOUNDS = Object.freeze({
  maxCueVoices: 12,
  maxEngineLoops: 8,
  maxCueHoldSeconds: 4,
  maxCueDurationSeconds: 2.5,
  maxCooldownSeconds: 6,
  maxProfiles: 48,
});

const MAX_SEEN_EVENTS = 512;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

// Map any transport name to its voice family. Road and unknown values return null.
export function transportFamily(transport: unknown): TransportFamily | null {
  const kind = text(transport);
  if (kind === 'train' || kind === 'rail' || kind === 'locomotive') return 'train';
  if (kind === 'boat' || kind === 'ship' || kind === 'water' || kind === 'ferry') return 'ship';
  if (kind === 'plane' || kind === 'air' || kind === 'aircraft' || kind === 'jet' || kind === 'prop') return 'aircraft';
  return null;
}

// Engine loop profile keyed by transport and class. Road and unknown transports
// return null. Values are small, stable and safe for a looping synth voice.
export function engineLoopForVehicle(transport: unknown, vehicleClass?: unknown): EngineLoopProfile | null {
  const family = transportFamily(transport);
  if (!family) return null;
  const cls = text(vehicleClass);
  if (family === 'train') {
    if (cls.includes('steam')) {
      return Object.freeze({
        kind: 'train-clack' as const,
        family,
        vehicleClass: 'steam',
        baseHz: 92,
        harmonics: Object.freeze([1, 2, 3]),
        rateHz: 1.9,
        noiseLevel: 0.4,
        gain: 0.5,
      });
    }
    if (cls.includes('electric')) {
      return Object.freeze({
        kind: 'train-clack' as const,
        family,
        vehicleClass: 'electric',
        baseHz: 132,
        harmonics: Object.freeze([1, 2, 3, 4]),
        rateHz: 3.1,
        noiseLevel: 0.22,
        gain: 0.46,
      });
    }
    const diesel = cls.includes('diesel') || cls.includes('freight') || cls.includes('cargo');
    return Object.freeze({
      kind: 'train-clack' as const,
      family,
      vehicleClass: diesel ? 'diesel' : 'default',
      baseHz: diesel ? 112 : 104,
      harmonics: Object.freeze([1, 2, 3]),
      rateHz: diesel ? 2.6 : 2.4,
      noiseLevel: 0.35,
      gain: 0.5,
    });
  }
  if (family === 'ship') {
    if (cls.includes('speed') || cls.includes('ferry')) {
      return Object.freeze({
        kind: 'ship-low-engine' as const,
        family,
        vehicleClass: 'fast',
        baseHz: 58,
        harmonics: Object.freeze([1, 2]),
        rateHz: 4.2,
        noiseLevel: 0.28,
        gain: 0.45,
      });
    }
    if (cls.includes('tug')) {
      return Object.freeze({
        kind: 'ship-low-engine' as const,
        family,
        vehicleClass: 'tug',
        baseHz: 64,
        harmonics: Object.freeze([1, 2, 3]),
        rateHz: 3.6,
        noiseLevel: 0.32,
        gain: 0.5,
      });
    }
    const cargo = cls.includes('cargo') || cls.includes('tanker') || cls.includes('freight');
    return Object.freeze({
      kind: 'ship-low-engine' as const,
      family,
      vehicleClass: cargo ? 'cargo' : 'default',
      baseHz: cargo ? 48 : 52,
      harmonics: Object.freeze([1, 2]),
      rateHz: cargo ? 2.8 : 3.2,
      noiseLevel: 0.25,
      gain: 0.48,
    });
  }
  const jet = cls.includes('jet') || cls.includes('airliner') || cls.includes('cargo');
  if (jet) {
    return Object.freeze({
      kind: 'aircraft-jet' as const,
      family,
      vehicleClass: 'jet',
      baseHz: 180,
      harmonics: Object.freeze([1, 1.5, 2]),
      rateHz: 6.5,
      noiseLevel: 0.55,
      gain: 0.4,
    });
  }
  const turboprop = cls.includes('turbo');
  return Object.freeze({
    kind: 'aircraft-prop' as const,
    family,
    vehicleClass: turboprop ? 'turboprop' : 'prop',
    baseHz: turboprop ? 120 : 140,
    harmonics: Object.freeze([1, 2, 4]),
    rateHz: turboprop ? 8.5 : 9.5,
    noiseLevel: 0.3,
    gain: 0.42,
  });
}

function freezeCue(
  id: TransportCueId,
  kind: TransportCueKind,
  family: TransportFamily,
  vehicleClass: string,
  freqs: readonly number[],
  durationSeconds: number,
  gain: number,
  cooldownSeconds: number,
): TransportCueDef {
  return Object.freeze({
    id,
    kind,
    family,
    vehicleClass,
    freqs: Object.freeze([...freqs]),
    durationSeconds,
    gain,
    cooldownSeconds,
  });
}

// Cue definition for a transport, cue kind and class. Aircraft differ by class:
// jets whoosh, props buzz. Road and unknown transports return null.
export function cueForTransportCue(
  transport: unknown,
  cue: TransportCueKind,
  vehicleClass?: unknown,
): TransportCueDef | null {
  const family = transportFamily(transport);
  if (!family || !TRANSPORT_CUE_KINDS.includes(cue)) return null;
  const cls = text(vehicleClass);
  if (family === 'train') {
    if (cue === 'depart') return freezeCue('train-horn', cue, family, 'default', [311, 370, 415], 0.9, 0.5, 2);
    if (cue === 'arrive') return freezeCue('train-bell', cue, family, 'default', [660, 880], 0.7, 0.38, 1.5);
    return freezeCue('train-clank', cue, family, 'default', [180, 140], 0.35, 0.35, 1.2);
  }
  if (family === 'ship') {
    if (cue === 'depart') return freezeCue('ship-horn', cue, family, 'default', [98, 123, 147], 1.4, 0.5, 2.5);
    if (cue === 'arrive') return freezeCue('ship-bell', cue, family, 'default', [440, 554], 0.9, 0.36, 1.5);
    return freezeCue('ship-clank', cue, family, 'default', [120, 90], 0.4, 0.34, 1.2);
  }
  const jet = cls.includes('jet') || cls.includes('airliner') || cls.includes('cargo');
  if (cue === 'depart') {
    return jet
      ? freezeCue('aircraft-jet-whoosh', cue, family, 'jet', [220, 330, 440], 1.2, 0.42, 2)
      : freezeCue('aircraft-prop-buzz', cue, family, 'prop', [180, 240], 0.6, 0.38, 2);
  }
  if (cue === 'arrive') return freezeCue('aircraft-chime', cue, family, cls || 'default', [784, 988], 0.6, 0.34, 1.5);
  return freezeCue('aircraft-warning', cue, family, cls || 'default', [520, 520], 0.45, 0.36, 1.2);
}

// --- Simulation event mapping -------------------------------------------------

export interface TransportSimEvent {
  readonly type?: string;
  readonly tick?: number;
  readonly sequence?: number;
  readonly transport?: unknown;
  readonly payload?: { readonly [key: string]: unknown } | null;
}

export interface TransportCueRequest {
  readonly cue: TransportCueKind;
  readonly vehicleId: number | string;
  readonly transport: unknown;
  readonly vehicleClass: string;
  readonly tick: number;
  readonly key: string;
}

function payloadText(payload: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = text(payload[key]);
    if (value.length > 0) return value;
  }
  return '';
}

function payloadValue(payload: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = payload[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

// Turn one simulation event into zero or one cue request. Depart, arrive and
// stuck events (or a vehicleStatusChanged event with a matching status) for a
// train, ship or aircraft produce a request; road vehicles and other events are
// ignored. The event object is only read, never changed.
export function cueRequestsFromSimEvent(event: TransportSimEvent | null | undefined): TransportCueRequest[] {
  if (!event || typeof event !== 'object') return [];
  const type = text(event.type);
  if (type.length === 0) return [];
  const payload =
    event.payload && typeof event.payload === 'object' ? (event.payload as Record<string, unknown>) : {};
  const status = payloadText(payload, ['status', 'state', 'vehicleStatus']);

  let cue: TransportCueKind | null = null;
  if (type.includes('depart')) cue = 'depart';
  else if (type.includes('arriv') || type === 'deliverypaid' || type === 'delivered') cue = 'arrive';
  else if (type.includes('stuck') || type.includes('blocked')) cue = 'stuck';
  else if (type.includes('status')) {
    if (status === 'stuck' || status === 'blocked') cue = 'stuck';
    else if (status === 'driving' || status === 'departing' || status === 'moving') cue = 'depart';
    else if (status === 'arrived' || status === 'docked' || status === 'landed') cue = 'arrive';
  }
  if (!cue) return [];

  const transport = payloadValue(payload, ['transport', 'vehicleTransport', 'mode']) ?? event.transport;
  if (!transportFamily(transport)) return [];
  const vehicleClass = payloadText(payload, ['vehicleClass', 'vehicleTypeId', 'classId', 'class', 'typeId']);
  const rawId = payloadValue(payload, ['vehicleId', 'id', 'truckId', 'unitId']);
  const vehicleId =
    typeof rawId === 'number' && Number.isFinite(rawId)
      ? rawId
      : typeof rawId === 'string' && rawId.length > 0
        ? rawId
        : 'fleet';
  const tick = finiteNumber(event.tick, 0);
  const sequence = finiteNumber(event.sequence, -1);
  const key = `${type}:${tick}:${sequence.toString()}:${String(vehicleId)}:${cue}`;
  return [
    Object.freeze({
      cue,
      vehicleId,
      transport,
      vehicleClass,
      tick,
      key,
    }),
  ];
}

// --- Voice bank: caps, cooldowns and gates ------------------------------------

export interface TransportVoiceOptions {
  maxCueVoices?: number;
  maxEngineLoops?: number;
  maxCueHoldSeconds?: number;
  globalCueGapSeconds?: number;
  startTime?: number;
}

export interface ScheduledTransportCue {
  readonly id: TransportCueId;
  readonly kind: TransportCueKind;
  readonly family: TransportFamily;
  readonly vehicleClass: string;
  readonly vehicleId: number | string;
  readonly freqs: readonly number[];
  readonly gain: number;
  readonly startTime: number;
  readonly endTime: number;
  readonly key: string;
}

export interface TransportVehicleSnapshot {
  readonly id: number | string;
  readonly transport: unknown;
  readonly vehicleClass?: string | null;
  readonly moving?: boolean;
  readonly speed?: number;
}

export interface EngineLoopVoice {
  readonly vehicleId: number | string;
  readonly profile: EngineLoopProfile;
  readonly gain: number;
  readonly moving: boolean;
}

interface ActiveCue {
  readonly endTime: number;
  readonly key: string;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

// Stateful but audio-free voice bank. Feed it sim events (handleSimEvent) and
// vehicle snapshots (engineLoopsForSnapshot). It returns what to play and
// enforces voice caps and cooldowns; it respects mute, hidden and pause gates.
export class TransportVoiceBank {
  private readonly maxCueVoices: number;
  private readonly maxEngineLoops: number;
  private readonly maxCueHoldSeconds: number;
  private readonly globalCueGapSeconds: number;
  private now: number;
  private muted = false;
  private hidden = false;
  private paused = false;
  private activeCues: ActiveCue[] = [];
  private readonly cooldownUntil = new Map<string, number>();
  private readonly seenKeys = new Set<string>();
  private readonly seenOrder: string[] = [];
  private lastCueAt = -Infinity;

  constructor(options: TransportVoiceOptions = {}) {
    this.maxCueVoices = clampInt(options.maxCueVoices, TRANSPORT_VOICE_BOUNDS.maxCueVoices, 1, 64);
    this.maxEngineLoops = clampInt(options.maxEngineLoops, TRANSPORT_VOICE_BOUNDS.maxEngineLoops, 1, 32);
    this.maxCueHoldSeconds = Math.max(
      0.1,
      Math.min(TRANSPORT_VOICE_BOUNDS.maxCueHoldSeconds, finiteNumber(options.maxCueHoldSeconds, 2.5)),
    );
    this.globalCueGapSeconds = Math.max(
      0,
      Math.min(1, finiteNumber(options.globalCueGapSeconds, 0.08)),
    );
    this.now = finiteNumber(options.startTime, 0);
  }

  getNow(): number {
    return this.now;
  }

  isAudible(): boolean {
    return !this.muted && !this.hidden && !this.paused;
  }

  isMuted(): boolean {
    return this.muted;
  }

  isHidden(): boolean {
    return this.hidden;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setMuted(muted: boolean): void {
    this.muted = muted === true;
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden === true;
  }

  setPaused(paused: boolean): void {
    this.paused = paused === true;
  }

  getActiveCueCount(): number {
    this.prune();
    return this.activeCues.length;
  }

  // Advance the internal clock and drop finished cue voices.
  update(nowSeconds: number): void {
    if (typeof nowSeconds === 'number' && Number.isFinite(nowSeconds) && nowSeconds > this.now) {
      this.now = nowSeconds;
    }
    this.prune();
  }

  // Request a cue directly (without a sim event). Returns the cue to play, or
  // null when it is gated, cooling down or over the voice cap.
  requestCue(request: TransportCueRequest): ScheduledTransportCue | null {
    return this.scheduleCue(request);
  }

  // Handle one sim event: map it to a cue request and schedule it. Duplicate
  // event identities are suppressed, even if they were skipped.
  handleSimEvent(event: TransportSimEvent | null | undefined): ScheduledTransportCue[] {
    const requests = cueRequestsFromSimEvent(event);
    const out: ScheduledTransportCue[] = [];
    for (const request of requests) {
      if (this.seenKeys.has(request.key)) continue;
      // Gated events are skipped without being marked seen, so a later unmute
      // can still play the latest cue once.
      if (!this.isAudible()) continue;
      this.rememberKey(request.key);
      const scheduled = this.scheduleCue(request);
      if (scheduled) out.push(scheduled);
    }
    return out;
  }

  // Clear active cues, cooldowns and seen keys after a load.
  reset(): void {
    this.activeCues = [];
    this.cooldownUntil.clear();
    this.seenKeys.clear();
    this.seenOrder.length = 0;
    this.lastCueAt = -Infinity;
  }

  // Pick engine loop voices for a live vehicle snapshot: trains, ships and
  // aircraft only, moving units first, capped at maxEngineLoops. Muted, hidden
  // and paused states return no voices. Input objects are only read.
  engineLoopsForSnapshot(vehicles: readonly TransportVehicleSnapshot[] | null | undefined): EngineLoopVoice[] {
    if (!this.isAudible() || !Array.isArray(vehicles)) return [];
    const movingVoices: EngineLoopVoice[] = [];
    const idleVoices: EngineLoopVoice[] = [];
    for (const vehicle of vehicles) {
      if (movingVoices.length >= this.maxEngineLoops) break;
      if (!vehicle || typeof vehicle !== 'object') continue;
      const profile = engineLoopForVehicle(vehicle.transport, vehicle.vehicleClass);
      if (!profile) continue;
      const speed = finiteNumber(vehicle.speed, 0);
      const moving = vehicle.moving === true || speed > 0;
      const voice = Object.freeze({
        vehicleId: vehicle.id,
        profile,
        gain: profile.gain * (moving ? 1 : 0.35),
        moving,
      });
      if (moving) movingVoices.push(voice);
      else if (idleVoices.length < this.maxEngineLoops) idleVoices.push(voice);
    }
    // Moving vehicles take the available loop slots first, then idle units.
    return [...movingVoices, ...idleVoices].slice(0, this.maxEngineLoops);
  }

  private scheduleCue(request: TransportCueRequest): ScheduledTransportCue | null {
    if (!this.isAudible()) return null;
    const def = cueForTransportCue(request.transport, request.cue, request.vehicleClass);
    if (!def) return null;
    this.prune();
    if (this.activeCues.length >= this.maxCueVoices) return null;
    if (this.now - this.lastCueAt < this.globalCueGapSeconds) return null;
    const cooldownKey = `${def.family}:${String(request.vehicleId)}:${def.kind}`;
    if (this.now < (this.cooldownUntil.get(cooldownKey) ?? -Infinity)) return null;

    const duration = Math.min(def.durationSeconds, this.maxCueHoldSeconds);
    const endTime = this.now + duration;
    this.activeCues.push({ endTime, key: request.key });
    this.cooldownUntil.set(
      cooldownKey,
      this.now + Math.min(def.cooldownSeconds, TRANSPORT_VOICE_BOUNDS.maxCooldownSeconds),
    );
    this.lastCueAt = this.now;
    return Object.freeze({
      id: def.id,
      kind: def.kind,
      family: def.family,
      vehicleClass: def.vehicleClass,
      vehicleId: request.vehicleId,
      freqs: def.freqs,
      gain: def.gain,
      startTime: this.now,
      endTime,
      key: request.key,
    });
  }

  private prune(): void {
    if (this.activeCues.length === 0) return;
    this.activeCues = this.activeCues.filter((cue) => cue.endTime > this.now);
    if (this.cooldownUntil.size > 256) {
      for (const [key, until] of this.cooldownUntil) {
        if (until <= this.now) this.cooldownUntil.delete(key);
      }
    }
  }

  private rememberKey(key: string): void {
    this.seenKeys.add(key);
    this.seenOrder.push(key);
    if (this.seenOrder.length > MAX_SEEN_EVENTS) {
      const oldest = this.seenOrder.shift();
      if (oldest !== undefined) this.seenKeys.delete(oldest);
    }
  }
}


// --- Cue sound mapping and positional cue payload (AUD-027) -------------------
// The live engine plays existing SoundNames; each transport cue maps to one of
// them with its own pitch. The host also receives pan and distance-scaled gain
// from the live camera listener.

export const TRANSPORT_CUE_SOUNDS: Readonly<Record<TransportCueId, string>> = Object.freeze({
  'train-horn': 'buyTruck',
  'train-bell': 'stationBuild',
  'train-clank': 'depotBuild',
  'ship-horn': 'buyTruck',
  'ship-bell': 'stationBuild',
  'ship-clank': 'depotBuild',
  'aircraft-prop-buzz': 'truckStart',
  'aircraft-jet-whoosh': 'roadRemove',
  'aircraft-chime': 'routeRecovered',
  'aircraft-warning': 'alert',
});

export const TRANSPORT_CUE_PITCHES: Readonly<Record<TransportCueId, number>> = Object.freeze({
  'train-horn': 0.82,
  'train-bell': 1,
  'train-clank': 0.9,
  'ship-horn': 0.58,
  'ship-bell': 0.84,
  'ship-clank': 0.72,
  'aircraft-prop-buzz': 1.22,
  'aircraft-jet-whoosh': 0.78,
  'aircraft-chime': 1.14,
  'aircraft-warning': 1.1,
});

export interface TransportCueSound {
  readonly name: string;
  readonly pitch: number;
}

export function transportCueSound(id: TransportCueId): TransportCueSound {
  return Object.freeze({
    name: TRANSPORT_CUE_SOUNDS[id] ?? 'alert',
    pitch: TRANSPORT_CUE_PITCHES[id] ?? 1,
  });
}

export interface TransportCueMix {
  readonly pan: number;
  readonly gain: number;
}

export interface TransportCuePlay {
  readonly cueId: TransportCueId;
  readonly family: TransportFamily;
  readonly kind: TransportCueKind;
  readonly vehicleId: number | string;
  readonly freqs: readonly number[];
  readonly gain: number;
  readonly pan: number;
  readonly startTime: number;
  readonly endTime: number;
  readonly durationSeconds: number;
  readonly key: string;
}

export function toTransportCuePlay(
  scheduled: ScheduledTransportCue,
  mix: TransportCueMix = { pan: 0, gain: 1 },
): TransportCuePlay {
  const pan = Math.max(-1, Math.min(1, Number.isFinite(mix.pan) ? mix.pan : 0));
  const distanceGain = Math.max(0, Math.min(1, Number.isFinite(mix.gain) ? mix.gain : 1));
  const durationSeconds = Math.max(0.05, scheduled.endTime - scheduled.startTime);
  return Object.freeze({
    cueId: scheduled.id,
    family: scheduled.family,
    kind: scheduled.kind,
    vehicleId: scheduled.vehicleId,
    freqs: scheduled.freqs,
    gain: Math.max(0, Math.min(1, scheduled.gain * distanceGain)),
    pan,
    startTime: scheduled.startTime,
    endTime: scheduled.endTime,
    durationSeconds,
    key: scheduled.key,
  });
}

// Engine loop voice payload for the live audio host. It carries the same
// sample key as the manifest (`train-clack`, `ship-low-engine`, `aircraft-prop`,
// `aircraft-jet`) plus the per-frame pan and distance-scaled gain.
export interface TransportLoopPlay {
  readonly vehicleId: number | string;
  readonly loopId: EngineLoopKind;
  readonly family: TransportFamily;
  readonly gain: number;
  readonly pan: number;
  readonly rate: number;
  readonly moving: boolean;
}

export function toTransportLoopPlay(
  voice: EngineLoopVoice,
  mix: TransportCueMix = { pan: 0, gain: 1 },
): TransportLoopPlay {
  const pan = Math.max(-1, Math.min(1, Number.isFinite(mix.pan) ? mix.pan : 0));
  const distanceGain = Math.max(0, Math.min(1, Number.isFinite(mix.gain) ? mix.gain : 1));
  return Object.freeze({
    vehicleId: voice.vehicleId,
    loopId: voice.profile.kind,
    family: voice.profile.family,
    gain: Math.max(0, Math.min(1, voice.gain * distanceGain)),
    pan,
    rate: 1,
    moving: voice.moving,
  });
}

export interface TransportCueHost {
  playCue(play: TransportCuePlay): void;
  // Active transport engine loops for this frame. An empty list fades them out.
  setLoops?(loops: readonly TransportLoopPlay[]): void;
}
