import { getLiveTruckView } from '../../sim/fleet/state';
import type { Simulation } from '../../sim/simulation';
import type { AudioEngine } from '../audioEngine';
import {
  CargoCuePlayer,
  type CargoCueEvent,
} from '../cues/cargoCues';
import {
  cueKeys,
  playSellCue,
  type CueLedger,
} from '../eventHooks';
import type { MusicEngine } from '../music';
import type { Snapshot } from './types';
import { num, text } from './values';

export interface EventCueHost {
  readonly sim: Simulation;
  readonly engine: AudioEngine;
  readonly music: MusicEngine;
  readonly ledger: CueLedger;
  readonly cargoCues: CargoCuePlayer;
  isPaused(): boolean;
  getPrev(): Snapshot;
  isFirstCelebrated(): boolean;
  setFirstCelebrated(value: boolean): void;
  isPaybackCelebrated(): boolean;
  setPaybackCelebrated(value: boolean): void;
  getKnownOrderIds(): number[];
  setKnownOrderIds(ids: number[]): void;
  currentTruckId(): number | null;
  currentOrderIds(): number[];
  hasTruck(): boolean;
  paidBack(): boolean;
  capacityForType(typeId: unknown): number;
}

// Simulation event cues (AUD-003/AUD-006/AUD-027). Each handler shares the
// CueLedger with the frame path so one action plays its cue once.
export class EventCues {
  constructor(private readonly host: EventCueHost) {}

  onVehicleBought(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    if (!this.host.ledger.claim(cueKeys.buy(vehicleId), stamp)) return;
    const truckId = this.host.currentTruckId();
    if (truckId === null || vehicleId === truckId) {
      // A new truck starts with fresh first-delivery and payback flags.
      this.host.setFirstCelebrated((num(getLiveTruckView(this.host.sim.state)?.trips) ?? 0) >= 1);
      this.host.setPaybackCelebrated(this.host.paidBack());
    }
    this.host.engine.play('buyTruck');
  }

  onVehicleSold(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    if (!this.host.ledger.claim(cueKeys.sell(vehicleId), stamp)) return;
    playSellCue(this.host.engine);
  }

  onRouteSet(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    const routeId = text(p.routeId) ?? '-';
    if (!this.host.ledger.claim(cueKeys.routeSet(vehicleId, routeId, stamp), stamp)) return;
    this.host.engine.play('orderMove');
  }

  onRouteCleared(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    const routeId = text(p.routeId) ?? '-';
    const rawIds = Array.isArray(p.orderIds) ? p.orderIds : [];
    const ids: number[] = [];
    for (const entry of rawIds) {
      const id = num(entry);
      if (id !== null) ids.push(id);
    }
    let fresh = false;
    for (const id of ids) {
      if (this.host.ledger.claim(cueKeys.orderRemove(id), stamp)) fresh = true;
    }
    if (ids.length === 0) {
      fresh = this.host.ledger.claim(cueKeys.routeClear(vehicleId, routeId, stamp), stamp);
    }
    const remaining = this.host.hasTruck() ? this.host.currentOrderIds().length : null;
    if (this.host.hasTruck()) this.host.setKnownOrderIds(this.host.currentOrderIds());
    if (!fresh) return;
    // Clearing one order of a longer route is an order removal; emptying the
    // route plays the clear cue.
    const clearedAll = remaining === null ? ids.length !== 1 : remaining === 0;
    this.host.engine.play(clearedAll ? 'ordersClear' : 'orderRemove');
  }

  onDeparted(p: Record<string, unknown>, stamp: number, recovered: boolean): void {
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    const prev = this.host.getPrev();
    const fromStatus = prev.status ?? 'any';
    // Same transition key as the frame path: vehicle, from status and to
    // status. The origin-aware window stops the other path from replaying
    // the same transition while real repeats stay audible.
    const prefix = cueKeys.move(vehicleId, fromStatus, 'driving');
    if (!this.host.ledger.claimWindow(prefix, stamp, 'event', prev.clock)) return;
    if (this.host.isPaused()) return;
    const recovering =
      recovered ||
      (prev.truck &&
        prev.status === 'waitingForRoute' &&
        (prev.truckId === null || vehicleId === prev.truckId));
    if (recovering) {
      this.host.engine.play('routeRecovered');
      this.host.engine.play('truckStart', { delay: 0.14 });
    } else {
      this.host.engine.play('truckStart');
    }
  }

  onArrived(p: Record<string, unknown>, stamp: number): void {
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    const prev = this.host.getPrev();
    const fromStatus = prev.status ?? 'any';
    const prefix = cueKeys.move(vehicleId, fromStatus, 'dwelling');
    if (!this.host.ledger.claimWindow(prefix, stamp, 'event', prev.clock)) return;
    if (this.host.isPaused()) return;
    this.host.engine.play('truckArrive');
  }

  onOrderAdded(p: Record<string, unknown>, stamp: number): void {
    const orderId = num(p.orderId) ?? this.host.currentOrderIds().at(-1) ?? 0;
    const known = this.host.currentOrderIds();
    if (!known.includes(orderId)) known.push(orderId);
    this.host.setKnownOrderIds(known);
    if (!this.host.ledger.claim(cueKeys.orderAdd(orderId), stamp)) return;
    this.host.engine.play('orderAdd');
  }

  onOrderRemoved(p: Record<string, unknown>, stamp: number): void {
    const orderId = num(p.orderId) ?? 0;
    this.host.setKnownOrderIds(
      this.host.hasTruck()
        ? this.host.currentOrderIds()
        : this.host.getKnownOrderIds().filter((id) => id !== orderId),
    );
    if (!this.host.ledger.claim(cueKeys.orderRemove(orderId), stamp)) return;
    const empty = this.host.hasTruck() && this.host.currentOrderIds().length === 0;
    this.host.engine.play(empty ? 'ordersClear' : 'orderRemove');
  }

  onOrderMoved(p: Record<string, unknown>, stamp: number): void {
    const orderId = num(p.orderId) ?? 0;
    const to = num(p.to) ?? 0;
    const vehicleId = this.host.currentTruckId() ?? 0;
    const ids = this.host.currentOrderIds();
    if (ids.length > 0) this.host.setKnownOrderIds([...ids]);
    const sig = ids.length > 0 ? ids.join('-') : `${orderId}-${to}`;
    const prefix = cueKeys.orderMove(vehicleId, sig);
    const prev = this.host.getPrev();
    if (!this.host.ledger.claimWindow(prefix, stamp, 'event', prev.clock)) return;
    this.host.engine.play('orderMove');
  }

  onOrderLoadChanged(p: Record<string, unknown>, stamp: number): void {
    const orderId = num(p.orderId) ?? 0;
    const load = text(p.load) ?? 'load';
    if (!this.host.ledger.claim(cueKeys.orderLoad(orderId, load), stamp)) return;
    this.host.engine.play('orderLoad');
  }

  onOrdersCleared(p: Record<string, unknown>, stamp: number): void {
    const count = num(p.count) ?? 0;
    const ids = [...new Set(this.host.getKnownOrderIds())];
    this.host.setKnownOrderIds([]);
    if (count <= 0 && ids.length === 0) return;
    let fresh = false;
    for (const id of ids) {
      if (this.host.ledger.claim(cueKeys.orderRemove(id), stamp)) fresh = true;
    }
    if (ids.length === 0 && count > 0) {
      if (this.host.ledger.claim(cueKeys.orderClear(stamp), stamp)) fresh = true;
    }
    if (fresh) this.host.engine.play('ordersClear');
  }

  onOrderGhosted(p: Record<string, unknown>, stamp: number): void {
    const orderId = num(p.orderId) ?? 0;
    this.host.ledger.release(cueKeys.orderRebuilt(orderId));
    if (!this.host.ledger.claim(cueKeys.orderGhost(orderId), stamp)) return;
    this.host.engine.play('ghostStop', { delay: 0.12 });
  }

  onOrderRebuilt(p: Record<string, unknown>, stamp: number): void {
    const orderId = num(p.orderId) ?? 0;
    this.host.ledger.release(cueKeys.orderGhost(orderId));
    if (!this.host.ledger.claim(cueKeys.orderRebuilt(orderId), stamp)) return;
    this.host.engine.play('stopRebuilt');
  }

  onDelivery(p: Record<string, unknown>, stamp: number): void {
    const amount = Math.max(0, Math.floor(num(p.amount) ?? 0));
    if (amount <= 0) return;
    const liveTruck = getLiveTruckView(this.host.sim.state);
    const truckId = liveTruck ? num(liveTruck.id) : null;
    const vehicleId = num(p.vehicleId) ?? truckId ?? 0;
    const isTruckVehicle = liveTruck !== null && truckId !== null && vehicleId === truckId;
    const orderId = num(p.orderId);
    const payloadTrips = num(p.trips);
    const trips =
      payloadTrips ?? (isTruckVehicle && liveTruck ? num(liveTruck.trips) : null);
    // Shared claim with the frame path: vehicle and trip count identify one
    // paid delivery. Other vehicles use an event-local key.
    const sharedKey =
      trips !== null && trips > 0
        ? cueKeys.delivery(vehicleId, trips)
        : cueKeys.deliveryEvent(vehicleId, orderId, stamp, amount);
    if (!this.host.ledger.claim(sharedKey, stamp)) return;

    const cargoTypeId = text(p.cargoTypeId) ?? 'general';
    const capacity = Math.max(
      0,
      Math.floor(
        num(p.capacity) ??
          (isTruckVehicle && liveTruck ? this.host.capacityForType(liveTruck.typeId) : 0),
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
    this.host.cargoCues.play([cue], this.host.isPaused());

    if (isTruckVehicle) {
      const tripCount = trips ?? num(liveTruck.trips) ?? 0;
      if (tripCount >= 1 && !this.host.isFirstCelebrated()) {
        this.host.setFirstCelebrated(true);
        this.host.music.playStinger('first');
      }
      if (!this.host.isPaybackCelebrated() && this.host.paidBack()) {
        this.host.setPaybackCelebrated(true);
        this.host.music.playStinger('payback');
      }
    }
  }

  onAlert(p: Record<string, unknown>, stamp: number): void {
    const liveTruck = getLiveTruckView(this.host.sim.state);
    const vehicleId = num(p.vehicleId) ?? this.host.currentTruckId() ?? 0;
    let alertKey =
      text(p.alert) ??
      text(p.key) ??
      text(p.message) ??
      text(p.reason);
    if (alertKey === null) {
      const sameTruck =
        liveTruck !== null &&
        (num(p.vehicleId) === null || num(p.vehicleId) === num(liveTruck.id));
      if (sameTruck) {
        alertKey =
          text(liveTruck.alert) ??
          (liveTruck.status === 'waitingForRoute' ? 'waitingForRoute' : 'alert');
      } else {
        alertKey = 'alert';
      }
    }
    if (!this.host.ledger.claimAlert(vehicleId, alertKey, stamp)) return;
    // Alert is a motion cue: silent while paused, but the claim is spent.
    if (this.host.isPaused()) return;
    this.host.engine.play('alert');
  }
}
