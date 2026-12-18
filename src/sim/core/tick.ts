import { getIndustryType } from '../../data/industries';
import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../data/vehicles/railRoster';
import { tickIndustryRuntime } from '../cargo/runtime';
import { syncFleetFromTruck } from '../fleet/state';
import type { TransportKind, VehicleState } from '../fleet/types';
import type { GameState } from '../types';
import { VEHICLE_REGISTRY } from '../unlocks/registry';
import { isStationActive } from './queries';
import type { SimContext } from './state';
import { advanceTruck } from './systems';

// Running cost per day for one unit. Trucks use the live truck roster, trains use the rail
// roster and planes/boats use the vehicle registry when their rosters are live. Unknown types
// cost nothing until their roster card lands (VEH-017, VEH-018).
function unitRunningCostPerDay(transport: TransportKind, typeId: string): number {
  if (transport === 'truck') {
    try {
      return getTruckType(typeId).runningCostPerDay;
    } catch {
      return 0;
    }
  }
  if (transport === 'train') {
    const rail =
      RAIL_LOCO_TYPES.find((t) => t.id === typeId) ?? RAIL_WAGON_TYPES.find((t) => t.id === typeId);
    return rail ? rail.runningCostPerDay : 0;
  }
  return VEHICLE_REGISTRY.byId.get(typeId)?.runningCostPerDay ?? 0;
}

function fleetVehicleRunningCostPerDay(v: VehicleState): number {
  let total = 0;
  for (const unit of v.units) total += unitRunningCostPerDay(v.transport, unit.typeId);
  return total;
}

// Top speed in tiles per second for one unit. Trains use the slowest unit in the consist.
// Types with no live stats yet stay parked (VEH-017, VEH-018).
function unitSpeed(transport: TransportKind, typeId: string): number {
  if (transport === 'truck') {
    try {
      return getTruckType(typeId).speedTilesPerSec;
    } catch {
      return 0;
    }
  }
  if (transport === 'train') {
    const loco = RAIL_LOCO_TYPES.find((t) => t.id === typeId);
    if (loco) return loco.maxSpeed;
    const wagon = RAIL_WAGON_TYPES.find((t) => t.id === typeId);
    return wagon ? wagon.speedLimit : 0;
  }
  const type = VEHICLE_REGISTRY.byId.get(typeId);
  if (type && (type.transport === 'plane' || type.transport === 'boat')) return type.speedTilesPerSec;
  return 0;
}

function fleetVehicleSpeed(v: VehicleState): number {
  let speed = Infinity;
  for (const unit of v.units) {
    const s = unitSpeed(v.transport, unit.typeId);
    if (s > 0) speed = Math.min(speed, s);
  }
  return Number.isFinite(speed) ? speed : 0;
}

// Advance one fleet vehicle that is not the legacy truck mirror: counters, daily running cost
// and simple movement along an existing path. Full order state machines live in FLT-003.
function advanceFleetVehicle(s: GameState, v: VehicleState, dayRolled: boolean): void {
  v.ticksActive++;
  for (const unit of v.units) unit.ageTicks++;
  if (dayRolled) {
    // Paused vehicles keep their route slot and cargo and cost half the running cost.
    const baseCost = fleetVehicleRunningCostPerDay(v);
    const cost = v.status === 'paused' ? baseCost / 2 : baseCost;
    if (cost > 0) {
      s.money -= cost;
      v.runningCostTotal += cost;
    }
  }
  if (v.status !== 'driving' || v.path.length < 2 || v.pathIndex >= v.path.length - 1) return;
  const speed = fleetVehicleSpeed(v);
  if (speed <= 0) return;
  v.progress += speed / SETTINGS.ticksPerSecond;
  let guard = 0;
  while (v.progress >= 1 && guard++ < 16) {
    v.progress -= 1;
    if (v.pathIndex >= v.path.length - 2) {
      const from = v.path[v.path.length - 2];
      const arrived = v.path[v.path.length - 1];
      v.lastDir = { dx: arrived.x - from.x, dy: arrived.y - from.y };
      v.tile = { x: arrived.x, y: arrived.y };
      for (const unit of v.units) unit.mileage += 1;
      v.path = [];
      v.pathIndex = 0;
      v.progress = 0;
      v.status = 'idle';
      v.dwellTicks = 0;
      v.dwellReason = null;
      return;
    }
    v.pathIndex++;
    for (const unit of v.units) unit.mileage += 1;
  }
  const from = v.path[v.pathIndex];
  const to = v.path[v.pathIndex + 1];
  v.tile = { x: from.x, y: from.y };
  v.lastDir = { dx: to.x - from.x, dy: to.y - from.y };
}

// One fixed simulation step (1 / ticksPerSecond seconds).
export function tick(ctx: SimContext): void {
  const s = ctx.state;
  let dayRolled = false;
  s.tickInDay++;
  if (s.tickInDay >= SETTINGS.ticksPerDay) {
    s.tickInDay = 0;
    s.day++;
    dayRolled = true;
    if (s.truck) {
      const cost = getTruckType(s.truck.typeId).runningCostPerDay;
      s.money -= cost;
      s.truck.runningCostTotal += cost;
    }
  }

  // Production runs every tick. Producers make output from nothing; processors turn input
  // into output, one unit at a time. A full stock cap pauses production.
  for (const ind of s.industries) {
    const type = getIndustryType(ind.typeId);
    if (!type.outputCargoId || type.productionPerDay <= 0) continue;
    const rate = type.productionPerDay / SETTINGS.ticksPerDay;
    if (type.kind === 'processor') {
      const room = type.maxStock - ind.stock;
      if (room <= 0 || ind.inputStock <= 0) continue;
      const make = Math.min(rate, ind.inputStock, room);
      ind.inputStock -= make;
      ind.stock += make;
    } else {
      ind.stock = Math.min(type.maxStock, ind.stock + rate);
    }
  }

  // Recipe runtime state and consumer demand advance once per tick, deterministically.
  tickIndustryRuntime(s);

  // An active stop linked to an industry with output moves cargo into the stop, up to the cap.
  for (const st of s.stations) {
    if (st.industryId === null) continue;
    const ind = s.industries.find((v) => v.id === st.industryId);
    if (!ind) continue;
    const type = getIndustryType(ind.typeId);
    if (!type.outputCargoId || type.maxStock <= 0) continue;
    if (!isStationActive(ctx, st)) continue;
    const room = SETTINGS.stopCargoCap - st.waiting;
    if (room <= 0) continue;
    const moved = Math.min(room, ind.stock);
    if (moved > 0) {
      st.waiting += moved;
      ind.stock -= moved;
    }
  }

  // The legacy single truck runs its full state machine, then its fleet mirror is updated.
  const t = s.truck;
  if (t) advanceTruck(ctx, t);
  const mirror = syncFleetFromTruck(s);

  // Every other fleet vehicle ticks too: counters, daily running cost and path movement.
  for (const vehicle of s.vehicles) {
    if (mirror && vehicle.id === mirror.id) continue;
    advanceFleetVehicle(s, vehicle, dayRolled);
  }
}
