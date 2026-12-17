// The four ways a building can face. The entry tile is the tile next to the building in this direction.
export type Orientation = 0 | 1 | 2 | 3;

export interface OrientationInfo {
  id: Orientation;
  label: string;
  short: string;
  dx: number;
  dy: number;
}

export const ORIENTATIONS: readonly OrientationInfo[] = [
  { id: 0, label: 'north', short: 'N', dx: 0, dy: -1 },
  { id: 1, label: 'east', short: 'E', dx: 1, dy: 0 },
  { id: 2, label: 'south', short: 'S', dx: 0, dy: 1 },
  { id: 3, label: 'west', short: 'W', dx: -1, dy: 0 },
];

export function getOrientation(id: Orientation): OrientationInfo {
  return ORIENTATIONS[id];
}

export function nextOrientation(id: Orientation): Orientation {
  return ((id + 1) % 4) as Orientation;
}

export function isOrientation(v: unknown): v is Orientation {
  return v === 0 || v === 1 || v === 2 || v === 3;
}

// Rotation around Y that turns the model front (+Z) to face this direction.
export function yawForOrientation(id: Orientation): number {
  return [Math.PI, Math.PI / 2, 0, -Math.PI / 2][id];
}
