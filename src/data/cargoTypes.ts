import { CARGO_CATALOG } from './cargo/catalog';

export interface CargoType {
  id: string;
  name: string;
  description: string;
  // Payment per unit of cargo per tile of trip distance, before the time factor.
  payRatePerUnitPerTile: number;
  // Colour used for the cargo legend and the truck cargo box.
  color: number;
}

// Live cargo types: every cargo in the cargo catalog, in catalog order. The first six keep
// the original live values; the rest come straight from the catalog.
export const CARGO_TYPES: CargoType[] = CARGO_CATALOG.map((cargo) => ({
  id: cargo.id,
  name: cargo.name,
  description: cargo.description,
  payRatePerUnitPerTile: cargo.payRatePerUnitPerTile,
  color: cargo.color,
}));

export function getCargoType(id: string): CargoType {
  const type = CARGO_TYPES.find((c) => c.id === id);
  if (!type) throw new Error(`Unknown cargo type: ${id}`);
  return type;
}
