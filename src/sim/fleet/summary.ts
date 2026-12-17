import type { FleetState, TransportKind, VehicleStatus } from './types';
import { TRANSPORT_KINDS, VEHICLE_STATUSES } from './types';

// Pure read-only summaries of a FleetState. Money totals are whole units (rounded once after
// summing). No function here changes the fleet.

export interface VehicleAlertInfo {
  vehicleId: number;
  name: string;
  transport: TransportKind;
  status: VehicleStatus;
  alert: string;
}

export interface FleetSummary {
  totalVehicles: number;
  totalUnits: number;
  byTransport: Record<TransportKind, number>;
  byStatus: Record<VehicleStatus, number>;
  incomeTotal: number;
  runningCostTotal: number;
  netTotal: number;
  alerted: VehicleAlertInfo[];
}

export interface RouteSummary {
  routeId: number;
  name: string;
  transport: TransportKind;
  vehicleCount: number;
  incomeTotal: number;
  runningCostTotal: number;
  netTotal: number;
}

// Vehicles with a non-empty alert, in fleet order.
export function listFleetAlerts(fleet: FleetState): VehicleAlertInfo[] {
  const alerts: VehicleAlertInfo[] = [];
  for (const vehicle of fleet.vehicles) {
    if (vehicle.alert === null || vehicle.alert.trim().length === 0) continue;
    alerts.push({
      vehicleId: vehicle.id,
      name: vehicle.name,
      transport: vehicle.transport,
      status: vehicle.status,
      alert: vehicle.alert,
    });
  }
  return alerts;
}

export function summarizeFleet(fleet: FleetState): FleetSummary {
  const byTransport = {} as Record<TransportKind, number>;
  for (const transport of TRANSPORT_KINDS) byTransport[transport] = 0;
  const byStatus = {} as Record<VehicleStatus, number>;
  for (const status of VEHICLE_STATUSES) byStatus[status] = 0;

  let totalUnits = 0;
  let income = 0;
  let runningCost = 0;
  for (const vehicle of fleet.vehicles) {
    byTransport[vehicle.transport]++;
    byStatus[vehicle.status]++;
    totalUnits += vehicle.units.length;
    income += vehicle.incomeTotal;
    runningCost += vehicle.runningCostTotal;
  }

  const incomeTotal = Math.round(income);
  const runningCostTotal = Math.round(runningCost);
  return {
    totalVehicles: fleet.vehicles.length,
    totalUnits,
    byTransport,
    byStatus,
    incomeTotal,
    runningCostTotal,
    netTotal: incomeTotal - runningCostTotal,
    alerted: listFleetAlerts(fleet),
  };
}

function summarizeRouteWithVehicles(fleet: FleetState, routeId: number): RouteSummary | null {
  const route = fleet.routes.find((r) => r.id === routeId);
  if (!route) return null;

  let vehicleCount = 0;
  let income = 0;
  let runningCost = 0;
  for (const vehicle of fleet.vehicles) {
    if (vehicle.routeId !== routeId) continue;
    vehicleCount++;
    income += vehicle.incomeTotal;
    runningCost += vehicle.runningCostTotal;
  }
  const incomeTotal = Math.round(income);
  const runningCostTotal = Math.round(runningCost);
  return {
    routeId: route.id,
    name: route.name,
    transport: route.transport,
    vehicleCount,
    incomeTotal,
    runningCostTotal,
    netTotal: incomeTotal - runningCostTotal,
  };
}

// Summary for one route, or null when the route does not exist.
export function summarizeRoute(fleet: FleetState, routeId: number): RouteSummary | null {
  return summarizeRouteWithVehicles(fleet, routeId);
}

// Summaries for every route in fleet order. Routes with no vehicles report zeros.
export function summarizeRoutes(fleet: FleetState): RouteSummary[] {
  const summaries: RouteSummary[] = [];
  for (const route of fleet.routes) {
    const summary = summarizeRouteWithVehicles(fleet, route.id);
    if (summary) summaries.push(summary);
  }
  return summaries;
}
