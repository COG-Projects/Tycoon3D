import type { Orientation } from '../data/orientation';
import * as queries from './core/queries';
import { createNewGameState, createSimContext, loadSimState, type SimContext } from './core/state';
import * as systems from './core/systems';
import { tick as tickCore } from './core/tick';
import { getFleetFromGameState, syncFleetFromTruck } from './fleet/state';
import type { FleetState } from './fleet/types';
import type { LiveFleet } from './fleet/liveFleet';
import { createLiveFleetRuntime, type LiveFleetRuntime } from './fleet/liveTick';
import {
  liveAddStopCall,
  liveCommitRouteDraft,
  liveFleetAlerts,
  liveFleetHudView,
  liveFleetSummary,
  liveIsValidDepotAssignment,
  liveIsValidRouteDraft,
  liveIsValidStopCall,
  liveIsValidVehicleDraft,
  liveMoveStopCall,
  liveRemoveStopCall,
  liveRouteSummary,
  liveRouteSummaries,
  liveUpdateOrderLoad,
  liveUpdateStopCall,
  liveValidateDepotAssignment,
  liveValidateRouteDraft,
  liveValidateStopCall,
  liveValidateVehicleDraft,
} from './fleet/liveFleet';
import type {
  ActionResult,
  DepotState,
  GameState,
  IndustryState,
  LoadCondition,
  RoadLineMode,
  RoadLinePlan,
  StationState,
  TileCoord,
  TownBuilding,
  TownState,
  TruckOrder,
  TruckPose,
  TruckProfit,
  TruckState,
} from './types';

export { SAVE_VERSION } from './core/state';

// The simulation is plain TypeScript. It has no render code.
// This class is a thin facade over src/sim/core/: state, tick, queries and rule systems.
export class Simulation implements LiveFleet {
  private readonly ctx: SimContext;

  private constructor(state: GameState) {
    this.ctx = createSimContext(state);
  }

  static newGame(seed?: number): Simulation {
    return new Simulation(createNewGameState(seed));
  }

  get state(): GameState {
    return this.ctx.state;
  }

  set state(value: GameState) {
    this.ctx.state = value;
  }
  get liveFleetRuntime(): LiveFleetRuntime { return this.ctx.fleet ?? (this.ctx.fleet = createLiveFleetRuntime(this.ctx.state)); }
  // Goes up each time roads change. The renderer watches it to rebuild road meshes.
  get roadVersion(): number {
    return this.ctx.roadVersion;
  }

  set roadVersion(value: number) {
    this.ctx.roadVersion = value;
  }

  // Goes up each time industries, depots or truck stops change.
  get structureVersion(): number {
    return this.ctx.structureVersion;
  }

  set structureVersion(value: number) {
    this.ctx.structureVersion = value;
  }

  // Goes up each time the road graph or a building entry changes. Trucks replan on a new version.
  get graphVersion(): number {
    return this.ctx.graphVersion;
  }

  set graphVersion(value: number) {
    this.ctx.graphVersion = value;
  }

  loadState(state: GameState): void {
    loadSimState(this.ctx, state);
    syncFleetFromTruck(this.ctx.state);
  }

  // Fleet view of the live game state. Vehicles, routes, groups and unlocks are shared with
  // state; stops come from the legacy truck stops. Matches the v9 save shape.
  get fleet(): FleetState {
    syncFleetFromTruck(this.ctx.state);
    return getFleetFromGameState(this.ctx.state);
  }

  private runAndSync(run: () => ActionResult): ActionResult {
    const result = run();
    if (result.ok) syncFleetFromTruck(this.ctx.state);
    return result;
  }

  get size(): number {
    return queries.getSize(this.ctx);
  }

  inBounds(x: number, y: number): boolean {
    return queries.inBounds(this.ctx, x, y);
  }

  index(x: number, y: number): number {
    return queries.indexOf(this.ctx, x, y);
  }

  isWater(x: number, y: number): boolean {
    return queries.isWater(this.ctx, x, y);
  }

  hasRoad(x: number, y: number): boolean {
    return queries.hasRoad(this.ctx, x, y);
  }

  industryAt(x: number, y: number): IndustryState | null {
    return queries.industryAt(this.ctx, x, y);
  }

  depotAt(x: number, y: number): DepotState | null {
    return queries.depotAt(this.ctx, x, y);
  }

  stationAt(x: number, y: number): StationState | null {
    return queries.stationAt(this.ctx, x, y);
  }

  // The town building on a tile, if there is one.
  townBuildingAt(x: number, y: number): { town: TownState; building: TownBuilding } | null {
    return queries.townBuildingAt(this.ctx, x, y);
  }

  stationById(id: number): StationState | null {
    return queries.stationById(this.ctx, id);
  }

  stationByEntry(x: number, y: number): StationState | null {
    return queries.stationByEntry(this.ctx, x, y);
  }

  // A click on a stop building or on its road entry tile finds the stop.
  stationForOrderClick(x: number, y: number): StationState | null {
    return queries.stationForOrderClick(this.ctx, x, y);
  }

  hasStructureAt(x: number, y: number): boolean {
    return queries.hasStructureAt(this.ctx, x, y);
  }

  // First industry next to (x, y), or null.
  adjacentIndustry(x: number, y: number): IndustryState | null {
    return queries.adjacentIndustry(this.ctx, x, y);
  }

  entryTile(tile: TileCoord, orientation: Orientation): TileCoord {
    return queries.entryTile(tile, orientation);
  }

  stationEntry(st: StationState): TileCoord {
    return queries.stationEntry(st);
  }

  depotEntry(d: DepotState): TileCoord {
    return queries.depotEntry(d);
  }

  // Component number of the road at (x, y). 0 means there is no road there.
  componentAt(x: number, y: number): number {
    return queries.componentAt(this.ctx, x, y);
  }

  // A truck stop is active when its entry tile is a road in the same component as the truck.
  // With no truck yet, the entry tile only needs to be a road.
  isStationActive(st: StationState): boolean {
    return queries.isStationActive(this.ctx, st);
  }

  // A depot is active when its entry tile is a road tile.
  isDepotActive(d: DepotState): boolean {
    return queries.isDepotActive(this.ctx, d);
  }

  stationName(st: StationState): string {
    return queries.stationName(this.ctx, st);
  }

  orderLabel(order: TruckOrder): string {
    return queries.orderLabel(this.ctx, order);
  }

  describeOrder(order: TruckOrder): { label: string; detail: string } {
    return queries.describeOrder(this.ctx, order);
  }

  describeTile(x: number, y: number): string {
    return queries.describeTile(this.ctx, x, y);
  }

  // One fixed simulation step (1 / ticksPerSecond seconds).
  tick(): void {
    tickCore(this.ctx);
  }

  // Axis-locked line of tiles from (from) to the tile on the stronger axis of (to).
  roadLineTiles(from: TileCoord, to: TileCoord): TileCoord[] {
    return systems.roadLineTiles(from, to);
  }

  checkRoadLine(from: TileCoord, to: TileCoord, mode: RoadLineMode): RoadLinePlan {
    return systems.checkRoadLine(this.ctx, from, to, mode);
  }

  buildRoadLine(from: TileCoord, to: TileCoord): ActionResult {
    return this.runAndSync(() => systems.buildRoadLine(this.ctx, from, to));
  }

  removeRoadLine(from: TileCoord, to: TileCoord): ActionResult {
    return this.runAndSync(() => systems.removeRoadLine(this.ctx, from, to));
  }

  checkRoad(x: number, y: number): ActionResult {
    return systems.checkRoad(this.ctx, x, y);
  }

  buildRoad(x: number, y: number): ActionResult {
    return this.runAndSync(() => systems.buildRoad(this.ctx, x, y));
  }

  removeRoad(x: number, y: number): ActionResult {
    return this.runAndSync(() => systems.removeRoad(this.ctx, x, y));
  }

  checkDepot(x: number, y: number): ActionResult {
    return systems.checkDepot(this.ctx, x, y);
  }

  buildDepot(x: number, y: number, orientation?: Orientation): ActionResult {
    return this.runAndSync(() => systems.buildDepot(this.ctx, x, y, orientation));
  }

  checkStation(x: number, y: number): ActionResult {
    return systems.checkStation(this.ctx, x, y);
  }

  buildStation(x: number, y: number, orientation?: Orientation): ActionResult {
    return this.runAndSync(() => systems.buildStation(this.ctx, x, y, orientation));
  }

  bulldoze(x: number, y: number): ActionResult {
    return this.runAndSync(() => systems.bulldoze(this.ctx, x, y));
  }

  checkBuyTruck(x: number, y: number, typeId?: string): ActionResult {
    return systems.checkBuyTruck(this.ctx, x, y, typeId);
  }

  buyTruck(x: number, y: number, typeId?: string): ActionResult {
    return this.runAndSync(() => systems.buyTruck(this.ctx, x, y, typeId));
  }

  addOrderAt(x: number, y: number): ActionResult {
    return this.runAndSync(() => systems.addOrderAt(this.ctx, x, y));
  }

  removeOrder(index: number): ActionResult {
    return this.runAndSync(() => systems.removeOrder(this.ctx, index));
  }

  moveOrder(index: number, dir: -1 | 1): ActionResult {
    return this.runAndSync(() => systems.moveOrder(this.ctx, index, dir));
  }

  setOrderLoad(index: number, load: LoadCondition): ActionResult {
    return this.runAndSync(() => systems.setOrderLoad(this.ctx, index, load));
  }

  toggleOrderLoad(index: number): ActionResult {
    return this.runAndSync(() => systems.toggleOrderLoad(this.ctx, index));
  }

  clearOrders(): void {
    systems.clearOrders(this.ctx);
    syncFleetFromTruck(this.ctx.state);
  }

  getTruckPose(): TruckPose | null {
    return queries.getTruckPose(this.ctx);
  }

  getTruckProfit(t: TruckState): TruckProfit {
    return queries.getTruckProfit(this.ctx, t);
  }

  // FLT-024 live fleet wrappers. These expose FLT-018/FLT-019/FLT-020 helpers through the
  // live Simulation without changing single-truck play.
  get liveFleet(): LiveFleet {
    return this;
  }

  validateVehicleDraft(draft: unknown, registry?: unknown): ReturnType<typeof liveValidateVehicleDraft> {
    return liveValidateVehicleDraft(this, draft, registry as never);
  }

  isValidVehicleDraft(draft: unknown, registry?: unknown): boolean {
    return liveIsValidVehicleDraft(this, draft, registry as never);
  }

  validateDepotAssignment(assignment: unknown, registry?: unknown): ReturnType<typeof liveValidateDepotAssignment> {
    return liveValidateDepotAssignment(this, assignment, registry as never);
  }

  isValidDepotAssignment(assignment: unknown, registry?: unknown): boolean {
    return liveIsValidDepotAssignment(this, assignment, registry as never);
  }

  validateRouteDraft(draft: unknown): ReturnType<typeof liveValidateRouteDraft> {
    return liveValidateRouteDraft(this, draft);
  }

  isValidRouteDraft(draft: unknown): boolean {
    return liveIsValidRouteDraft(this, draft);
  }

  commitRouteDraft(draft: unknown, allocateId?: (idSource?: never) => number): ReturnType<typeof liveCommitRouteDraft> {
    return liveCommitRouteDraft(this, draft, allocateId as never);
  }

  validateStopCall(call: unknown): ReturnType<typeof liveValidateStopCall> {
    return liveValidateStopCall(this, call);
  }

  isValidStopCall(call: unknown): boolean {
    return liveIsValidStopCall(this, call);
  }

  addStopCall(draft: unknown, call: unknown, index?: number): ReturnType<typeof liveAddStopCall> {
    return liveAddStopCall(this, draft, call, index);
  }

  removeStopCall(draft: unknown, index: number): ReturnType<typeof liveRemoveStopCall> {
    return liveRemoveStopCall(this, draft, index);
  }

  moveStopCall(draft: unknown, fromIndex: number, toIndex: number): ReturnType<typeof liveMoveStopCall> {
    return liveMoveStopCall(this, draft, fromIndex, toIndex);
  }

  updateStopCall(draft: unknown, index: number, patch: unknown): ReturnType<typeof liveUpdateStopCall> {
    return liveUpdateStopCall(this, draft, index, patch);
  }

  updateOrderLoad(draft: unknown, index: number, patch: unknown): ReturnType<typeof liveUpdateOrderLoad> {
    return liveUpdateOrderLoad(this, draft, index, patch);
  }

  fleetSummary(): ReturnType<typeof liveFleetSummary> {
    return liveFleetSummary(this);
  }

  fleetAlerts(): ReturnType<typeof liveFleetAlerts> {
    return liveFleetAlerts(this);
  }

  routeSummary(routeId: number): ReturnType<typeof liveRouteSummary> {
    return liveRouteSummary(this, routeId);
  }

  routeSummaries(): ReturnType<typeof liveRouteSummaries> {
    return liveRouteSummaries(this);
  }

  fleetHudView(options?: unknown): ReturnType<typeof liveFleetHudView> {
    return liveFleetHudView(this, options as never);
  }
}

