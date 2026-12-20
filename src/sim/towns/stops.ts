// Town stops for the towns lane (TWN-006). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// This module gives the town view of the low-level town stop rules in
// src/sim/roads/townStops.ts:
// - placement, bays and removal use the town stop rules and RD-008 stop state;
// - townStopView is plain data for the UI (bays, capacity, catchment, road connection,
//   covered towns/industries);
// - townStopsForTown / townStopsServingTown list stops for a town;
// - deliverToTownStop delivers food, goods, fuel or mail through a connected stop that
//   covers its town, feeding TWN-003 town demand and TWN-001 town growth;
// - liveTownStopInfo and deliverToTownStop enforce the TWN-014 3-building gate for live
//   deliveries, and mail or parcels go through deliverMailToTown.

import { isMailCargoId } from '../../data/cargo/mail';
import { getOrientation } from '../../data/orientation';
import {
  deliverToTownDemand,
  getTownDemandProgress,
  type TownDemandDeliveryResult,
} from './demand';
import { deliverMailToTown } from './mail';
import {
  TOWN_STOP_RULES,
  addTownStopBay,
  getTownStopRecord,
  placeTownStop,
  quoteTownStopPlacement,
  removeTownStop,
  removeTownStopAt,
  townStopCoverage,
  townStopLinksForTown,
  townStopRecords,
  validateTownStopsState,
  getTownStops,
  type TownStopCoverage,
  type TownStopPlacementInput,
  type TownStopPlacementResult,
  type TownStopQuote,
  type TownStopRemovalResult,
} from '../roads/townStops';
import { getStopBayStats, type StopBayUpdateResult } from '../roads/stops';
import type { GameState, TownState } from '../types';

export { TOWN_STOP_RULES };
export type {
  TownStopCoverage,
  TownStopPlacementInput,
  TownStopPlacementResult,
  TownStopQuote,
  TownStopRemovalResult,
};

/** Plain town-stop data for the UI. */
export interface TownStopView {
  stopId: number;
  stopName: string;
  townId: number;
  townName: string;
  kind: 'truck_stop';
  tile: { x: number; y: number };
  orientation: number;
  entry: { x: number; y: number };
  exit: { x: number; y: number };
  roadEntry: { x: number; y: number };
  bays: number;
  capacity: number;
  catchmentRadius: number;
  roadReach: number;
  roadConnected: boolean;
  servesTown: boolean;
  coveredTileCount: number;
  coveredTownBuildingCount: number;
  coveredTownIds: number[];
  coveredIndustryIds: number[];
  roadAccessTiles: { x: number; y: number }[];
}

export interface TownStopDeliveryResult {
  stopId: number;
  townId: number;
  cargoId: string;
  amount: number;
  demand: TownDemandDeliveryResult;
}

export interface TownStopDeliveryOptions {
  /** Minimum covered town buildings required before the stop accepts town cargo.
   * Defaults to 1 for the original TWN-006 town stop rules. Live deliveries use 3. */
  minCoveredBuildings?: number;
}

/** Live delivery gate for a town-linked stop (TWN-014). */
export interface LiveTownStopInfo {
  stopId: number;
  townId: number;
  coveredTownBuildings: number;
  /** True when the stop is road connected and covers at least 3 buildings of its town. */
  acceptsTownDemand: boolean;
}

export interface TownStopTownSummary {
  townId: number;
  stopCount: number;
  connectedCount: number;
  servingCount: number;
  totalBays: number;
  totalCapacity: number;
  stopIds: number[];
}

function requireTown(state: GameState, townId: number): TownState {
  if (!state || !Array.isArray(state.towns)) {
    throw new Error('Town stops need a game state with towns.');
  }
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}



/** Quote a town stop placement using the shared town stop rules. */
export function quoteTownStop(
  state: GameState,
  townId: number,
  input: TownStopPlacementInput,
): TownStopQuote {
  return quoteTownStopPlacement(state, townId, input);
}

/** Place a town stop and link it to its town. */
export function placeTownStopForTown(
  state: GameState,
  townId: number,
  input: TownStopPlacementInput,
): TownStopPlacementResult {
  return placeTownStop(state, townId, input);
}

/** Remove a town stop by id or by any tile of its footprint. */
export function removeTownStopById(
  state: GameState,
  stopId: number,
): TownStopRemovalResult {
  return removeTownStop(state, stopId);
}

export function removeTownStopAtTile(
  state: GameState,
  x: number,
  y: number,
): TownStopRemovalResult {
  return removeTownStopAt(state, x, y);
}

/** Add one bay to a town stop, up to 4 bays. */
export function addTownStopBayAt(state: GameState, stopId: number): StopBayUpdateResult {
  return addTownStopBay(state, stopId);
}

/** Plain UI view of one linked town stop. Throws for unknown stop ids. */
export function townStopView(state: GameState, stopId: number): TownStopView {
  const record = getTownStopRecord(state, stopId);
  if (!record) throw new Error(`Unknown town stop: ${stopId}.`);
  const town = requireTown(state, record.link.townId);
  const coverage = townStopCoverage(state, stopId);
  const stop = record.stop;
  const entryDirection = getOrientation(stop.orientation);
  // A truck stop entry tile is the anchor plus the facing direction.
  const roadEntry = { x: stop.tile.x + entryDirection.dx, y: stop.tile.y + entryDirection.dy };
  const tiles = coverage.coverage.catchment.tiles;
  const stats = getStopBayStats(stop.bays);
  return {
    stopId: stop.id,
    stopName: stop.name,
    townId: town.id,
    townName: town.name,
    kind: 'truck_stop',
    tile: { x: stop.tile.x, y: stop.tile.y },
    orientation: stop.orientation,
    entry: { x: stop.entry.x, y: stop.entry.y },
    exit: { x: stop.exit.x, y: stop.exit.y },
    roadEntry,
    bays: stop.bays,
    capacity: stats.capacity,
    catchmentRadius: coverage.coverage.catchment.radius,
    roadReach: coverage.coverage.catchment.roadReach,
    roadConnected: coverage.roadConnected,
    servesTown: coverage.servesTown,
    coveredTileCount: tiles.length,
    coveredTownBuildingCount: coverage.coveredTownBuildingCount,
    coveredTownIds: [...coverage.townIds],
    coveredIndustryIds: [...coverage.industryIds],
    roadAccessTiles: coverage.coverage.catchment.accessTiles.map((tile) => ({
      x: tile.x,
      y: tile.y,
    })),
  };
}

/** All town stop views for one town, in stop id order. */
export function townStopsForTown(state: GameState, townId: number): TownStopView[] {
  requireTown(state, townId);
  return townStopLinksForTown(state, townId).map((link) => townStopView(state, link.stopId));
}

/** Town stop views whose catchment covers at least one building of the town. */
export function townStopsServingTown(state: GameState, townId: number): TownStopView[] {
  return townStopsForTown(state, townId).filter((view) => view.servesTown);
}

/** All town stop views, in stop id order. */
export function allTownStopViews(state: GameState): TownStopView[] {
  return townStopRecords(state).map((record) => townStopView(state, record.link.stopId));
}

/** Summary of stop coverage and capacity for one town. */
export function townStopSummary(state: GameState, townId: number): TownStopTownSummary {
  const views = townStopsForTown(state, townId);
  return {
    townId,
    stopCount: views.length,
    connectedCount: views.filter((view) => view.roadConnected).length,
    servingCount: views.filter((view) => view.servesTown).length,
    totalBays: views.reduce((sum, view) => sum + view.bays, 0),
    totalCapacity: views.reduce((sum, view) => sum + view.capacity, 0),
    stopIds: views.map((view) => view.stopId).sort((a, b) => a - b),
  };
}

/**
 * Building coverage and live delivery acceptance for a town-linked stop. Returns null when
 * the stop is not a linked town stop. Does not change state.
 */
export function liveTownStopInfo(state: GameState, stopId: number): LiveTownStopInfo | null {
  if (!state || !Array.isArray(state.towns) || !state.townStops) return null;
  const record = getTownStopRecord(state, stopId);
  if (!record) return null;
  const coverage = townStopCoverage(state, stopId);
  return {
    stopId,
    townId: record.link.townId,
    coveredTownBuildings: coverage.coveredTownBuildingCount,
    acceptsTownDemand:
      coverage.roadConnected &&
      coverage.servesTown &&
      coverage.coveredTownBuildingCount >= TOWN_STOP_RULES.minTownBuildings,
  };
}

/**
 * Deliver food, goods, fuel or mail to a town through a town stop. The stop must exist,
 * be connected to a road (its entry tile is a road tile), cover its town in the catchment
 * and meet the requested covered-building minimum. Mail and parcels go through
 * deliverMailToTown; other town cargo feeds TWN-003 town demand and TWN-001 growth.
 */
export function deliverToTownStop(
  state: GameState,
  stopId: number,
  cargoId: string,
  amount: number,
  options: TownStopDeliveryOptions = {},
): TownStopDeliveryResult {
  const record = getTownStopRecord(state, stopId);
  if (!record) throw new Error(`Unknown town stop: ${stopId}.`);
  const minCoveredBuildings = options.minCoveredBuildings ?? 1;
  if (!Number.isInteger(minCoveredBuildings) || minCoveredBuildings < 1) {
    throw new Error('Minimum covered buildings must be a positive whole number.');
  }
  const coverage = townStopCoverage(state, stopId);
  if (!coverage.roadConnected) {
    throw new Error('Town stop is not connected to a road.');
  }
  if (!coverage.servesTown) {
    throw new Error('Town stop does not cover its town.');
  }
  if (coverage.coveredTownBuildingCount < minCoveredBuildings) {
    throw new Error(`Town stop covers fewer than ${minCoveredBuildings} town buildings.`);
  }
  const townId = record.link.townId;
  let delivery: TownDemandDeliveryResult;
  if (isMailCargoId(cargoId)) {
    const mail = deliverMailToTown(state, townId, cargoId, amount);
    const progress = getTownDemandProgress(state, townId);
    delivery = {
      townId: mail.townId,
      cargoId: mail.cargoId,
      category: mail.category,
      amount: mail.amount,
      stock: mail.stock,
      delivered: mail.delivered,
      stockByCategory: { ...progress.stock },
      growthThreshold: mail.growthThreshold,
      growth: mail.growth,
    };
  } else {
    delivery = deliverToTownDemand(state, townId, cargoId, amount);
  }
  return {
    stopId,
    townId,
    cargoId,
    amount,
    demand: delivery,
  };
}

// Re-export the shared state helpers for callers that work directly with town stop links.
export { getTownStops, validateTownStopsState };
