// Mail cargo and town mail demand data (TWN-004). Plain TypeScript data, no Three.js.
//
// Mail and parcels are catalog cargos (src/data/cargo/catalog.ts). This module adds the
// mail-specific market view used by the mail simulation:
// - the mail cargo ids and their producer/consumer chains from the canonical catalogs;
// - the mail stop roles (post office pickup, town mail stop, sorting hub dropoff);
// - town mail demand rates and the mail growth weight.
// Values are read from the catalogs so they never drift from the single source of truth.
// validateMailData() checks the data against the catalogs.

import { getCargo, TOWN_DEMAND_TYPES, type CargoAgeProfile, type CargoClass } from './catalog';
import { getIndustry, getRecipe } from '../industries/catalog';
import type { TownKind } from '../towns';

export const MAIL_CARGO_IDS = ['mail', 'parcels'] as const;
export type MailCargoId = (typeof MAIL_CARGO_IDS)[number];

export const MAIL_CARGO_ID_SET: ReadonlySet<string> = new Set<string>(MAIL_CARGO_IDS);

export function isMailCargoId(cargoId: string): cargoId is MailCargoId {
  return MAIL_CARGO_ID_SET.has(cargoId);
}

export const MAIL_PRODUCER_INDUSTRY_IDS = ['post_office'] as const;
export const MAIL_CONSUMER_INDUSTRY_IDS = ['sorting_hub'] as const;

export type MailStopId = 'post_office_pickup' | 'town_mail_stop' | 'sorting_hub_dropoff';
export type MailStopRole = 'producer_pickup' | 'town_delivery' | 'consumer_delivery';

export interface MailCargoDef {
  cargoId: MailCargoId;
  name: string;
  description: string;
  cargoClass: CargoClass;
  payRatePerUnitPerTile: number;
  color: number;
  townDemand: 'mail';
  /** Town growth points earned from one delivered unit. */
  growthPerUnit: number;
  age: CargoAgeProfile;
  producerIndustryIds: readonly string[];
  consumerIndustryIds: readonly string[];
}

export interface MailProducerOutputDef {
  cargoId: MailCargoId;
  amountPerBatch: number;
  batchesPerDay: number;
  unitsPerDay: number;
}

export interface MailProducerDef {
  industryId: string;
  name: string;
  model: string;
  recipeIds: readonly string[];
  outputs: readonly MailProducerOutputDef[];
}

export interface MailConsumerInputDef {
  cargoId: MailCargoId;
  amountPerBatch: number;
  batchesPerDay: number;
  unitsPerDay: number;
}

export interface MailConsumerDef {
  industryId: string;
  name: string;
  model: string;
  recipeIds: readonly string[];
  inputs: readonly MailConsumerInputDef[];
}

export interface MailStopDef {
  id: MailStopId;
  name: string;
  role: MailStopRole;
  /** Industry type ids that own this stop. Empty for the shared town mail stop. */
  ownerIndustryIds: readonly string[];
  cargoIds: readonly MailCargoId[];
  accepts: 'load' | 'unload';
  description: string;
}

/** Town mail demand: category, growth weight and daily rates per town kind. */
export const MAIL_TOWN_DEMAND = Object.freeze({
  category: 'mail' as const,
  growthPerUnit:
    TOWN_DEMAND_TYPES.find((entry) => entry.category === 'mail')?.growthPerUnit ?? 0,
  dailyRates: Object.freeze({
    village: 1,
    town: 2,
    city: 3,
  }) as Readonly<Record<TownKind, number>>,
});

const MAIL_GROWTH_PER_UNIT = MAIL_TOWN_DEMAND.growthPerUnit;

export const MAIL_CARGO_DATA: readonly MailCargoDef[] = Object.freeze(
  MAIL_CARGO_IDS.map((cargoId): MailCargoDef => {
    const cargo = getCargo(cargoId);
    return Object.freeze({
      cargoId,
      name: cargo.name,
      description: cargo.description,
      cargoClass: cargo.cargoClass,
      payRatePerUnitPerTile: cargo.payRatePerUnitPerTile,
      color: cargo.color,
      townDemand: 'mail' as const,
      growthPerUnit: MAIL_GROWTH_PER_UNIT,
      age: Object.freeze({
        freshDays: cargo.age.freshDays,
        decayPerDay: cargo.age.decayPerDay,
        spoilDays: cargo.age.spoilDays,
      }),
      producerIndustryIds: [...MAIL_PRODUCER_INDUSTRY_IDS],
      consumerIndustryIds: [...MAIL_CONSUMER_INDUSTRY_IDS],
    });
  }),
);

export const MAIL_CARGO_BY_ID: ReadonlyMap<string, MailCargoDef> = new Map(
  MAIL_CARGO_DATA.map((cargo): [string, MailCargoDef] => [cargo.cargoId, cargo]),
);

export function getMailCargoData(cargoId: string): MailCargoDef {
  const cargo = MAIL_CARGO_BY_ID.get(cargoId);
  if (!cargo) throw new Error(`Unknown mail cargo: ${cargoId}`);
  return cargo;
}

/** Mail producers from the canonical industry catalog, in data order. */
export const MAIL_PRODUCERS: readonly MailProducerDef[] = Object.freeze(
  MAIL_PRODUCER_INDUSTRY_IDS.map((industryId): MailProducerDef => {
    const industry = getIndustry(industryId);
    const outputs = new Map<MailCargoId, MailProducerOutputDef>();
    for (const recipeId of industry.recipeIds) {
      const recipe = getRecipe(recipeId);
      for (const io of [...recipe.outputs, ...recipe.byproducts]) {
        if (!isMailCargoId(io.cargoId)) continue;
        const existing = outputs.get(io.cargoId);
        if (existing) {
          existing.amountPerBatch += io.amount;
          existing.batchesPerDay += recipe.batchesPerDay;
          existing.unitsPerDay += io.amount * recipe.batchesPerDay;
        } else {
          outputs.set(io.cargoId, {
            cargoId: io.cargoId,
            amountPerBatch: io.amount,
            batchesPerDay: recipe.batchesPerDay,
            unitsPerDay: io.amount * recipe.batchesPerDay,
          });
        }
      }
    }
    return Object.freeze({
      industryId,
      name: industry.name,
      model: industry.model,
      recipeIds: [...industry.recipeIds],
      outputs: [...outputs.values()].map((output) => Object.freeze(output)),
    });
  }),
);

/** Mail consumers from the canonical industry catalog, in data order. */
export const MAIL_CONSUMERS: readonly MailConsumerDef[] = Object.freeze(
  MAIL_CONSUMER_INDUSTRY_IDS.map((industryId): MailConsumerDef => {
    const industry = getIndustry(industryId);
    const inputs = new Map<MailCargoId, MailConsumerInputDef>();
    for (const recipeId of industry.recipeIds) {
      const recipe = getRecipe(recipeId);
      for (const io of recipe.inputs) {
        if (!isMailCargoId(io.cargoId)) continue;
        const existing = inputs.get(io.cargoId);
        if (existing) {
          existing.amountPerBatch += io.amount;
          existing.batchesPerDay += recipe.batchesPerDay;
          existing.unitsPerDay += io.amount * recipe.batchesPerDay;
        } else {
          inputs.set(io.cargoId, {
            cargoId: io.cargoId,
            amountPerBatch: io.amount,
            batchesPerDay: recipe.batchesPerDay,
            unitsPerDay: io.amount * recipe.batchesPerDay,
          });
        }
      }
    }
    return Object.freeze({
      industryId,
      name: industry.name,
      model: industry.model,
      recipeIds: [...industry.recipeIds],
      inputs: [...inputs.values()].map((input) => Object.freeze(input)),
    });
  }),
);

/** Stops that move mail and parcels: post office pickup, town stop and sorting hub. */
export const MAIL_STOPS: readonly MailStopDef[] = Object.freeze([
  Object.freeze({
    id: 'post_office_pickup' as const,
    name: 'Post Office Mail Stop',
    role: 'producer_pickup' as const,
    ownerIndustryIds: [...MAIL_PRODUCER_INDUSTRY_IDS],
    cargoIds: [...MAIL_CARGO_IDS],
    accepts: 'load' as const,
    description: 'Loads mail and parcels from the post office.',
  }),
  Object.freeze({
    id: 'town_mail_stop' as const,
    name: 'Town Mail Stop',
    role: 'town_delivery' as const,
    ownerIndustryIds: [],
    cargoIds: [...MAIL_CARGO_IDS],
    accepts: 'unload' as const,
    description: 'Unloads mail and parcels into town mail demand and growth.',
  }),
  Object.freeze({
    id: 'sorting_hub_dropoff' as const,
    name: 'Sorting Hub Mail Stop',
    role: 'consumer_delivery' as const,
    ownerIndustryIds: [...MAIL_CONSUMER_INDUSTRY_IDS],
    cargoIds: [...MAIL_CARGO_IDS],
    accepts: 'unload' as const,
    description: 'Unloads mail and parcels at a sorting hub.',
  }),
]);

export function getMailStopDef(id: string): MailStopDef {
  const stop = MAIL_STOPS.find((entry) => entry.id === id);
  if (!stop) throw new Error(`Unknown mail stop: ${id}`);
  return stop;
}

/** Check the mail data against the canonical cargo and industry catalogs. */
export function validateMailData(): string[] {
  const errors: string[] = [];
  for (const cargoId of MAIL_CARGO_IDS) {
    const cargo = getCargo(cargoId);
    const data = getMailCargoData(cargoId);
    if (cargo.townDemand !== 'mail') {
      errors.push(`Mail cargo ${cargoId} must have townDemand mail.`);
    }
    if (data.townDemand !== 'mail') {
      errors.push(`Mail data ${cargoId} must have townDemand mail.`);
    }
    if (data.name !== cargo.name || data.payRatePerUnitPerTile !== cargo.payRatePerUnitPerTile) {
      errors.push(`Mail data ${cargoId} does not match the cargo catalog.`);
    }
    if (data.cargoClass !== cargo.cargoClass) {
      errors.push(`Mail data ${cargoId} has the wrong cargo class.`);
    }
    if (
      data.age.freshDays !== cargo.age.freshDays ||
      data.age.decayPerDay !== cargo.age.decayPerDay ||
      data.age.spoilDays !== cargo.age.spoilDays
    ) {
      errors.push(`Mail data ${cargoId} has the wrong age profile.`);
    }
    if (!MAIL_PRODUCERS.some((producer) => producer.outputs.some((out) => out.cargoId === cargoId))) {
      errors.push(`Mail cargo ${cargoId} has no producer.`);
    }
    if (!MAIL_CONSUMERS.some((consumer) => consumer.inputs.some((input) => input.cargoId === cargoId))) {
      errors.push(`Mail cargo ${cargoId} has no consumer.`);
    }
    if (!MAIL_STOPS.some((stop) => stop.role === 'town_delivery' && stop.cargoIds.includes(cargoId))) {
      errors.push(`Mail cargo ${cargoId} is missing from the town mail stop.`);
    }
  }
  const catalogGrowth = TOWN_DEMAND_TYPES.find((entry) => entry.category === 'mail')?.growthPerUnit;
  if (catalogGrowth === undefined || catalogGrowth <= 0) {
    errors.push('Town demand catalog needs a positive mail growth weight.');
  }
  if (MAIL_TOWN_DEMAND.growthPerUnit !== catalogGrowth) {
    errors.push('Town mail growth weight must match the town demand catalog.');
  }
  for (const kind of ['village', 'town', 'city'] as const) {
    const rate = MAIL_TOWN_DEMAND.dailyRates[kind];
    if (!Number.isInteger(rate) || rate <= 0) {
      errors.push(`Mail daily demand for ${kind} must be a positive whole number.`);
    }
  }
  const stopIds = new Set<string>();
  for (const stop of MAIL_STOPS) {
    if (stopIds.has(stop.id)) errors.push(`Mail stop id is repeated: ${stop.id}`);
    stopIds.add(stop.id);
    for (const cargoId of MAIL_CARGO_IDS) {
      if (!stop.cargoIds.includes(cargoId)) {
        errors.push(`Mail stop ${stop.id} does not accept ${cargoId}.`);
      }
    }
    if (stop.ownerIndustryIds.length > 0) {
      for (const industryId of stop.ownerIndustryIds) {
        try {
          getIndustry(industryId);
        } catch {
          errors.push(`Mail stop ${stop.id} has unknown industry ${industryId}.`);
        }
      }
    }
  }
  for (const producer of MAIL_PRODUCERS) {
    if (producer.outputs.length === 0) {
      errors.push(`Mail producer ${producer.industryId} has no mail or parcels output.`);
    }
  }
  for (const consumer of MAIL_CONSUMERS) {
    if (consumer.inputs.length === 0) {
      errors.push(`Mail consumer ${consumer.industryId} has no mail or parcels input.`);
    }
  }
  return errors;
}
