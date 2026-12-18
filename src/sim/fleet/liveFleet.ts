import type { Simulation } from '../simulation';
import { MILESTONE_VEHICLE_REGISTRY } from '../unlocks/milestones';
import type { VehicleRegistry } from '../unlocks/registry';
import type { IdSource } from './state';
import { commitRouteDraft, isValidDepotAssignment, isValidRouteDraft, isValidVehicleDraft, validateDepotAssignment, validateRouteDraft, validateVehicleDraft } from './drafts';
import {
  addStopCall,
  isValidStopCall,
  moveStopCall,
  removeStopCall,
  updateOrderLoad,
  updateStopCall,
  validateStopCall,
} from '../routes/draftEdits';
import { listFleetAlerts, summarizeFleet, summarizeRoute, summarizeRoutes, type FleetSummary, type RouteSummary, type VehicleAlertInfo } from './summary';
import type { RouteCommitResult, DraftCheckResult } from './drafts';
import type { RouteDraftEditResult } from '../routes/draftEdits';
import type { FleetState } from './types';

// FLT-024 live fleet wrappers. Plain TypeScript helpers over a live Simulation.
// They expose the FLT-018/FLT-019/FLT-020 draft and summary helpers without changing
// single-truck play: every helper reads sim.fleet and writes through the same state.

export interface LiveFleetHudOptions {
  // Maximum alert lines shown before the "more alerts" summary. Default 3.
  maxAlerts?: number;
}

export interface LiveFleetHudRouteTotals {
  incomeTotal: number;
  runningCostTotal: number;
  netTotal: number;
}

export interface LiveFleetHudView {
  vehicleCount: number;
  routeCount: number;
  alertCount: number;
  truncatedAlerts: number;
  byTransport: Record<string, number>;
  routeTotals: LiveFleetHudRouteTotals;
  lines: string[];
  text: string;
}

export interface LiveFleet {
  // Draft validation and commits.
  validateVehicleDraft(draft: unknown, registry?: VehicleRegistry): DraftCheckResult;
  isValidVehicleDraft(draft: unknown, registry?: VehicleRegistry): boolean;
  validateDepotAssignment(assignment: unknown, registry?: VehicleRegistry): DraftCheckResult;
  isValidDepotAssignment(assignment: unknown, registry?: VehicleRegistry): boolean;
  validateRouteDraft(draft: unknown): DraftCheckResult;
  isValidRouteDraft(draft: unknown): boolean;
  commitRouteDraft(draft: unknown, allocateId?: IdSource): RouteCommitResult;
  // Route draft editing (FLT-020).
  validateStopCall(call: unknown): ReturnType<typeof validateStopCall>;
  isValidStopCall(call: unknown): boolean;
  addStopCall(draft: unknown, call: unknown, index?: number): RouteDraftEditResult;
  removeStopCall(draft: unknown, index: number): RouteDraftEditResult;
  moveStopCall(draft: unknown, fromIndex: number, toIndex: number): RouteDraftEditResult;
  updateStopCall(draft: unknown, index: number, patch: unknown): RouteDraftEditResult;
  updateOrderLoad(draft: unknown, index: number, patch: unknown): RouteDraftEditResult;
  // Summaries (FLT-019).
  fleetSummary(): FleetSummary;
  fleetAlerts(): VehicleAlertInfo[];
  routeSummary(routeId: number): RouteSummary | null;
  routeSummaries(): RouteSummary[];
  // HUD view.
  fleetHudView(options?: LiveFleetHudOptions): LiveFleetHudView;
}

function registryFor(_sim: Simulation, registry?: VehicleRegistry): VehicleRegistry {
  return registry ?? MILESTONE_VEHICLE_REGISTRY;
}

export function liveValidateVehicleDraft(
  sim: Simulation,
  draft: unknown,
  registry?: VehicleRegistry,
): DraftCheckResult {
  return validateVehicleDraft(draft, registryFor(sim, registry));
}

export function liveIsValidVehicleDraft(
  sim: Simulation,
  draft: unknown,
  registry?: VehicleRegistry,
): boolean {
  return isValidVehicleDraft(draft, registryFor(sim, registry));
}

export function liveValidateDepotAssignment(
  sim: Simulation,
  assignment: unknown,
  registry?: VehicleRegistry,
): DraftCheckResult {
  return validateDepotAssignment(assignment, sim.fleet, registryFor(sim, registry));
}

export function liveIsValidDepotAssignment(
  sim: Simulation,
  assignment: unknown,
  registry?: VehicleRegistry,
): boolean {
  return isValidDepotAssignment(assignment, sim.fleet, registryFor(sim, registry));
}

export function liveValidateRouteDraft(sim: Simulation, draft: unknown): DraftCheckResult {
  return validateRouteDraft(draft, sim.fleet);
}

export function liveIsValidRouteDraft(sim: Simulation, draft: unknown): boolean {
  return isValidRouteDraft(draft, sim.fleet);
}

export function liveCommitRouteDraft(
  sim: Simulation,
  draft: unknown,
  allocateId?: IdSource,
): RouteCommitResult {
  const allocator = allocateId ?? (() => sim.state.nextId++);
  const result = commitRouteDraft(sim.fleet, draft, allocator);
  return result;
}

export function liveValidateStopCall(_sim: Simulation, call: unknown): ReturnType<typeof validateStopCall> {
  return validateStopCall(call);
}

export function liveIsValidStopCall(_sim: Simulation, call: unknown): boolean {
  return isValidStopCall(call);
}

export function liveAddStopCall(
  _sim: Simulation,
  draft: unknown,
  call: unknown,
  index?: number,
): RouteDraftEditResult {
  return addStopCall(draft, call, index);
}

export function liveRemoveStopCall(
  _sim: Simulation,
  draft: unknown,
  index: number,
): RouteDraftEditResult {
  return removeStopCall(draft, index);
}

export function liveMoveStopCall(
  _sim: Simulation,
  draft: unknown,
  fromIndex: number,
  toIndex: number,
): RouteDraftEditResult {
  return moveStopCall(draft, fromIndex, toIndex);
}

export function liveUpdateStopCall(
  _sim: Simulation,
  draft: unknown,
  index: number,
  patch: unknown,
): RouteDraftEditResult {
  return updateStopCall(draft, index, patch);
}

export function liveUpdateOrderLoad(
  _sim: Simulation,
  draft: unknown,
  index: number,
  patch: unknown,
): RouteDraftEditResult {
  return updateOrderLoad(draft, index, patch);
}

export function liveFleetSummary(sim: Simulation): FleetSummary {
  return summarizeFleet(sim.fleet);
}

export function liveFleetAlerts(sim: Simulation): VehicleAlertInfo[] {
  return listFleetAlerts(sim.fleet);
}

export function liveRouteSummary(sim: Simulation, routeId: number): RouteSummary | null {
  return summarizeRoute(sim.fleet, routeId);
}

export function liveRouteSummaries(sim: Simulation): RouteSummary[] {
  return summarizeRoutes(sim.fleet);
}

function formatMoney(value: number): string {
  return `$${Math.round(value)}`;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function buildFleetHudView(
  fleet: FleetState,
  options: LiveFleetHudOptions = {},
): LiveFleetHudView {
  const maxAlerts = options.maxAlerts === undefined ? 3 : options.maxAlerts;
  if (!isNonNegativeInt(maxAlerts)) {
    throw new Error('Fleet HUD maxAlerts must be a non-negative integer.');
  }
  const summary = summarizeFleet(fleet);
  const routes = summarizeRoutes(fleet);
  const routeTotals = routes.reduce(
    (totals, route) => ({
      incomeTotal: totals.incomeTotal + route.incomeTotal,
      runningCostTotal: totals.runningCostTotal + route.runningCostTotal,
      netTotal: totals.netTotal + route.netTotal,
    }),
    { incomeTotal: 0, runningCostTotal: 0, netTotal: 0 },
  );

  const lines: string[] = [];
  lines.push(
    `Fleet: ${summary.totalVehicles} vehicles (${summary.byTransport.truck} truck, ${summary.byTransport.train} train, ${summary.byTransport.plane} plane, ${summary.byTransport.boat} boat) - net ${formatMoney(summary.netTotal)}`,
  );
  lines.push(
    `Routes: ${routes.length} - income ${formatMoney(routeTotals.incomeTotal)}, cost ${formatMoney(routeTotals.runningCostTotal)}, net ${formatMoney(routeTotals.netTotal)}`,
  );
  if (summary.alerted.length === 0) {
    lines.push('Alerts: none');
  } else {
    const shown = summary.alerted.slice(0, maxAlerts);
    for (const alert of shown) {
      lines.push(`Alert: ${alert.name} - ${alert.alert}`);
    }
    const remaining = summary.alerted.length - shown.length;
    if (remaining > 0) lines.push(`+ ${remaining} more alerts`);
  }

  const byTransport = {} as Record<string, number>;
  for (const [transport, count] of Object.entries(summary.byTransport)) byTransport[transport] = count;

  return {
    vehicleCount: summary.totalVehicles,
    routeCount: routes.length,
    alertCount: summary.alerted.length,
    truncatedAlerts: Math.max(0, summary.alerted.length - maxAlerts),
    byTransport,
    routeTotals,
    lines,
    text: lines.join('\n'),
  };
}

export function formatFleetHudLines(
  fleet: FleetState,
  options: LiveFleetHudOptions = {},
): string[] {
  return buildFleetHudView(fleet, options).lines;
}

export function liveFleetHudView(
  sim: Simulation,
  options: LiveFleetHudOptions = {},
): LiveFleetHudView {
  return buildFleetHudView(sim.fleet, options);
}

export function createFleetHudHook(options: LiveFleetHudOptions = {}) {
  return {
    update(sim: Simulation): LiveFleetHudView {
      return liveFleetHudView(sim, options);
    },
  };
}
