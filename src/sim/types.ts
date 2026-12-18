import type { Orientation } from '../data/orientation';
import type { TownKind } from '../data/towns';
import type { CompanyLivery } from '../data/vehicles/liveries';
import type { Route, RouteGroup } from './routes/types';
import type { UnlockState, VehicleState } from './fleet/types';
import type { ConsumerDemandState } from './cargo/consumerDemand';
import type { RecipeRuntimeState } from './cargo/recipes';
import type { RailNetworkState } from './rail/graph';
import type { RailStationsState } from './rail/stations';
import type { RailDepotsState } from './rail/depots';
import type { RailBridgeState, RailTunnelState } from './rail/bridges';
import type { RailCrossingState } from './rail/crossings';
import type { DocksState } from './water/docks';
import type { AirportsState } from './air/airports';
import type { SavedFleetView } from './fleet/state';

export interface TileCoord {
  x: number;
  y: number;
}

export interface Dir {
  dx: number;
  dy: number;
}

export interface CargoLoad {
  typeId: string;
  amount: number;
}

// 'load' = take what is there and leave. 'full' = wait until the truck is full.
export type LoadCondition = 'load' | 'full';

// 'ghost' = stop was removed, waiting for a rebuild in the same place. 'invalid' = grace period over.
export type OrderStatus = 'active' | 'ghost' | 'invalid';

export interface TruckOrder {
  id: number;
  stopId: number;
  // Stop building tile. A stop rebuilt on this tile takes over a ghost order.
  tile: TileCoord;
  load: LoadCondition;
  status: OrderStatus;
  // Ticks left before a ghost order becomes invalid.
  ghostTicks: number;
}

export type TruckStatus = 'idle' | 'driving' | 'dwelling' | 'waitingForRoute';
export type DwellReason = 'dwell' | 'fullLoad' | null;

export interface TruckState {
  id: number;
  name: string;
  typeId: string;
  // The tile the truck is parked on, or the tile it is driving away from.
  tile: TileCoord;
  lastDir: Dir;
  // The order list. No full route is saved: the truck finds a path for each order.
  orders: TruckOrder[];
  // Index of the current order, or -1 when the truck has no valid order.
  currentOrder: number;
  // Path to the stop on the current order. Empty when not driving.
  path: TileCoord[];
  // Index of the tile the truck is driving away from.
  pathIndex: number;
  // How far the truck is between path[pathIndex] and path[pathIndex + 1] (0..1).
  progress: number;
  status: TruckStatus;
  // Ticks left at a stop after service, or 0 while waiting for a full load.
  dwellTicks: number;
  dwellReason: DwellReason;
  cargo: CargoLoad | null;
  // Tiles driven and ticks spent since cargo was picked up. Waiting for a full load is not counted.
  tripDistance: number;
  tripTicks: number;
  // Shown in the HUD when the truck needs help, for example when it waits for a route.
  alert: string | null;
  // Economy numbers since the truck was bought.
  ticksActive: number;
  trips: number;
  incomeTotal: number;
  runningCostTotal: number;
}

export interface IndustryState {
  id: number;
  typeId: string;
  // Anchor tile of the footprint. The anchor is always one of the footprint tiles.
  tile: TileCoord;
  // Quarter turns from the canonical footprint, 0..3.
  rotation: number;
  // Every tile covered by this industry, including the anchor tile.
  tiles: TileCoord[];
  // Units of output cargo ready to load. Producers and processors only.
  stock: number;
  // Units of input cargo waiting to be processed. Processors only.
  inputStock: number;
}

export interface DepotState {
  id: number;
  tile: TileCoord;
  // The building faces this way. Its entry tile is the neighbor in that direction.
  orientation: Orientation;
}

export interface StationState {
  id: number;
  tile: TileCoord;
  orientation: Orientation;
  // The industry this truck stop serves, or null when no industry is next to it.
  industryId: number | null;
  // Cargo waiting at the stop for a truck, up to SETTINGS.stopCargoCap.
  waiting: number;
}

export interface TownBuilding {
  tile: TileCoord;
  // Index into the town type color lists and size patterns.
  variant: number;
  floors: number;
  // Quarter turns around Y, 0..3.
  rotation: number;
}

export interface TownState {
  id: number;
  name: string;
  kind: TownKind;
  // Center tile of the town. The center is always one of the building tiles.
  tile: TileCoord;
  // One entry per building tile.
  buildings: TownBuilding[];
}

// The player company. Cash mirrors money when a save is created or migrated.
export interface CompanyState {
  id: number;
  name: string;
  cash: number;
  debt: number;
  // Company counters used by unlocks and contracts, for example deliveries and routes.
  stats: Record<string, number>;
  // Saved company livery colors and pattern. Older saves default to company_red.
  livery: CompanyLivery;
}

// One income or expense line. Ids come from GameState.nextId.
export interface LedgerEntry {
  id: number;
  day: number;
  category: string;
  amount: number;
  refId: number | null;
  note: string;
}

export interface GameState {
  version: number;
  seed: number;
  mapSize: number;
  // Length mapSize * mapSize. 0 is water, 1..maxLandHeight is land.
  heights: number[];
  // Length mapSize * mapSize. true means a road tile.
  roads: boolean[];
  money: number;
  // Total money spent on roads, depots and truck stops. The truck pays this back together with its own price.
  buildSpend: number;
  day: number;
  tickInDay: number;
  // Next free id for industries, depots, truck stops, orders, fleet and ledger entries.
  nextId: number;
  industries: IndustryState[];
  towns: TownState[];
  depots: DepotState[];
  stations: StationState[];
  truck: TruckState | null;
  // v8 fleet save shape. The v7 truck stays for the live single-truck simulation.
  company: CompanyState;
  vehicles: VehicleState[];
  routes: Route[];
  groups: RouteGroup[];
  unlocks: UnlockState;
  ledger: LedgerEntry[];
  // v9 recipe runtime state, keyed by industry type id. Producers and processors only.
  recipes: Record<string, RecipeRuntimeState>;
  // v9 consumer demand state, keyed by industry type id. Consumers only.
  consumerDemand: Record<string, ConsumerDemandState>;
  // v11 rail network state. Optional: older saves and new games may omit it.
  rail?: RailNetworkState;
  // v11 rail stations and rail depots. Optional.
  railStations?: RailStationsState;
  railDepots?: RailDepotsState;
  // v11 rail bridges, tunnels and road crossings. Optional.
  railBridges?: RailBridgeState;
  railTunnels?: RailTunnelState;
  railCrossings?: RailCrossingState;
  // v12 water docks. Optional: water depth and ship paths rebuild from heights.
  docks?: DocksState;
  // v13 airports and hangars. Optional: flight paths and runway queues rebuild on load.
  airports?: AirportsState;
  // v14 saved fleet views. Optional: older saves and new games may omit it.
  fleetViews?: SavedFleetView[];
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

export type RoadLineMode = 'build' | 'remove';

export interface RoadLinePlan extends ActionResult {
  tiles: TileCoord[];
  cost: number;
}

export interface TruckProfit {
  trips: number;
  incomePerTrip: number | null;
  incomePerMinute: number;
  runningCostPerMinute: number;
  netPerMinute: number;
  // Truck price plus all money spent on roads, depots and stops.
  investedTotal: number;
  // Minutes needed to earn back investedTotal at the current net rate. null when it loses money.
  paybackMinutes: number | null;
  paidBack: boolean;
}

export interface TruckPose {
  // Tile-space position. The center of tile (x, y) is the point (x, y).
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  from: TileCoord;
  to: TileCoord;
  progress: number;
}
