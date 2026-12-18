// ECO-003 company value calculation. Plain TypeScript, no Three.js and no DOM/UI coupling.
//
// Company value is the score the player and rivals compete on. It is a deterministic sum of:
//   cash            - current company cash
//   resale          - resale value of owned vehicles
//   infrastructure  - value of owned roads, track, stations, depots, docks and airports
//   contracts       - value of active or completed contracts
//   - debt          - outstanding loan principal
//
// Each component can be passed directly or derived from a live-ish state object. The function
// returns a finite number and never changes its input.

import type { VehicleState } from '../fleet/types';
import type { VehicleRegistry } from '../unlocks/registry';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import { fleetResaleValue } from '../unlocks/milestones';
import type { GameState } from '../types';

export interface InfrastructureValueInput {
  // Whole-dollar value of this asset. When omitted, tiles * valuePerTile is used.
  value?: number;
  // Purchase/cost basis used as a fallback value when value is omitted.
  cost?: number;
  amount?: number;
  tiles?: number;
  valuePerTile?: number;
  costPerTile?: number;
}

export interface ContractValueInput {
  // Value contributed by this contract. Falls back to reward, then amount.
  value?: number;
  reward?: number;
  amount?: number;
  // Contracts that are failed or expired contribute nothing.
  status?: string;
}

export interface CompanyValueInput {
  // Cash component. Accepts cash, money or company.cash.
  cash?: number;
  money?: number;
  company?: { cash?: number; debt?: number };
  // Resale component.
  vehicles?: readonly VehicleState[];
  registry?: VehicleRegistry;
  vehicleRegistry?: VehicleRegistry;
  resaleValue?: number;
  resale?: number;
  // Infrastructure component.
  infrastructure?: number | readonly InfrastructureValueInput[];
  infrastructureValue?: number;
  // Contract component.
  contracts?: number | readonly ContractValueInput[];
  contractValue?: number;
  // Debt component.
  debt?: number;
  loans?: readonly { balance?: number; principal?: number }[];
  // Optional override for the whole value.
  value?: number;
  override?: number;
}

export interface CompanyValueBreakdown {
  cash: number;
  resale: number;
  infrastructure: number;
  contracts: number;
  debt: number;
  total: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function nonNegative(value: unknown): number {
  return Math.max(0, finiteNumber(value));
}

function roundMoney(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function infrastructureValueOf(input: CompanyValueInput): number {
  if (input.infrastructureValue !== undefined) return finiteNumber(input.infrastructureValue);
  const infrastructure = input.infrastructure;
  if (infrastructure === undefined) return 0;
  if (typeof infrastructure === 'number') return finiteNumber(infrastructure);
  if (!Array.isArray(infrastructure)) return 0;
  let total = 0;
  for (const item of infrastructure) {
    if (!isRecord(item)) continue;
    const value = item.value ?? item.cost ?? item.amount;
    if (value !== undefined) {
      total += finiteNumber(value);
      continue;
    }
    const tiles = finiteNumber(item.tiles);
    const perTile = finiteNumber(item.valuePerTile ?? item.costPerTile);
    total += tiles * perTile;
  }
  return total;
}

function contractValueOf(input: CompanyValueInput): number {
  if (input.contractValue !== undefined) return finiteNumber(input.contractValue);
  const contracts = input.contracts;
  if (contracts === undefined) return 0;
  if (typeof contracts === 'number') return finiteNumber(contracts);
  if (!Array.isArray(contracts)) return 0;
  let total = 0;
  for (const item of contracts) {
    if (!isRecord(item)) continue;
    const status = typeof item.status === 'string' ? item.status.toLowerCase() : '';
    if (status === 'failed' || status === 'expired' || status === 'cancelled') continue;
    const value = item.value ?? item.reward ?? item.amount;
    total += finiteNumber(value);
  }
  return total;
}

function debtValueOf(input: CompanyValueInput): number {
  if (input.debt !== undefined) return nonNegative(input.debt);
  if (Array.isArray(input.loans)) {
    let total = 0;
    for (const loan of input.loans) {
      if (!isRecord(loan)) continue;
      total += nonNegative(loan.balance ?? loan.principal);
    }
    return total;
  }
  if (isRecord(input.company) && input.company.debt !== undefined) {
    return nonNegative(input.company.debt);
  }
  return 0;
}

function resaleValueOf(input: CompanyValueInput): number {
  if (input.resaleValue !== undefined) return finiteNumber(input.resaleValue);
  if (input.resale !== undefined) return finiteNumber(input.resale);
  if (!Array.isArray(input.vehicles)) return 0;
  const registry = input.registry ?? input.vehicleRegistry ?? FLEET_VEHICLE_REGISTRY;
  return fleetResaleValue(input.vehicles, registry);
}

function cashValueOf(input: CompanyValueInput): number {
  if (input.cash !== undefined) return finiteNumber(input.cash);
  if (input.money !== undefined) return finiteNumber(input.money);
  if (isRecord(input.company)) return finiteNumber(input.company.cash);
  return 0;
}

export function companyValueBreakdown(input: unknown): CompanyValueBreakdown {
  if (!isRecord(input) && typeof input !== 'number') {
    throw new Error('Company value input must be an object or a number.');
  }
  const normalized: CompanyValueInput =
    typeof input === 'number' ? { cash: input } : (input as CompanyValueInput);

  if (normalized.override !== undefined) {
    const value = finiteNumber(normalized.override);
    return { cash: value, resale: 0, infrastructure: 0, contracts: 0, debt: 0, total: value };
  }
  if (normalized.value !== undefined) {
    const value = finiteNumber(normalized.value);
    return { cash: value, resale: 0, infrastructure: 0, contracts: 0, debt: 0, total: value };
  }

  const cash = cashValueOf(normalized);
  const resale = resaleValueOf(normalized);
  const infrastructure = infrastructureValueOf(normalized);
  const contracts = contractValueOf(normalized);
  const debt = debtValueOf(normalized);
  const total = roundMoney(cash + resale + infrastructure + contracts - debt);
  return { cash, resale, infrastructure, contracts, debt, total };
}

export function calculateCompanyValue(input: unknown): number {
  return companyValueBreakdown(input).total;
}

export const computeCompanyValue = calculateCompanyValue;
export const getCompanyValue = calculateCompanyValue;
export const companyValue = calculateCompanyValue;

// Convenience for a live GameState. Infrastructure and contract values are not stored in
// GameState, so callers pass them through options.
export function companyValueFromState(
  state: GameState,
  options: Omit<CompanyValueInput, 'cash' | 'money' | 'vehicles' | 'company'> = {},
): number {
  if (!isRecord(state)) throw new Error('Company value state must be an object.');
  return calculateCompanyValue({
    cash: state.money,
    vehicles: state.vehicles,
    company: isRecord(state.company) ? { cash: state.company.cash, debt: state.company.debt } : undefined,
    ...options,
  });
}
