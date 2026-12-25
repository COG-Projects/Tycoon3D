// Vehicle options, route quotes and lane evaluation for the rival network planner.

import { COSTS } from '../../../data/costs';
import { getOrientation } from '../../../data/orientation';
import { SETTINGS } from '../../../data/settings';
import type {
  BoatVehicleType,
  CargoClass,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  TransportKind,
  VehicleType,
} from '../../../data/vehicles/types';
import {
  CATCHMENT_RULES,
  catchmentRadius,
  computeCatchment,
  stopServesIndustry,
  stopServesTown,
} from '../../cargo/catchment';
import { calculatePayment } from '../../cargo/payments';
import { FLEET_VEHICLE_REGISTRY } from '../../fleet/actions';
import { LIVE_VEHICLE_REGISTRY } from '../../fleet/liveMovement';
import type { Stop } from '../../fleet/types';
import { checkStructureBuild } from '../../world/slopes';
import type { TileCoord } from '../../types';
import {
  PLANNER_RULES,
  clamp,
  copyTile,
  minManhattanToTiles,
  type Lane,
  type LaneEvaluation,
  type ModeEvaluation,
  type PlannedRoute,
  type PlannedStop,
  type PlannedVehicle,
  type PlannerContext,
  type PlannerSkipReason,
  type StopLookup,
  type StopSite,
  type Target,
  type VehicleOption,
} from './model';
import { inBounds, isFreeLand, landPathBetween, roadPathBetween, waterPathBetween } from './network';
import { airportSites, dockSites, railStationSites, truckStopSites } from './stops';

// ---------------------------------------------------------------------------
// Vehicle options

const PLANE_TYPES: readonly PlaneVehicleType[] = LIVE_VEHICLE_REGISTRY.types.filter(
  (type): type is PlaneVehicleType => type.transport === 'plane',
);

const BOAT_TYPES: readonly BoatVehicleType[] = LIVE_VEHICLE_REGISTRY.types.filter(
  (type): type is BoatVehicleType => type.transport === 'boat',
);

function truckVehicleOptions(cargoClass: CargoClass): VehicleOption[] {
  const options: VehicleOption[] = [];
  for (const type of FLEET_VEHICLE_REGISTRY.types) {
    if (type.transport !== 'truck') continue;
    if (!type.cargoClasses.includes(cargoClass)) continue;
    options.push({
      leadId: type.id,
      name: type.name,
      transport: 'truck',
      unitTypes: [type],
      unitTypeIds: [type.id],
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      hillPower: type.hill,
      cargoClasses: type.cargoClasses,
      draft: 0,
      range: null,
      minStopTier: null,
      wagonCount: 0,
    });
  }
  return options;
}

function boatVehicleOptions(cargoClass: CargoClass): VehicleOption[] {
  return BOAT_TYPES.filter((type) => type.cargoClasses.includes(cargoClass)).map(
    (type) => ({
      leadId: type.id,
      name: type.name,
      transport: 'boat' as const,
      unitTypes: [type],
      unitTypeIds: [type.id],
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      hillPower: null,
      cargoClasses: type.cargoClasses,
      draft: type.draft,
      range: null,
      minStopTier: type.draft,
      wagonCount: 0,
    }),
  );
}

function airportTier(minAirport: PlaneVehicleType['minAirport']): number {
  if (minAirport === 'regional') return 1;
  if (minAirport === 'international') return 2;
  return 0;
}

function planeVehicleOptions(cargoClass: CargoClass): VehicleOption[] {
  return PLANE_TYPES.filter((type) => type.cargoClasses.includes(cargoClass)).map(
    (type) => ({
      leadId: type.id,
      name: type.name,
      transport: 'plane' as const,
      unitTypes: [type],
      unitTypeIds: [type.id],
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      hillPower: null,
      cargoClasses: type.cargoClasses,
      draft: 0,
      range: type.range,
      minStopTier: airportTier(type.minAirport),
      wagonCount: 0,
    }),
  );
}

function trainVehicleOptions(
  cargoClass: CargoClass,
  availableUnitsPerDay: number,
): VehicleOption[] {
  const locos: TrainLocoVehicleType[] = [];
  let bestWagon: TrainWagonVehicleType | null = null;
  for (const type of FLEET_VEHICLE_REGISTRY.types) {
    if (type.transport !== 'train') continue;
    if (type.role === 'wagon') {
      if (!type.cargoClasses.includes(cargoClass)) continue;
      if (
        !bestWagon ||
        type.purchaseCost < bestWagon.purchaseCost ||
        (type.purchaseCost === bestWagon.purchaseCost &&
          (type.runningCostPerDay < bestWagon.runningCostPerDay ||
            (type.runningCostPerDay === bestWagon.runningCostPerDay &&
              type.id < bestWagon.id)))
      ) {
        bestWagon = type;
      }
    } else {
      locos.push(type);
    }
  }
  if (!bestWagon) return [];
  const wagon: TrainWagonVehicleType = bestWagon;
  const options: VehicleOption[] = [];

  for (const loco of locos) {
    const counts = new Set<number>();
    counts.add(1);
    const needed = Math.ceil(Math.max(1, availableUnitsPerDay) / wagon.capacity);
    counts.add(clamp(needed, 1, loco.maxWagons));
    for (const wagonCount of [...counts].sort((a, b) => a - b)) {
      const wagonTypes: VehicleType[] = [];
      for (let i = 0; i < wagonCount; i++) wagonTypes.push(wagon);
      const unitTypes: VehicleType[] = [loco, ...wagonTypes];
      const unitTypeIds = [loco.id, ...wagonTypes.map((unit) => unit.id)];
      const loadedExcess = Math.max(0, wagonCount - loco.pullFree);
      const hillPower = Math.max(1, loco.hill - Math.ceil(loadedExcess / 4));
      const capacity = wagon.capacity * wagonCount;
      options.push({
        leadId: loco.id,
        name:
          wagonCount === 1
            ? `${loco.name} + ${wagon.name}`
            : `${loco.name} + ${wagonCount}x ${wagon.name}`,
        transport: 'train',
        unitTypes,
        unitTypeIds,
        purchaseCost: loco.purchaseCost + wagon.purchaseCost * wagonCount,
        runningCostPerDay: loco.runningCostPerDay + wagon.runningCostPerDay * wagonCount,
        capacity,
        speedTilesPerSec: Math.min(loco.maxSpeed, wagon.speedLimit),
        hillPower,
        cargoClasses: wagon.cargoClasses,
        draft: 0,
        range: null,
        minStopTier: null,
        wagonCount,
      });
    }
  }
  return options;
}

function vehicleOptionsFor(
  mode: TransportKind,
  lane: Lane,
): VehicleOption[] {
  switch (mode) {
    case 'truck':
      return truckVehicleOptions(lane.cargoClass);
    case 'train':
      return trainVehicleOptions(lane.cargoClass, lane.availableUnitsPerDay);
    case 'plane':
      return planeVehicleOptions(lane.cargoClass);
    case 'boat':
      return boatVehicleOptions(lane.cargoClass);
  }
}

// ---------------------------------------------------------------------------
// Quotes and route building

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

function routeLoadPerTrip(lane: Lane, vehicle: VehicleOption): number {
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

function quoteRoute(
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

function buildPlannedRoute(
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

// Land-only truck stop sites used when the map has no usable road stops yet. Real maps
// start without roads, so a rival can still plan a truck line before any road exists.
// These sites have roadConnected=false and their route runs over free land.
function truckLandSites(target: Target, ctx: PlannerContext): StopLookup {
  const failure = {
    reason: 'catchment' as const,
    detail: `No truck stop with a valid catchment serves ${target.name}.`,
  };
  const radius = CATCHMENT_RULES.baseRadius;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const tile of target.tiles) {
    minX = Math.min(minX, tile.x - radius);
    maxX = Math.max(maxX, tile.x + radius);
    minY = Math.min(minY, tile.y - radius);
    maxY = Math.max(maxY, tile.y + radius);
  }
  minX = Math.max(0, minX);
  maxX = Math.min(ctx.mapSize - 1, maxX);
  minY = Math.max(0, minY);
  maxY = Math.min(ctx.mapSize - 1, maxY);

  const raw: Array<{ x: number; y: number; orientation: 0 | 1 | 2 | 3; distance: number }> = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!isFreeLand(ctx, x, y)) continue;
      const distance = minManhattanToTiles(x, y, target.tiles);
      if (distance > radius) continue;
      if (!checkStructureBuild(ctx.heights, ctx.mapSize, x, y).ok) continue;
      for (const orientation of [0, 1, 2, 3] as const) {
        const direction = getOrientation(orientation);
        if (!inBounds(ctx, x + direction.dx, y + direction.dy)) continue;
        if (!isFreeLand(ctx, x + direction.dx, y + direction.dy)) continue;
        raw.push({ x, y, orientation, distance });
      }
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance || a.y - b.y || a.x - b.x || a.orientation - b.orientation,
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const tile = { x: item.x, y: item.y };
    const stop: Stop = {
      id: 0,
      kind: 'truck_stop',
      name: `${target.name} Truck Stop`,
      tile: copyTile(tile),
      orientation: item.orientation,
      tiles: [copyTile(tile)],
      bays: 1,
      industryId: target.kind === 'industry' ? target.id : null,
    };
    const catchment = computeCatchment(stop, ctx.world);
    if (target.kind === 'industry' && target.industry) {
      if (!stopServesIndustry(catchment, target.industry)) continue;
    } else if (target.kind === 'town' && target.town) {
      if (!stopServesTown(catchment, target.town)) continue;
    } else {
      continue;
    }
    const direction = getOrientation(item.orientation);
    sites.push({
      stop,
      // The fleet builds the road along the planned path before the route opens, so the stop
      // is road-connected once the route exists.
      routeTile: { x: item.x + direction.dx, y: item.y + direction.dy },
      roadConnected: true,
      tier: 0,
    });
  }
  return { sites, failure: sites.length > 0 ? null : failure };
}

// ---------------------------------------------------------------------------
// Lane evaluation per mode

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
        if (mode === 'truck') {
          cachedSourceLookup = truckStopSites(lane.source, ctx);
          if (cachedSourceLookup.sites.length === 0) {
            const land = truckLandSites(lane.source, ctx);
            if (land.sites.length > 0) cachedSourceLookup = land;
          }
        } else {
          cachedSourceLookup = railStationSites(lane.source, ctx);
        }
      }
      if (!cachedDestLookup) {
        if (mode === 'truck') {
          cachedDestLookup = truckStopSites(lane.destination, ctx);
          if (cachedDestLookup.sites.length === 0) {
            const land = truckLandSites(lane.destination, ctx);
            if (land.sites.length > 0) cachedDestLookup = land;
          }
        } else {
          cachedDestLookup = railStationSites(lane.destination, ctx);
        }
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
        let landRoadTiles = 0;
        if (mode === 'truck') {
          const hill = vehicle.hillPower ?? 1;
          const landTruck =
            !ctx.graph.hasRoad(sourceSite.routeTile.x, sourceSite.routeTile.y) ||
            !ctx.graph.hasRoad(destinationSite.routeTile.x, destinationSite.routeTile.y);
          const forward = landTruck
            ? landPathBetween(ctx, sourceSite.routeTile, destinationSite.routeTile, hill)
            : roadPathBetween(ctx, sourceSite.routeTile, destinationSite.routeTile, hill);
          if (!forward.path) {
            noteReason(
              reasons,
              forward.reason ?? 'no_path',
              forward.reason === 'grade'
                ? `No ${landTruck ? 'land' : 'road'} route within hill power ${hill} for ${vehicle.name}.`
                : `No ${landTruck ? 'land' : 'road'} path between the pickup and delivery stops.`,
            );
            continue;
          }
          const back = landTruck
            ? landPathBetween(ctx, destinationSite.routeTile, sourceSite.routeTile, hill)
            : roadPathBetween(ctx, destinationSite.routeTile, sourceSite.routeTile, hill);
          if (!back.path) {
            const backReason = back.reason ?? 'no_path';
            noteReason(
              reasons,
              backReason,
              backReason === 'grade'
                ? `The return ${landTruck ? 'land' : 'road'} route exceeds hill power ${hill} for ${vehicle.name}.`
                : `No return ${landTruck ? 'land' : 'road'} path between the delivery and pickup stops.`,
            );
            continue;
          }
          if (landTruck) {
            const footprintKeys = new Set<string>();
            for (const tile of [...sourceSite.stop.tiles, ...destinationSite.stop.tiles]) {
              footprintKeys.add(`${tile.x},${tile.y}`);
            }
            if (
              forward.path.some((tile) => footprintKeys.has(`${tile.x},${tile.y}`)) ||
              back.path.some((tile) => footprintKeys.has(`${tile.x},${tile.y}`))
            ) {
              noteReason(
                reasons,
                'placement',
                `Truck road path would cross a stop footprint for ${vehicle.name}.`,
              );
              continue;
            }
            const roadTiles = new Set<string>();
            for (const tile of forward.path) roadTiles.add(`${tile.x},${tile.y}`);
            landRoadTiles = roadTiles.size;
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
        } else if (mode === 'truck' && landRoadTiles > 0) {
          extraBuildCost = landRoadTiles * COSTS.roadPerTile;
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
