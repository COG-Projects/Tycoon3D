import type { AudioEngine } from '../audioEngine';
import { cueKeys, type CueLedger } from '../eventHooks';
import type { OrderSnap } from './types';

export interface OrderCueHost {
  readonly ledger: CueLedger;
  readonly engine: AudioEngine;
}

export function checkOrders(
  host: OrderCueHost,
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
      if (host.ledger.claim(cueKeys.orderAdd(o.id), clock)) addedFresh++;
      continue;
    }
    if (p.load !== o.load) {
      if (host.ledger.claim(cueKeys.orderLoad(o.id, o.load), clock)) loadFresh++;
    }
    if (p.status === 'active' && o.status === 'ghost') {
      host.ledger.release(cueKeys.orderRebuilt(o.id));
      if (host.ledger.claim(cueKeys.orderGhost(o.id), clock)) ghostFresh++;
    }
    if (p.status === 'ghost' && o.status === 'active') {
      host.ledger.release(cueKeys.orderGhost(o.id));
      if (host.ledger.claim(cueKeys.orderRebuilt(o.id), clock)) rebuiltFresh++;
    }
  }
  for (const p of prevOrders) {
    if (!curOrders.some((o) => o.id === p.id)) {
      removed++;
      if (host.ledger.claim(cueKeys.orderRemove(p.id), clock)) removedFresh++;
    }
  }

  if (addedFresh > 0) host.engine.play('orderAdd');
  if (removedFresh > 0) {
    if (curOrders.length === 0) host.engine.play('ordersClear');
    else host.engine.play('orderRemove');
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
      if (host.ledger.claimWindow(prefix, clock, 'frame', prevClock)) {
        host.engine.play('orderMove');
      }
    }
  }
  if (loadFresh > 0) host.engine.play('orderLoad');
  if (ghostFresh > 0) host.engine.play('ghostStop', { delay: 0.12 });
  if (rebuiltFresh > 0) host.engine.play('stopRebuilt');
}
