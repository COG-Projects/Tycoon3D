import { SETTINGS } from '../data/settings';
import { getTruckType, TRUCK_TYPES } from '../data/truckTypes';
import { dateFromDay } from '../sim/date';
import type { Simulation } from '../sim/simulation';
import { unitTypeCapacity } from '../sim/fleet/liveMovement';
import type { DwellReason, OrderStatus, TruckStatus } from '../sim/types';
import type { AudioEngine } from './audioEngine';
import {
  CargoCuePlayer,
  CargoCueTracker,
  type CargoCueEvent,
  type CargoCueSnapshot,
} from './cues/cargoCues';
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
  playRewardCue,
  rewardCueKey,
  rewardCueKind,
} from './cues/unlockCues';
import {
  TransportVoiceBank,
  toTransportCuePlay,
  toTransportLoopPlay,
  transportCueSound,
  transportFamily,
  type EngineLoopVoice,
  type ScheduledTransportCue,
  type TransportCueHost,
  type TransportCueMix,
  type TransportCuePlay,
  type TransportLoopPlay,
  type TransportSimEvent,
} from './transportVoices';
import {
  kindForTransport,
  readVehicleSources,
  spatialFor,
  type ListenerPose,
  type PositionedSource,
  type VehicleSourceState,
} from './positional';
import { getRegisteredPositionalCamera } from './positionalMix';
import type { SoundName } from './synth';

interface OrderSnap {
  id: number;
  load: string;
  status: OrderStatus;
}

// One non-mirror fleet vehicle, read from state.vehicles each frame (AUD-038).
interface FleetVehicleSnap {
  id: number;
  transport: string;
  typeId: string;
  status: string;
  alert: string | null;
  dwellReason: DwellReason;
  cargoAmount: number;
  cargoType: string | null;
  capacity: number;
  trips: number;
  routeId: number | null;
  orders: OrderSnap[];
}

interface Snapshot {
  roadVersion: number;
  structureVersion: number;
  truck: boolean;
  truckId: number | null;
  status: TruckStatus | null;
  alert: string | null;
  dwellReason: DwellReason;
  cargoAmount: number;
  cargoType: string | null;
  capacity: number;
  trips: number;
  orders: OrderSnap[];
  paidBack: boolean;
  year: number;
  clock: number;
  fleet: FleetVehicleSnap[];
  fleetAlert: boolean;
  fleetDriving: boolean;
}

const MOVING_STATUSES = new Set(['driving', 'moving', 'sailing', 'flying', 'departing']);

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

// Short hold so a normal stop at a station does not flicker the music layers.
const MUSIC_STATE_HOLD_MS = 500;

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

  private roadCache = new Uint8Array(0);
  private roadCacheVersion = -1;
  private depotIds: number[] = [];
  private stationIds: number[] = [];
  private structureCacheVersion = -1;

  constructor(
    private readonly sim: Simulation,
    private readonly engine: AudioEngine,
    private readonly music: MusicEngine,
  ) {
    this.prev = this.capture();
    this.cargoCues = new CargoCuePlayer(engine);
    this.cargoTracker = new CargoCueTracker(this.cargoSnapshot(this.prev));
    this.firstCelebrated = this.prev.trips >= 1;
    this.paybackCelebrated = this.prev.paidBack;
    this.musicState = this.computeMusicState(this.prev);
    this.candidate = this.musicState;
    this.candidateSince = performance.now();
    this.resetCaches();
    this.music.setState(this.musicState);
    this.knownOrderIds = this.prev.orders.map((o) => o.id);
    this.resetFleetTracking(this.prev.fleet);
    this.attachEventSource(resolveSimEventSource(sim));
    this.transportVoices.update(this.simSeconds());
    for (const vehicle of this.vehicleList()) {
      const id = this.num(vehicle.id);
      if (id === null) continue;
      this.prevVehicleStatuses.set(id, this.text(vehicle.status) ?? '');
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

  private capture(): Snapshot {
    const sim = this.sim;
    const s = sim.state;
    const t = s.truck;
    const fleet = this.captureFleet(t);
    return {
      roadVersion: sim.roadVersion,
      structureVersion: sim.structureVersion,
      truck: !!t,
      truckId: t ? Number.isFinite(t.id) ? t.id : null : null,
      status: t?.status ?? null,
      alert: t?.alert ?? null,
      dwellReason: t?.dwellReason ?? null,
      cargoAmount: t?.cargo ? Math.floor(t.cargo.amount + 1e-6) : 0,
      cargoType: t?.cargo?.typeId ?? null,
      capacity: t ? getTruckType(t.typeId).capacity : 0,
      trips: t?.trips ?? 0,
      orders: t ? t.orders.map((o) => ({ id: o.id, load: o.load, status: o.status })) : [],
      paidBack: t ? sim.getTruckProfit(t).paidBack : false,
      year: dateFromDay(s.day, SETTINGS.startYear).year,
      clock: simClockTick(s),
      fleet,
      fleetAlert: fleet.some((v) => v.status === 'waitingForRoute'),
      fleetDriving: fleet.some((v) => MOVING_STATUSES.has(v.status)),
    };
  }

  // Snapshot every non-mirror, non-sold vehicle in state.vehicles plus its route orders.
  private captureFleet(truck: Simulation['state']['truck']): FleetVehicleSnap[] {
    const raw = this.vehicleList();
    const present = new Set<number>();
    for (const vehicle of raw) {
      const id = this.num(vehicle.id);
      if (id !== null) present.add(id);
      if (
        truck &&
        id !== null &&
        vehicle.transport === 'truck' &&
        vehicle.name === truck.name &&
        vehicle.typeId === truck.typeId
      ) {
        this.legacyMirrorIds.add(id);
      }
    }
    // A removed mirror stays excluded so dropping the legacy truck returns to calm.
    for (const id of [...this.legacyMirrorIds]) {
      if (!present.has(id)) this.legacyMirrorIds.delete(id);
    }

    const routes = this.routeList();
    const fleet: FleetVehicleSnap[] = [];
    for (const vehicle of raw) {
      const id = this.num(vehicle.id);
      if (id === null || this.legacyMirrorIds.has(id)) continue;
      const status = this.text(vehicle.status) ?? '';
      if (status === 'sold') continue;
      const routeId = this.num(vehicle.routeId);
      const route = routeId === null ? null : routes.get(routeId) ?? null;
      const orders: OrderSnap[] = route
        ? route.orders
            .filter((order) => order && typeof order === 'object')
            .map((order) => {
              const record = order as Record<string, unknown>;
              return {
                id: this.num(record.id) ?? 0,
                load: this.text(record.load) ?? 'load',
                status: (this.text(record.status) ?? 'active') as OrderStatus,
              };
            })
        : [];
      const cargo = this.vehicleCargo(vehicle);
      fleet.push({
        id,
        transport: this.text(vehicle.transport) ?? '',
        typeId: this.text(vehicle.typeId) ?? '',
        status,
        alert: this.text(vehicle.alert),
        dwellReason: (vehicle.dwellReason as DwellReason) ?? null,
        cargoAmount: cargo.amount,
        cargoType: cargo.typeId,
        capacity: this.vehicleCapacity(vehicle),
        trips: this.num(vehicle.trips) ?? 0,
        routeId,
        orders,
      });
    }
    return fleet;
  }

  private routeList(): Map<number, { orders: unknown[] }> {
    const raw = (this.sim.state as unknown as { routes?: unknown })?.routes;
    const map = new Map<number, { orders: unknown[] }>();
    if (!Array.isArray(raw)) return map;
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const id = this.num(record.id);
      if (id === null) continue;
      map.set(id, { orders: Array.isArray(record.orders) ? record.orders : [] });
    }
    return map;
  }

  private vehicleCargo(vehicle: Record<string, unknown>): { typeId: string | null; amount: number } {
    const units = vehicle.units;
    if (!Array.isArray(units)) return { typeId: null, amount: 0 };
    let typeId: string | null = null;
    let amount = 0;
    for (const unit of units) {
      if (!unit || typeof unit !== 'object') continue;
      const cargo = (unit as Record<string, unknown>).cargo;
      if (!cargo || typeof cargo !== 'object') continue;
      const record = cargo as Record<string, unknown>;
      const cargoType = this.text(record.typeId);
      const cargoAmount = this.num(record.amount) ?? 0;
      if (cargoType === null || cargoAmount <= 0) continue;
      if (typeId === null) typeId = cargoType;
      if (typeId === cargoType) amount += Math.floor(cargoAmount + 1e-6);
    }
    return { typeId, amount };
  }

  private vehicleCapacity(vehicle: Record<string, unknown>): number {
    const units = vehicle.units;
    let total = 0;
    if (Array.isArray(units)) {
      for (const unit of units) {
        if (!unit || typeof unit !== 'object') continue;
        const unitType = this.text((unit as Record<string, unknown>).typeId);
        if (unitType !== null) total += unitTypeCapacity(unitType);
      }
    }
    if (total > 0) return total;
    if (vehicle.transport === 'truck') return this.capacityForType(vehicle.typeId);
    return 0;
  }

  private cargoSnapshot(snap: Snapshot): CargoCueSnapshot {
    return {
      cargoTypeId: snap.cargoType,
      cargoAmount: snap.cargoAmount,
      capacity: snap.capacity,
      trips: snap.trips,
    };
  }

  private cargoSnapshotForVehicle(vehicle: FleetVehicleSnap): CargoCueSnapshot {
    return {
      cargoTypeId: vehicle.cargoType,
      cargoAmount: vehicle.cargoAmount,
      capacity: vehicle.capacity,
      trips: vehicle.trips,
    };
  }

  private resetFleetTracking(fleet: readonly FleetVehicleSnap[]): void {
    this.fleetTrackers.clear();
    this.fleetPrev.clear();
    for (const vehicle of fleet) {
      this.fleetTrackers.set(vehicle.id, new CargoCueTracker(this.cargoSnapshotForVehicle(vehicle)));
      this.fleetPrev.set(vehicle.id, vehicle);
    }
  }

  private resetCaches(): void {
    const s = this.sim.state;
    this.roadCache = Uint8Array.from(s.roads, (r) => (r ? 1 : 0));
    this.roadCacheVersion = this.sim.roadVersion;
    this.depotIds = s.depots.map((d) => d.id);
    this.stationIds = s.stations.map((st) => st.id);
    this.structureCacheVersion = this.sim.structureVersion;
  }

  private computeMusicState(snap: Snapshot): MusicState {
    let state: MusicState = 'calm';
    if (snap.truck) {
      if (snap.status === 'waitingForRoute') state = 'alert';
      else if (snap.status === 'driving') state = 'drive';
      else state = 'work';
    }
    // Fleet activity follows the same priority: alert, then drive, then work.
    if (snap.fleetAlert) return 'alert';
    if (snap.fleetDriving && state !== 'alert') return 'drive';
    if (snap.fleet.length > 0 && state === 'calm') return 'work';
    return state;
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
    const snap = this.capture();
    this.prev = snap;
    this.cargoTracker.reset(this.cargoSnapshot(snap));
    this.cargoCues.reset();
    // Claims belong to the previous state and are cleared. Events before the
    // loaded tick are stale replays and stay silent. Consumed event identities
    // and the loaded clock's claims let a paused player act right after a load
    // without replaying an event from the old state.
    this.ledger.reset(snap.clock);
    this.knownOrderIds = snap.orders.map((o) => o.id);
    this.firstCelebrated = snap.trips >= 1;
    this.paybackCelebrated = snap.paidBack;
    this.resetFleetTracking(snap.fleet);
    this.resetCaches();
    this.musicState = this.computeMusicState(snap);
    this.candidate = this.musicState;
    this.candidateSince = performance.now();
    this.music.setState(this.musicState);
    this.music.setPaused(this.lastPaused);
    this.engine.setEngine(false, false);
    this.engine.play('load');
    // Transport voices restart on the loaded clock with no seen events.
    this.transportVoices = new TransportVoiceBank({ startTime: this.simSeconds() });
    this.prevVehicleStatuses.clear();
    this.transportLoops = [];
    this.transportLoopPlays = [];
    this.transportPlayLog = [];
    this.transportHost?.setLoops?.([]);
    for (const vehicle of this.vehicleList()) {
      const id = this.num(vehicle.id);
      if (id === null) continue;
      this.prevVehicleStatuses.set(id, this.text(vehicle.status) ?? '');
    }
  }

  update(paused: boolean): void {
    const sim = this.sim;
    const s = sim.state;
    const snap = this.capture();
    const prev = this.prev;
    const now = performance.now();

    if (paused !== this.lastPaused) {
      this.lastPaused = paused;
      this.music.setPaused(paused);
    }

    // Cargo tracker: pickups and deliveries. A delivery already claimed by a
    // delivery event hook is filtered out here so it never plays twice.
    const cargoEvents = this.cargoTracker.update(this.cargoSnapshot(snap));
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

    // Roads: count added and removed tiles from the cached array.
    if (snap.roadVersion !== this.roadCacheVersion) {
      const roads = s.roads;
      let added = 0;
      let removed = 0;
      for (let i = 0; i < roads.length; i++) {
        const cur = roads[i] ? 1 : 0;
        if (cur !== this.roadCache[i]) {
          if (cur) added++;
          else removed++;
        }
      }
      this.roadCache = Uint8Array.from(roads, (r) => (r ? 1 : 0));
      this.roadCacheVersion = snap.roadVersion;
      if (added > 0) this.engine.play('roadBuild', { count: added });
      if (removed > 0) {
        const prefix = cueKeys.removalRoad();
        if (this.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
          playRemovalCue(this.engine, 'road');
        }
      }
    }

    // Buildings: compare depot and stop ids.
    if (snap.structureVersion !== this.structureCacheVersion) {
      const curDepots = s.depots.map((d) => d.id);
      const curStations = s.stations.map((st) => st.id);
      const depotAdded = curDepots.some((id) => !this.depotIds.includes(id));
      const depotRemoved = this.depotIds.some((id) => !curDepots.includes(id));
      const stationAdded = curStations.some((id) => !this.stationIds.includes(id));
      const stationRemoved = this.stationIds.some((id) => !curStations.includes(id));
      this.depotIds = curDepots;
      this.stationIds = curStations;
      this.structureCacheVersion = snap.structureVersion;
      if (depotAdded) this.engine.play('depotBuild');
      if (stationAdded) this.engine.play('stationBuild');
      if (depotRemoved || stationRemoved) {
        const prefix = cueKeys.removalBuilding();
        if (this.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
          playRemovalCue(this.engine, 'building');
        }
      }
    }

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

      this.checkOrders(prev.orders, snap.orders, snap.truckId ?? 0, prev.clock, snap.clock);
    }

    // Gentle alert while the truck waits for a route. The shared alert claim
    // lets the 8 s cooldown space repeats and stops an alert event double-play.
    if (snap.truck && snap.status === 'waitingForRoute' && !paused) {
      if (this.ledger.claimAlert(snap.truckId ?? 0, snap.alert ?? 'waitingForRoute', snap.clock)) {
        this.engine.play('alert');
      }
    }

    // Every fleet vehicle gets its own cargo, full-load, movement, alert and order cues.
    this.updateFleet(prev, snap, paused);

    // New Year bell.
    if (snap.year > prev.year) {
      this.engine.play('yearBell');
    }

    // Music layers follow the truck, with a short hold so stops do not flicker.
    const target = this.computeMusicState(snap);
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
    const truckSpeed = truckDriving ? this.truckSpeedFactor(this.sim.state?.truck?.typeId) : 0;
    this.engine.setEngine(truckDriving, truckLoaded, truckSpeed, truckLoad);

    // Transport voices follow live vehicle state every frame (AUD-027).
    this.updateTransportFrame(paused);

    this.knownOrderIds = snap.orders.map((o) => o.id);
    this.prev = snap;
  }

  // --- Fleet vehicles (AUD-038) -------------------------------------------

  // Diff state.vehicles frame to frame: cargo pickups and deliveries, full-load
  // chimes, truck start/arrive and waiting alerts, plus route and order changes.
  private updateFleet(prev: Snapshot, snap: Snapshot, paused: boolean): void {
    const prevFleet = new Map(prev.fleet.map((vehicle) => [vehicle.id, vehicle]));
    const seen = new Set<number>();

    for (const vehicle of snap.fleet) {
      seen.add(vehicle.id);
      const before = prevFleet.get(vehicle.id);
      if (!before) {
        // A newly seen vehicle starts a fresh tracker without replaying old cargo.
        this.fleetTrackers.set(
          vehicle.id,
          new CargoCueTracker(this.cargoSnapshotForVehicle(vehicle)),
        );
        this.fleetPrev.set(vehicle.id, vehicle);
        continue;
      }
      const tracker = this.fleetTrackers.get(vehicle.id);
      const events = tracker
        ? tracker.update(this.cargoSnapshotForVehicle(vehicle))
        : [];
      if (!tracker) {
        this.fleetTrackers.set(
          vehicle.id,
          new CargoCueTracker(this.cargoSnapshotForVehicle(vehicle)),
        );
      }

      // Shared delivery claim: a delivery event path and the frame path agree once.
      const deliveryFresh =
        vehicle.trips > before.trips
          ? this.ledger.claim(cueKeys.delivery(vehicle.id, vehicle.trips), snap.clock)
          : true;
      const playable = deliveryFresh
        ? events
        : events.filter((event) => event.kind !== 'delivery');
      const perVehicle = playable.map((event) => ({ ...event, vehicleId: vehicle.id }));
      this.cargoCues.play(perVehicle, paused);

      // Full load complete: chime when a full-load wait finishes, or on arrival
      // with a full load waiting. Trains use the summed unit capacity.
      const pickupEvent = playable.find((event) => event.kind === 'pickup');
      const cargoAdded = pickupEvent?.amount ?? 0;
      const isFull = vehicle.capacity > 0 && vehicle.cargoAmount >= vehicle.capacity;
      if (isFull && !paused) {
        const wasFull =
          before.capacity > 0 &&
          before.cargoAmount >= before.capacity &&
          before.cargoType === vehicle.cargoType;
        const waitFinished =
          before.dwellReason === 'fullLoad' && vehicle.dwellReason !== 'fullLoad';
        const arrivedFull =
          MOVING_STATUSES.has(before.status) &&
          vehicle.status === 'dwelling' &&
          !wasFull;
        if (waitFinished || arrivedFull) {
          const delay = Math.min(0.6, cargoAdded * 0.06);
          this.engine.play('fullLoaded', { delay });
        }
      }

      // Road vehicles share the legacy truck start/arrive/alert cues, keyed per vehicle.
      if (vehicle.transport === 'truck') {
        if (vehicle.status !== before.status && !paused) {
          if (vehicle.status === 'driving') {
            const prefix = cueKeys.move(vehicle.id, before.status, 'driving');
            if (this.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
              if (before.status === 'waitingForRoute') {
                this.engine.play('routeRecovered');
                this.engine.play('truckStart', { delay: 0.14 });
              } else {
                this.engine.play('truckStart');
              }
            }
          } else if (vehicle.status === 'dwelling' && before.status === 'driving') {
            const prefix = cueKeys.move(vehicle.id, before.status, 'dwelling');
            if (this.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
              this.engine.play('truckArrive');
            }
          }
        }
        if (vehicle.status === 'waitingForRoute' && !paused) {
          if (
            this.ledger.claimAlert(
              vehicle.id,
              vehicle.alert ?? 'waitingForRoute',
              snap.clock,
            )
          ) {
            this.engine.play('alert');
          }
        }
      }

      // Route and order changes: route assignment plays orderMove, clearing plays
      // ordersClear, and order edits on the same route use the shared order claims.
      if (vehicle.routeId !== before.routeId) {
        if (vehicle.routeId !== null) {
          if (this.ledger.claim(cueKeys.routeSet(vehicle.id, String(vehicle.routeId), snap.clock), snap.clock)) {
            this.engine.play('orderMove');
          }
        } else {
          const routeKey = cueKeys.routeClear(vehicle.id, String(before.routeId ?? '-'), snap.clock);
          if (this.ledger.claim(routeKey, snap.clock)) {
            this.engine.play('ordersClear');
          }
        }
      } else {
        this.checkOrders(before.orders, vehicle.orders, vehicle.id, prev.clock, snap.clock);
      }

      this.fleetPrev.set(vehicle.id, vehicle);
    }

    // A vehicle that disappeared drops its tracker and snapshot.
    for (const id of [...this.fleetPrev.keys()]) {
      if (!seen.has(id)) {
        this.fleetPrev.delete(id);
        this.fleetTrackers.delete(id);
      }
    }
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

    const payload = this.payloadRecord(event);
    if (removalKind !== null) {
      this.onRemovalCue(removalKind, stamp);
      return;
    }
    const rewardKind = rewardCueKind(event.type);
    if (rewardKind !== null) {
      this.onRewardCue(rewardKind, payload, stamp);
      return;
    }
    const transportInfo = this.transportInfoFor(payload);
    if (transportInfo) {
      this.feedTransportEvent(event, payload, transportInfo);
      // Trains, ships and aircraft play transport cues; the truck cues stay
      // silent for them so one departure never plays two cues.
      if (this.isTransportMotionEvent(event.type)) return;
    }
    switch (event.type) {
      // Buy
      case 'vehicleBought':
      case 'vehiclePurchased':
      case 'truckBought':
        this.onVehicleBought(payload, stamp);
        return;

      // Sell
      case 'vehicleSold':
      case 'vehicleResold':
      case 'truckSold':
        this.onVehicleSold(payload, stamp);
        return;

      // Route
      case 'routeAssigned':
      case 'routeSet':
      case 'routeChanged':
      case 'vehicleRouteAssigned':
      case 'vehicleRouteChanged':
        this.onRouteSet(payload, stamp);
        return;
      case 'routeCleared':
      case 'routeRemoved':
      case 'routeUnassigned':
      case 'vehicleRouteCleared':
        this.onRouteCleared(payload, stamp);
        return;
      case 'routeRecovered':
      case 'vehicleRouteRecovered':
        this.onDeparted(payload, stamp, true);
        return;
      case 'vehicleDeparted':
      case 'vehicleStarted':
      case 'truckDeparted':
        this.onDeparted(payload, stamp, false);
        return;
      case 'vehicleArrived':
      case 'truckArrived':
      case 'vehicleDwelling':
        this.onArrived(payload, stamp);
        return;

      // Orders
      case 'orderAdded':
        this.onOrderAdded(payload, stamp);
        return;
      case 'orderRemoved':
        this.onOrderRemoved(payload, stamp);
        return;
      case 'orderMoved':
        this.onOrderMoved(payload, stamp);
        return;
      case 'orderLoadChanged':
        this.onOrderLoadChanged(payload, stamp);
        return;
      case 'ordersCleared':
        this.onOrdersCleared(payload, stamp);
        return;
      case 'orderGhosted':
      case 'orderGhost':
      case 'ghostOrder':
        this.onOrderGhosted(payload, stamp);
        return;
      case 'orderRebuilt':
      case 'orderRestored':
      case 'stopRebuilt':
        this.onOrderRebuilt(payload, stamp);
        return;

      // Delivery
      case 'deliveryPaid':
      case 'deliveryCompleted':
        this.onDelivery(payload, stamp);
        return;

      // Alerts
      case 'alertRaised':
      case 'alert':
      case 'vehicleAlert':
      case 'vehicleStuck':
      case 'stuckAlert':
        this.onAlert(payload, stamp);
        return;

      default:
        return;
    }
  }

  private onVehicleBought(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    if (!this.ledger.claim(cueKeys.buy(vehicleId), stamp)) return;
    const truckId = this.currentTruckId();
    if (truckId === null || vehicleId === truckId) {
      // A new truck starts with fresh first-delivery and payback flags.
      this.firstCelebrated = (this.num(this.sim.state?.truck?.trips) ?? 0) >= 1;
      this.paybackCelebrated = this.paidBack();
    }
    this.engine.play('buyTruck');
  }

  private onVehicleSold(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    if (!this.ledger.claim(cueKeys.sell(vehicleId), stamp)) return;
    playSellCue(this.engine);
  }

  private onRouteSet(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    const routeId = this.text(p.routeId) ?? '-';
    if (!this.ledger.claim(cueKeys.routeSet(vehicleId, routeId, stamp), stamp)) return;
    this.engine.play('orderMove');
  }

  private onRouteCleared(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    const routeId = this.text(p.routeId) ?? '-';
    const rawIds = Array.isArray(p.orderIds) ? p.orderIds : [];
    const ids: number[] = [];
    for (const entry of rawIds) {
      const id = this.num(entry);
      if (id !== null) ids.push(id);
    }
    let fresh = false;
    for (const id of ids) {
      if (this.ledger.claim(cueKeys.orderRemove(id), stamp)) fresh = true;
    }
    if (ids.length === 0) {
      fresh = this.ledger.claim(cueKeys.routeClear(vehicleId, routeId, stamp), stamp);
    }
    const remaining = this.hasTruck() ? this.currentOrderIds().length : null;
    if (this.hasTruck()) this.knownOrderIds = this.currentOrderIds();
    if (!fresh) return;
    // Clearing one order of a longer route is an order removal; emptying the
    // route plays the clear cue.
    const clearedAll = remaining === null ? ids.length !== 1 : remaining === 0;
    this.engine.play(clearedAll ? 'ordersClear' : 'orderRemove');
  }

  private onDeparted(p: Record<string, unknown>, stamp: number, recovered: boolean): void {
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    const fromStatus = this.prev.status ?? 'any';
    // Same transition key as the frame path: vehicle, from status and to
    // status. The origin-aware window stops the other path from replaying
    // the same transition while real repeats stay audible.
    const prefix = cueKeys.move(vehicleId, fromStatus, 'driving');
    if (!this.ledger.claimWindow(prefix, stamp, 'event', this.prev.clock)) return;
    if (this.lastPaused) return;
    const recovering =
      recovered ||
      (this.prev.truck &&
        this.prev.status === 'waitingForRoute' &&
        (this.prev.truckId === null || vehicleId === this.prev.truckId));
    if (recovering) {
      this.engine.play('routeRecovered');
      this.engine.play('truckStart', { delay: 0.14 });
    } else {
      this.engine.play('truckStart');
    }
  }

  private onArrived(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    const fromStatus = this.prev.status ?? 'any';
    const prefix = cueKeys.move(vehicleId, fromStatus, 'dwelling');
    if (!this.ledger.claimWindow(prefix, stamp, 'event', this.prev.clock)) return;
    if (this.lastPaused) return;
    this.engine.play('truckArrive');
  }

  private onOrderAdded(p: Record<string, unknown>, stamp: number): void {
    const orderId = this.num(p.orderId) ?? this.currentOrderIds().at(-1) ?? 0;
    this.knownOrderIds = this.currentOrderIds();
    if (!this.knownOrderIds.includes(orderId)) this.knownOrderIds.push(orderId);
    if (!this.ledger.claim(cueKeys.orderAdd(orderId), stamp)) return;
    this.engine.play('orderAdd');
  }

  private onOrderRemoved(p: Record<string, unknown>, stamp: number): void {
    const orderId = this.num(p.orderId) ?? 0;
    this.knownOrderIds = this.hasTruck()
      ? this.currentOrderIds()
      : this.knownOrderIds.filter((id) => id !== orderId);
    if (!this.ledger.claim(cueKeys.orderRemove(orderId), stamp)) return;
    const empty = this.hasTruck() && this.currentOrderIds().length === 0;
    this.engine.play(empty ? 'ordersClear' : 'orderRemove');
  }

  private onOrderMoved(p: Record<string, unknown>, stamp: number): void {
    const orderId = this.num(p.orderId) ?? 0;
    const to = this.num(p.to) ?? 0;
    const vehicleId = this.currentTruckId() ?? 0;
    const ids = this.currentOrderIds();
    if (ids.length > 0) this.knownOrderIds = [...ids];
    const sig = ids.length > 0 ? ids.join('-') : `${orderId}-${to}`;
    const prefix = cueKeys.orderMove(vehicleId, sig);
    if (!this.ledger.claimWindow(prefix, stamp, 'event', this.prev.clock)) return;
    this.engine.play('orderMove');
  }

  private onOrderLoadChanged(p: Record<string, unknown>, stamp: number): void {
    const orderId = this.num(p.orderId) ?? 0;
    const load = this.text(p.load) ?? 'load';
    if (!this.ledger.claim(cueKeys.orderLoad(orderId, load), stamp)) return;
    this.engine.play('orderLoad');
  }

  private onOrdersCleared(p: Record<string, unknown>, stamp: number): void {
    const count = this.num(p.count) ?? 0;
    const ids = [...new Set(this.knownOrderIds)];
    this.knownOrderIds = [];
    if (count <= 0 && ids.length === 0) return;
    let fresh = false;
    for (const id of ids) {
      if (this.ledger.claim(cueKeys.orderRemove(id), stamp)) fresh = true;
    }
    if (ids.length === 0 && count > 0) {
      if (this.ledger.claim(cueKeys.orderClear(stamp), stamp)) fresh = true;
    }
    if (fresh) this.engine.play('ordersClear');
  }

  private onOrderGhosted(p: Record<string, unknown>, stamp: number): void {
    const orderId = this.num(p.orderId) ?? 0;
    this.ledger.release(cueKeys.orderRebuilt(orderId));
    if (!this.ledger.claim(cueKeys.orderGhost(orderId), stamp)) return;
    this.engine.play('ghostStop', { delay: 0.12 });
  }

  private onOrderRebuilt(p: Record<string, unknown>, stamp: number): void {
    const orderId = this.num(p.orderId) ?? 0;
    this.ledger.release(cueKeys.orderGhost(orderId));
    if (!this.ledger.claim(cueKeys.orderRebuilt(orderId), stamp)) return;
    this.engine.play('stopRebuilt');
  }

  private onDelivery(p: Record<string, unknown>, stamp: number): void {
    const amount = Math.max(0, Math.floor(this.num(p.amount) ?? 0));
    if (amount <= 0) return;
    const stateTruck = this.sim.state?.truck ?? null;
    const truckId = stateTruck ? this.num(stateTruck.id) : null;
    const vehicleId = this.num(p.vehicleId) ?? truckId ?? 0;
    const isTruckVehicle = stateTruck !== null && truckId !== null && vehicleId === truckId;
    const orderId = this.num(p.orderId);
    const payloadTrips = this.num(p.trips);
    const trips =
      payloadTrips ?? (isTruckVehicle && stateTruck ? this.num(stateTruck.trips) : null);
    // Shared claim with the frame path: vehicle and trip count identify one
    // paid delivery. Other vehicles use an event-local key.
    const sharedKey =
      trips !== null && trips > 0
        ? cueKeys.delivery(vehicleId, trips)
        : cueKeys.deliveryEvent(vehicleId, orderId, stamp, amount);
    if (!this.ledger.claim(sharedKey, stamp)) return;

    const cargoTypeId = this.text(p.cargoTypeId) ?? 'general';
    const capacity = Math.max(
      0,
      Math.floor(
        this.num(p.capacity) ??
          (isTruckVehicle && stateTruck ? this.capacityForType(stateTruck.typeId) : 0),
      ),
    );
    const cue: CargoCueEvent = {
      kind: 'delivery',
      cargoTypeId,
      amount,
      capacity,
      startUnit: 1,
      full: capacity > 0 && amount >= capacity,
      ...(isTruckVehicle ? {} : { vehicleId }),
    };
    // Cargo layers respect pause, mute, hidden tab and the cargo cooldown.
    this.cargoCues.play([cue], this.lastPaused);

    if (isTruckVehicle) {
      const tripCount = trips ?? this.num(stateTruck.trips) ?? 0;
      if (tripCount >= 1 && !this.firstCelebrated) {
        this.firstCelebrated = true;
        this.music.playStinger('first');
      }
      if (!this.paybackCelebrated && this.paidBack()) {
        this.paybackCelebrated = true;
        this.music.playStinger('payback');
      }
    }
  }

  // --- Transport voices (AUD-027) ----------------------------------------

  private simSeconds(): number {
    const seconds = this.clock() / SETTINGS.ticksPerSecond;
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  }

  private vehicleList(): Array<Record<string, unknown>> {
    const raw = (this.sim.state as unknown as { vehicles?: unknown })?.vehicles;
    if (!Array.isArray(raw)) return [];
    const out: Array<Record<string, unknown>> = [];
    for (const entry of raw) {
      if (entry && typeof entry === 'object') out.push(entry as Record<string, unknown>);
    }
    return out;
  }

  private syncTransportGates(): void {
    const gate = this.engine as unknown as {
      isMuted?: () => boolean;
      isHidden?: () => boolean;
    };
    this.transportVoices.setMuted(typeof gate.isMuted === 'function' ? gate.isMuted() === true : false);
    this.transportVoices.setHidden(typeof gate.isHidden === 'function' ? gate.isHidden() === true : false);
    this.transportVoices.setPaused(this.lastPaused);
  }

  private transportInfoFor(
    payload: Record<string, unknown>,
  ): { transport: string; vehicleClass: string; vehicleId: number | string } | null {
    const rawId = this.num(payload.vehicleId) ?? this.num(payload.id) ?? this.num(payload.truckId);
    const vehicles = this.vehicleList();
    const found =
      rawId === null ? null : vehicles.find((vehicle) => this.num(vehicle.id) === rawId) ?? null;
    const payloadTransport =
      this.text(payload.transport) ??
      this.text(payload.vehicleTransport) ??
      this.text(payload.mode);
    const transport =
      payloadTransport ?? (found ? this.text(found.transport) : null);
    if (!transport || transportFamily(transport) === null) return null;
    const vehicleClass =
      this.text(payload.vehicleClass) ??
      this.text(payload.vehicleTypeId) ??
      this.text(payload.typeId) ??
      (found ? this.text(found.typeId) ?? '' : '');
    const vehicleId = rawId ?? 'fleet';
    return { transport, vehicleClass, vehicleId };
  }

  private isTransportMotionEvent(type: string): boolean {
    return (
      type === 'vehicleDeparted' ||
      type === 'vehicleStarted' ||
      type === 'truckDeparted' ||
      type === 'routeRecovered' ||
      type === 'vehicleRouteRecovered' ||
      type === 'vehicleArrived' ||
      type === 'truckArrived' ||
      type === 'vehicleDwelling' ||
      type === 'alertRaised' ||
      type === 'alert' ||
      type === 'vehicleAlert' ||
      type === 'vehicleStuck' ||
      type === 'stuckAlert' ||
      type === 'vehicleBlocked' ||
      type === 'vehicleStatusChanged' ||
      type === 'vehicleBought' ||
      type === 'vehiclePurchased' ||
      type === 'truckBought'
    );
  }

  private feedTransportEvent(
    event: SimEventLike,
    payload: Record<string, unknown>,
    info: { transport: string; vehicleClass: string; vehicleId: number | string },
  ): void {
    this.syncTransportGates();
    this.transportVoices.update(this.simSeconds());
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

  private isMovingStatus(status: string): boolean {
    return (
      status === 'driving' ||
      status === 'moving' ||
      status === 'sailing' ||
      status === 'flying' ||
      status === 'departing'
    );
  }

  private isArrivedStatus(status: string): boolean {
    return (
      status === 'dwelling' ||
      status === 'arrived' ||
      status === 'docked' ||
      status === 'landed' ||
      status === 'idle'
    );
  }

  private updateTransportFrame(paused: boolean): void {
    this.syncTransportGates();
    this.transportVoices.update(this.simSeconds());
    const vehicles = this.vehicleList();
    const snapshots: Array<{
      id: number | string;
      transport: unknown;
      vehicleClass: string;
      moving: boolean;
      speed: number;
    }> = [];
    const seen = new Set<number>();

    const truck = this.sim.state?.truck;
    if (truck) {
      const id = this.num(truck.id) ?? 0;
      const status = this.text(truck.status) ?? '';
      seen.add(id);
      snapshots.push({
        id,
        transport: 'truck',
        vehicleClass: this.text(truck.typeId) ?? '',
        moving: status === 'driving',
        speed: status === 'driving' ? 1 : 0,
      });
    }

    for (const vehicle of vehicles) {
      const id = this.num(vehicle.id);
      if (id === null) continue;
      seen.add(id);
      const status = this.text(vehicle.status) ?? '';
      const moving = this.isMovingStatus(status);
      const transport = this.text(vehicle.transport);
      snapshots.push({
        id,
        transport: vehicle.transport,
        vehicleClass: this.text(vehicle.typeId) ?? '',
        moving,
        speed: moving ? 1 : 0,
      });
      if (!transport || transportFamily(transport) === null) continue;
      const prev = this.prevVehicleStatuses.get(id);
      this.prevVehicleStatuses.set(id, status);
      if (prev === undefined || prev === status) continue;
      if (paused) continue;
      const fromMoving = this.isMovingStatus(prev);
      const toMoving = this.isMovingStatus(status);
      let type: string | null = null;
      if (toMoving && !fromMoving) type = 'vehicleDeparted';
      else if (!toMoving && fromMoving && this.isArrivedStatus(status)) type = 'vehicleArrived';
      else if (status === 'stuck' || status === 'blocked') type = 'vehicleStuck';
      if (!type) continue;
      const scheduled = this.transportVoices.handleSimEvent({
        type,
        tick: this.clock(),
        payload: {
          vehicleId: id,
          transport: vehicle.transport,
          vehicleClass: this.text(vehicle.typeId) ?? '',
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
      const mix = this.spatialMixForVehicle(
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

  private spatialMixForVehicle(
    vehicleId: number | string,
    family: 'train' | 'ship' | 'aircraft',
    listener: ListenerPose | null,
    sources: readonly PositionedSource[],
  ): TransportCueMix {
    if (!listener) return { pan: 0, gain: 1 };
    let source = sources.find(
      (entry) =>
        entry.id === `vehicle:${String(vehicleId)}` || entry.id === `truck:${String(vehicleId)}`,
    );
    if (!source) {
      // readVehicleSources is capped; look up this one vehicle when it fell past the cap.
      const wanted = String(vehicleId);
      const match = this.vehicleList().filter((vehicle) => String(this.num(vehicle.id) ?? vehicle.id) === wanted);
      if (match.length > 0) {
        const filtered = readVehicleSources({
          ...(this.sim.state as unknown as VehicleSourceState),
          truck: null,
          vehicles: match as unknown as VehicleSourceState['vehicles'],
        });
        source =
          filtered.find((entry) => entry.id === `vehicle:${wanted}`) ??
          filtered.find((entry) => entry.id === `truck:${wanted}`);
      }
    }
    if (!source) return { pan: 0, gain: 1 };
    const kind = kindForTransport(
      family === 'train' ? 'train' : family === 'ship' ? 'boat' : 'plane',
    );
    const spatial = spatialFor(listener, source, kind);
    return { pan: spatial.pan, gain: spatial.audible ? spatial.gain : 0 };
  }

  private emitTransportCues(scheduled: readonly ScheduledTransportCue[]): void {
    if (scheduled.length === 0) return;
    const listener = this.readListener();
    const sources = listener ? readVehicleSources(this.sim.state) : [];
    for (const cue of scheduled) {
      const mix = this.spatialMixForVehicle(cue.vehicleId, cue.family, listener, sources);
      const play = toTransportCuePlay(cue, mix);
      this.transportPlayLog.push(play);
      if (this.transportPlayLog.length > 32) this.transportPlayLog.shift();
      if (play.gain <= 0) continue;
      if (this.transportHost) {
        this.transportHost.playCue(play);
      } else {
        const mapping = transportCueSound(play.cueId);
        this.engine.play(mapping.name as SoundName, { pitch: mapping.pitch });
      }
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

  private onAlert(p: Record<string, unknown>, stamp: number): void {
    const stateTruck = this.sim.state?.truck ?? null;
    const vehicleId = this.num(p.vehicleId) ?? this.currentTruckId() ?? 0;
    let alertKey =
      this.text(p.alert) ??
      this.text(p.key) ??
      this.text(p.message) ??
      this.text(p.reason);
    if (alertKey === null) {
      const sameTruck =
        stateTruck !== null &&
        (this.num(p.vehicleId) === null || this.num(p.vehicleId) === this.num(stateTruck.id));
      if (sameTruck) {
        alertKey =
          this.text(stateTruck.alert) ??
          (stateTruck.status === 'waitingForRoute' ? 'waitingForRoute' : 'alert');
      } else {
        alertKey = 'alert';
      }
    }
    if (!this.ledger.claimAlert(vehicleId, alertKey, stamp)) return;
    // Alert is a motion cue: silent while paused, but the claim is spent.
    if (this.lastPaused) return;
    this.engine.play('alert');
  }

  private clock(): number {
    return simClockTick(this.sim.state);
  }

  private payloadRecord(event: SimEventLike): Record<string, unknown> {
    const payload = event.payload;
    return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  }

  private num(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private text(value: unknown): string | null {
    if (typeof value === 'string' && value.length > 0) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return null;
  }

  private hasTruck(): boolean {
    return !!this.sim.state?.truck;
  }

  private currentTruckId(): number | null {
    const t = this.sim.state?.truck;
    return t ? this.num((t as { id?: unknown }).id) : null;
  }

  private currentOrderIds(): number[] {
    const orders = this.sim.state?.truck?.orders;
    if (!Array.isArray(orders)) return [];
    const ids: number[] = [];
    for (const order of orders) {
      const id = this.num((order as { id?: unknown }).id);
      if (id !== null) ids.push(id);
    }
    return ids;
  }

  private paidBack(): boolean {
    const t = this.sim.state?.truck;
    if (!t) return false;
    try {
      return this.sim.getTruckProfit(t)?.paidBack === true;
    } catch {
      return false;
    }
  }

  private capacityForType(typeId: unknown): number {
    if (typeof typeId !== 'string') return 0;
    try {
      const capacity = getTruckType(typeId).capacity;
      return Number.isFinite(capacity) ? Math.max(0, Math.floor(capacity)) : 0;
    } catch {
      return 0;
    }
  }

  // Normalized truck top speed (0..1) for engine sample playback rate.
  private truckSpeedFactor(typeId: unknown): number {
    if (typeof typeId !== 'string' || typeId.length === 0) return 1;
    try {
      const speed = getTruckType(typeId).speedTilesPerSec;
      const max = TRUCK_TYPES.reduce((top, type) => Math.max(top, type.speedTilesPerSec), 0);
      if (!Number.isFinite(speed) || speed <= 0) return 1;
      return max > 0 ? clampUnit(speed / max) : 1;
    } catch {
      return 1;
    }
  }

  private checkOrders(
    prevOrders: OrderSnap[],
    curOrders: OrderSnap[],
    vehicleId: number,
    prevClock: number,
    clock: number,
  ): void {
    let added = 0;
    let addedFresh = 0;
    let removed = 0;
    let removedFresh = 0;
    let loadFresh = 0;
    let ghostFresh = 0;
    let rebuiltFresh = 0;

    for (const o of curOrders) {
      const p = prevOrders.find((v) => v.id === o.id);
      if (!p) {
        added++;
        if (this.ledger.claim(cueKeys.orderAdd(o.id), clock)) addedFresh++;
        continue;
      }
      if (p.load !== o.load) {
        if (this.ledger.claim(cueKeys.orderLoad(o.id, o.load), clock)) loadFresh++;
      }
      if (p.status === 'active' && o.status === 'ghost') {
        this.ledger.release(cueKeys.orderRebuilt(o.id));
        if (this.ledger.claim(cueKeys.orderGhost(o.id), clock)) ghostFresh++;
      }
      if (p.status === 'ghost' && o.status === 'active') {
        this.ledger.release(cueKeys.orderGhost(o.id));
        if (this.ledger.claim(cueKeys.orderRebuilt(o.id), clock)) rebuiltFresh++;
      }
    }
    for (const p of prevOrders) {
      if (!curOrders.some((o) => o.id === p.id)) {
        removed++;
        if (this.ledger.claim(cueKeys.orderRemove(p.id), clock)) removedFresh++;
      }
    }

    if (addedFresh > 0) this.engine.play('orderAdd');
    if (removedFresh > 0) {
      if (curOrders.length === 0) this.engine.play('ordersClear');
      else this.engine.play('orderRemove');
    }
    if (added === 0 && removed === 0 && curOrders.length === prevOrders.length) {
      let moved = false;
      for (let i = 0; i < curOrders.length; i++) {
        if (curOrders[i].id !== prevOrders[i].id) {
          moved = true;
          break;
        }
      }
      if (moved) {
        const prefix = cueKeys.orderMove(vehicleId, curOrders.map((o) => o.id).join('-'));
        if (this.ledger.claimWindow(prefix, clock, 'frame', prevClock)) {
          this.engine.play('orderMove');
        }
      }
    }
    if (loadFresh > 0) this.engine.play('orderLoad');
    if (ghostFresh > 0) this.engine.play('ghostStop', { delay: 0.12 });
    if (rebuiltFresh > 0) this.engine.play('stopRebuilt');
  }
}
