// Seeded town names and local flavor (TWN-002). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// Names come from the data pool in src/data/towns/names.ts. Selection is deterministic from a
// seed, keeps names unique (case-insensitive) and never picks a reserved industry, town kind,
// flavor title or company name. Flavor text is read from data entries, not hardcoded here.
//
// The selected identities live on the towns (TownState.name) and in the optional extra root
// field `townNames`:
//   { version: 1, towns: { [townId]: { townId, name, flavorId, tags } } }
// The v9 save validator keeps extra root fields, so saveGame/loadGame round-trip every name
// and flavor. Older saves without `townNames` get deterministic identities through
// ensureTownIdentity.

import { INDUSTRY_CATALOG } from '../../data/industries/catalog';
import { TOWN_TYPES, getTownType, type TownKind } from '../../data/towns';
import {
  TOWN_FLAVOR_DATA,
  TOWN_NAME_DATA,
  type TownFlavorDef,
  type TownNameEntry,
} from '../../data/towns/names';
import type { GameState, TownState } from '../types';

export const TOWN_NAME_RULES = Object.freeze({
  saveVersion: 1,
  maxNameLength: 32,
  companyNames: ['Tycoon Transport'] as readonly string[],
});

export interface TownIdentityAssignment {
  townId: number;
  name: string;
  flavorId: string;
  /** Tags copied from the flavor data entry. */
  tags: string[];
}

export interface TownNamesState {
  version: number;
  towns: Record<string, TownIdentityAssignment>;
}

export interface TownNamesSave {
  version: number;
  names: TownNamesState;
}

export type GameStateWithTownNames = GameState & { townNames?: TownNamesState };

export interface TownIdentityView {
  townId: number;
  kind: TownKind;
  name: string;
  flavorId: string;
  title: string;
  description: string;
  tags: string[];
}

export interface SelectTownNamesOptions {
  seed: number;
  count: number;
  /** Preferred kind per selection slot, in order. */
  kinds?: readonly TownKind[];
  /** Extra names to avoid, for example rival company names. */
  reserved?: Iterable<string>;
  /** Names already used by other towns. */
  existingNames?: Iterable<string>;
}

export interface AssignTownIdentityOptions {
  /** Optional explicit names, one per town in state.towns order. */
  names?: readonly string[];
  /** Seed for generated names and flavors. Default: state.seed. */
  seed?: number;
  /** Extra reserved names, for example rival company names. */
  reserved?: Iterable<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

function assertSeed(seed: number): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed) || !Number.isInteger(seed)) {
    throw new Error('Town name seed must be a whole number.');
  }
  return seed >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function requireTown(state: GameState, townId: number): TownState {
  if (!state || !Array.isArray(state.towns)) {
    throw new Error('Town names need a game state with towns.');
  }
  if (!Number.isInteger(townId) || townId < 1) {
    throw new Error('Town id must be a positive integer.');
  }
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

function flavorById(id: string): TownFlavorDef | undefined {
  return TOWN_FLAVOR_DATA.find((flavor) => flavor.id === id);
}

/**
 * Names a town may not use: every industry name, town kind name, flavor title, the built-in
 * company names, the live player company name and any extra reserved names.
 */
export function reservedTownNames(
  state?: Pick<GameState, 'company'>,
  extraReserved: Iterable<string> = [],
): Set<string> {
  const reserved = new Set<string>();
  const add = (name: string): void => {
    if (typeof name === 'string' && name.trim().length > 0) reserved.add(normalizeName(name));
  };
  for (const industry of INDUSTRY_CATALOG) add(industry.name);
  for (const type of TOWN_TYPES) add(type.name);
  for (const flavor of TOWN_FLAVOR_DATA) add(flavor.title);
  for (const companyName of TOWN_NAME_RULES.companyNames) add(companyName);
  if (state && state.company && typeof state.company.name === 'string') add(state.company.name);
  for (const name of extraReserved) add(name);
  return reserved;
}

/** True when a name is well formed, unique among existing names and not reserved. */
export function isTownNameAvailable(
  name: string,
  options: { reserved?: Iterable<string>; existingNames?: Iterable<string> } = {},
): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > TOWN_NAME_RULES.maxNameLength) return false;
  const reserved = reservedTownNames(undefined, options.reserved ?? []);
  if (reserved.has(normalizeName(trimmed))) return false;
  if (options.existingNames) {
    for (const existing of options.existingNames) {
      if (normalizeName(existing) === normalizeName(trimmed)) return false;
    }
  }
  return true;
}

/**
 * Pick unique town names from the data pool. The same options always give the same names.
 * Names suit each requested kind when possible and skip reserved and existing names.
 */
export function selectTownNames(options: SelectTownNamesOptions): string[] {
  if (!isRecord(options)) throw new Error('Town name selection options are missing.');
  if (!Number.isInteger(options.count) || options.count < 0) {
    throw new Error('Town name count must be a whole number that is zero or more.');
  }
  const seed = assertSeed(options.seed);
  if (options.kinds && options.kinds.length === 0 && options.count > 0) {
    throw new Error('Town name kinds must not be empty.');
  }
  const blocked = reservedTownNames(undefined, options.reserved ?? []);
  const used = new Set<string>();
  for (const existing of options.existingNames ?? []) {
    if (typeof existing === 'string') used.add(normalizeName(existing));
  }
  const rng = mulberry32((seed ^ 0x7f4a7c15) >>> 0);
  const result: string[] = [];
  for (let index = 0; index < options.count; index++) {
    const kind = options.kinds ? options.kinds[index % options.kinds.length] : undefined;
    const available = TOWN_NAME_DATA.filter((entry: TownNameEntry) => {
      const normalized = normalizeName(entry.name);
      return (
        entry.name.trim().length > 0 &&
        entry.name.trim().length <= TOWN_NAME_RULES.maxNameLength &&
        !blocked.has(normalized) &&
        !used.has(normalized)
      );
    });
    if (available.length === 0) {
      throw new Error('No town names are left for this selection.');
    }
    const preferred = kind
      ? available.filter((entry) => entry.kind === kind || entry.kind === 'any')
      : available;
    const pool = preferred.length > 0 ? preferred : available;
    const chosen = pool[Math.floor(rng() * pool.length)];
    used.add(normalizeName(chosen.name));
    result.push(chosen.name);
  }
  return result;
}

/**
 * Pick seeded local flavor entries for the given kinds. Entries suit the kind when possible;
 * ids stay unique while entries remain.
 */
export function selectTownFlavors(
  seed: number,
  kinds: readonly TownKind[],
  count = kinds.length,
): TownFlavorDef[] {
  const normalizedSeed = assertSeed(seed);
  if (!Number.isInteger(count) || count < 0) {
    throw new Error('Town flavor count must be a whole number that is zero or more.');
  }
  if (count > 0 && kinds.length === 0) {
    throw new Error('Town flavor kinds must not be empty.');
  }
  const rng = mulberry32((normalizedSeed ^ 0x51ed270b) >>> 0);
  const usedIds = new Set<string>();
  const result: TownFlavorDef[] = [];
  for (let index = 0; index < count; index++) {
    const kind = kinds[index % kinds.length];
    let pool = TOWN_FLAVOR_DATA.filter(
      (flavor) => flavor.kinds.includes(kind) && !usedIds.has(flavor.id),
    );
    if (pool.length === 0) {
      pool = TOWN_FLAVOR_DATA.filter((flavor) => !usedIds.has(flavor.id));
    }
    if (pool.length === 0) pool = TOWN_FLAVOR_DATA.slice();
    if (pool.length === 0) throw new Error('No town flavors are available.');
    const chosen = pool[Math.floor(rng() * pool.length)];
    usedIds.add(chosen.id);
    result.push(chosen);
  }
  return result;
}

/** Fresh names state with no towns. */
export function createTownNamesState(): TownNamesState {
  return { version: TOWN_NAME_RULES.saveVersion, towns: {} };
}

function flavorTags(flavor: TownFlavorDef): string[] {
  return [...flavor.tags];
}

// --- Save validation and helpers ---

/** Validate town names state. Returns one message per problem, or an empty list when valid. */
export function validateTownNamesState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town names state must be an object.'];
  if (raw.version !== TOWN_NAME_RULES.saveVersion) {
    errors.push(`Town names version must be ${TOWN_NAME_RULES.saveVersion}.`);
  }
  if (!isRecord(raw.towns)) {
    errors.push('Town names towns must be an object.');
    return errors;
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  const seenNames = new Map<string, string>();
  for (const [key, value] of Object.entries(raw.towns)) {
    const where = `Town identity ${key}`;
    if (!/^[1-9]\d*$/.test(key)) {
      errors.push(`${where}: key must be a positive town id.`);
      continue;
    }
    const townId = Number(key);
    if (knownTownIds && !knownTownIds.has(townId)) {
      errors.push(`${where}: unknown town id ${townId}.`);
    }
    if (!isRecord(value)) {
      errors.push(`${where}: must be an object.`);
      continue;
    }
    if (value.townId !== townId) {
      errors.push(`${where}: townId must match the key.`);
    }
    if (
      typeof value.name !== 'string' ||
      value.name.trim().length === 0 ||
      value.name.trim().length > TOWN_NAME_RULES.maxNameLength
    ) {
      errors.push(
        `${where}: name must be a non-empty string of at most ${TOWN_NAME_RULES.maxNameLength} characters.`,
      );
    } else {
      const normalized = normalizeName(value.name);
      const firstKey = seenNames.get(normalized);
      if (firstKey !== undefined) {
        errors.push(`${where}: name ${value.name} is not unique (also used by town ${firstKey}).`);
      } else {
        seenNames.set(normalized, key);
      }
    }
    if (typeof value.flavorId !== 'string' || !flavorById(value.flavorId)) {
      errors.push(`${where}: unknown flavor id ${String(value.flavorId)}.`);
    }
    if (
      !Array.isArray(value.tags) ||
      value.tags.some((tag) => typeof tag !== 'string' || tag.length === 0)
    ) {
      errors.push(`${where}: tags must be a list of non-empty strings.`);
    }
  }
  return errors;
}

/** Read the names state on a game state, creating an empty one when missing or invalid. */
export function getTownNames(state: GameState): TownNamesState {
  if (!isRecord(state)) throw new Error('Town names need a game state.');
  const holder = state as GameStateWithTownNames;
  if (holder.townNames !== undefined) {
    const errors = validateTownNamesState(holder.townNames);
    if (errors.length === 0) return holder.townNames;
  }
  const fresh = createTownNamesState();
  holder.townNames = fresh;
  return fresh;
}

function buildAssignment(town: TownState, flavor: TownFlavorDef): TownIdentityAssignment {
  return {
    townId: town.id,
    name: town.name,
    flavorId: flavor.id,
    tags: flavorTags(flavor),
  };
}

/**
 * Ensure every town has a saved identity assignment. Existing town names are kept when they
 * are available; missing names are picked deterministically from the data pool. Flavors are
 * selected from data by seed and town kind. This upgrades older saves without the field.
 */
export function ensureTownIdentity(state: GameState): TownNamesState {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town names need a game state with towns.');
  }
  const names = getTownNames(state);
  const reserved = reservedTownNames(state);
  const used = new Set<string>();
  for (const assignment of Object.values(names.towns)) used.add(normalizeName(assignment.name));
  const seed = assertSeed(typeof state.seed === 'number' ? state.seed : 0);
  for (const town of state.towns) {
    const key = String(town.id);
    if (names.towns[key]) {
      if (town.name !== names.towns[key].name) town.name = names.towns[key].name;
      continue;
    }
    const existing = typeof town.name === 'string' ? town.name.trim() : '';
    const canKeep =
      existing.length > 0 &&
      existing.length <= TOWN_NAME_RULES.maxNameLength &&
      !reserved.has(normalizeName(existing)) &&
      !used.has(normalizeName(existing));
    let chosenName = existing;
    if (!canKeep) {
      const kind = getTownType(town.kind).id;
      chosenName = selectTownNames({
        seed: (seed ^ Math.imul(town.id, 0x9e3779b9)) >>> 0,
        count: 1,
        kinds: [kind],
        reserved,
        existingNames: used,
      })[0];
    }
    const flavor = selectTownFlavors(
      (seed ^ Math.imul(town.id, 0x85ebca6b)) >>> 0,
      [getTownType(town.kind).id],
      1,
    )[0];
    used.add(normalizeName(chosenName));
    town.name = chosenName;
    names.towns[key] = buildAssignment(town, flavor);
  }
  return names;
}

/**
 * Assign seeded unique names and data-driven flavors to every town. Names update
 * state.towns[*].name and the assignments live in state.townNames.
 */
export function assignTownIdentity(
  state: GameState,
  options: AssignTownIdentityOptions = {},
): TownNamesState {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town names need a game state with towns.');
  }
  const seed = assertSeed(options.seed ?? (typeof state.seed === 'number' ? state.seed : 0));
  const extraReserved = [...(options.reserved ?? [])];
  const kinds = state.towns.map((town) => getTownType(town.kind).id);
  let names: readonly string[];
  if (options.names !== undefined) {
    if (!Array.isArray(options.names)) throw new Error('Town names must be a list.');
    if (options.names.length !== state.towns.length) {
      throw new Error(
        `Town names must have one name per town (${state.towns.length}), got ${options.names.length}.`,
      );
    }
    const reserved = reservedTownNames(state, extraReserved);
    const seen = new Set<string>();
    for (const name of options.names) {
      if (typeof name !== 'string') throw new Error('Each town name must be a string.');
      const trimmed = name.trim();
      if (trimmed.length === 0 || trimmed.length > TOWN_NAME_RULES.maxNameLength) {
        throw new Error(
          `Town name must be 1 to ${TOWN_NAME_RULES.maxNameLength} characters long.`,
        );
      }
      if (trimmed !== name) throw new Error('Town names must not have leading or trailing spaces.');
      const normalized = normalizeName(trimmed);
      if (reserved.has(normalized)) {
        throw new Error(`Town name ${name} collides with an industry or company name.`);
      }
      if (seen.has(normalized)) {
        throw new Error(`Town name ${name} is not unique.`);
      }
      seen.add(normalized);
    }
    names = options.names;
  } else {
    names = selectTownNames({
      seed,
      count: state.towns.length,
      kinds,
      reserved: [...reservedTownNames(state, extraReserved)],
    });
  }

  const flavors = selectTownFlavors(
    (seed ^ 0x9e3779b9) >>> 0,
    kinds,
    state.towns.length,
  );
  const next: TownNamesState = createTownNamesState();
  for (let index = 0; index < state.towns.length; index++) {
    const town = state.towns[index];
    town.name = names[index];
    next.towns[String(town.id)] = {
      townId: town.id,
      name: town.name,
      flavorId: flavors[index].id,
      tags: flavorTags(flavors[index]),
    };
  }
  (state as GameStateWithTownNames).townNames = next;
  return next;
}

/** Plain view of a town's name and local flavor, ready for the UI. */
export function townIdentityView(state: GameState, townId: number): TownIdentityView {
  const town = requireTown(state, townId);
  const names = ensureTownIdentity(state);
  const assignment = names.towns[String(town.id)];
  const flavor = flavorById(assignment.flavorId);
  if (!flavor) {
    throw new Error(`Unknown town flavor id: ${assignment.flavorId}.`);
  }
  return {
    townId: town.id,
    kind: town.kind,
    name: town.name,
    flavorId: flavor.id,
    title: flavor.title,
    description: flavor.description,
    tags: [...flavor.tags],
  };
}

/** Versioned plain JSON save of the town names and flavor state. */
export function saveTownNames(state: GameState): TownNamesSave {
  const names = ensureTownIdentity(state);
  const errors = validateTownNamesState(names, state.towns);
  if (errors.length > 0) throw new Error(`Cannot save town names: ${errors.join(' ')}`);
  return {
    version: TOWN_NAME_RULES.saveVersion,
    names: clonePlain(names),
  };
}

/** Load a versioned town names save onto a game state and apply names to its towns. */
export function loadTownNames(state: GameState, raw: unknown): TownNamesState {
  if (!isRecord(raw)) throw new Error('Town names save must be an object.');
  if (raw.version !== TOWN_NAME_RULES.saveVersion) {
    throw new Error(`Unsupported town names save version: ${String(raw.version)}.`);
  }
  const errors = validateTownNamesState(raw.names, state.towns);
  if (errors.length > 0) throw new Error(`Invalid town names save: ${errors.join(' ')}`);
  const names = clonePlain(raw.names as TownNamesState);
  for (const town of state.towns) {
    const assignment = names.towns[String(town.id)];
    if (assignment) town.name = assignment.name;
  }
  (state as GameStateWithTownNames).townNames = names;
  return names;
}
