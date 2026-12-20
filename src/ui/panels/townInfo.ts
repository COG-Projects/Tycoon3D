import { TOWN_TYPES, getTownType, TOWN_GROWTH_GOALS } from '../../data/towns';
import type { GameState, TownState } from '../../sim/types';
import { TICKS_PER_DAY } from '../../sim/cargo/recipes';
import { TOWN_GROWTH_RULES, type GameStateWithTownGrowth } from '../../sim/towns/growth';
import {
  TOWN_DEMAND_RULES,
  type TownDemandCounts,
  type GameStateWithTownDemand,
} from '../../sim/towns/demand';
import {
  TOWN_RATING_RULES,
  TOWN_RATING_LABELS,
  type TownRatingLabel,
} from '../../sim/towns/rating';
import { TOWN_AUTHORITY_RULES } from '../../sim/towns/authority';

// UI-023 town info panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// Shows the name, kind, buildings, growth, demand, local rating, authority rating and
// funded days of a selected town. The view builder reads optional town growth, demand,
// rating and authority fields directly from the state and falls back to defaults when
// missing or malformed; it never creates state entries. TWN-015 adds Plant trees and
// Fund buildings buttons that call the injected action callbacks for the selected town.

export const TOWN_GROWTH_POINTS_PER_BUILDING = TOWN_GROWTH_RULES.growthPointsPerBuilding;

export interface TownTilePoint {
  readonly x: number;
  readonly y: number;
}

export interface TownInfoGrowth {
  /** Growth points earned from deliveries. */
  readonly earnedPoints: number;
  /** Growth points spent on added buildings. */
  readonly spentPoints: number;
  /** Unspent growth points. */
  readonly availablePoints: number;
  /** Points needed for one building. */
  readonly pointsPerBuilding: number;
  /** Unspent points needed before the next building can appear. */
  readonly pointsToNextBuilding: number;
  /** Buildings added by growth. */
  readonly buildingsAdded: number;
  /** True when enough unspent points exist for another building. */
  readonly canGrow: boolean;
  /** Buildings still needed to reach the town kind target. */
  readonly remainingToTarget: number;
  readonly summary: string;
}

export interface TownInfoDemand {
  readonly stock: TownDemandCounts;
  readonly delivered: TownDemandCounts;
  readonly consumed: TownDemandCounts;
  readonly shortage: TownDemandCounts;
  readonly totalStock: number;
  readonly totalDelivered: number;
  readonly totalShortage: number;
  readonly settledDays: number;
}

export interface TownInfoRating {
  /** Whole local town rating 0..100. */
  readonly rating: number;
  readonly label: TownRatingLabel;
  readonly labelText: string;
  /** Growth multiplier from the local rating. */
  readonly growthFactor: number;
  /** Growth points per building with demand, rating and funding applied. */
  readonly growthPointsPerBuilding: number;
  readonly visitsInWindow: number;
  readonly targetVisits: number;
  readonly demandRating: number;
  readonly growthFactorFromDemand: number;
}

export interface TownInfoAuthority {
  /** Local authority rating -1000..1000. */
  readonly authorityRating: number;
  readonly stationGateRating: number;
  readonly canBuildStation: boolean;
  readonly fundBuildingsDays: number;
  readonly fundBuildingsActive: boolean;
  readonly treePlantings: number;
  readonly monthlyRecovery: number;
}

export interface TownInfoView {
  readonly townId: number;
  readonly name: string;
  readonly kind: TownState['kind'];
  readonly kindLabel: string;
  readonly kindDescription: string;
  /** Center tile of the town. */
  readonly tile: TownTilePoint;
  /** Current number of building tiles. */
  readonly buildingCount: number;
  /** Target number of building tiles for the town kind. */
  readonly targetBuildings: number;
  /** Tallest building in floors, 0 when the town has no buildings. */
  readonly maxFloors: number;
  /** Sum of floors over all buildings. */
  readonly totalFloors: number;
  readonly growth: TownInfoGrowth;
  readonly demand: TownInfoDemand;
  readonly rating: TownInfoRating;
  readonly authority: TownInfoAuthority;
  readonly buildingsSummary: string;
  readonly kindSummary: string;
}

export interface TownInfoInput {
  readonly state: GameState;
  readonly townId: number | null | undefined;
}

export interface TownInfoActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface TownInfoPanelActions {
  readonly onPlantTrees?: (townId: number) => TownInfoActionResult | void;
  readonly onFundBuildings?: (townId: number) => TownInfoActionResult | void;
}

// --- Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function readNonNegativeInt(value: unknown): number {
  return isNonNegativeInt(value) ? value : 0;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function zeroDemandCounts(): TownDemandCounts {
  return { food: 0, goods: 0, fuel: 0, mail: 0 };
}

function readDemandCounts(value: unknown): TownDemandCounts {
  if (!isRecord(value)) return zeroDemandCounts();
  return {
    food: readNonNegativeInt(value.food),
    goods: readNonNegativeInt(value.goods),
    fuel: readNonNegativeInt(value.fuel),
    mail: readNonNegativeInt(value.mail),
  };
}

function sumCounts(counts: TownDemandCounts): number {
  return counts.food + counts.goods + counts.fuel + counts.mail;
}

function kindLabel(kind: string): string {
  const known = TOWN_TYPES.find((type) => type.id === kind);
  return known ? known.name : kind;
}

function kindDescription(kind: string): string {
  const known = TOWN_TYPES.find((type) => type.id === kind);
  return known ? known.description : '';
}

function readTown(state: GameState, townId: number): TownState | null {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new TypeError('Town info needs a game state with towns.');
  }
  return state.towns.find((town) => isRecord(town) && town.id === townId) ?? null;
}

function readGrowth(state: GameState, townId: number, buildingCount: number, target: number): TownInfoGrowth {
  const holder = state as GameStateWithTownGrowth;
  const rawState = holder.townGrowth;
  let entry: unknown = undefined;
  if (isRecord(rawState) && isRecord(rawState.towns)) {
    entry = rawState.towns[String(townId)];
  }
  const progress = isRecord(entry) ? entry : null;
  const supply = progress && isRecord(progress.supply) ? progress.supply : null;
  const earnedPoints = supply ? readNonNegativeInt(supply.growthPoints) : 0;
  const spentPoints = progress ? readNonNegativeInt(progress.spentGrowthPoints) : 0;
  const buildingsAdded = progress ? readNonNegativeInt(progress.buildingsAdded) : 0;
  const pointsPerBuilding = TOWN_GROWTH_POINTS_PER_BUILDING;
  const availablePoints = Math.max(0, earnedPoints - spentPoints);
  const canGrow = availablePoints >= pointsPerBuilding;
  const remainingToTarget = Math.max(0, target - buildingCount);
  const pointsToNextBuilding = canGrow
    ? 0
    : Math.max(0, pointsPerBuilding - availablePoints);
  const summary =
    `${plural(availablePoints, 'point', 'points')} available · ` +
    `${pointsPerBuilding} per building · ` +
    `${plural(buildingsAdded, 'building', 'buildings')} added by growth`;
  return {
    earnedPoints,
    spentPoints,
    availablePoints,
    pointsPerBuilding,
    pointsToNextBuilding,
    buildingsAdded,
    canGrow,
    remainingToTarget,
    summary,
  };
}

function readDemand(state: GameState, townId: number): TownInfoDemand {
  const holder = state as GameStateWithTownDemand;
  const rawState = holder.townDemand;
  let entry: unknown = undefined;
  if (isRecord(rawState) && isRecord(rawState.towns)) {
    entry = rawState.towns[String(townId)];
  }
  const progress = isRecord(entry) ? entry : null;
  const stock = readDemandCounts(progress?.stock);
  const delivered = readDemandCounts(progress?.delivered);
  const consumed = readDemandCounts(progress?.consumed);
  const shortage = readDemandCounts(progress?.shortage);
  return {
    stock,
    delivered,
    consumed,
    shortage,
    totalStock: sumCounts(stock),
    totalDelivered: sumCounts(delivered),
    totalShortage: sumCounts(shortage),
    settledDays: progress ? readNonNegativeInt(progress.settledDays) : 0,
  };
}

function readEntry(state: GameState, rootKey: string, townId: number): Record<string, unknown> | null {
  const holder = state as unknown as Record<string, unknown>;
  const root = holder[rootKey];
  if (!isRecord(root) || !isRecord(root.towns)) return null;
  const entry = root.towns[String(townId)];
  return isRecord(entry) ? entry : null;
}

function currentDayOf(state: GameState): number {
  return typeof state.day === 'number' && Number.isFinite(state.day) && state.day > 0
    ? Math.floor(state.day)
    : 0;
}

function currentTickOf(state: GameState): number {
  const day = typeof state.day === 'number' && Number.isFinite(state.day) ? state.day : 0;
  const tickInDay =
    typeof state.tickInDay === 'number' && Number.isFinite(state.tickInDay) ? state.tickInDay : 0;
  return Math.max(0, Math.floor(day * TICKS_PER_DAY + tickInDay));
}

function readAuthority(state: GameState, townId: number): TownInfoAuthority {
  const raw = readEntry(state, 'townAuthority', townId);
  const day = currentDayOf(state);
  let authorityRating: number = TOWN_AUTHORITY_RULES.startRating;
  if (
    raw &&
    typeof raw.authorityRating === 'number' &&
    Number.isInteger(raw.authorityRating) &&
    raw.authorityRating >= TOWN_AUTHORITY_RULES.minRating &&
    raw.authorityRating <= TOWN_AUTHORITY_RULES.maxRating
  ) {
    authorityRating = raw.authorityRating;
  }
  let fundBuildingsDays =
    raw && isNonNegativeInt(raw.fundBuildingsDays)
      ? Math.min(TOWN_AUTHORITY_RULES.fundBuildingsDays, raw.fundBuildingsDays)
      : 0;
  const lastDay = raw && isNonNegativeInt(raw.lastDay) ? raw.lastDay : day;
  const treePlantings = raw && isNonNegativeInt(raw.treePlantings) ? raw.treePlantings : 0;
  if (day > lastDay) {
    const elapsed = day - lastDay;
    if (fundBuildingsDays > 0) {
      fundBuildingsDays = Math.max(0, fundBuildingsDays - elapsed);
    }
    if (authorityRating < TOWN_AUTHORITY_RULES.startRating) {
      const months =
        Math.floor(day / TOWN_AUTHORITY_RULES.daysPerMonth) -
        Math.floor(lastDay / TOWN_AUTHORITY_RULES.daysPerMonth);
      if (months > 0) {
        authorityRating = Math.min(
          TOWN_AUTHORITY_RULES.startRating,
          authorityRating + months * TOWN_AUTHORITY_RULES.monthlyRecovery,
        );
      }
    }
  }
  return {
    authorityRating,
    stationGateRating: TOWN_AUTHORITY_RULES.stationGateRating,
    canBuildStation: authorityRating >= TOWN_AUTHORITY_RULES.stationGateRating,
    fundBuildingsDays,
    fundBuildingsActive: fundBuildingsDays > 0,
    treePlantings,
    monthlyRecovery: TOWN_AUTHORITY_RULES.monthlyRecovery,
  };
}

function readRating(
  state: GameState,
  townId: number,
  kind: string,
  demandRating: number,
  lastSatisfaction: number,
  settledDays: number,
  goalDelivered: number,
  authority: TownInfoAuthority,
): TownInfoRating {
  const progress = readEntry(state, 'townRating', townId);
  const rawVisits = progress && Array.isArray(progress.visits) ? progress.visits : [];
  let visitsInWindow = 0;
  let reliabilitySum = 0;
  let latestTick = 0;
  for (const raw of rawVisits) {
    if (!isRecord(raw)) continue;
    if (!isNonNegativeInt(raw.tick)) continue;
    if (raw.tick > latestTick) latestTick = raw.tick;
  }
  const reference = Math.max(currentTickOf(state), latestTick);
  for (const raw of rawVisits) {
    if (!isRecord(raw)) continue;
    if (!isNonNegativeInt(raw.tick)) continue;
    if (typeof raw.reliability !== 'number' || !Number.isFinite(raw.reliability)) continue;
    if (raw.tick <= reference && reference - raw.tick <= TOWN_RATING_RULES.windowDays * TICKS_PER_DAY) {
      visitsInWindow += 1;
      reliabilitySum += Math.max(0, Math.min(1, raw.reliability));
    }
  }
  const frequencyScore = Math.min(1, visitsInWindow / TOWN_RATING_RULES.targetVisits);
  const reliabilityScore = visitsInWindow === 0 ? 0 : reliabilitySum / visitsInWindow;
  const demandScore = demandRating / 100;
  const weighted =
    TOWN_RATING_RULES.frequencyWeight * frequencyScore +
    TOWN_RATING_RULES.reliabilityWeight * reliabilityScore +
    TOWN_RATING_RULES.unmetDemandWeight * demandScore;
  const rating = Math.max(
    TOWN_RATING_RULES.minRating,
    Math.min(TOWN_RATING_RULES.maxRating, Math.round(weighted * 100)),
  );
  const label: TownRatingLabel =
    rating < TOWN_RATING_RULES.poorBelow
      ? 'poor'
      : rating < TOWN_RATING_RULES.fairBelow
        ? 'fair'
        : rating < TOWN_RATING_RULES.goodBelow
          ? 'good'
          : 'excellent';
  const growthFactor =
    TOWN_RATING_RULES.minGrowthFactor +
    (TOWN_RATING_RULES.maxGrowthFactor - TOWN_RATING_RULES.minGrowthFactor) * (rating / 100);
  const demandFactor =
    settledDays === 0
      ? 1
      : TOWN_DEMAND_RULES.growthFactorMin +
        (TOWN_DEMAND_RULES.growthFactorMax - TOWN_DEMAND_RULES.growthFactorMin) * lastSatisfaction;
  const goal = TOWN_GROWTH_GOALS[kind as keyof typeof TOWN_GROWTH_GOALS] ?? null;
  const goalFactor =
    goal === null
      ? 1
      : goalDelivered >= goal.amount
        ? TOWN_DEMAND_RULES.goalMetGrowthFactor
        : TOWN_DEMAND_RULES.goalUnmetGrowthFactor;
  const baseThreshold = Math.max(
    1,
    Math.round(TOWN_GROWTH_RULES.growthPointsPerBuilding / (demandFactor * goalFactor)),
  );
  const fundedDivisor = authority.fundBuildingsActive
    ? TOWN_AUTHORITY_RULES.fundBuildingsGrowthDivisor
    : 1;
  return {
    rating,
    label,
    labelText: TOWN_RATING_LABELS[label],
    growthFactor,
    growthPointsPerBuilding: Math.max(1, Math.round(baseThreshold / growthFactor / fundedDivisor)),
    visitsInWindow,
    targetVisits: TOWN_RATING_RULES.targetVisits,
    demandRating,
    growthFactorFromDemand: demandFactor,
  };
}

function readDemandRatingInfo(state: GameState, townId: number): {
  demandRating: number;
  lastSatisfaction: number;
  settledDays: number;
  goalDelivered: number;
} {
  const raw = readEntry(state, 'townDemand', townId);
  if (!raw) {
    return { demandRating: 100, lastSatisfaction: 1, settledDays: 0, goalDelivered: 0 };
  }
  const settledDays = readNonNegativeInt(raw.settledDays);
  const lastSatisfaction =
    typeof raw.lastSatisfaction === 'number' &&
    Number.isFinite(raw.lastSatisfaction) &&
    raw.lastSatisfaction >= 0 &&
    raw.lastSatisfaction <= 1
      ? raw.lastSatisfaction
      : 0;
  const goalDelivered = isNonNegativeInt(raw.goalDelivered) ? raw.goalDelivered : 0;
  if (settledDays === 0) {
    return { demandRating: 100, lastSatisfaction: 1, settledDays: 0, goalDelivered };
  }
  const consumed = sumCounts(readDemandCounts(raw.consumed));
  const shortage = sumCounts(readDemandCounts(raw.shortage));
  const total = consumed + shortage;
  const lifetime = total > 0 ? consumed / total : 1;
  const score =
    TOWN_DEMAND_RULES.lifetimeRatingWeight * lifetime +
    TOWN_DEMAND_RULES.lastDayRatingWeight * lastSatisfaction;
  const demandRating = Math.max(0, Math.min(100, Math.round(score * 100)));
  return { demandRating, lastSatisfaction, settledDays, goalDelivered };
}

// --- View builder ---

/**
 * Build the read-only town info view. Returns null when the town id is not in the state.
 * Throws TypeError for a malformed state or town id.
 */
export function buildTownInfoView(state: GameState, townId: number): TownInfoView | null {
  if (!Number.isInteger(townId) || townId < 1) {
    throw new TypeError('Town info needs a positive integer town id.');
  }
  const town = readTown(state, townId);
  if (!town) return null;
  const type = (() => {
    try {
      return getTownType(town.kind);
    } catch {
      return null;
    }
  })();
  const targetBuildings = type ? type.buildings : 0;
  const buildings = Array.isArray(town.buildings) ? town.buildings : [];
  const buildingCount = buildings.length;
  const totalFloors = buildings.reduce(
    (sum, building) => sum + (isRecord(building) ? readNonNegativeInt(building.floors) : 0),
    0,
  );
  const maxFloors = buildings.reduce(
    (max, building) => Math.max(max, isRecord(building) ? readNonNegativeInt(building.floors) : 0),
    0,
  );
  const growth = readGrowth(state, town.id, buildingCount, targetBuildings);
  const demand = readDemand(state, town.id);
  const authority = readAuthority(state, town.id);
  const demandInfo = readDemandRatingInfo(state, town.id);
  const rating = readRating(
    state,
    town.id,
    town.kind,
    demandInfo.demandRating,
    demandInfo.lastSatisfaction,
    demandInfo.settledDays,
    demandInfo.goalDelivered,
    authority,
  );
  const label = kindLabel(town.kind);
  const buildingsSummary =
    targetBuildings > 0
      ? `${plural(buildingCount, 'building', 'buildings')} of ${targetBuildings} for a ${label.toLowerCase()}`
      : plural(buildingCount, 'building', 'buildings');
  const kindSummary = type
    ? `${label}: up to ${plural(type.buildings, 'building', 'buildings')} within ${type.radius} tiles`
    : label;
  return {
    townId: town.id,
    name: typeof town.name === 'string' && town.name.trim() !== '' ? town.name : `Town ${town.id}`,
    kind: town.kind,
    kindLabel: label,
    kindDescription: kindDescription(town.kind),
    tile: {
      x: isRecord(town.tile) ? readNonNegativeInt(town.tile.x) : 0,
      y: isRecord(town.tile) ? readNonNegativeInt(town.tile.y) : 0,
    },
    buildingCount,
    targetBuildings,
    maxFloors,
    totalFloors,
    growth,
    demand,
    rating,
    authority,
    buildingsSummary,
    kindSummary,
  };
}

// --- DOM helpers ---

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class TownInfoPanel {
  readonly id = 'townInfo';

  private root: HTMLElement | null = null;
  private townId: number | null = null;
  private state: GameState | null = null;
  private view: TownInfoView | null = null;
  private actions: TownInfoPanelActions;
  private message: { readonly kind: 'info' | 'error'; readonly text: string } | null = null;

  constructor(actions: TownInfoPanelActions = {}) {
    this.actions = actions;
  }

  setActions(actions: TownInfoPanelActions = {}): void {
    this.actions = actions;
    this.render();
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Town info panel needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) this.root.replaceChildren();
    this.root = root;
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
  }

  update(input: TownInfoInput): void {
    if (!isRecord(input)) {
      throw new TypeError('Town info update needs a state and a town id.');
    }
    this.townId = input.townId ?? null;
    this.state = input.state;
    this.message = null;
    this.view = null;
    if (this.townId !== null) {
      try {
        this.view = buildTownInfoView(input.state, this.townId);
        if (!this.view) {
          this.message = { kind: 'info', text: `Town ${this.townId} was not found.` };
        }
      } catch (error) {
        this.message = {
          kind: 'error',
          text: error instanceof Error ? error.message : 'Cannot read town info.',
        };
      }
    }
    this.render();
  }

  getView(): TownInfoView | null {
    return this.view;
  }

  getMessage(): { readonly kind: 'info' | 'error'; readonly text: string } | null {
    return this.message ? { ...this.message } : null;
  }

  private runTownAction(action: 'plant-trees' | 'fund-buildings'): void {
    const townId = this.townId;
    if (townId === null) return;
    const callback = action === 'plant-trees' ? this.actions.onPlantTrees : this.actions.onFundBuildings;
    if (!callback) return;
    this.message = null;
    try {
      const result = callback(townId);
      if (result && result.ok === false) {
        this.message = {
          kind: 'error',
          text: result.error ?? (action === 'plant-trees' ? 'Cannot plant trees.' : 'Cannot fund buildings.'),
        };
      } else {
        this.message = {
          kind: 'info',
          text: action === 'plant-trees' ? 'Trees planted.' : 'Buildings funded.',
        };
      }
    } catch (error) {
      this.message = {
        kind: 'error',
        text: error instanceof Error ? error.message : 'Town action failed.',
      };
    }
    if (this.state) {
      try {
        this.view = buildTownInfoView(this.state, townId);
      } catch {
        this.view = null;
      }
    }
    this.render();
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    const panel = el('div', 'town-info');
    panel.dataset.townId = this.townId !== null ? String(this.townId) : '';
    panel.dataset.hasTown = this.view ? 'true' : 'false';

    const title = el('h3', 'town-info-title');
    title.textContent = this.view ? this.view.name : 'Town info';
    panel.append(title);

    if (this.message) {
      const message = el('p', `town-info-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    if (this.view) {
      panel.dataset.kind = this.view.kind;

      const kind = el('div', 'town-info-kind');
      const kindName = el('span', 'town-info-kind-label');
      kindName.textContent = this.view.kindLabel;
      kind.append(kindName);
      if (this.view.kindDescription !== '') {
        const description = el('span', 'town-info-kind-description');
        description.textContent = this.view.kindDescription;
        kind.append(description);
      }
      panel.append(kind);

      const rows = el('dl', 'town-info-rows');
      const addRow = (labelText: string, valueText: string, key: string): void => {
        const row = el('div', `town-info-row town-info-row-${key}`);
        row.dataset.field = key;
        const label = el('dt', 'town-info-row-label');
        label.textContent = labelText;
        const value = el('dd', 'town-info-row-value');
        value.textContent = valueText;
        row.append(label, value);
        rows.append(row);
      };

      addRow('Kind', this.view.kindSummary, 'kind');
      addRow('Buildings', this.view.buildingsSummary, 'buildings');
      addRow(
        'Height',
        this.view.buildingCount > 0
          ? `Tallest ${plural(this.view.maxFloors, 'floor', 'floors')} · ${plural(this.view.totalFloors, 'floor', 'floors')} in total`
          : 'No buildings',
        'height',
      );
      addRow('Growth', this.view.growth.summary, 'growth');
      addRow(
        'Next building',
        this.view.growth.canGrow
          ? 'Ready to grow'
          : this.view.growth.remainingToTarget === 0
            ? 'Target reached'
            : `Needs ${plural(this.view.growth.pointsToNextBuilding, 'point', 'points')}`,
        'next-building',
      );
      addRow('Local rating', `${this.view.rating.labelText} (${this.view.rating.rating})`, 'rating');
      addRow('Authority rating', `${this.view.authority.authorityRating}`, 'authority');
      addRow(
        'Funded days',
        plural(this.view.authority.fundBuildingsDays, 'day', 'days'),
        'funded',
      );
      addRow(
        'Center',
        `${this.view.tile.x}, ${this.view.tile.y}`,
        'center',
      );
      panel.append(rows);

      const actions = el('div', 'town-info-actions');
      const plantTrees = el('button', 'town-info-action town-info-action-plant-trees town-info-plant-trees');
      plantTrees.type = 'button';
      plantTrees.dataset.action = 'plant-trees';
      plantTrees.dataset.townId = String(this.view.townId);
      plantTrees.textContent = 'Plant trees';
      plantTrees.disabled = !this.actions.onPlantTrees;
      if (typeof plantTrees.addEventListener === 'function') {
        plantTrees.addEventListener('click', () => this.runTownAction('plant-trees'));
      }
      const fundBuildings = el('button', 'town-info-action town-info-action-fund-buildings town-info-fund-buildings');
      fundBuildings.type = 'button';
      fundBuildings.dataset.action = 'fund-buildings';
      fundBuildings.dataset.townId = String(this.view.townId);
      fundBuildings.textContent = 'Fund buildings';
      fundBuildings.disabled = !this.actions.onFundBuildings;
      if (typeof fundBuildings.addEventListener === 'function') {
        fundBuildings.addEventListener('click', () => this.runTownAction('fund-buildings'));
      }
      actions.append(plantTrees, fundBuildings);
      panel.append(actions);

      const demand = el('div', 'town-info-demand');
      demand.dataset.totalStock = String(this.view.demand.totalStock);
      demand.dataset.totalDelivered = String(this.view.demand.totalDelivered);
      const demandTitle = el('h4', 'town-info-subtitle');
      demandTitle.textContent = 'Town demand';
      const demandStock = el('p', 'town-info-demand-stock');
      demandStock.textContent = `Stock: food ${this.view.demand.stock.food} · goods ${this.view.demand.stock.goods} · fuel ${this.view.demand.stock.fuel} · mail ${this.view.demand.stock.mail}`;
      const demandDelivered = el('p', 'town-info-demand-delivered');
      demandDelivered.textContent = `Delivered ${plural(this.view.demand.totalDelivered, 'unit', 'units')} · shortage ${plural(this.view.demand.totalShortage, 'unit', 'units')}`;
      demand.append(demandTitle, demandStock, demandDelivered);
      panel.append(demand);
    } else if (!this.message) {
      const empty = el('p', 'town-info-empty');
      empty.textContent = 'Select a town to see its details.';
      panel.append(empty);
    }

    root.append(panel);
  }
}

export function createTownInfoPanel(actions: TownInfoPanelActions = {}): TownInfoPanel {
  return new TownInfoPanel(actions);
}
