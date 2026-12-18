import { CATCHMENT_RULES, findStopHubs, stopDistance, type CatchmentWorld } from '../cargo/catchment';
import type { CargoLot, Stop, StopId, StopKind } from '../fleet/types';
import type { TileCoord } from '../types';

// FLT-021 multimodal route hubs. Plain TypeScript, no Three.js.
//
// A hub forms from stops of different kinds that are at most 4 tiles apart (closest tiles,
// Manhattan distance). Membership is derived from stop positions only: it is never stored on a
// stop or in the save. All member stops share one cargo store: company-owned CargoLot entries
// (ownerCompanyId set) held at member stops. The store is keyed by cargo id when summed, and
// each lot keeps its amount, ageTicks and sourceId.
//
// This module is the route-side hub view for transfer orders and the shared store. The
// CRG-007 catchment module also derives hub tiles and station rating from the same positions.

export const HUB_LINK_DISTANCE = CATCHMENT_RULES.hubLinkDistance;

export interface RouteHub {
  hubId: string;
  // Member stop names joined with ' + '.
  name: string;
  // Member stop ids in stop list order.
  stopIds: StopId[];
  stopNames: string[];
  // Distinct stop kinds in the hub, in member order (at least two).
  kinds: StopKind[];
  // Company-owned lots held at member stops, in lot list order.
  storeLots: CargoLot[];
  // Whole units in the store, summed by cargo id.
  store: Record<string, number>;
  // Anchor tile of the first member stop.
  tile: TileCoord;
}

function cloneLot(lot: CargoLot): CargoLot {
  return {
    id: lot.id,
    cargoId: lot.cargoId,
    amount: lot.amount,
    ageTicks: lot.ageTicks,
    sourceId: lot.sourceId,
    stopId: lot.stopId,
    ownerCompanyId: lot.ownerCompanyId,
  };
}

/**
 * Derive hubs from stop positions and a lot list.
 * Two stops are linked when the smallest Manhattan distance between their tiles is at most
 * HUB_LINK_DISTANCE. A linked group becomes a hub when it holds at least two stop kinds.
 * Hubs keep the order of their first member stop. Lots are not changed.
 */
export function deriveHubs(stops: readonly Stop[], lots: readonly CargoLot[] = []): RouteHub[] {
  if (!Array.isArray(stops)) throw new Error('Stops must be a list.');
  if (!Array.isArray(lots)) throw new Error('Cargo lots must be a list.');

  const validStops: Stop[] = [];
  const seenIds = new Set<number>();
  for (const stop of stops) {
    if (!stop || typeof stop !== 'object') throw new Error('Stop is missing.');
    if (!Number.isInteger(stop.id) || stop.id < 1) throw new Error('Stop id must be a positive integer.');
    if (seenIds.has(stop.id)) throw new Error(`Duplicate stop id ${stop.id}.`);
    if (!Array.isArray(stop.tiles) || stop.tiles.length === 0) {
      throw new Error('Stop must cover at least one tile.');
    }
    seenIds.add(stop.id);
    validStops.push(stop);
  }

  const parent = validStops.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    let cur = index;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  for (let i = 0; i < validStops.length; i++) {
    for (let j = i + 1; j < validStops.length; j++) {
      if (stopDistance(validStops[i], validStops[j]) <= HUB_LINK_DISTANCE) union(i, j);
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < validStops.length; i++) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  }

  const hubs: RouteHub[] = [];
  for (const indices of [...groups.values()].sort((a, b) => a[0] - b[0])) {
    const members = indices.map((index) => validStops[index]);
    const kinds: StopKind[] = [];
    for (const stop of members) {
      if (!kinds.includes(stop.kind)) kinds.push(stop.kind);
    }
    if (kinds.length < 2) continue;
    const stopIds = members.map((stop) => stop.id);
    const stopNames = members.map((stop) => stop.name);
    const memberIds = new Set(stopIds);
    const storeLots = lots
      .filter((lot) => lot.stopId !== null && memberIds.has(lot.stopId) && lot.ownerCompanyId !== null)
      .map(cloneLot);
    const store: Record<string, number> = {};
    for (const lot of storeLots) {
      store[lot.cargoId] = (store[lot.cargoId] ?? 0) + lot.amount;
    }
    hubs.push({
      hubId: `hub:${stopIds[0]}`,
      name: stopNames.join(' + '),
      stopIds,
      stopNames,
      kinds,
      storeLots,
      store,
      tile: { x: members[0].tile.x, y: members[0].tile.y },
    });
  }
  return hubs;
}

// Hub groups from the CRG-007 catchment engine, mapped to the route hub shape. Use this when
// hub tiles are needed too; deriveHubs only needs stop positions.
export function deriveHubsFromCatchment(
  stops: readonly Stop[],
  world: CatchmentWorld,
  lots: readonly CargoLot[] = [],
): RouteHub[] {
  const stopById = new Map<number, Stop>(stops.map((stop) => [stop.id, stop]));
  return findStopHubs(stops, world, lots).map((hub) => {
    const members = hub.stopIds.map((id) => stopById.get(id)).filter((stop): stop is Stop => !!stop);
    return {
      hubId: `hub:${hub.stopIds[0]}`,
      name: members.map((stop) => stop.name).join(' + '),
      stopIds: [...hub.stopIds],
      stopNames: members.map((stop) => stop.name),
      kinds: [...hub.kinds],
      storeLots: hub.storeLots.map(cloneLot),
      store: { ...hub.store },
      tile: members[0] ? { x: members[0].tile.x, y: members[0].tile.y } : { x: 0, y: 0 },
    };
  });
}

/** The hub that holds this stop, or null when the stop is not in a hub. */
export function hubForStop(stopId: StopId, hubs: readonly RouteHub[]): RouteHub | null {
  return hubs.find((hub) => hub.stopIds.includes(stopId)) ?? null;
}

/** True when the lot is company-owned cargo (a hub store lot, not public supply). */
export function isCompanyOwnedLot(lot: CargoLot): boolean {
  return lot.ownerCompanyId !== null;
}

/**
 * True when a company may take this lot as hub cargo: the company owns the lot and it sits at
 * a member stop of the hub. Rival companies cannot take it. Public supply (owner null) is not
 * hub cargo.
 */
export function canTakeHubLot(lot: CargoLot, hubStopIds: readonly StopId[], companyId: number): boolean {
  return (
    lot.ownerCompanyId !== null &&
    lot.ownerCompanyId === companyId &&
    lot.stopId !== null &&
    hubStopIds.includes(lot.stopId)
  );
}

/** Company-owned hub store lots for a hub, optionally filtered to one company. */
export function hubStoreLots(
  lots: readonly CargoLot[],
  hub: Pick<RouteHub, 'stopIds'>,
  companyId?: number,
): CargoLot[] {
  const memberIds = new Set(hub.stopIds);
  return lots.filter(
    (lot) =>
      lot.ownerCompanyId !== null &&
      lot.stopId !== null &&
      memberIds.has(lot.stopId) &&
      (companyId === undefined || lot.ownerCompanyId === companyId),
  );
}

/** Whole units in the hub store, summed by cargo id. */
export function hubStoreTotals(
  lots: readonly CargoLot[],
  hubStopIds: readonly StopId[],
  companyId?: number,
): Record<string, number> {
  const totals: Record<string, number> = {};
  const memberIds = new Set(hubStopIds);
  for (const lot of lots) {
    if (lot.ownerCompanyId === null || lot.stopId === null || !memberIds.has(lot.stopId)) continue;
    if (companyId !== undefined && lot.ownerCompanyId !== companyId) continue;
    totals[lot.cargoId] = (totals[lot.cargoId] ?? 0) + lot.amount;
  }
  return totals;
}

/** Sum of one cargo id in the hub store for a company. 0 when none. */
export function hubStoreUnits(
  lots: readonly CargoLot[],
  hubStopIds: readonly StopId[],
  companyId: number,
  cargoId: string,
): number {
  let total = 0;
  const memberIds = new Set(hubStopIds);
  for (const lot of lots) {
    if (lot.cargoId !== cargoId || lot.ownerCompanyId !== companyId) continue;
    if (lot.stopId === null || !memberIds.has(lot.stopId)) continue;
    total += lot.amount;
  }
  return total;
}
