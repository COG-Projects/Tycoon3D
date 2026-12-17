import { LEVEL_HEIGHT, TILE_SIZE } from './constants';

// Tile (tx, ty) has its center at tileCenterX/Z and spans one TILE_SIZE.
export function tileCenterX(tx: number, size: number): number {
  return (tx + 0.5 - size / 2) * TILE_SIZE;
}

export function tileCenterZ(ty: number, size: number): number {
  return (ty + 0.5 - size / 2) * TILE_SIZE;
}

export function tileCornerX(tx: number, size: number): number {
  return (tx - size / 2) * TILE_SIZE;
}

export function tileCornerZ(ty: number, size: number): number {
  return (ty - size / 2) * TILE_SIZE;
}

export function tileTopY(height: number): number {
  return height * LEVEL_HEIGHT;
}

export function worldToTileX(worldX: number, size: number): number {
  return Math.floor(worldX / TILE_SIZE + size / 2);
}

export function worldToTileY(worldZ: number, size: number): number {
  return Math.floor(worldZ / TILE_SIZE + size / 2);
}
