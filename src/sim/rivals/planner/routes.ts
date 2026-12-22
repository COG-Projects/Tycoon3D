// Route quotes and planned route construction for the rival network planner.

import { SETTINGS } from '../../../data/settings';
import type { TransportKind } from '../../../data/vehicles/types';
import { catchmentRadius } from '../../cargo/catchment';
import { calculatePayment } from '../../cargo/payments';
import type { TileCoord } from '../../types';
import {
  PLANNER_RULES,
  copyTile,
  type Lane,
  type PlannedRoute,
  type PlannedStop,
  type PlannedVehicle,
  type StopSite,
  type VehicleOption,
} from './model';

interface Quote {
  distanceTiles: number;
  roundTripDistanceTiles: number;
  loadPerTrip: number;
  travelTicks: number;
  roundTripTicks: number;
  revenuePerDay: number;
  runningCostPerDay: number;
  profitPerDay: number;
  unitsPerDay: number;
  paybackDays: number | null;
}

export function routeLoadPerTrip(lane: Lane, vehicle: VehicleOption): number {
  return Math.max(
    0,
    Math.floor(
      Math.min(
        vehicle.capacity,
        lane.sourceOutputCap,
        lane.destinationCap,
        SETTINGS.stopCargoCap,
      ),
    ),
  );
}

export function quoteRoute(
  lane: Lane,
  vehicle: VehicleOption,
  distanceTiles: number,
  returnDistanceTiles: number = distanceTiles,
): Quote {
  const speed = Math.max(0.0001, vehicle.speedTilesPerSec);
  const travelTicksFor = (tiles: number): number => {
    const base = Math.max(
      1,
      Math.ceil((tiles / speed) * SETTINGS.ticksPerSecond),
    );
    if (vehicle.transport === 'plane') {
      return base + PLANNER_RULES.planeTakeoffTicks + PLANNER_RULES.planeLandingTicks;
    }
    return base;
  };
  const travelTicks = travelTicksFor(distanceTiles);
  const returnTravelTicks = travelTicksFor(returnDistanceTiles);
  let dwellTicks: number;
  if (vehicle.transport === 'truck') {
    dwellTicks = SETTINGS.stationDwellTicks;
  } else if (vehicle.transport === 'train') {
    dwellTicks =
      PLANNER_RULES.trainDwellBaseTicks +
      PLANNER_RULES.trainDwellTicksPerWagon * vehicle.wagonCount;
  } else if (vehicle.transport === 'boat') {
    dwellTicks = PLANNER_RULES.boatDwellTicks;
  } else {
    dwellTicks = PLANNER_RULES.planeDwellTicks;
  }
  const roundTripTicks = travelTicks + returnTravelTicks + 2 * dwellTicks;
  const loadPerTrip = Math.max(1, routeLoadPerTrip(lane, vehicle));
  const payment = calculatePayment({
    cargoId: lane.cargoId,
    amount: loadPerTrip,
    distanceTiles,
    tripTicks: travelTicks,
    vehicle: { transport: vehicle.transport, unitTypes: vehicle.unitTypes },
  }).payment;
  // Steady-state full-load estimate: either the vehicle cycle or cargo supply limits trips.
  const tripsPerDay = Math.min(
    SETTINGS.ticksPerDay / Math.max(1, roundTripTicks),
    lane.availableUnitsPerDay / loadPerTrip,
  );
  const revenuePerDay = Math.round(payment * tripsPerDay);
  const runningCostPerDay = Math.round(vehicle.runningCostPerDay);
  const profitPerDay = revenuePerDay - runningCostPerDay;
  const unitsPerDay = Math.round(tripsPerDay * loadPerTrip * 100) / 100;
  return {
    distanceTiles,
    roundTripDistanceTiles: distanceTiles + returnDistanceTiles,
    loadPerTrip,
    travelTicks,
    roundTripTicks,
    revenuePerDay,
    runningCostPerDay,
    profitPerDay,
    unitsPerDay,
    paybackDays: null,
  };
}

function plannedStop(
  site: StopSite,
  role: 'pickup' | 'delivery',
  buildCost: number,
): PlannedStop {
  return {
    role,
    kind: site.stop.kind,
    name: site.stop.name,
    tile: copyTile(site.stop.tile),
    orientation: site.stop.orientation,
    tiles: site.stop.tiles.map(copyTile),
    bays: site.stop.bays,
    industryId: site.stop.industryId,
    routeTile: copyTile(site.routeTile),
    buildCost,
    catchmentRadius: catchmentRadius(site.stop.bays),
    roadConnected: site.roadConnected,
    servesTarget: true,
  };
}

function plannedVehicle(vehicle: VehicleOption): PlannedVehicle {
  return {
    transport: vehicle.transport,
    typeId: vehicle.leadId,
    name: vehicle.name,
    unitTypeIds: [...vehicle.unitTypeIds],
    purchaseCost: vehicle.purchaseCost,
    runningCostPerDay: vehicle.runningCostPerDay,
    capacity: vehicle.capacity,
    speedTilesPerSec: vehicle.speedTilesPerSec,
    hillPower: vehicle.hillPower,
    cargoClasses: [...vehicle.cargoClasses],
    draft: vehicle.transport === 'boat' ? vehicle.draft : null,
    range: vehicle.transport === 'plane' ? vehicle.range : null,
    minStopTier: vehicle.transport === 'plane' ? vehicle.minStopTier : null,
  };
}

export function buildPlannedRoute(
  lane: Lane,
  mode: TransportKind,
  vehicle: VehicleOption,
  quote: Quote,
  path: TileCoord[],
  sourceSite: StopSite,
  destinationSite: StopSite,
  pickupCost: number,
  deliveryCost: number,
  extraBuildCost: number,
  trackTiles: number,
): PlannedRoute {
  const buildCost = pickupCost + deliveryCost + extraBuildCost;
  const vehicleCost = Math.round(vehicle.purchaseCost);
  const totalCost = buildCost + vehicleCost;
  const pickup = plannedStop(sourceSite, 'pickup', pickupCost);
  const delivery = plannedStop(destinationSite, 'delivery', deliveryCost);
  const profit = quote.profitPerDay;
  const paybackDays = profit > 0 ? Math.round((totalCost / profit) * 10) / 10 : null;
  const key = `${lane.key}:${mode}:${vehicle.unitTypeIds.join('+')}:${sourceSite.routeTile.x},${sourceSite.routeTile.y}>${destinationSite.routeTile.x},${destinationSite.routeTile.y}`;
  return {
    key,
    laneKey: lane.key,
    transport: mode,
    cargoId: lane.cargoId,
    source: {
      ...lane.source.endpoint,
      tile: copyTile(lane.source.endpoint.tile),
    },
    destination: {
      ...lane.destination.endpoint,
      tile: copyTile(lane.destination.endpoint.tile),
    },
    stops: [pickup, delivery],
    vehicle: plannedVehicle(vehicle),
    path: path.map(copyTile),
    distanceTiles: quote.distanceTiles,
    roundTripDistanceTiles: quote.roundTripDistanceTiles,
    loadPerTrip: quote.loadPerTrip,
    trackTiles,
    buildCost,
    vehicleCost,
    totalCost,
    availableUnitsPerDay: Math.round(lane.availableUnitsPerDay * 100) / 100,
    unitsPerDay: quote.unitsPerDay,
    estimatedRevenuePerDay: quote.revenuePerDay,
    estimatedRunningCostPerDay: quote.runningCostPerDay,
    estimatedProfitPerDay: quote.profitPerDay,
    paybackDays,
  };
}
