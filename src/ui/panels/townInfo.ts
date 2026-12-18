import { TOWN_TYPES, getTownType } from '../../data/towns';
import type { GameState, TownState } from '../../sim/types';
import { TOWN_GROWTH_RULES, type GameStateWithTownGrowth } from '../../sim/towns/growth';
import type { TownDemandCounts, GameStateWithTownDemand } from '../../sim/towns/demand';

// UI-023 town info panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// Shows the name, kind, buildings and growth of a selected town. The panel is read-only:
// the view builder and the panel never write to the game state. Optional town growth and
// demand fields are read directly from the state and fall back to zero values when the
// fields are missing or malformed. The helper functions in src/sim/towns/* create default
// state entries on read, so this panel does not call them.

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
  readonly buildingsSummary: string;
  readonly kindSummary: string;
}

export interface TownInfoInput {
  readonly state: GameState;
  readonly townId: number | null | undefined;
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
  private view: TownInfoView | null = null;
  private message: { readonly kind: 'info' | 'error'; readonly text: string } | null = null;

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
      addRow(
        'Center',
        `${this.view.tile.x}, ${this.view.tile.y}`,
        'center',
      );
      panel.append(rows);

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

export function createTownInfoPanel(): TownInfoPanel {
  return new TownInfoPanel();
}
