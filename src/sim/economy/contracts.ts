// Contracts and delivery goals for the economy lane. Plain TypeScript, no Three.js.
//
// A contract is accepted on a game day, tracks progress from delivery events, and ends
// in one of two ways:
// - complete: the goal reaches its amount. The reward is paid once and the contract ID
//   and optional vehicle type ID are added to the unlock state.
// - failed: the deadline passes before the goal is met. The contract expires cleanly with
//   no reward and no unlock. A failed contract can be accepted again later.
//
// Contract state is plain JSON and saves with the game. All functions return new state
// and never change their input.

import type { TransportKind } from '../../data/vehicles/types';
import {
  CONTRACT_DEFINITIONS,
  type ContractDefinition,
  type ContractGoal,
} from '../../data/economy/contracts';
import type { GameState } from '../types';
import { recordContractReward } from './ledger';
import { completeContract, grantVehicleType } from '../unlocks/state';

export const CONTRACT_STATE_VERSION = 1;

export interface ActiveContract {
  id: string;
  acceptedDay: number;
  deadlineDay: number;
  delivered: number;
}

export interface ContractState {
  version: number;
  active: ActiveContract[];
  completed: string[];
  failed: string[];
}

export interface ContractDelivery {
  cargoId?: string | null;
  units: number;
  transport?: TransportKind | null;
  // Number of deliveries in this event for sea_deliveries goals. Defaults to 1.
  deliveries?: number;
}

export type ContractEvent =
  | { type: 'contract_accepted'; contractId: string; day: number; deadlineDay: number }
  | { type: 'contract_progress'; contractId: string; day: number; delivered: number; amount: number }
  | { type: 'contract_completed'; contractId: string; day: number; reward: number; unlock: string | null }
  | { type: 'contract_failed'; contractId: string; day: number };

export interface ContractCompletion {
  contractId: string;
  reward: number;
  unlock: string | null;
}

export interface ContractResult {
  state: ContractState;
  events: ContractEvent[];
  completed: ContractCompletion[];
}

// ECO-014: live contract state lives on the game state as an optional root field until a save
// schema card promotes it. JSON saves keep extra root fields, so contracts round-trip through
// saveGame/loadGame, and older saves load without the field.
declare module '../types' {
  interface GameState {
    contracts?: ContractState;
  }
}

export function createContractState(): ContractState {
  return { version: CONTRACT_STATE_VERSION, active: [], completed: [], failed: [] };
}

export function cloneContractState(state: ContractState): ContractState {
  return {
    version: CONTRACT_STATE_VERSION,
    active: state.active.map((contract) => ({ ...contract })),
    completed: [...state.completed],
    failed: [...state.failed],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isIdString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function uniqueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen: string[] = [];
  for (const item of value) {
    if (isIdString(item) && !seen.includes(item)) seen.push(item);
  }
  return seen;
}

// Clean a saved or untrusted contract state. Bad fields fall back to an empty state.
export function normalizeContractState(raw: unknown): ContractState {
  if (!isRecord(raw)) return createContractState();
  const completed = uniqueIds(raw.completed);
  const failed = uniqueIds(raw.failed).filter((id) => !completed.includes(id));
  const active: ActiveContract[] = [];
  if (Array.isArray(raw.active)) {
    for (const item of raw.active) {
      if (!isRecord(item)) continue;
      const id = item.id;
      const acceptedDay = item.acceptedDay;
      const deadlineDay = item.deadlineDay;
      const delivered = item.delivered;
      if (!isIdString(id)) continue;
      if (!isNonNegativeInt(acceptedDay) || !isNonNegativeInt(deadlineDay)) continue;
      if (!isNonNegativeInt(delivered)) continue;
      if (deadlineDay < acceptedDay) continue;
      if (completed.includes(id) || failed.includes(id)) continue;
      if (active.some((contract) => contract.id === id)) continue;
      active.push({ id, acceptedDay, deadlineDay, delivered });
    }
  }
  return { version: CONTRACT_STATE_VERSION, active, completed, failed };
}

export function serializeContractState(state: ContractState): ContractState {
  return normalizeContractState(state);
}

export function parseContractState(raw: unknown): ContractState {
  if (typeof raw === 'string') {
    try {
      return normalizeContractState(JSON.parse(raw));
    } catch {
      return createContractState();
    }
  }
  return normalizeContractState(raw);
}

export function saveContractState(state: ContractState): string {
  return JSON.stringify(serializeContractState(state));
}

export function getActiveContract(state: ContractState, contractId: string): ActiveContract | null {
  const found = state.active.find((contract) => contract.id === contractId);
  return found ? { ...found } : null;
}

export function isContractCompleted(state: ContractState, contractId: string): boolean {
  return state.completed.includes(contractId);
}

export function isContractFailed(state: ContractState, contractId: string): boolean {
  return state.failed.includes(contractId);
}

function findDefinition(
  contractId: string,
  definitions: readonly ContractDefinition[],
): ContractDefinition {
  const definition = definitions.find((contract) => contract.id === contractId);
  if (!definition) throw new Error(`Unknown contract: ${contractId}`);
  return definition;
}

function requireDay(day: number, label: string): void {
  if (!isNonNegativeInt(day)) throw new Error(`${label} must be a non-negative integer.`);
}

// Accept a ready contract. Completed contracts cannot be accepted again. A failed contract
// can be accepted again and leaves the failed list.
export function acceptContract(
  state: ContractState,
  contractId: string,
  day: number,
  definitions: readonly ContractDefinition[] = CONTRACT_DEFINITIONS,
): { state: ContractState; event: ContractEvent } {
  requireDay(day, 'Contract acceptance day');
  const definition = findDefinition(contractId, definitions);
  if (state.completed.includes(contractId)) {
    throw new Error(`Contract ${contractId} is already completed.`);
  }
  if (state.active.some((contract) => contract.id === contractId)) {
    throw new Error(`Contract ${contractId} is already active.`);
  }
  const next = cloneContractState(state);
  next.failed = next.failed.filter((id) => id !== contractId);
  const deadlineDay = day + definition.deadlineDays;
  next.active.push({ id: contractId, acceptedDay: day, deadlineDay, delivered: 0 });
  return {
    state: next,
    event: { type: 'contract_accepted', contractId, day, deadlineDay },
  };
}

function progressFor(definition: ContractDefinition, delivery: ContractDelivery): number {
  if (definition.goal === 'cargo') {
    return delivery.cargoId === definition.cargo ? delivery.units : 0;
  }
  if (definition.goal === 'rail_units') {
    return delivery.transport === 'train' ? delivery.units : 0;
  }
  return delivery.transport === 'boat' ? delivery.deliveries ?? 1 : 0;
}

// Record one delivery event against every active contract. Contracts that reach their
// amount complete in this call. Progress never goes past the contract amount.
export function recordContractProgress(
  state: ContractState,
  delivery: ContractDelivery,
  day: number,
  definitions: readonly ContractDefinition[] = CONTRACT_DEFINITIONS,
): ContractResult {
  requireDay(day, 'Contract progress day');
  if (!Number.isFinite(delivery.units) || delivery.units < 0) {
    throw new Error('Delivery units must be a non-negative finite number.');
  }
  if (delivery.deliveries !== undefined && (!Number.isFinite(delivery.deliveries) || delivery.deliveries < 0)) {
    throw new Error('Delivery count must be a non-negative finite number.');
  }
  const next = cloneContractState(state);
  const events: ContractEvent[] = [];
  const completed: ContractCompletion[] = [];
  const remaining: ActiveContract[] = [];

  for (const contract of next.active) {
    const definition = definitions.find((item) => item.id === contract.id);
    if (!definition) {
      remaining.push(contract);
      continue;
    }
    const gain = progressFor(definition, delivery);
    if (gain <= 0) {
      remaining.push(contract);
      continue;
    }
    const delivered = Math.min(definition.amount, contract.delivered + gain);
    contract.delivered = delivered;
    events.push({
      type: 'contract_progress',
      contractId: contract.id,
      day,
      delivered,
      amount: definition.amount,
    });
    if (delivered >= definition.amount) {
      next.completed.push(contract.id);
      completed.push({ contractId: contract.id, reward: definition.reward, unlock: definition.unlock });
      events.push({
        type: 'contract_completed',
        contractId: contract.id,
        day,
        reward: definition.reward,
        unlock: definition.unlock,
      });
    } else {
      remaining.push(contract);
    }
  }
  next.active = remaining;
  return { state: next, events, completed };
}

// Expire active contracts whose deadline has passed. A contract is valid through its
// deadline day and fails on the next day.
export function expireContracts(state: ContractState, day: number): ContractResult {
  requireDay(day, 'Contract expiry day');
  const next = cloneContractState(state);
  const events: ContractEvent[] = [];
  const remaining: ActiveContract[] = [];
  for (const contract of next.active) {
    if (day > contract.deadlineDay) {
      if (!next.failed.includes(contract.id)) next.failed.push(contract.id);
      events.push({ type: 'contract_failed', contractId: contract.id, day });
    } else {
      remaining.push(contract);
    }
  }
  next.active = remaining;
  return { state: next, events, completed: [] };
}

export const advanceContracts = expireContracts;

// Pay rewards and add unlocks for completed contracts. Mutates the game state through the
// ledger and unlock helpers, the same way other economy actions do. A contract id that is
// already in unlocks.completedContracts never pays a second ledger row.
export function applyContractCompletions(
  gameState: GameState,
  completions: readonly ContractCompletion[],
): void {
  for (const completion of completions) {
    const alreadyCompleted = gameState.unlocks.completedContracts.includes(completion.contractId);
    if (!alreadyCompleted && completion.reward > 0) {
      recordContractReward(gameState, {
        amount: completion.reward,
        note: `Contract reward: ${completion.contractId}`,
      });
    }
    gameState.unlocks = completeContract(gameState.unlocks, completion.contractId);
    if (completion.unlock !== null) {
      gameState.unlocks = grantVehicleType(gameState.unlocks, completion.unlock);
    }
  }
}

// Apply only the completed events from a progress or expiry result.
export function applyContractEvents(gameState: GameState, events: readonly ContractEvent[]): void {
  const completions: ContractCompletion[] = [];
  for (const event of events) {
    if (event.type === 'contract_completed') {
      completions.push({ contractId: event.contractId, reward: event.reward, unlock: event.unlock });
    }
  }
  applyContractCompletions(gameState, completions);
}

export function contractGoalLabel(goal: ContractGoal): string {
  if (goal === 'cargo') return 'Deliver cargo';
  if (goal === 'rail_units') return 'Rail units';
  return 'Sea deliveries';
}

// --- Live game wiring (ECO-014) ---

// The part of a live game state the offer helpers read and update. GameState satisfies it:
// day is the live game day and contracts is the optional ECO-014 root field.
export interface ContractStateCarrier {
  day: number;
  contracts?: ContractState;
}

// Read the contract state off a game state without changing it. Missing or invalid values
// become an empty contract state.
export function getGameContractState(state: ContractStateCarrier): ContractState {
  return normalizeContractState(state.contracts);
}

// Normalize and store the contract state on the game state, creating it on first use.
export function ensureGameContractState(state: ContractStateCarrier): ContractState {
  const next = normalizeContractState(state.contracts);
  state.contracts = next;
  return next;
}

// Accept an offer on the live game day. A failed contract can be retried; completed or active
// contracts throw the same errors as acceptContract. A rejected acceptance leaves the game
// state untouched, so a failed click never creates or normalizes state.contracts.
export function acceptGameContract(
  state: ContractStateCarrier,
  contractId: string,
  definitions: readonly ContractDefinition[] = CONTRACT_DEFINITIONS,
): ContractEvent {
  const current = normalizeContractState(state.contracts);
  const result = acceptContract(current, contractId, state.day, definitions);
  state.contracts = result.state;
  return result.event;
}

// One cargo sale at a live stop. Sales are added per cargo id before contracts advance.
export interface LiveContractSale {
  cargoId: string;
  amount: number;
}

export interface LiveContractDelivery {
  transport?: TransportKind | null;
  sales: readonly LiveContractSale[];
  day?: number;
}

// Advance every active contract from one live delivery stop service.
// - Each cargo type sold counts its units toward matching cargo goals and train rail_units goals.
// - A boat stop service that sells cargo counts one sea delivery for the visit, not one per cargo.
// - Completed contracts pay one contract_reward ledger row and add the contract id through
//   applyContractCompletions; a completed contract never completes or pays again.
export function recordLiveContractDelivery(
  state: GameState,
  delivery: LiveContractDelivery,
  definitions: readonly ContractDefinition[] = CONTRACT_DEFINITIONS,
): ContractResult {
  if (!isRecord(delivery)) throw new Error('Live contract delivery must be an object.');
  const day = delivery.day ?? state.day;
  let contracts = normalizeContractState(state.contracts);
  const result: ContractResult = { state: contracts, events: [], completed: [] };
  // No active contracts: leave the game state untouched (no empty contracts field write).
  if (contracts.active.length === 0) return result;
  state.contracts = contracts;

  const byCargo = new Map<string, number>();
  if (Array.isArray(delivery.sales)) {
    for (const sale of delivery.sales) {
      if (!isRecord(sale)) continue;
      const cargoId = sale.cargoId;
      const amount = sale.amount;
      if (!isIdString(cargoId) || !/^[a-z][a-z0-9_]*$/.test(cargoId)) continue;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) continue;
      byCargo.set(cargoId, (byCargo.get(cargoId) ?? 0) + amount);
    }
  }

  const applyStep = (deliveryEvent: ContractDelivery): void => {
    const step = recordContractProgress(contracts, deliveryEvent, day, definitions);
    contracts = step.state;
    state.contracts = contracts;
    result.state = contracts;
    result.events.push(...step.events);
    result.completed.push(...step.completed);
    if (step.completed.length > 0) applyContractCompletions(state, step.completed);
  };

  for (const [cargoId, units] of byCargo) {
    // deliveries: 0 keeps sea_deliveries goals out of the per-cargo pass.
    applyStep({ cargoId, units, transport: delivery.transport ?? null, deliveries: 0 });
  }
  if (delivery.transport === 'boat' && byCargo.size > 0) {
    applyStep({ cargoId: null, units: 0, transport: 'boat', deliveries: 1 });
  }
  return result;
}

// Expire active contracts whose deadline passed on the live game day. Failed contracts stay
// in the failed list so the panel can offer a retry, and pay nothing.
export function expireLiveContracts(state: GameState, day: number = state.day): ContractResult {
  const current = normalizeContractState(state.contracts);
  const result = expireContracts(current, day);
  // No active contracts: keep the day-rollover path write-free when nothing can expire.
  if (current.active.length === 0) return result;
  state.contracts = result.state;
  return result;
}
