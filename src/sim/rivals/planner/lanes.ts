// Targets, cargo lanes and industry flows for the rival network planner.

import { SETTINGS } from '../../../data/settings';
import { CONSUMER_STOCK_CAP } from '../../cargo/consumerDemand';
import type { IndustryState } from '../../types';
import {
  PLANNER_RULES,
  copyTile,
  readCargo,
  readIndustryDef,
  readRecipe,
  type Lane,
  type PlannerContext,
  type Target,
} from './model';

function collectTargets(ctx: PlannerContext): {
  industries: Target[];
  towns: Target[];
  byKey: Map<string, Target>;
} {
  const industries: Target[] = [];
  const towns: Target[] = [];
  const byKey = new Map<string, Target>();

  for (const industry of [...(ctx.state.industries ?? [])].sort((a, b) => a.id - b.id)) {
    const def = readIndustryDef(industry.typeId);
    if (!def) continue;
    const tiles = (industry.tiles ?? []).map(copyTile);
    if (tiles.length === 0) continue;
    const target: Target = {
      key: `industry:${industry.id}`,
      kind: 'industry',
      id: industry.id,
      name: def.name,
      typeId: industry.typeId,
      tiles,
      industry,
      town: null,
      endpoint: {
        kind: 'industry',
        id: industry.id,
        name: def.name,
        typeId: industry.typeId,
        tile: copyTile(industry.tile),
      },
    };
    industries.push(target);
    byKey.set(target.key, target);
  }

  for (const town of [...(ctx.state.towns ?? [])].sort((a, b) => a.id - b.id)) {
    const tiles = (town.buildings ?? []).map((building) => copyTile(building.tile));
    if (tiles.length === 0) continue;
    const target: Target = {
      key: `town:${town.id}`,
      kind: 'town',
      id: town.id,
      name: town.name || `Town ${town.id}`,
      typeId: null,
      tiles,
      industry: null,
      town,
      endpoint: {
        kind: 'town',
        id: town.id,
        name: town.name || `Town ${town.id}`,
        typeId: null,
        tile: copyTile(town.tile),
      },
    };
    towns.push(target);
    byKey.set(target.key, target);
  }
  return { industries, towns, byKey };
}

interface IndustryFlows {
  supply: Map<string, number>;
  demand: Map<string, number>;
}

function industryFlows(industry: IndustryState): IndustryFlows {
  const supply = new Map<string, number>();
  const demand = new Map<string, number>();
  const def = readIndustryDef(industry.typeId);
  if (!def) return { supply, demand };
  for (const recipeId of def.recipeIds) {
    const recipe = readRecipe(recipeId);
    if (!recipe) continue;
    const batches = recipe.batchesPerDay;
    if (!(batches > 0)) continue;
    for (const output of [...recipe.outputs, ...recipe.byproducts]) {
      supply.set(output.cargoId, (supply.get(output.cargoId) ?? 0) + output.amount * batches);
    }
    for (const input of recipe.inputs) {
      demand.set(input.cargoId, (demand.get(input.cargoId) ?? 0) + input.amount * batches);
    }
  }
  return { supply, demand };
}

function industryOutputCap(target: Target): number {
  if (!target.industry) return 0;
  const def = readIndustryDef(target.industry.typeId);
  if (!def) return 0;
  return Math.max(0, Math.floor(def.storage.outputCap));
}

function destinationAcceptanceCap(target: Target): number {
  if (!target.industry) return Math.max(0, Math.floor(SETTINGS.stopCargoCap));
  const def = readIndustryDef(target.industry.typeId);
  if (!def) return 0;
  if (def.kind === 'consumer') return CONSUMER_STOCK_CAP;
  return Math.max(0, Math.floor(def.storage.inputCap));
}

export function buildLanes(ctx: PlannerContext): Lane[] {
  const { industries, towns, byKey } = collectTargets(ctx);
  const flows = new Map<number, IndustryFlows>();
  for (const target of industries) {
    if (target.industry) flows.set(target.id, industryFlows(target.industry));
  }
  const lanes: Lane[] = [];

  for (const source of industries) {
    const sourceFlow = flows.get(source.id);
    if (!sourceFlow) continue;
    const cargoIds = [...sourceFlow.supply.keys()].sort();
    for (const cargoId of cargoIds) {
      const supplyRate = sourceFlow.supply.get(cargoId) ?? 0;
      if (!(supplyRate > 0)) continue;
      const cargo = readCargo(cargoId);
      if (!cargo) continue;
      const sourceOutputCap = industryOutputCap(source);
      if (sourceOutputCap < 1) continue;

      for (const destination of industries) {
        if (destination.id === source.id) continue;
        const demandRate = flows.get(destination.id)?.demand.get(cargoId) ?? 0;
        if (!(demandRate > 0)) continue;
        const destinationCap = destinationAcceptanceCap(destination);
        if (destinationCap < 1) continue;
        const available = Math.min(supplyRate, demandRate);
        if (!(available > 0)) continue;
        const key = `${cargoId}:${source.key}->${destination.key}`;
        lanes.push({
          key,
          cargoId,
          cargoClass: cargo.cargoClass,
          source,
          destination: byKey.get(destination.key) ?? destination,
          availableUnitsPerDay: available,
          sourceOutputCap,
          destinationCap,
        });
      }

      if (cargo.townDemand !== null) {
        for (const destination of towns) {
          const townKind = destination.town?.kind ?? 'village';
          const demandRate = PLANNER_RULES.townDemandPerDay[townKind] ?? 1;
          const destinationCap = destinationAcceptanceCap(destination);
          if (destinationCap < 1) continue;
          const available = Math.min(supplyRate, demandRate);
          if (!(available > 0)) continue;
          const key = `${cargoId}:${source.key}->${destination.key}`;
          lanes.push({
            key,
            cargoId,
            cargoClass: cargo.cargoClass,
            source,
            destination: byKey.get(destination.key) ?? destination,
            availableUnitsPerDay: available,
            sourceOutputCap,
            destinationCap,
          });
        }
      }
    }
  }

  lanes.sort((a, b) => {
    if (a.source.id !== b.source.id) return a.source.id - b.source.id;
    if (a.source.kind !== b.source.kind) return a.source.kind < b.source.kind ? -1 : 1;
    if (a.cargoId !== b.cargoId) return a.cargoId < b.cargoId ? -1 : 1;
    if (a.destination.kind !== b.destination.kind) {
      return a.destination.kind < b.destination.kind ? -1 : 1;
    }
    return a.destination.id - b.destination.id;
  });
  return lanes;
}
