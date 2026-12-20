// Supported square map sizes. A new game uses one of these; state.mapSize carries the choice
// through world generation, indexing, rendering and saves.
export const MAP_SIZE_SMALL = 128;
export const MAP_SIZE_LARGE = 256;
export const MAP_SIZES = [MAP_SIZE_SMALL, MAP_SIZE_LARGE] as const;
export type MapSizeSetting = (typeof MAP_SIZES)[number];
export const DEFAULT_MAP_SIZE: MapSizeSetting = MAP_SIZE_SMALL;

// Game settings. Change these to tune the world and the pace.
export const SETTINGS = {
  mapSize: DEFAULT_MAP_SIZE,
  startingMoney: 50_000,
  startYear: 2000,
  // The simulation runs at a fixed 10 ticks per second.
  ticksPerSecond: 10,
  // One game day lasts 20 ticks (2 seconds at 1x speed).
  ticksPerDay: 20,
  // How many ticks a truck waits at a stop after it finishes loading or unloading.
  stationDwellTicks: 4,
  // FLT-038: extra dwell ticks per moved cargo unit (fractions round up) and per vehicle
  // unit that extends past the stop platform.
  loadingTicksPerCargoUnit: 0.25,
  loadingTicksPerOverflowUnit: 2,
  // A deleted stop stays as a ghost in truck orders for this many ticks (300 = 30 s at 1x).
  ghostGraceTicks: 300,
  // Most cargo that can wait at one truck stop for a truck to take it (one truckload).
  stopCargoCap: 10,
  // Terrain generation.
  waterLine: 0.3,
  topLine: 0.78,
  maxLandHeight: 6,
  // Industry placement.
  industryMinDistance: 9,
  industryEdgeMargin: 3,
  defaultTruckTypeId: 'small_truck',
} as const;
