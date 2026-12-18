// Industry events (CRG-006). Plain TypeScript, no Three.js.
// All state is plain JSON data.
//
// An industry event world tracks live industry instances and the notices their changes
// emit. Industries can expand (larger stores and catchment), shrink, open, close and
// change recipes. Stock is trimmed when an industry shrinks, closed industries empty
// their stores, and every change pushes a notice with its day. Advancement is
// deterministic: the same seed, industries and day count produce the same notices.
//
// Events are simulation state only. They do not move money; payment is CRG-010.

import { getIndustry, getRecipe, type IndustryTypeDef } from '../../data/industries/catalog';
import { createRngState, isRngState, type RngState } from '../rng';

export const INDUSTRY_EVENT_SAVE_VERSION = 1;

export type IndustryEventKind = 'open' | 'close' | 'expand' | 'shrink' | 'recipes';

export interface IndustryEventSeed {
  id: string;
  typeId: string;
  open?: boolean;
  recipeIds?: readonly string[];
  stock?: Record<string, number>;
  inputStock?: Record<string, number>;
  outputCap?: number;
  inputCap?: number;
  catchmentRadius?: number;
  cooldownUntil?: number;
}

export interface IndustryEventIndustry {
  id: string;
  typeId: string;
  open: boolean;
  recipeIds: readonly string[];
  stock: Record<string, number>;
  inputStock: Record<string, number>;
  outputCap: number;
  inputCap: number;
  catchmentRadius: number;
  cooldownUntil: number;
}

export interface IndustryNotice {
  atDay: number;
  kind: IndustryEventKind;
  industryId: string;
  message: string;
}

export interface IndustryEventWorld {
  rng: RngState;
  day: number;
  industries: IndustryEventIndustry[];
  notices: IndustryNotice[];
}

export interface CreateIndustryEventOptions {
  seed?: number;
  day?: number;
}

export interface IndustryEvent {
  kind: IndustryEventKind;
  industryId: string;
  payload?: Record<string, unknown>;
}

export interface IndustryEventSave {
  version: typeof INDUSTRY_EVENT_SAVE_VERSION;
  rng: RngState;
  day: number;
  industries: IndustryEventIndustry[];
  notices: IndustryNotice[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function cloneStock(stock: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(stock)) {
    if (value > 0) out[key] = value;
  }
  return out;
}

function defaultCaps(industry: IndustryTypeDef): { outputCap: number; inputCap: number; catchmentRadius: number } {
  return {
    outputCap: industry.storage.outputCap,
    inputCap: industry.storage.inputCap,
    catchmentRadius: 4,
  };
}

function normalizeIndustry(seed: IndustryEventSeed): IndustryEventIndustry {
  if (!isRecord(seed) || typeof seed.id !== 'string' || seed.id.length === 0) {
    throw new Error('Industry event seed needs an id.');
  }
  if (typeof seed.typeId !== 'string' || seed.typeId.length === 0) {
    throw new Error(`Industry ${seed.id} needs a typeId.`);
  }
  const industry = getIndustry(seed.typeId);
  const caps = defaultCaps(industry);
  const outputCap = seed.outputCap === undefined ? caps.outputCap : seed.outputCap;
  const inputCap = seed.inputCap === undefined ? caps.inputCap : seed.inputCap;
  const catchmentRadius = seed.catchmentRadius === undefined ? caps.catchmentRadius : seed.catchmentRadius;
  if (!isNonNegativeInt(outputCap)) throw new Error(`Industry ${seed.id} outputCap must be a non-negative integer.`);
  if (!isNonNegativeInt(inputCap)) throw new Error(`Industry ${seed.id} inputCap must be a non-negative integer.`);
  if (!isNonNegativeInt(catchmentRadius)) throw new Error(`Industry ${seed.id} catchmentRadius must be a non-negative integer.`);
  const open = seed.open === undefined ? true : Boolean(seed.open);
  const recipeIds = seed.recipeIds === undefined ? [...industry.recipeIds] : [...seed.recipeIds];
  const stock = cloneStock(seed.stock ?? {});
  const inputStock = cloneStock(seed.inputStock ?? {});
  for (const cargoId of Object.keys(stock)) {
    if (stock[cargoId]! > outputCap) throw new Error(`Industry ${seed.id} stock for ${cargoId} is above its cap.`);
  }
  for (const cargoId of Object.keys(inputStock)) {
    if (inputStock[cargoId]! > inputCap) throw new Error(`Industry ${seed.id} input stock for ${cargoId} is above its cap.`);
  }
  return {
    id: seed.id,
    typeId: seed.typeId,
    open,
    recipeIds: Object.freeze(recipeIds),
    stock,
    inputStock,
    outputCap,
    inputCap,
    catchmentRadius,
    cooldownUntil: seed.cooldownUntil === undefined ? 0 : seed.cooldownUntil,
  };
}

export function createIndustryEventWorld(
  industries: readonly IndustryEventSeed[],
  options: CreateIndustryEventOptions = {},
): IndustryEventWorld {
  if (!Array.isArray(industries)) throw new Error('Industry event industries must be a list.');
  const seen = new Set<string>();
  const normalized: IndustryEventIndustry[] = [];
  for (const seed of industries) {
    const industry = normalizeIndustry(seed);
    if (seen.has(industry.id)) throw new Error(`Duplicate industry id: ${industry.id}.`);
    seen.add(industry.id);
    normalized.push(industry);
  }
  normalized.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seed = options.seed === undefined ? 0 : options.seed;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) throw new Error('Industry event seed must be a finite number.');
  const day = options.day === undefined ? 0 : options.day;
  if (!isNonNegativeInt(day)) throw new Error('Industry event day must be a non-negative integer.');
  return {
    rng: createRngState(seed),
    day,
    industries: normalized,
    notices: [],
  };
}

function findIndustry(world: IndustryEventWorld, industryId: string): IndustryEventIndustry {
  const industry = world.industries.find((item) => item.id === industryId);
  if (!industry) throw new Error(`Unknown industry: ${industryId}.`);
  return industry;
}

function pushNotice(world: IndustryEventWorld, kind: IndustryEventKind, industryId: string, message: string): IndustryNotice {
  const notice: IndustryNotice = { atDay: world.day, kind, industryId, message };
  world.notices.push(notice);
  return notice;
}

export function expandIndustry(
  world: IndustryEventWorld,
  industryId: string,
  factor = 1.25,
): IndustryNotice {
  const industry = findIndustry(world, industryId);
  if (!industry.open) throw new Error(`Cannot expand closed industry: ${industryId}.`);
  const outputCap = Math.max(1, Math.ceil(industry.outputCap * factor));
  const inputCap = Math.max(1, Math.ceil(industry.inputCap * factor));
  const catchmentRadius = industry.catchmentRadius + 1;
  industry.outputCap = outputCap;
  industry.inputCap = inputCap;
  industry.catchmentRadius = catchmentRadius;
  industry.cooldownUntil = world.day + 7;
  return pushNotice(world, 'expand', industryId, `${industry.typeId} expanded: stores and catchment grew.`);
}

export function shrinkIndustry(
  world: IndustryEventWorld,
  industryId: string,
  factor = 0.8,
): IndustryNotice {
  const industry = findIndustry(world, industryId);
  if (!industry.open) throw new Error(`Cannot shrink closed industry: ${industryId}.`);
  const outputCap = Math.max(1, Math.floor(industry.outputCap * factor));
  const inputCap = Math.max(1, Math.floor(industry.inputCap * factor));
  industry.outputCap = outputCap;
  industry.inputCap = inputCap;
  industry.catchmentRadius = Math.max(1, industry.catchmentRadius - 1);
  for (const cargoId of Object.keys(industry.stock)) {
    if (industry.stock[cargoId]! > outputCap) industry.stock[cargoId] = outputCap;
    if (industry.stock[cargoId] === 0) delete industry.stock[cargoId];
  }
  for (const cargoId of Object.keys(industry.inputStock)) {
    if (industry.inputStock[cargoId]! > inputCap) industry.inputStock[cargoId] = inputCap;
    if (industry.inputStock[cargoId] === 0) delete industry.inputStock[cargoId];
  }
  industry.cooldownUntil = world.day + 7;
  return pushNotice(world, 'shrink', industryId, `${industry.typeId} shrank: stores and catchment fell.`);
}

export function openIndustry(
  world: IndustryEventWorld,
  seed: IndustryEventSeed,
): IndustryNotice {
  const industry = normalizeIndustry(seed);
  if (world.industries.some((item) => item.id === industry.id)) {
    throw new Error(`Industry already exists: ${industry.id}.`);
  }
  industry.open = true;
  world.industries.push(industry);
  world.industries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return pushNotice(world, 'open', industry.id, `${industry.typeId} opened.`);
}

export function closeIndustry(world: IndustryEventWorld, industryId: string): IndustryNotice {
  const industry = findIndustry(world, industryId);
  if (!industry.open) throw new Error(`Industry is already closed: ${industryId}.`);
  industry.open = false;
  industry.stock = {};
  industry.inputStock = {};
  industry.cooldownUntil = world.day + 14;
  return pushNotice(world, 'close', industryId, `${industry.typeId} closed.`);
}

export function changeIndustryRecipes(
  world: IndustryEventWorld,
  industryId: string,
  recipeIds: readonly string[],
): IndustryNotice {
  const industry = findIndustry(world, industryId);
  if (!industry.open) throw new Error(`Cannot change recipes of closed industry: ${industryId}.`);
  if (!Array.isArray(recipeIds) || recipeIds.length === 0) {
    throw new Error(`Industry ${industryId} needs at least one recipe.`);
  }
  for (const recipeId of recipeIds) {
    getRecipe(recipeId);
  }
  industry.recipeIds = Object.freeze([...recipeIds]);
  return pushNotice(world, 'recipes', industryId, `${industry.typeId} recipes changed.`);
}

export function applyIndustryEvent(world: IndustryEventWorld, event: IndustryEvent): IndustryNotice {
  switch (event.kind) {
    case 'expand':
      return expandIndustry(world, event.industryId);
    case 'close':
      return closeIndustry(world, event.industryId);
    case 'shrink':
      return shrinkIndustry(world, event.industryId);
    case 'open': {
      if (!event.payload || typeof event.payload !== 'object') {
        throw new Error('Open event needs an industry seed payload.');
      }
      return openIndustry(world, event.payload as unknown as IndustryEventSeed);
    }
    case 'recipes': {
      const recipeIds = event.payload?.recipeIds;
      if (!Array.isArray(recipeIds)) throw new Error('Recipes event needs recipeIds.');
      return changeIndustryRecipes(world, event.industryId, recipeIds as string[]);
    }
    default:
      throw new Error(`Unknown industry event kind: ${String(event.kind)}.`);
  }
}

/**
 * Advance the industry event world by whole days. Industries expand when their stores
 * are full, shrink when a processor has empty inputs, and new industries open on a
 * fixed schedule. The returned notices are the events emitted during this advance.
 */
export function advanceIndustryEvents(world: IndustryEventWorld, days = 1): IndustryNotice[] {
  if (!isNonNegativeInt(days)) throw new Error('Industry event days must be a whole number that is zero or more.');
  const emitted: IndustryNotice[] = [];
  for (let i = 0; i < days; i++) {
    world.day += 1;
    const candidates = [...world.industries]
      .filter((industry) => industry.open && world.day >= industry.cooldownUntil)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const industry of candidates) {
      const full = industry.outputCap > 0 && Object.values(industry.stock).some((amount) => amount >= industry.outputCap);
      const emptyInput = industry.inputCap > 0 && Object.keys(industry.inputStock).length === 0 && industry.recipeIds.length > 0;
      if (full) {
        emitted.push(expandIndustry(world, industry.id));
      } else if (emptyInput) {
        emitted.push(shrinkIndustry(world, industry.id));
      }
    }
    // Open a new industry every 14 days if fewer than twice the starting count.
    if (world.day % 14 === 0) {
      const startingCount = Math.max(1, Math.floor(world.industries.length / 2) || 1);
      if (world.industries.length < startingCount * 2) {
        const template = world.industries.find((item) => item.open);
        if (template) {
          const newId = `${template.id}-open-${world.day}`;
          if (!world.industries.some((item) => item.id === newId)) {
            emitted.push(
              openIndustry(world, {
                id: newId,
                typeId: template.typeId,
                outputCap: template.outputCap,
                inputCap: template.inputCap,
                catchmentRadius: template.catchmentRadius,
              }),
            );
          }
        }
      }
    }
  }
  return emitted;
}

export function industryEventNotices(world: IndustryEventWorld): IndustryNotice[] {
  return [...world.notices];
}

// --- save / load ---

function validateIndustry(raw: unknown, prefix: string): IndustryEventIndustry {
  if (!isRecord(raw)) throw new Error(`${prefix} industry must be an object.`);
  if (typeof raw.id !== 'string' || raw.id.length === 0) throw new Error(`${prefix} industry id is required.`);
  if (typeof raw.typeId !== 'string' || raw.typeId.length === 0) throw new Error(`${prefix} industry typeId is required.`);
  const industryType = getIndustry(raw.typeId);
  const open = raw.open;
  if (typeof open !== 'boolean') throw new Error(`${prefix} industry ${raw.id} open must be a boolean.`);
  if (!Array.isArray(raw.recipeIds) || raw.recipeIds.length === 0) {
    throw new Error(`${prefix} industry ${raw.id} needs recipes.`);
  }
  const recipeIds = [...raw.recipeIds].map(String);
  const stock = isRecord(raw.stock) ? raw.stock : null;
  if (!stock) throw new Error(`${prefix} industry ${raw.id} stock must be an object.`);
  const cleanStock: Record<string, number> = {};
  for (const [cargoId, amount] of Object.entries(stock)) {
    if (!isNonNegativeInt(amount)) throw new Error(`${prefix} industry ${raw.id} stock ${cargoId} must be a non-negative integer.`);
    if (amount > 0) cleanStock[cargoId] = amount;
  }
  const inputStockRaw = isRecord(raw.inputStock) ? raw.inputStock : null;
  if (!inputStockRaw) throw new Error(`${prefix} industry ${raw.id} inputStock must be an object.`);
  const cleanInput: Record<string, number> = {};
  for (const [cargoId, amount] of Object.entries(inputStockRaw)) {
    if (!isNonNegativeInt(amount)) throw new Error(`${prefix} industry ${raw.id} input stock ${cargoId} must be a non-negative integer.`);
    if (amount > 0) cleanInput[cargoId] = amount;
  }
  const outputCap = raw.outputCap;
  const inputCap = raw.inputCap;
  const catchmentRadius = raw.catchmentRadius;
  const cooldownUntil = raw.cooldownUntil;
  if (!isNonNegativeInt(outputCap)) throw new Error(`${prefix} industry ${raw.id} outputCap must be a non-negative integer.`);
  if (!isNonNegativeInt(inputCap)) throw new Error(`${prefix} industry ${raw.id} inputCap must be a non-negative integer.`);
  if (!isNonNegativeInt(catchmentRadius)) throw new Error(`${prefix} industry ${raw.id} catchmentRadius must be a non-negative integer.`);
  if (!isNonNegativeInt(cooldownUntil)) throw new Error(`${prefix} industry ${raw.id} cooldownUntil must be a non-negative integer.`);
  // stock within caps
  for (const amount of Object.values(cleanStock)) {
    if (amount > outputCap) throw new Error(`${prefix} industry ${raw.id} stock above cap.`);
  }
  for (const amount of Object.values(cleanInput)) {
    if (amount > inputCap) throw new Error(`${prefix} industry ${raw.id} input stock above cap.`);
  }
  void industryType;
  return {
    id: raw.id,
    typeId: raw.typeId,
    open,
    recipeIds: Object.freeze(recipeIds),
    stock: cleanStock,
    inputStock: cleanInput,
    outputCap,
    inputCap,
    catchmentRadius,
    cooldownUntil,
  };
}

export function saveIndustryEvents(world: IndustryEventWorld): IndustryEventSave {
  if (!isRecord(world)) throw new Error('Cannot save industry event world: it must be an object.');
  const candidate: IndustryEventSave = {
    version: INDUSTRY_EVENT_SAVE_VERSION,
    rng: world.rng,
    day: world.day,
    industries: world.industries,
    notices: world.notices,
  };
  // Validate by round-tripping through the loader.
  loadIndustryEvents(candidate);
  return {
    version: INDUSTRY_EVENT_SAVE_VERSION,
    rng: { seed: world.rng.seed, state: world.rng.state, draws: world.rng.draws },
    day: world.day,
    industries: world.industries.map((industry) => ({
      ...industry,
      recipeIds: [...industry.recipeIds],
      stock: { ...industry.stock },
      inputStock: { ...industry.inputStock },
    })),
    notices: world.notices.map((notice) => ({ ...notice })),
  };
}

export function loadIndustryEvents(raw: unknown): IndustryEventWorld {
  if (!isRecord(raw)) throw new Error('Invalid industry event save: must be an object.');
  if (raw.version !== INDUSTRY_EVENT_SAVE_VERSION) {
    throw new Error(`Invalid industry event save: unsupported version ${String(raw.version)}.`);
  }
  if (!isRngState(raw.rng)) throw new Error('Invalid industry event save: needs a valid seeded RNG state.');
  const rng: RngState = { seed: raw.rng.seed, state: raw.rng.state, draws: raw.rng.draws };
  if (!isNonNegativeInt(raw.day)) throw new Error('Invalid industry event save: day must be a non-negative integer.');
  if (!Array.isArray(raw.industries)) throw new Error('Invalid industry event save: industries must be a list.');
  const industries: IndustryEventIndustry[] = [];
  const seen = new Set<string>();
  for (const item of raw.industries) {
    const industry = validateIndustry(item, 'Invalid industry event save');
    if (seen.has(industry.id)) throw new Error(`Invalid industry event save: duplicate industry ${industry.id}.`);
    seen.add(industry.id);
    industries.push(industry);
  }
  industries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!Array.isArray(raw.notices)) throw new Error('Invalid industry event save: notices must be a list.');
  const notices: IndustryNotice[] = [];
  for (const item of raw.notices) {
    if (!isRecord(item)) throw new Error('Invalid industry event save: notice must be an object.');
    if (!isNonNegativeInt(item.atDay)) throw new Error('Invalid industry event save: notice atDay must be a non-negative integer.');
    if (typeof item.kind !== 'string' || !['open', 'close', 'expand', 'shrink', 'recipes'].includes(item.kind)) {
      throw new Error('Invalid industry event save: notice kind is invalid.');
    }
    if (typeof item.industryId !== 'string' || item.industryId.length === 0) {
      throw new Error('Invalid industry event save: notice industryId is required.');
    }
    if (typeof item.message !== 'string' || item.message.length === 0) {
      throw new Error('Invalid industry event save: notice message is required.');
    }
    notices.push({
      atDay: item.atDay,
      kind: item.kind as IndustryEventKind,
      industryId: item.industryId,
      message: item.message,
    });
  }
  return { rng, day: raw.day, industries, notices };
}
