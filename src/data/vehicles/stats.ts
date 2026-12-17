// Balance constants for vehicle stat rules. src/sim/fleet/stats.ts reads these values.
// VEH-008 balance pass tunes these numbers against the economy harness.
// Every speed uses tiles per second; one game day is 20 ticks (src/data/settings.ts).
export const VEHICLE_STAT_RULES = {
  // Height levels of climb that count as one grade point.
  heightStepsPerGrade: 1,
  // Share of top speed lost for each grade point above the vehicle's hill rating.
  hillSpeedPenaltyPerStep: 0.25,
  // A vehicle never drops below this share of its top speed on a steep grade.
  minHillSpeedFactor: 0.25,
} as const;
