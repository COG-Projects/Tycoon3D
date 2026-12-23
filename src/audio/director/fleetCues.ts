import type { AudioEngine } from '../audioEngine';
import {
  CargoCuePlayer,
  CargoCueTracker,
} from '../cues/cargoCues';
import { cueKeys, type CueLedger } from '../eventHooks';
import { checkOrders } from './orderCues';
import { cargoSnapshotForVehicle } from './snapshot';
import { MOVING_STATUSES, type FleetVehicleSnap, type Snapshot } from './types';

export interface FleetCueHost {
  readonly ledger: CueLedger;
  readonly engine: AudioEngine;
  readonly cargoCues: CargoCuePlayer;
  readonly fleetTrackers: Map<number, CargoCueTracker>;
  readonly fleetPrev: Map<number, FleetVehicleSnap>;
}

// Diff state.vehicles frame to frame: cargo pickups and deliveries, full-load
// chimes, truck start/arrive and waiting alerts, plus route and order changes.
export function updateFleetCues(
  host: FleetCueHost,
  prev: Snapshot,
  snap: Snapshot,
  paused: boolean,
): void {
  const prevFleet = new Map(prev.fleet.map((vehicle) => [vehicle.id, vehicle]));
  const seen = new Set<number>();

  for (const vehicle of snap.fleet) {
    seen.add(vehicle.id);
    const before = prevFleet.get(vehicle.id);
    if (!before) {
      // A newly seen vehicle starts a fresh tracker without replaying old cargo.
      host.fleetTrackers.set(
        vehicle.id,
        new CargoCueTracker(cargoSnapshotForVehicle(vehicle)),
      );
      host.fleetPrev.set(vehicle.id, vehicle);
      continue;
    }
    const tracker = host.fleetTrackers.get(vehicle.id);
    const events = tracker
      ? tracker.update(cargoSnapshotForVehicle(vehicle))
      : [];
    if (!tracker) {
      host.fleetTrackers.set(
        vehicle.id,
        new CargoCueTracker(cargoSnapshotForVehicle(vehicle)),
      );
    }

    // Shared delivery claim: a delivery event path and the frame path agree once.
    const deliveryFresh =
      vehicle.trips > before.trips
        ? host.ledger.claim(cueKeys.delivery(vehicle.id, vehicle.trips), snap.clock)
        : true;
    const playable = deliveryFresh
      ? events
      : events.filter((event) => event.kind !== 'delivery');
    const perVehicle = playable.map((event) => ({ ...event, vehicleId: vehicle.id }));
    host.cargoCues.play(perVehicle, paused);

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
        host.engine.play('fullLoaded', { delay });
      }
    }

    // Road vehicles share the legacy truck start/arrive/alert cues, keyed per vehicle.
    if (vehicle.transport === 'truck') {
      if (vehicle.status !== before.status && !paused) {
        if (vehicle.status === 'driving') {
          const prefix = cueKeys.move(vehicle.id, before.status, 'driving');
          if (host.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
            if (before.status === 'waitingForRoute') {
              host.engine.play('routeRecovered');
              host.engine.play('truckStart', { delay: 0.14 });
            } else {
              host.engine.play('truckStart');
            }
          }
        } else if (vehicle.status === 'dwelling' && before.status === 'driving') {
          const prefix = cueKeys.move(vehicle.id, before.status, 'dwelling');
          if (host.ledger.claimWindow(prefix, snap.clock, 'frame', prev.clock)) {
            host.engine.play('truckArrive');
          }
        }
      }
      if (vehicle.status === 'waitingForRoute' && !paused) {
        if (
          host.ledger.claimAlert(
            vehicle.id,
            vehicle.alert ?? 'waitingForRoute',
            snap.clock,
          )
        ) {
          host.engine.play('alert');
        }
      }
    }

    // Route and order changes: route assignment plays orderMove, clearing plays
    // ordersClear, and order edits on the same route use the shared order claims.
    if (vehicle.routeId !== before.routeId) {
      if (vehicle.routeId !== null) {
        if (host.ledger.claim(cueKeys.routeSet(vehicle.id, String(vehicle.routeId), snap.clock), snap.clock)) {
          host.engine.play('orderMove');
        }
      } else {
        const routeKey = cueKeys.routeClear(vehicle.id, String(before.routeId ?? '-'), snap.clock);
        if (host.ledger.claim(routeKey, snap.clock)) {
          host.engine.play('ordersClear');
        }
      }
    } else {
      checkOrders(host, before.orders, vehicle.orders, vehicle.id, prev.clock, snap.clock);
    }

    host.fleetPrev.set(vehicle.id, vehicle);
  }

  // A vehicle that disappeared drops its tracker and snapshot.
  for (const id of [...host.fleetPrev.keys()]) {
    if (!seen.has(id)) {
      host.fleetPrev.delete(id);
      host.fleetTrackers.delete(id);
    }
  }
}
