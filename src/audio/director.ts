import { getLiveTruckView } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';
import type { AudioEngine } from './audioEngine';
import {
  CargoCuePlayer,
  CargoCueTracker,
} from './cues/cargoCues';
import {
  playRewardCue,
  rewardCueKey,
  rewardCueKind,
} from './cues/unlockCues';
import { EventCues } from './director/eventCues';
import { updateFleetCues, type FleetCueHost } from './director/fleetCues';
import { computeMusicState } from './director/musicState';
import { checkOrders } from './director/orderCues';
import {
  captureSnapshot,
  cargoSnapshot,
  computeWorldCaches,
  resetFleetTracking,
} from './director/snapshot';
import {
  emitTransportCues,
  isArrivedStatus,
  isMovingStatus,
  isTransportMotionEvent,
  spatialMixForVehicle,
  syncTransportGates,
  transportInfoFor,
  type TransportInfo,
} from './director/transport';
import { MUSIC_STATE_HOLD_MS } from './director/types';
import type { FleetVehicleSnap, Snapshot, WorldCaches } from './director/types';
import {
  capacityForType,
  clampUnit,
  num,
  payloadRecord,
  simSeconds,
  text,
  truckSpeedFactor,
  vehicleList,
} from './director/values';
import { updateWorldCues } from './director/worldCues';
import {
  CueLedger,
  cueKeys,
  eventContentKey,
  eventCueClass,
  eventIdentityKey,
  playRemovalCue,
  playSellCue,
  removalCueKindFor,
  resolveSimEventSource,
  simClockTick,
  type SimEventLike,
  type SimEventSource,
} from './eventHooks';
import type { MusicEngine, MusicState } from './music';
import {
  readVehicleSources,
  type ListenerPose,
} from './positional';
import { getRegisteredPositionalCamera } from './positionalMix';
import {
  TransportVoiceBank,
  toTransportLoopPlay,
  transportFamily,
  type EngineLoopVoice,
  type ScheduledTransportCue,
  type TransportCueHost,
  type TransportCuePlay,
  type TransportLoopPlay,
  type TransportSimEvent,
} from './transportVoices';

// Watches the simulation and turns changes into sounds. No simulation edits:
// it diffs version counters, the truck, orders, and the year each frame, and
// it listens to FND-004 simulation events for the fleet actions (AUD-003).
// Both paths share one CueLedger so a change plays its cue once, whichever
// path sees it first.
export class Director {
  private lastLoadState: unknown = null;
  private prev: Snapshot;
  private firstCelebrated: boolean;
  private paybackCelebrated: boolean;
  private candidate: MusicState;
  private candidateSince: number;
  private musicState: MusicState;
  private lastPaused = false;
  private readonly cargoCues: CargoCuePlayer;
  private readonly cargoTracker: CargoCueTracker;
  private readonly ledger = new CueLedger();
  private knownOrderIds: number[] = [];
  private unsubscribeEvents: (() => void) | null = null;

  // Transport voices (AUD-027): trains, ships and aircraft cues and engine loops.
  private transportVoices = new TransportVoiceBank({ startTime: 0 });
  private transportHost: TransportCueHost | null = null;
  private transportPlayLog: TransportCuePlay[] = [];
  private transportLoops: EngineLoopVoice[] = [];
  private transportLoopPlays: TransportLoopPlay[] = [];
  private prevVehicleStatuses = new Map<number, string>();

  // Fleet cargo tracking (AUD-038): one tracker and one snapshot per live vehicle.
  private readonly fleetTrackers = new Map<number, CargoCueTracker>();
  private readonly fleetPrev = new Map<number, FleetVehicleSnap>();
  // Fleet vehicle ids that mirror the legacy single truck. They are skipped so the
  // legacy truck and its mirror never play the same cue twice.
  private readonly legacyMirrorIds = new Set<number>();

  private world: WorldCaches;
  private readonly fleetHost: FleetCueHost;
  private readonly events: EventCues;

  constructor(
    private readonly sim: Simulation,
    private readonly engine: AudioEngine,
    private readonly music: MusicEngine,
  ) {
    this.prev = captureSnapshot(sim, this.legacyMirrorIds);
    this.cargoCues = new CargoCuePlayer(engine);
    this.cargoTracker = new CargoCueTracker(cargoSnapshot(this.prev));
    this.firstCelebrated = this.prev.trips >= 1;
    this.paybackCelebrated = this.prev.paidBack;
    this.musicState = computeMusicState(this.prev);
    this.candidate = this.musicState;
    this.candidateSince = performance.now();
    this.world = computeWorldCaches(this.sim);
    this.music.setState(this.musicState);
    this.knownOrderIds = this.prev.orders.map((o) => o.id);
    resetFleetTracking(this.prev.fleet, this.fleetTrackers, this.fleetPrev);
    this.fleetHost = {
      ledger: this.ledger,
      engine: this.engine,
      cargoCues: this.cargoCues,
      fleetTrackers: this.fleetTrackers,
      fleetPrev: this.fleetPrev,
    };
    this.events = new EventCues({
      sim: this.sim,
      engine: this.engine,
      music: this.music,
      ledger: this.ledger,
      cargoCues: this.cargoCues,
      isPaused: () => this.lastPaused,
      getPrev: () => this.prev,
      isFirstCelebrated: () => this.firstCelebrated,
      setFirstCelebrated: (value) => {
        this.firstCelebrated = value;
      },
      isPaybackCelebrated: () => this.paybackCelebrated,
      setPaybackCelebrated: (value) => {
        this.paybackCelebrated = value;
      },
      getKnownOrderIds: () => this.knownOrderIds,
      setKnownOrderIds: (ids) => {
        this.knownOrderIds = ids;
      },
      currentTruckId: () => this.currentTruckId(),
      currentOrderIds: () => this.currentOrderIds(),
      hasTruck: () => this.hasTruck(),
      paidBack: () => this.paidBack(),
      capacityForType: (typeId) => capacityForType(typeId),
    });
    this.attachEventSource(resolveSimEventSource(sim));
    this.transportVoices.update(simSeconds(this.clock()));
    for (const vehicle of vehicleList(this.sim)) {
      const id = num(vehicle.id);
      if (id === null) continue;
      this.prevVehicleStatuses.set(id, text(vehicle.status) ?? '');
    }
  }

  // Attach or clear the live transport audio host (installAudio creates it
  // with the AudioContext; tests may inject one too).
  setTransportHost(host: TransportCueHost | null): void {
    if (this.transportHost && this.transportHost !== host) {
      this.transportHost.setLoops?.([]);
    }
    this.transportHost = host;
    host?.setLoops?.(this.transportLoopPlays);
  }

  // Snapshot of the transport voice bank output for tests and diagnostics.
  getTransportVoiceState(): {
    loops: readonly EngineLoopVoice[];
    loopPlays: readonly TransportLoopPlay[];
    plays: readonly TransportCuePlay[];
    activeCues: number;
  } {
    return {
      loops: [...this.transportLoops],
      loopPlays: [...this.transportLoopPlays],
      plays: [...this.transportPlayLog],
      activeCues: this.transportVoices.getActiveCueCount(),
    };
  }

  // Called by the toast watcher when an error toast shows.
  handleError(): void {
    this.engine.play('error');
  }

  // Called by the toast watcher after a successful save.
  handleSaved(): void {
    this.engine.play('save');
  }

  // Subscribe to simulation events. The constructor calls this with the
  // simulation's event source (connected by wireAudio). It is public so tests
  // and future wiring can attach a bus directly.
  attachEventSource(source: SimEventSource | null): void {
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = null;
    if (!source || typeof source.subscribe !== 'function') return;
    const unsubscribe = source.subscribe((event) => {
      this.handleSimEvent(event);
    });
    this.unsubscribeEvents = typeof unsubscribe === 'function' ? unsubscribe : null;
  }

  // Called after loadState(): drop old events, then play the soft load cue.
  // Ignores repeated calls for the same loaded state (the toast watcher and
  // the Load button check can both report one load).
  handleLoaded(): void {
    if (this.lastLoadState === this.sim.state) return;
    this.lastLoadState = this.sim.state;
    const snap = captureSnapshot(this.sim, this.legacyMirrorIds);
    this.prev = snap;
    this.cargoTracker.reset(cargoSnapshot(snap));
    this.cargoCues.reset();
    // Claims belong to the previous state and are cleared. Events before the
    // loaded tick are stale replays and stay silent. Consumed event identities
    // and the loaded clock's claims let a paused player act right after a load
    // without replaying an event from the old state.
    this.ledger.reset(snap.clock);
    this.knownOrderIds = snap.orders.map((o) => o.id);
    this.firstCelebrated = snap.trips >= 1;
    this.paybackCelebrated = snap.paidBack;
    resetFleetTracking(snap.fleet, this.fleetTrackers, this.fleetPrev);
    this.world = computeWorldCaches(this.sim);
    this.musicState = computeMusicState(snap);
    this.candidate = this.musicState;
    this.candidateSince = performance.now();
    this.music.setState(this.musicState);
    this.music.setPaused(this.lastPaused);
    this.engine.setEngine(false, false);
    this.engine.play('load');
    // Transport voices restart on the loaded clock with no seen events.
    this.transportVoices = new TransportVoiceBank({ startTime: simSeconds(this.clock()) });
    this.prevVehicleStatuses.clear();
    this.transportLoops = [];
    this.transportLoopPlays = [];
    this.transportPlayLog = [];
    this.transportHost?.setLoops?.([]);
    for (const vehicle of vehicleList(this.sim)) {
      const id = num(vehicle.id);
      if (id === null) continue;
      this.prevVehicleStatuses.set(id, text(vehicle.status) ?? '');
    }
  }

  update(paused: boolean): void {
    const sim = this.sim;
    const s = sim.state;
    const snap = captureSnapshot(this.sim, this.legacyMirrorIds);
    const prev = this.prev;
    const now = performance.now();

    if (paused !== this.lastPaused) {
      this.lastPaused = paused;
      this.music.setPaused(paused);
    }

    // Cargo tracker: pickups and deliveries. A delivery already claimed by a
    // delivery event hook is filtered out here so it never plays twice.
    const cargoEvents = this.cargoTracker.update(cargoSnapshot(snap));
    let deliveryFresh = false;
    if (prev.truck && snap.truck && snap.trips > prev.trips) {
      deliveryFresh = this.ledger.claim(
        cueKeys.delivery(snap.truckId ?? 0, snap.trips),
        snap.clock,
      );
    }
    const playableCargo = deliveryFresh
      ? cargoEvents
      : cargoEvents.filter((event) => event.kind !== 'delivery');
    this.cargoCues.play(playableCargo, paused);

    updateWorldCues(this.engine, this.ledger, this.world, s, snap, prev.clock);

    // Truck bought. An event hook may already have claimed the purchase.
    if (!prev.truck && snap.truck) {
      if (this.ledger.claim(cueKeys.buy(snap.truckId ?? 0), snap.clock)) {
        this.engine.play('buyTruck');
      }
      this.firstCelebrated = snap.trips >= 1;
      this.paybackCelebrated = snap.paidBack;
    } else if (prev.truck && !snap.truck) {
      // Truck sold or removed: soft low coin marks the resale.
      if (this.ledger.claim(cueKeys.sell(prev.truckId ?? 0), snap.clock)) {
        playSellCue(this.engine);
      }
    }

    if (prev.truck && snap.truck) {
      // Delivery: the cargo cue layers play the crate thump and coin ching.
      // The first delivery adds a stinger.
      if (snap.trips > prev.trips) {
        if (!this.firstCelebrated) {
          this.firstCelebrated = true;
          this.music.playStinger('first');
        }
      }

      // Payback reached: once per game.
      if (snap.paidBack && !this.paybackCelebrated) {
        this.paybackCelebrated = true;
        this.music.playStinger('payback');
      }

      // Cargo loaded: the cargo cue layers play the pickup pops and full-load
      // accent. A different cargo type starts again at unit 1.
      const pickupEvent = cargoEvents.find((event) => event.kind === 'pickup');
      const cargoAdded = pickupEvent?.amount ?? 0;

      // Full load complete: G5-C6 chime when a full-load wait finishes, or when
      // the truck arrives at a stop that already has a full load waiting.
      const isFull = snap.capacity > 0 && snap.cargoAmount >= snap.capacity;
      if (isFull) {
        const wasFull =
          prev.capacity > 0 && prev.cargoAmount >= prev.capacity && prev.cargoType === snap.cargoType;
        const waitFinished = prev.dwellReason === 'fullLoad' && snap.dwellReason !== 'fullLoad';
        const arrivedFull = prev.status === 'driving' && snap.status === 'dwelling' && !wasFull;
        if (!paused && (waitFinished || arrivedFull)) {
          // Let the cargo pops finish first when they arrive in the same frame.
          const delay = Math.min(0.6, cargoAdded * 0.06);
          this.engine.play('fullLoaded', { delay });
        }
      }

      // Driving start and arrival. Paused keeps these quiet: adding an order to a
      // stopped truck while paused must not sound like the truck left. A
      // departure or arrival event may already have claimed this transition.
      if (snap.status !== prev.status && !paused) {
        const fromStatus = prev.status ?? 'any';
        if (snap.status === 'driving') {
          const prefix = cueKeys.move(snap.truckId ?? 0, fromStatus, 'driving');
          if (this.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
            if (prev.status === 'waitingForRoute') {
              this.engine.play('routeRecovered');
              this.engine.play('truckStart', { delay: 0.14 });
            } else {
              this.engine.play('truckStart');
            }
          }
        } else if (snap.status === 'dwelling' && prev.status === 'driving') {
          const prefix = cueKeys.move(snap.truckId ?? 0, fromStatus, 'dwelling');
          if (this.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
            this.engine.play('truckArrive');
          }
        }
      }

      checkOrders(this.fleetHost, prev.orders, snap.orders, snap.truckId ?? 0, prev.clock, snap.clock);
    }

    // Gentle alert while the truck waits for a route. The shared alert claim
    // lets the 8 s cooldown space repeats and stops an alert event double-play.
    if (snap.truck && snap.status === 'waitingForRoute' && !paused) {
      if (this.ledger.claimAlert(snap.truckId ?? 0, snap.alert ?? 'waitingForRoute', snap.clock)) {
        this.engine.play('alert');
      }
    }

    // Every fleet vehicle gets its own cargo, full-load, movement, alert and order cues.
    updateFleetCues(this.fleetHost, prev, snap, paused);

    // New Year bell.
    if (snap.year > prev.year) {
      this.engine.play('yearBell');
    }

    // Music layers follow the truck, with a short hold so stops do not flicker.
    const target = computeMusicState(snap);
    if (target !== this.candidate) {
      this.candidate = target;
      this.candidateSince = now;
    }
    if (this.candidate !== this.musicState && now - this.candidateSince >= MUSIC_STATE_HOLD_MS) {
      this.musicState = this.candidate;
      this.music.setState(this.musicState);
    }

    // Soft engine loop only while driving and not paused. Speed and load feed
    // the generated sample loop; legacy fakes ignore the extra arguments.
    const truckLoaded = snap.cargoAmount > 0;
    const truckLoad = snap.capacity > 0 ? clampUnit(snap.cargoAmount / snap.capacity) : truckLoaded ? 1 : 0;
    const truckDriving = !!(snap.truck && snap.status === 'driving' && !paused);
    const truckSpeed = truckDriving ? truckSpeedFactor(getLiveTruckView(this.sim.state)?.typeId) : 0;
    this.engine.setEngine(truckDriving, truckLoaded, truckSpeed, truckLoad);

    // Transport voices follow live vehicle state every frame (AUD-027).
    this.updateTransportFrame(paused);

    this.knownOrderIds = snap.orders.map((o) => o.id);
    this.prev = snap;
  }

  // --- Simulation events (AUD-003) ----------------------------------------

  // Handle one simulation event. Events are handled synchronously, so a cue
  // plays in the same turn as the action that caused it. A stale replay (tick
  // before the loaded state), a seen event identity or a shared claim already
  // taken by the frame path stays silent. Gated cues (paused, muted or hidden)
  // still consume their keys so they never play late.
  handleSimEvent(event: SimEventLike): void {
    if (!event || typeof event.type !== 'string') return;
    const transportOnly =
      event.type === 'vehicleStatusChanged' || event.type === 'vehicleBlocked';
    const removalKind = removalCueKindFor(event.type);
    if (
      eventCueClass(event.type) === null &&
      rewardCueKind(event.type) === null &&
      removalKind === null &&
      !transportOnly
    ) {
      return;
    }
    const tick =
      typeof event.tick === 'number' && Number.isFinite(event.tick) ? event.tick : undefined;
    if (this.ledger.isStaleTick(tick)) return;
    const now = this.clock();
    const stamp = tick ?? now;
    const hasSequence =
      typeof event.sequence === 'number' && Number.isFinite(event.sequence);
    const content = eventContentKey(event);
    if (
      this.ledger.seenEvent(eventIdentityKey(event), now, hasSequence ? null : content, content)
    ) {
      return;
    }

    const payload = payloadRecord(event);
    if (removalKind !== null) {
      this.onRemovalCue(removalKind, stamp);
      return;
    }
    const rewardKind = rewardCueKind(event.type);
    if (rewardKind !== null) {
      this.onRewardCue(rewardKind, payload, stamp);
      return;
    }
    const transportInfo = transportInfoFor(this.sim, payload);
    if (transportInfo) {
      this.feedTransportEvent(event, payload, transportInfo);
      // Trains, ships and aircraft play transport cues; the truck cues stay
      // silent for them so one departure never plays two cues.
      if (isTransportMotionEvent(event.type)) return;
    }
    switch (event.type) {
      // Buy
      case 'vehicleBought':
      case 'vehiclePurchased':
      case 'truckBought':
        this.events.onVehicleBought(payload, stamp);
        return;

      // Sell
      case 'vehicleSold':
      case 'vehicleResold':
      case 'truckSold':
        this.events.onVehicleSold(payload, stamp);
        return;

      // Route
      case 'routeAssigned':
      case 'routeSet':
      case 'routeChanged':
      case 'vehicleRouteAssigned':
      case 'vehicleRouteChanged':
        this.events.onRouteSet(payload, stamp);
        return;
      case 'routeCleared':
      case 'routeRemoved':
      case 'routeUnassigned':
      case 'vehicleRouteCleared':
        this.events.onRouteCleared(payload, stamp);
        return;
      case 'routeRecovered':
      case 'vehicleRouteRecovered':
        this.events.onDeparted(payload, stamp, true);
        return;
      case 'vehicleDeparted':
      case 'vehicleStarted':
      case 'truckDeparted':
        this.events.onDeparted(payload, stamp, false);
        return;
      case 'vehicleArrived':
      case 'truckArrived':
      case 'vehicleDwelling':
        this.events.onArrived(payload, stamp);
        return;

      // Orders
      case 'orderAdded':
        this.events.onOrderAdded(payload, stamp);
        return;
      case 'orderRemoved':
        this.events.onOrderRemoved(payload, stamp);
        return;
      case 'orderMoved':
        this.events.onOrderMoved(payload, stamp);
        return;
      case 'orderLoadChanged':
        this.events.onOrderLoadChanged(payload, stamp);
        return;
      case 'ordersCleared':
        this.events.onOrdersCleared(payload, stamp);
        return;
      case 'orderGhosted':
      case 'orderGhost':
      case 'ghostOrder':
        this.events.onOrderGhosted(payload, stamp);
        return;
      case 'orderRebuilt':
      case 'orderRestored':
      case 'stopRebuilt':
        this.events.onOrderRebuilt(payload, stamp);
        return;

      // Delivery
      case 'deliveryPaid':
      case 'deliveryCompleted':
        this.events.onDelivery(payload, stamp);
        return;

      // Alerts
      case 'alertRaised':
      case 'alert':
      case 'vehicleAlert':
      case 'vehicleStuck':
      case 'stuckAlert':
        this.events.onAlert(payload, stamp);
        return;

      default:
        return;
    }
  }

  // Road, depot and station removal events (AUD-026). The window claim is
  // shared with the frame diff, so one removal plays one cue whichever path
  // sees it first; a multi-tile roadRemoved event still plays once.
  private onRemovalCue(kind: 'road' | 'building', stamp: number): void {
    const prefix = kind === 'road' ? cueKeys.removalRoad() : cueKeys.removalBuilding();
    if (!this.ledger.claimWindow(prefix, stamp, 'event', this.prev.clock)) return;
    playRemovalCue(this.engine, kind);
  }

  // Unlock, contract complete and award cues (AUD-006). One claim per
  // identity keeps duplicate events silent; mute, hidden tab and pause
  // spend the claim without playing so nothing plays late after resume.
  private onRewardCue(
    kind: 'unlock' | 'contract' | 'award',
    p: Record<string, unknown>,
    stamp: number,
  ): void {
    if (!this.ledger.claim(rewardCueKey(kind, p, stamp), stamp)) return;
    playRewardCue(kind, this.engine, { paused: this.lastPaused });
  }

  // --- Transport voices (AUD-027) ----------------------------------------

  private feedTransportEvent(
    event: SimEventLike,
    payload: Record<string, unknown>,
    info: TransportInfo,
  ): void {
    syncTransportGates(this.engine, this.transportVoices, this.lastPaused);
    this.transportVoices.update(simSeconds(this.clock()));
    const enriched: TransportSimEvent = {
      type: event.type,
      tick: typeof event.tick === 'number' && Number.isFinite(event.tick) ? event.tick : this.clock(),
      sequence: typeof event.sequence === 'number' && Number.isFinite(event.sequence) ? event.sequence : undefined,
      payload: {
        ...payload,
        vehicleId: info.vehicleId,
        transport: info.transport,
        vehicleClass: info.vehicleClass,
      },
    };
    const scheduled = this.transportVoices.handleSimEvent(enriched);
    this.emitTransportCues(scheduled);
  }

  private updateTransportFrame(paused: boolean): void {
    syncTransportGates(this.engine, this.transportVoices, this.lastPaused);
    this.transportVoices.update(simSeconds(this.clock()));
    const vehicles = vehicleList(this.sim);
    const snapshots: Array<{
      id: number | string;
      transport: unknown;
      vehicleClass: string;
      moving: boolean;
      speed: number;
    }> = [];
    const seen = new Set<number>();

    const truck = getLiveTruckView(this.sim.state);
    if (truck) {
      const id = num(truck.id) ?? 0;
      const status = text(truck.status) ?? '';
      seen.add(id);
      snapshots.push({
        id,
        transport: 'truck',
        vehicleClass: text(truck.typeId) ?? '',
        moving: status === 'driving',
        speed: status === 'driving' ? 1 : 0,
      });
    }

    for (const vehicle of vehicles) {
      const id = num(vehicle.id);
      if (id === null) continue;
      seen.add(id);
      const status = text(vehicle.status) ?? '';
      const moving = isMovingStatus(status);
      const transport = text(vehicle.transport);
      snapshots.push({
        id,
        transport: vehicle.transport,
        vehicleClass: text(vehicle.typeId) ?? '',
        moving,
        speed: moving ? 1 : 0,
      });
      if (!transport || transportFamily(transport) === null) continue;
      const prev = this.prevVehicleStatuses.get(id);
      this.prevVehicleStatuses.set(id, status);
      if (prev === undefined || prev === status) continue;
      if (paused) continue;
      const fromMoving = isMovingStatus(prev);
      const toMoving = isMovingStatus(status);
      let type: string | null = null;
      if (toMoving && !fromMoving) type = 'vehicleDeparted';
      else if (!toMoving && fromMoving && isArrivedStatus(status)) type = 'vehicleArrived';
      else if (status === 'stuck' || status === 'blocked') type = 'vehicleStuck';
      if (!type) continue;
      const scheduled = this.transportVoices.handleSimEvent({
        type,
        tick: this.clock(),
        payload: {
          vehicleId: id,
          transport: vehicle.transport,
          vehicleClass: text(vehicle.typeId) ?? '',
          status,
        },
      });
      this.emitTransportCues(scheduled);
    }

    for (const id of [...this.prevVehicleStatuses.keys()]) {
      if (!seen.has(id)) this.prevVehicleStatuses.delete(id);
    }
    this.transportLoops = this.transportVoices.engineLoopsForSnapshot(snapshots);
    const listener = this.readListener();
    const sources = listener ? readVehicleSources(this.sim.state) : [];
    const loopPlays: TransportLoopPlay[] = [];
    // Keep the voice-bank snapshot including idle units, but only moving
    // vehicles play sample loops. A stopped train, ship or aircraft fades out
    // instead of holding an idle loop voice.
    for (const voice of this.transportLoops) {
      if (!voice.moving) continue;
      const mix = spatialMixForVehicle(
        this.sim,
        voice.vehicleId,
        voice.profile.family,
        listener,
        sources,
      );
      loopPlays.push(toTransportLoopPlay(voice, mix));
    }
    this.transportLoopPlays = loopPlays;
    this.transportHost?.setLoops?.(loopPlays);
  }

  private readListener(): ListenerPose | null {
    try {
      const provider = getRegisteredPositionalCamera();
      return provider ? provider() : null;
    } catch {
      return null;
    }
  }

  private emitTransportCues(scheduled: readonly ScheduledTransportCue[]): void {
    emitTransportCues(
      this.sim,
      this.engine,
      this.transportHost,
      this.transportPlayLog,
      scheduled,
      () => this.readListener(),
    );
  }

  private clock(): number {
    return simClockTick(this.sim.state);
  }

  private hasTruck(): boolean {
    return !!getLiveTruckView(this.sim.state);
  }

  private currentTruckId(): number | null {
    const t = getLiveTruckView(this.sim.state);
    return t ? num((t as { id?: unknown }).id) : null;
  }

  private currentOrderIds(): number[] {
    const orders = getLiveTruckView(this.sim.state)?.orders;
    if (!Array.isArray(orders)) return [];
    const ids: number[] = [];
    for (const order of orders) {
      const id = num((order as { id?: unknown }).id);
      if (id !== null) ids.push(id);
    }
    return ids;
  }

  private paidBack(): boolean {
    const t = getLiveTruckView(this.sim.state);
    if (!t) return false;
    try {
      return this.sim.getTruckProfit(t)?.paidBack === true;
    } catch {
      return false;
    }
  }
}
