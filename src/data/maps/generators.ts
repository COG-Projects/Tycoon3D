// WLD-003 map generator catalog. The simulation side in src/sim/world/generators.ts
// owns the seeded terrain shaping and preview summaries; this module is the data registry
// used by map selection UI and tests.

export type MapGeneratorId = 'lakes' | 'valleys' | 'islands';

export interface MapGeneratorDefinition {
  readonly id: MapGeneratorId;
  readonly name: string;
  readonly description: string;
  readonly feature: string;
}

export const MAP_GENERATOR_IDS: readonly MapGeneratorId[] = Object.freeze([
  'lakes',
  'valleys',
  'islands',
]);

export const MAP_GENERATORS: readonly MapGeneratorDefinition[] = Object.freeze([
  Object.freeze({
    id: 'lakes',
    name: 'Lakes',
    description: 'Gentle lowlands with many inland lakes and scattered hills.',
    feature: 'Many enclosed lakes, low hills and open flat land.',
  }),
  Object.freeze({
    id: 'valleys',
    name: 'Valleys',
    description: 'Wide winding lowland valleys between high ridges and hills.',
    feature: 'High ridges and hills surrounding broad flat valley floors.',
  }),
  Object.freeze({
    id: 'islands',
    name: 'Islands',
    description: 'A large island split into lobes by sea channels and narrow land bridges.',
    feature: 'Sea channels carve the land into islands joined by land bridges.',
  }),
]);

export const MAP_GENERATORS_BY_ID: Readonly<Record<MapGeneratorId, MapGeneratorDefinition>> =
  Object.freeze({
    lakes: MAP_GENERATORS[0]!,
    valleys: MAP_GENERATORS[1]!,
    islands: MAP_GENERATORS[2]!,
  });

export const DEFAULT_MAP_GENERATOR_ID: MapGeneratorId = 'lakes';

export function isMapGeneratorId(value: unknown): value is MapGeneratorId {
  return typeof value === 'string' && (MAP_GENERATOR_IDS as readonly string[]).includes(value);
}

export function getMapGenerator(id: string): MapGeneratorDefinition {
  if (!isMapGeneratorId(id)) {
    throw new RangeError(
      `Unknown map generator: ${String(id)}. Choose ${MAP_GENERATOR_IDS.join(', ')}.`,
    );
  }
  return MAP_GENERATORS_BY_ID[id];
}
