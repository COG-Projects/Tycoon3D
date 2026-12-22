// Per-lane and per-mode evaluation for the rival network planner.

import { COSTS } from '../../../data/costs';
import type { TransportKind } from '../../../data/vehicles/types';
import type { TileCoord } from '../../types';
import {
  PLANNER_RULES,
  clamp,
  copyTile,
  type Lane,
  type LaneEvaluation,
  type ModeEvaluation,
  type PlannedRoute,
  type PlannerContext,
  type PlannerSkipReason,
  type StopLookup,
  type VehicleOption,
} from './model';
import { airportSites, dockSites, railStationSites, truckStopSites } from './stops';
import { landPathBetween, roadPathBetween, waterPathBetween } from './paths';
import { vehicleOptionsFor } from './vehicles';
import { buildPlannedRoute, quoteRoute, routeLoadPerTrip } from './routes';

function noteReason(
  reasons: Map<PlannerSkipReason, string>,
  reason: PlannerSkipReason,
  detail: string,
): void {
  if (!reasons.has(reason)) reasons.set(reason, detail);
}

function betterCandidate(a: PlannedRoute, b: PlannedRoute | null): boolean {
  if (!b) return true;
  if (a.estimatedProfitPerDay !== b.estimatedProfitPerDay) {
    return a.estimatedProfitPerDay > b.estimatedProfitPerDay;
  }
  if (a.totalCost !== b.totalCost) return a.totalCost < b.totalCost;
  return a.key < b.key;
}

function evaluateMode(
  ctx: PlannerContext,
  lane: Lane,
  mode: TransportKind,
): ModeEvaluation {
  const reasons = new Map<PlannerSkipReason, string>();
  const routes: PlannedRoute[] = [];
  const vehicles = vehicleOptionsFor(mode, lane);
  if (vehicles.length === 0) {
    noteReason(
      reasons,
      'unsupported_cargo',
      `No ${mode} vehicle can carry ${lane.cargoId} (${lane.cargoClass}).`,
    );
    return { routes, reasons };
  }

  let cachedSourceLookup: StopLookup | null = null;
  let cachedDestLookup: StopLookup | null = null;
  const sitesForVehicle = (
    vehicle: VehicleOption,
  ): { source: StopLookup; destination: StopLookup } => {
    if (mode === 'truck' || mode === 'train') {
      if (!cachedSourceLookup) {
        cachedSourceLookup =
          mode === 'truck'
            ? truckStopSites(lane.source, ctx)
            : railStationSites(lane.source, ctx);
      }
      if (!cachedDestLookup) {
        cachedDestLookup =
          mode === 'truck'
            ? truckStopSites(lane.destination, ctx)
            : railStationSites(lane.destination, ctx);
      }
      return { source: cachedSourceLookup, destination: cachedDestLookup };
    }
    if (mode === 'boat') {
      return {
        source: dockSites(lane.source, vehicle.draft, ctx),
        destination: dockSites(lane.destination, vehicle.draft, ctx),
      };
    }
    const tier = vehicle.minStopTier ?? 0;
    return {
      source: airportSites(lane.source, tier, ctx),
      destination: airportSites(lane.destination, tier, ctx),
    };
  };

  for (const vehicle of vehicles) {
    const lookups = sitesForVehicle(vehicle);
    const label = mode === 'truck' ? 'truck stop' : mode === 'train' ? 'rail station' : mode === 'boat' ? 'dock' : 'airport';
    if (lookups.source.sites.length === 0) {
      const failure = lookups.source.failure ?? {
        reason: 'catchment' as const,
        detail: `No ${label} with a valid catchment serves ${lane.source.name}.`,
      };
      noteReason(reasons, failure.reason, failure.detail);
      continue;
    }
    if (lookups.destination.sites.length === 0) {
      const failure = lookups.destination.failure ?? {
        reason: 'catchment' as const,
        detail: `No ${label} with a valid catchment serves ${lane.destination.name}.`,
      };
      noteReason(reasons, failure.reason, failure.detail);
      continue;
    }
    const sites = { source: lookups.source.sites, destination: lookups.destination.sites };

    let bestForVehicle: PlannedRoute | null = null;
    let sawFeasibleButUnprofitable: number | null = null;

    for (const sourceSite of sites.source) {
      for (const destinationSite of sites.destination) {
        let distanceTiles: number;
        let returnDistanceTiles: number;
        let path: TileCoord[];
        let trackTiles = 0;
        if (mode === 'truck') {
          const hill = vehicle.hillPower ?? 1;
          const forward = roadPathBetween(ctx, sourceSite.routeTile, destinationSite.routeTile, hill);
          if (!forward.path) {
            noteReason(
              reasons,
              forward.reason ?? 'no_path',
              forward.reason === 'grade'
                ? `No road route within hill power ${hill} for ${vehicle.name}.`
                : 'No road path between the pickup and delivery stops.',
            );
            continue;
          }
          const back = roadPathBetween(
            ctx,
            destinationSite.routeTile,
            sourceSite.routeTile,
            hill,
          );
          if (!back.path) {
            const backReason = back.reason ?? 'no_path';
            noteReason(
              reasons,
              backReason,
              backReason === 'grade'
                ? `The return road route exceeds hill power ${hill} for ${vehicle.name}.`
                : 'No return road path between the delivery and pickup stops.',
            );
            continue;
          }
          path = forward.path;
          distanceTiles = Math.max(1, forward.path.length - 1);
          returnDistanceTiles = Math.max(1, back.path.length - 1);
        } else if (mode === 'train') {
          const hill = vehicle.hillPower ?? 1;
          const forward = landPathBetween(ctx, sourceSite.routeTile, destinationSite.routeTile, hill);
          if (!forward.path) {
            noteReason(
              reasons,
              forward.reason ?? 'no_path',
              forward.reason === 'grade'
                ? `No rail track within hill power ${hill} for ${vehicle.name}.`
                : 'No land path for the rail track between the stations.',
            );
            continue;
          }
          const back = landPathBetween(
            ctx,
            destinationSite.routeTile,
            sourceSite.routeTile,
            hill,
          );
          if (!back.path) {
            const backReason = back.reason ?? 'no_path';
            noteReason(
              reasons,
              backReason,
              backReason === 'grade'
                ? `The return rail track exceeds hill power ${hill} for ${vehicle.name}.`
                : 'No return land path for the rail track between the stations.',
            );
            continue;
          }
          const footprintKeys = new Set<string>();
          for (const tile of [...sourceSite.stop.tiles, ...destinationSite.stop.tiles]) {
            footprintKeys.add(`${tile.x},${tile.y}`);
          }
          const crossesStation = (tiles: readonly TileCoord[]): boolean =>
            tiles.some((tile) => footprintKeys.has(`${tile.x},${tile.y}`));
          if (crossesStation(forward.path) || crossesStation(back.path)) {
            noteReason(
              reasons,
              'placement',
              `Rail track would cross a station platform footprint for ${vehicle.name}.`,
            );
            continue;
          }
          distanceTiles = Math.max(1, forward.path.length - 1);
          returnDistanceTiles = Math.max(1, back.path.length - 1);
          // Full round-trip walk: pickup -> delivery on the outbound track, then back to
          // pickup on the return track. Skip the repeated delivery junction tile.
          path = [...forward.path.map(copyTile), ...back.path.slice(1).map(copyTile)];
          const uniqueTrack = new Set<string>();
          for (const tile of forward.path) uniqueTrack.add(`${tile.x},${tile.y}`);
          for (const tile of back.path) uniqueTrack.add(`${tile.x},${tile.y}`);
          trackTiles = uniqueTrack.size;
        } else if (mode === 'boat') {
          const forward = waterPathBetween(
            ctx,
            sourceSite.routeTile,
            destinationSite.routeTile,
            vehicle.draft,
          );
          if (!forward.path) {
            noteReason(
              reasons,
              'no_path',
              `No water path for draft ${vehicle.draft} between the docks.`,
            );
            continue;
          }
          path = forward.path;
          distanceTiles = Math.max(1, path.length - 1);
          returnDistanceTiles = distanceTiles;
        } else {
          const dx = destinationSite.routeTile.x - sourceSite.routeTile.x;
          const dy = destinationSite.routeTile.y - sourceSite.routeTile.y;
          distanceTiles = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
          if (vehicle.range !== null && distanceTiles > vehicle.range) {
            noteReason(
              reasons,
              'range',
              `Distance ${distanceTiles} exceeds the ${vehicle.range}-tile range of ${vehicle.name}.`,
            );
            continue;
          }
          returnDistanceTiles = distanceTiles;
          path = [copyTile(sourceSite.routeTile), copyTile(destinationSite.routeTile)];
        }

        if (routeLoadPerTrip(lane, vehicle) < 1) {
          noteReason(
            reasons,
            'unprofitable',
            `Source storage and stop cargo caps allow no whole load for ${vehicle.name}.`,
          );
          continue;
        }
        const quote = quoteRoute(lane, vehicle, distanceTiles, returnDistanceTiles);
        if (quote.profitPerDay < ctx.minProfitPerDay) {
          sawFeasibleButUnprofitable =
            sawFeasibleButUnprofitable === null
              ? quote.profitPerDay
              : Math.max(sawFeasibleButUnprofitable, quote.profitPerDay);
          continue;
        }

        let pickupCost: number = COSTS.stationBuild;
        let deliveryCost: number = COSTS.stationBuild;
        let extraBuildCost = 0;
        if (mode === 'train') {
          pickupCost = PLANNER_RULES.railStationCost;
          deliveryCost = PLANNER_RULES.railStationCost;
          extraBuildCost = trackTiles * PLANNER_RULES.railTrackCostPerTile;
        } else if (mode === 'boat') {
          pickupCost = PLANNER_RULES.dockCosts[clamp(vehicle.draft, 0, 2)];
          deliveryCost = pickupCost;
        } else if (mode === 'plane') {
          const tier = clamp(vehicle.minStopTier ?? 0, 0, 2);
          pickupCost = PLANNER_RULES.airportCosts[tier];
          deliveryCost = pickupCost;
        }

        const route = buildPlannedRoute(
          lane,
          mode,
          vehicle,
          quote,
          path,
          sourceSite,
          destinationSite,
          pickupCost,
          deliveryCost,
          extraBuildCost,
          trackTiles,
        );
        if (betterCandidate(route, bestForVehicle)) bestForVehicle = route;
      }
    }

    if (bestForVehicle) routes.push(bestForVehicle);
    else if (sawFeasibleButUnprofitable !== null) {
      noteReason(
        reasons,
        'unprofitable',
        `Best ${vehicle.name} route earns $${sawFeasibleButUnprofitable} per day, below the minimum of $${ctx.minProfitPerDay}.`,
      );
    }
  }

  return { routes, reasons };
}

function reasonPriority(reason: PlannerSkipReason): number {
  switch (reason) {
    case 'unprofitable':
      return 0;
    case 'range':
      return 1;
    case 'grade':
      return 2;
    case 'no_path':
      return 3;
    case 'catchment':
      return 4;
    case 'placement':
      return 5;
    case 'unsupported_cargo':
      return 6;
    default:
      return 7;
  }
}

export function chooseFailureReason(reasons: Map<PlannerSkipReason, string>): {
  reason: PlannerSkipReason;
  detail: string;
} {
  let bestReason: PlannerSkipReason = 'unsupported_cargo';
  let detail = 'No transport mode can serve this lane.';
  let bestPriority = Infinity;
  for (const [reason, text] of reasons) {
    const priority = reasonPriority(reason);
    if (priority < bestPriority) {
      bestPriority = priority;
      bestReason = reason;
      detail = text;
    }
  }
  return { reason: bestReason, detail };
}

export function evaluateLane(ctx: PlannerContext, lane: Lane): LaneEvaluation {
  const candidates: PlannedRoute[] = [];
  const reasons = new Map<PlannerSkipReason, string>();
  if (ctx.modes.length === 0) {
    noteReason(reasons, 'unsupported_cargo', 'No transport mode is enabled.');
    return { lane, candidates, reasons };
  }
  for (const mode of ctx.modes) {
    const result = evaluateMode(ctx, lane, mode);
    for (const [reason, detail] of result.reasons) noteReason(reasons, reason, detail);
    for (const route of result.routes) candidates.push(route);
  }
  return { lane, candidates, reasons };
}
