// Five Stage 1 production chains (CRG-005). Plain TypeScript data, no Three.js.
// All cargos, industries and recipes come from the industry catalog. Each chain is a set
// of cargo links that starts at producers, passes through processors and ends at consumers.
// The medicine chain includes the oil well -> refinery crude oil link so the by-product
// chemicals path has its producer in the same chain.

import type { ChainLink } from './catalog';

export const PRODUCTION_CHAIN_IDS = [
  'food',
  'timber',
  'manufacturing',
  'fuel',
  'medicine',
] as const;

export type ProductionChainId = (typeof PRODUCTION_CHAIN_IDS)[number];

export interface ProductionChainDef {
  readonly id: ProductionChainId;
  readonly name: string;
  readonly description: string;
  /** Cargo handoffs from one industry to the next. */
  readonly links: readonly ChainLink[];
  /** Industry type ids with kind 'producer' in this chain's links. */
  readonly producers: readonly string[];
  /** Industry type ids with kind 'processor' in this chain's links. */
  readonly processors: readonly string[];
  /** Industry type ids with kind 'consumer' in this chain's links. */
  readonly consumers: readonly string[];
}

function freezeChain(chain: ProductionChainDef): ProductionChainDef {
  return Object.freeze({
    id: chain.id,
    name: chain.name,
    description: chain.description,
    links: Object.freeze(chain.links.map((link) => Object.freeze({ ...link }))),
    producers: Object.freeze([...chain.producers]),
    processors: Object.freeze([...chain.processors]),
    consumers: Object.freeze([...chain.consumers]),
  });
}

export const PRODUCTION_CHAINS: readonly ProductionChainDef[] = Object.freeze([
  freezeChain({
    id: 'food',
    name: 'Food',
    description: 'Grain becomes flour, then bread for the market.',
    links: [
      { from: 'farm', to: 'mill', cargoId: 'grain' },
      { from: 'mill', to: 'bakery', cargoId: 'flour' },
      { from: 'bakery', to: 'market', cargoId: 'bread' },
    ],
    producers: ['farm'],
    processors: ['mill', 'bakery'],
    consumers: ['market'],
  }),
  freezeChain({
    id: 'timber',
    name: 'Timber',
    description: 'Logs become planks, then furniture for the furniture store.',
    links: [
      { from: 'logging_camp', to: 'sawmill', cargoId: 'logs' },
      { from: 'sawmill', to: 'furniture_workshop', cargoId: 'planks' },
      { from: 'furniture_workshop', to: 'furniture_store', cargoId: 'furniture' },
    ],
    producers: ['logging_camp'],
    processors: ['sawmill', 'furniture_workshop'],
    consumers: ['furniture_store'],
  }),
  freezeChain({
    id: 'manufacturing',
    name: 'Manufacturing',
    description: 'Stone and iron ore become steel, then machinery for the market.',
    links: [
      { from: 'quarry', to: 'steel_mill', cargoId: 'stone' },
      { from: 'mine', to: 'steel_mill', cargoId: 'iron_ore' },
      { from: 'steel_mill', to: 'machine_works', cargoId: 'steel' },
      { from: 'machine_works', to: 'market', cargoId: 'machinery' },
    ],
    producers: ['quarry', 'mine'],
    processors: ['steel_mill', 'machine_works'],
    consumers: ['market'],
  }),
  freezeChain({
    id: 'fuel',
    name: 'Fuel',
    description: 'Crude oil and coal become fuel for depots and power for the power plant.',
    links: [
      { from: 'oil_well', to: 'refinery', cargoId: 'crude_oil' },
      { from: 'refinery', to: 'fuel_depot', cargoId: 'fuel' },
      { from: 'refinery', to: 'power_plant', cargoId: 'fuel' },
      { from: 'coal_mine', to: 'power_plant', cargoId: 'coal' },
    ],
    producers: ['oil_well', 'coal_mine'],
    processors: ['refinery'],
    consumers: ['fuel_depot', 'power_plant'],
  }),
  freezeChain({
    id: 'medicine',
    name: 'Medicine',
    description: 'Crude oil feeds a refinery; its chemical by-product becomes medicine for pharmacies.',
    links: [
      { from: 'oil_well', to: 'refinery', cargoId: 'crude_oil' },
      { from: 'refinery', to: 'chemical_plant', cargoId: 'chemicals' },
      { from: 'chemical_plant', to: 'pharmacy', cargoId: 'medicine' },
    ],
    producers: ['oil_well'],
    processors: ['refinery', 'chemical_plant'],
    consumers: ['pharmacy'],
  }),
]);

export const PRODUCTION_CHAIN_BY_ID: ReadonlyMap<ProductionChainId, ProductionChainDef> =
  new Map(PRODUCTION_CHAINS.map((chain) => [chain.id, chain]));

export function getProductionChain(id: string): ProductionChainDef {
  const chain = PRODUCTION_CHAIN_BY_ID.get(id as ProductionChainId);
  if (!chain) throw new Error(`Unknown production chain: ${id}`);
  return chain;
}
