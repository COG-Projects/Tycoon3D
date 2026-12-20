import type { CargoClass } from './vehicles/types';

// Prices for build actions. Trucks have their own price in truckTypes.ts.
export const COSTS = {
  roadPerTile: 200,
  depotBuild: 800,
  stationBuild: 200,
  // Local authority actions (TWN-012).
  plantTrees: 20,
  fundTownBuildings: 2_000,
} as const;

// Payment for one delivery (CRG-010):
//   base = deliveryFee + payRate (cargo catalog) * cargo units * distance in tiles * time factor
//   payment = round(base * class multiplier * suitability multiplier * freshness factor)
// - Distance is the total tiles across all legs, at least PAYMENT_RULES.minDistanceTiles.
// - The time factor is high when the trip time is close to the delivering vehicle's top speed
//   for its mode and low when it is slow. Trip time is the total ticks since the cargo left
//   its source, across all legs and hub storage (FLT-015 amendment).
// - The class multiplier is CARGO_CLASS_PAY_MULTIPLIERS[cargo class].
// - The suitability multiplier is PAYMENT_RULES.suitableMultiplier when the delivering
//   vehicle's mode and units can carry the cargo class, else unsuitableMultiplier.
// - The freshness factor is the CRG-008 value factor from the cargo age (1 fresh, 0 spoiled).
// Fresh general cargo carried by a suitable vehicle pays the same as the live single-truck
// formula: round(deliveryFee + payRate * units * distance * time factor).
export const ECONOMY = {
  // Fixed part of every delivery payment. It keeps short routes worth driving.
  deliveryFee: 140,
  timeFactorMax: 1.2,
  timeFactorMin: 0.5,
  // Each 100% of extra trip time lowers the factor by this much; the floor is reached at
  // 200% extra trip time.
  timeFactorDrop: 0.35,
} as const;

// Payment multiplier for each cargo class (CRG-010). Pay rates already tier the cargos;
// class adds a small bonus or penalty on top. General stays at 1 so live general cargo pays
// the same base amount.
export const CARGO_CLASS_PAY_MULTIPLIERS: Readonly<Record<CargoClass, number>> = {
  general: 1,
  bulk: 0.9,
  liquid: 1.05,
  chilled: 1.2,
  heavy: 1.1,
  mail: 1.15,
};

// Suitability and distance rules for delivery payment (CRG-010).
export const PAYMENT_RULES = {
  // Trips shorter than this many tiles pay as if they were this long. Keeps short hauls viable.
  minDistanceTiles: 1,
  // Multiplier when the delivering vehicle can carry the cargo class in its mode.
  suitableMultiplier: 1,
  // Multiplier when no unit of the delivering vehicle can carry the cargo class in its mode.
  unsuitableMultiplier: 0.5,
} as const;

// Balance target: every profitable delivery pays back the first truck and its roads in a few minutes.
// Payback in the Profit panel = (truck price + all roads, depot and stops built so far) / net income per minute
// since purchase.
//
// Every delivery to an industry that buys the cargo pays. Raw goods (grain, logs) pay less per
// unit and tile, processed goods (flour, planks) pay more, and final goods (bread, furniture) pay
// the most. That makes a full supply-chain loop worth more than a single raw leg.
// Production is 1.3-1.5 units per day (one truckload of 10 takes about 13-15 s at 1x), and running
// cost is $2 per day = $60 per minute. Recheck the payback numbers if you change cargo rates,
// production rates, truck speed or road prices.
