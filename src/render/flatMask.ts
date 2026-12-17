import type { GameState } from '../sim/types';

// 1 where a tile is a flat pad: a road, depot, truck stop, industry or town building.
// Shared by the renderer and render tests so both use the same pad definition.
export function buildFlatMask(state: GameState): Uint8Array {
  const size = state.mapSize;
  const mask = new Uint8Array(size * size);
  const roads = state.roads;
  for (let i = 0; i < mask.length; i++) {
    if (roads[i]) mask[i] = 1;
  }
  const mark = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < size && y < size) mask[y * size + x] = 1;
  };
  for (const ind of state.industries) {
    for (const t of ind.tiles) mark(t.x, t.y);
  }
  for (const town of state.towns) {
    for (const b of town.buildings) mark(b.tile.x, b.tile.y);
  }
  for (const depot of state.depots) mark(depot.tile.x, depot.tile.y);
  for (const station of state.stations) mark(station.tile.x, station.tile.y);
  return mask;
}
