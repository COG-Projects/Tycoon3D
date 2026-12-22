// Road, land and water path searches for the rival network planner.

import { getClimbGrade } from '../../fleet/stats';
import { findRoadPath } from '../../roads/pathfinding';
import type { TileCoord } from '../../types';
import { waterDepths } from './context';
import {
  MAX_HILL_POWER,
  NEIGHBOR_OFFSETS,
  copyTile,
  type PathResult,
  type PlannerContext,
} from './model';

export function roadPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${hillPower}`;
  const cached = ctx.roadPathCache.get(key);
  if (cached) return cached;
  const found = findRoadPath(ctx.graph, from, to, { hillPower });
  let result: PathResult;
  if (found) {
    result = { path: found.path.map(copyTile), reason: null };
  } else {
    const any = findRoadPath(ctx.graph, from, to, { hillPower: Infinity });
    result = { path: null, reason: any ? 'grade' : 'no_path' };
  }
  ctx.roadPathCache.set(key, result);
  return result;
}

class MinHeap {
  private readonly priorities: number[] = [];
  private readonly sequence: number[] = [];
  private readonly values: number[] = [];
  private counter = 0;

  private less(a: number, b: number): boolean {
    if (this.priorities[a] !== this.priorities[b]) {
      return this.priorities[a] < this.priorities[b];
    }
    return this.sequence[a] < this.sequence[b];
  }

  private swap(a: number, b: number): void {
    const p = this.priorities[a];
    this.priorities[a] = this.priorities[b];
    this.priorities[b] = p;
    const s = this.sequence[a];
    this.sequence[a] = this.sequence[b];
    this.sequence[b] = s;
    const v = this.values[a];
    this.values[a] = this.values[b];
    this.values[b] = v;
  }

  push(priority: number, value: number): void {
    this.priorities.push(priority);
    this.sequence.push(this.counter++);
    this.values.push(value);
    let i = this.values.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.less(i, parent)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): { priority: number; value: number } | null {
    const length = this.values.length;
    if (length === 0) return null;
    const top = { priority: this.priorities[0], value: this.values[0] };
    const last = length - 1;
    if (last > 0) {
      this.priorities[0] = this.priorities[last];
      this.sequence[0] = this.sequence[last];
      this.values[0] = this.values[last];
    }
    this.priorities.pop();
    this.sequence.pop();
    this.values.pop();
    let i = 0;
    const n = this.values.length;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.less(left, smallest)) smallest = left;
      if (right < n && this.less(right, smallest)) smallest = right;
      if (smallest === i) break;
      this.swap(i, smallest);
      i = smallest;
    }
    return top;
  }
}

function gridPath(
  ctx: PlannerContext,
  start: TileCoord,
  goal: TileCoord,
  passable: (index: number) => boolean,
  stepCost: (fromIndex: number, toIndex: number) => number | null,
): TileCoord[] | null {
  const size = ctx.mapSize;
  const startIndex = start.y * size + start.x;
  const goalIndex = goal.y * size + goal.x;
  if (!passable(startIndex) || !passable(goalIndex)) return null;
  if (startIndex === goalIndex) return [copyTile(start)];
  const tileCount = size * size;
  const gScore = new Float64Array(tileCount);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(tileCount);
  cameFrom.fill(-1);
  const closed = new Uint8Array(tileCount);
  gScore[startIndex] = 0;
  const open = new MinHeap();
  const heuristic = (index: number): number =>
    Math.abs((index % size) - goal.x) + Math.abs(Math.floor(index / size) - goal.y);
  open.push(heuristic(startIndex), startIndex);

  while (true) {
    const current = open.pop();
    if (!current) break;
    const index = current.value;
    if (closed[index]) continue;
    if (index === goalIndex) {
      const path: TileCoord[] = [];
      let cursor = goalIndex;
      while (cursor !== -1) {
        path.push({ x: cursor % size, y: Math.floor(cursor / size) });
        if (cursor === startIndex) break;
        cursor = cameFrom[cursor];
      }
      path.reverse();
      return path;
    }
    closed[index] = 1;
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (closed[next] || !passable(next)) continue;
      const step = stepCost(index, next);
      if (step === null) continue;
      const tentative = gScore[index] + step;
      if (tentative >= gScore[next]) continue;
      gScore[next] = tentative;
      cameFrom[next] = index;
      open.push(tentative + heuristic(next), next);
    }
  }
  return null;
}

function landAstar(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): TileCoord[] | null {
  return gridPath(
    ctx,
    from,
    to,
    (index) => ctx.heights[index] > 0 && !ctx.occupied[index],
    (fromIndex, toIndex) => {
      const climb = getClimbGrade(ctx.heights[fromIndex], ctx.heights[toIndex]);
      if (climb > hillPower) return null;
      return 1 + climb;
    },
  );
}

export function landPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${hillPower}`;
  const cached = ctx.landPathCache.get(key);
  if (cached) return cached;
  const found = landAstar(ctx, from, to, hillPower);
  let result: PathResult;
  if (found) {
    result = { path: found, reason: null };
  } else if (hillPower >= MAX_HILL_POWER) {
    result = { path: null, reason: 'no_path' };
  } else {
    const any = landPathBetween(ctx, from, to, MAX_HILL_POWER);
    result = { path: null, reason: any.path ? 'grade' : 'no_path' };
  }
  ctx.landPathCache.set(key, result);
  return result;
}

export function waterPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  draft: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${draft}`;
  const cached = ctx.waterPathCache.get(key);
  if (cached) return cached;
  const depths = waterDepths(ctx);
  const found = gridPath(
    ctx,
    from,
    to,
    (index) => ctx.heights[index] <= 0 && depths[index] >= draft,
    () => 1,
  );
  const result: PathResult = { path: found, reason: found ? null : 'no_path' };
  ctx.waterPathCache.set(key, result);
  return result;
}
