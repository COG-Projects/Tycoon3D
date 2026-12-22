// AI network planner for rival companies (RIV-002). Plain TypeScript, no Three.js.
// All results are plain JSON data. The implementation is split into cohesive modules under
// ./planner/; this file keeps the public API and the planner entry point.

import type { GameState } from '../types';
import type { RivalCompanyState } from './company';
import { createPlannerContext } from './planner/context';
import { buildLanes } from './planner/lanes';
import { chooseFailureReason, evaluateLane } from './planner/evaluate';
import {
  copyTile,
  type LaneEvaluation,
  type NetworkPlanResult,
  type PlannedRoute,
  type PlannerOptions,
  type PlannerSkipReason,
  type SkippedLane,
} from './planner/model';

export { PLANNER_RULES } from './planner/model';
export type {
  NetworkPlanResult,
  PlannedRoute,
  PlannedStop,
  PlannedVehicle,
  PlannerOptions,
  PlannerSkipReason,
  RouteEndpoint,
  SkippedLane,
} from './planner/model';

function compareRouteCandidates(a: PlannedRoute, b: PlannedRoute): number {
  if (a.estimatedProfitPerDay !== b.estimatedProfitPerDay) {
    return b.estimatedProfitPerDay - a.estimatedProfitPerDay;
  }
  const paybackA = a.paybackDays ?? Infinity;
  const paybackB = b.paybackDays ?? Infinity;
  if (paybackA !== paybackB) return paybackA - paybackB;
  if (a.totalCost !== b.totalCost) return a.totalCost - b.totalCost;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * Plan a rival company's next routes.
 * Optional company cash sets the budget unless options.budget overrides it. The state is
 * read only and never changed.
 */
export function planRivalNetwork(
  state: GameState,
  company: RivalCompanyState | null = null,
  options: PlannerOptions = {},
): NetworkPlanResult {
  if (options === null || typeof options !== 'object') {
    throw new Error('Planner options must be an object.');
  }
  const ctx = createPlannerContext(state, company, options);
  const lanes = buildLanes(ctx);
  const evaluations: LaneEvaluation[] = [];
  const allCandidates: PlannedRoute[] = [];
  for (const lane of lanes) {
    const evaluation = evaluateLane(ctx, lane);
    evaluations.push(evaluation);
    for (const candidate of evaluation.candidates) allCandidates.push(candidate);
  }
  allCandidates.sort(compareRouteCandidates);

  const plans: PlannedRoute[] = [];
  const plannedLanes = new Set<string>();
  let remainingBudget = ctx.budget;
  let spent = 0;
  for (const candidate of allCandidates) {
    if (plans.length >= ctx.maxPlans) break;
    if (plannedLanes.has(candidate.laneKey)) continue;
    if (candidate.totalCost > remainingBudget) continue;
    plans.push(candidate);
    plannedLanes.add(candidate.laneKey);
    remainingBudget -= candidate.totalCost;
    spent += candidate.totalCost;
  }

  const skipped: SkippedLane[] = [];
  for (const evaluation of evaluations) {
    const { lane, candidates, reasons } = evaluation;
    if (plannedLanes.has(lane.key)) continue;
    let reason: PlannerSkipReason;
    let detail: string;
    if (candidates.length === 0) {
      const failure = chooseFailureReason(reasons);
      reason = failure.reason;
      detail = failure.detail;
    } else {
      const minCost = Math.min(...candidates.map((candidate) => candidate.totalCost));
      const anyAffordable = candidates.some((candidate) => candidate.totalCost <= ctx.budget);
      if (plans.length >= ctx.maxPlans && minCost <= remainingBudget) {
        reason = 'max_plans';
        detail = `Plan limit ${ctx.maxPlans} reached.`;
      } else if (!anyAffordable || candidates.every((candidate) => candidate.totalCost > remainingBudget)) {
        reason = 'budget';
        detail = `Cheapest route costs $${minCost}; remaining budget is $${remainingBudget}.`;
      } else {
        reason = plans.length >= ctx.maxPlans ? 'max_plans' : 'budget';
        detail =
          reason === 'max_plans'
            ? `Plan limit ${ctx.maxPlans} reached.`
            : `Cheapest route costs $${minCost}; remaining budget is $${remainingBudget}.`;
      }
    }
    skipped.push({
      cargoId: lane.cargoId,
      source: {
        ...lane.source.endpoint,
        tile: copyTile(lane.source.endpoint.tile),
      },
      destination: {
        ...lane.destination.endpoint,
        tile: copyTile(lane.destination.endpoint.tile),
      },
      availableUnitsPerDay: Math.round(lane.availableUnitsPerDay * 100) / 100,
      reason,
      detail,
    });
  }

  return {
    budget: ctx.budget,
    spent,
    remainingBudget,
    plans,
    skipped,
    evaluatedLanes: lanes.length,
  };
}
