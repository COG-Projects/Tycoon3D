import type * as THREE from 'three';
import type { RenderPerfReport, RenderStatsSnapshot } from './perf';

// VIS-014 render performance and draw-call budget. Evaluates measured frame time, draw calls,
// triangle counts and resource counts against the Stage 4 60 fps target. Plain TypeScript,
// no Three.js runtime import.

export const TARGET_FPS = 60;
export const FRAME_BUDGET_MS = 1000 / TARGET_FPS;

export interface RenderBudget {
  readonly name: string;
  readonly targetFps: number;
  // Average frame time limit in milliseconds (1000 / targetFps).
  readonly maxFrameTimeMs: number;
  // Optional p95 frame time limit.
  readonly maxP95FrameTimeMs: number;
  readonly maxDrawCalls: number;
  readonly maxTriangles: number;
  readonly maxGeometries: number;
  readonly maxTextures: number;
}

// Stage 4 reference budget: 300 trucks/vehicles on a 256x256 map at 60 fps.
export const STAGE4_300_BUDGET: RenderBudget = Object.freeze({
  name: 'stage4-300-vehicles-256',
  targetFps: TARGET_FPS,
  maxFrameTimeMs: FRAME_BUDGET_MS,
  maxP95FrameTimeMs: 20,
  maxDrawCalls: 180,
  maxTriangles: 260_000,
  maxGeometries: 160,
  maxTextures: 80,
});

// Small scenes keep the same physics target with tighter draw-call and triangle limits.
export const SMALL_SCENE_BUDGET: RenderBudget = Object.freeze({
  name: 'small-scene',
  targetFps: TARGET_FPS,
  maxFrameTimeMs: FRAME_BUDGET_MS,
  maxP95FrameTimeMs: 20,
  maxDrawCalls: 120,
  maxTriangles: 120_000,
  maxGeometries: 120,
  maxTextures: 60,
});

export const RENDER_BUDGET_PROFILES: Readonly<Record<string, RenderBudget>> = Object.freeze({
  small: SMALL_SCENE_BUDGET,
  stage4_300: STAGE4_300_BUDGET,
});

export interface RenderBudgetMetrics {
  readonly avgFrameTimeMs: number;
  readonly p95FrameTimeMs?: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries?: number;
  readonly textures?: number;
  readonly vehicles?: number;
  readonly mapSize?: number;
}

export interface BudgetViolation {
  readonly metric: 'frameTimeMs' | 'p95FrameTimeMs' | 'drawCalls' | 'triangles' | 'geometries' | 'textures';
  readonly actual: number;
  readonly limit: number;
  readonly message: string;
}

export interface BudgetEvaluation {
  readonly ok: boolean;
  readonly budget: RenderBudget;
  readonly metrics: RenderBudgetMetrics;
  readonly fps: number;
  readonly frameHeadroomMs: number;
  readonly violations: readonly BudgetViolation[];
  readonly summary: string;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonNegative(value: unknown): number {
  return isFiniteNumber(value) ? Math.max(0, value) : 0;
}

// Pick a budget for a vehicle count and map size. The 300-vehicle reference budget is the
// default for large fleets; smaller scenes use the tighter small budget.
export function getBudgetForScenario(vehicles: number, mapSize: number): RenderBudget {
  if (!isFiniteNumber(vehicles) || !isFiniteNumber(mapSize)) return STAGE4_300_BUDGET;
  if (vehicles >= 150 || mapSize >= 128) return STAGE4_300_BUDGET;
  return SMALL_SCENE_BUDGET;
}

// Evaluate measured metrics against a budget. Returns every failed limit with its measured
// value, plus fps and frame headroom for the budget report.
export function evaluateRendererBudget(
  metrics: RenderBudgetMetrics,
  budget: RenderBudget = STAGE4_300_BUDGET,
): BudgetEvaluation {
  const safeMetrics: RenderBudgetMetrics = {
    avgFrameTimeMs: nonNegative(metrics.avgFrameTimeMs),
    p95FrameTimeMs: nonNegative(metrics.p95FrameTimeMs),
    drawCalls: nonNegative(metrics.drawCalls),
    triangles: nonNegative(metrics.triangles),
    geometries: nonNegative(metrics.geometries),
    textures: nonNegative(metrics.textures),
    ...(isFiniteNumber(metrics.vehicles) ? { vehicles: metrics.vehicles } : {}),
    ...(isFiniteNumber(metrics.mapSize) ? { mapSize: metrics.mapSize } : {}),
  };
  const violations: BudgetViolation[] = [];
  if (safeMetrics.avgFrameTimeMs > budget.maxFrameTimeMs) {
    violations.push({
      metric: 'frameTimeMs',
      actual: safeMetrics.avgFrameTimeMs,
      limit: budget.maxFrameTimeMs,
      message: `Frame time ${safeMetrics.avgFrameTimeMs.toFixed(2)} ms exceeds ${budget.maxFrameTimeMs.toFixed(2)} ms (${budget.targetFps} fps target).`,
    });
  }
  const p95 = safeMetrics.p95FrameTimeMs ?? 0;
  if (p95 > budget.maxP95FrameTimeMs) {
    violations.push({
      metric: 'p95FrameTimeMs',
      actual: p95,
      limit: budget.maxP95FrameTimeMs,
      message: `P95 frame time ${p95.toFixed(2)} ms exceeds ${budget.maxP95FrameTimeMs.toFixed(2)} ms.`,
    });
  }
  if (safeMetrics.drawCalls > budget.maxDrawCalls) {
    violations.push({
      metric: 'drawCalls',
      actual: safeMetrics.drawCalls,
      limit: budget.maxDrawCalls,
      message: `Draw calls ${safeMetrics.drawCalls} exceed budget ${budget.maxDrawCalls}.`,
    });
  }
  if (safeMetrics.triangles > budget.maxTriangles) {
    violations.push({
      metric: 'triangles',
      actual: safeMetrics.triangles,
      limit: budget.maxTriangles,
      message: `Triangles ${safeMetrics.triangles} exceed budget ${budget.maxTriangles}.`,
    });
  }
  if ((safeMetrics.geometries ?? 0) > budget.maxGeometries) {
    violations.push({
      metric: 'geometries',
      actual: safeMetrics.geometries ?? 0,
      limit: budget.maxGeometries,
      message: `Geometries ${safeMetrics.geometries} exceed budget ${budget.maxGeometries}.`,
    });
  }
  if ((safeMetrics.textures ?? 0) > budget.maxTextures) {
    violations.push({
      metric: 'textures',
      actual: safeMetrics.textures ?? 0,
      limit: budget.maxTextures,
      message: `Textures ${safeMetrics.textures} exceed budget ${budget.maxTextures}.`,
    });
  }
  const fps = safeMetrics.avgFrameTimeMs > 0 ? 1000 / safeMetrics.avgFrameTimeMs : budget.targetFps;
  const headroom = budget.maxFrameTimeMs - safeMetrics.avgFrameTimeMs;
  const summary = [
    `Budget ${budget.name}: ${violations.length === 0 ? 'PASS' : 'FAIL'}`,
    `target ${budget.targetFps} fps (${budget.maxFrameTimeMs.toFixed(2)} ms)`,
    `fps ${fps.toFixed(1)}`,
    `frame ${safeMetrics.avgFrameTimeMs.toFixed(2)} ms avg${safeMetrics.p95FrameTimeMs !== undefined ? ` / ${safeMetrics.p95FrameTimeMs.toFixed(2)} ms p95` : ''}`,
    `draw calls ${safeMetrics.drawCalls}/${budget.maxDrawCalls}`,
    `triangles ${safeMetrics.triangles}/${budget.maxTriangles}`,
    ...(safeMetrics.vehicles !== undefined ? [`vehicles ${safeMetrics.vehicles}`] : []),
    ...(safeMetrics.mapSize !== undefined ? [`map ${safeMetrics.mapSize}`] : []),
  ].join(', ');
  return {
    ok: violations.length === 0,
    budget,
    metrics: safeMetrics,
    fps,
    frameHeadroomMs: headroom,
    violations,
    summary,
  };
}

// Build metrics from a RenderPerfMonitor report plus scene resource counts.
export function metricsFromPerfReport(
  report: RenderPerfReport,
  scene?: { readonly triangles?: number; readonly geometries?: number; readonly textures?: number },
): RenderBudgetMetrics {
  const stats: RenderStatsSnapshot = report.stats;
  return {
    avgFrameTimeMs: report.frames.avgFrameTimeMs || report.frameTimeMs,
    p95FrameTimeMs: report.frames.p95FrameTimeMs || report.frameTimeMs,
    drawCalls: stats.drawCalls || report.drawCalls,
    triangles: scene?.triangles ?? stats.triangles,
    geometries: scene?.geometries ?? stats.geometries,
    textures: scene?.textures ?? stats.textures,
  };
}

// Count triangles in an instanced scene group. Instanced meshes multiply the base geometry
// triangle count by their active instance count.
export function countInstancedTriangles(group: THREE.Object3D): number {
  let total = 0;
  group.traverse((object) => {
    const mesh = object as THREE.Mesh & { isInstancedMesh?: boolean; count?: number };
    if (!mesh.isMesh) return;
    if (mesh.visible === false) return;
    const geometry = mesh.geometry;
    if (!geometry) return;
    const perInstance = geometry.index
      ? geometry.index.count / 3
      : (geometry.attributes?.position?.count ?? 0) / 3;
    const instances = mesh.isInstancedMesh && typeof mesh.count === 'number' ? mesh.count : 1;
    total += perInstancedNonNegative(perInstance) * instances;
  });
  return total;
}

function perInstancedNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// Count active instanced draw batches in a scene group (each InstancedMesh is one draw call).
export function countInstancedDrawCalls(group: THREE.Object3D): number {
  let calls = 0;
  group.traverse((object) => {
    const mesh = object as THREE.InstancedMesh;
    if (mesh.isInstancedMesh && mesh.visible !== false && mesh.count > 0) calls += 1;
  });
  return calls;
}

// Full budget report text for logs, HUD overlays and task notes.
export function formatBudgetReport(evaluation: BudgetEvaluation): string {
  const lines = [evaluation.summary];
  for (const violation of evaluation.violations) lines.push(`- ${violation.message}`);
  return lines.join('\n');
}

export interface SceneBudgetInput {
  readonly report: RenderPerfReport;
  readonly sceneGroups?: readonly THREE.Object3D[];
  readonly vehicles?: number;
  readonly mapSize?: number;
  readonly budget?: RenderBudget;
  readonly quick?: boolean;
}

// Evaluate a live scene from the perf report and its scene groups, choosing the matching
// profile by vehicle count and map size when no explicit budget is passed.
export function evaluateSceneBudget(input: SceneBudgetInput): BudgetEvaluation {
  const budget =
    input.budget ?? getBudgetForScenario(input.vehicles ?? 300, input.mapSize ?? 256);
  const groups = input.sceneGroups ?? [];
  let triangles = input.report.stats.triangles;
  let drawCalls = input.report.stats.drawCalls || input.report.drawCalls;
  if (groups.length > 0 && (input.quick === false || drawCalls === 0)) {
    let sceneTriangles = 0;
    let sceneDrawCalls = 0;
    for (const group of groups) {
      sceneTriangles += countInstancedTriangles(group);
      sceneDrawCalls += countInstancedDrawCalls(group);
    }
    if (triangles === 0 || input.quick === false) triangles = sceneTriangles;
    if (drawCalls === 0 || input.quick === false) drawCalls = sceneDrawCalls;
  }
  const metrics = metricsFromPerfReport(input.report, { triangles });
  return evaluateRendererBudget(
    {
      ...metrics,
      drawCalls,
      ...(input.vehicles !== undefined ? { vehicles: input.vehicles } : {}),
      ...(input.mapSize !== undefined ? { mapSize: input.mapSize } : {}),
    },
    budget,
  );
}
