import * as THREE from 'three';
import { getTownType, type TownKind, type TownType } from '../../../data/towns';
import {
  TOWN_DEMAND_RATES,
  TOWN_DEMAND_RULES,
  type TownDemandCounts,
  type TownDemandRates,
  type TownDemandState,
} from '../../../sim/towns/demand';
import {
  TOWN_GROWTH_RULES,
  type TownGrowthState,
} from '../../../sim/towns/growth';
import type { GameState, TownState } from '../../../sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from '../../coords';
import { createTownMesh } from '../../towns';

// VIS-007 town visual states and growth. Visual-only: reads the simulation state, the
// optional TWN-001 townGrowth field and the optional TWN-003 townDemand field. It never
// writes or creates state, so a missing field renders as neutral with no data.
//
// Each town has a visual state with:
// - density: current buildings relative to the town kind's target building count;
// - growth: unspent growth points, progress to the next building (with the demand-adjusted
//   threshold) and a growth stage;
// - demand: last-day satisfaction, rating, growth factor, stock, daily rates and a level.
//
// The marker overlay shows the three states above the town center: a growth bar colored
// by stage, a density bar colored from the town type palette, and a demand shape.
//
// TownStateLayer draws town buildings incrementally: the first sync builds every town,
// and later syncs build only the buildings added since the previous sync. Existing
// building meshes are kept, so new buildings appear without rebuilding the whole world.

export type TownDensityLevel = 'sparse' | 'settled' | 'dense' | 'full';
export type TownGrowthStage = 'idle' | 'growing' | 'ready' | 'complete';
export type TownDemandLevel = 'unsettled' | 'shortage' | 'partial' | 'served';
export type TownDemandShape = 'ring' | 'cross' | 'diamond' | 'dot';

export type TownStateSource = GameState & {
  readonly townGrowth?: TownGrowthState;
  readonly townDemand?: TownDemandState;
};

export const TOWN_STATE_RULES = Object.freeze({
  sparseBelow: 0.34,
  denseBelow: 0.67,
  fallbackWallColor: 0xe8dfca,
  fallbackRoofColor: 0xa3523f,
});

export const TOWN_STATE_MARKER_STYLE = Object.freeze({
  // Height above the town center ground for the marker origin.
  lift: 2.55,
  gaugeBottom: 0.04,
  gaugeHeight: 0.44,
  gaugeWidth: 0.13,
  gaugeGap: 0.07,
  gaugeDepth: 0.05,
  gaugeInset: 0.012,
  baseHeight: 0.045,
  baseDepth: 0.09,
  demandY: 0.62,
  trackColor: 0x1e293b,
});

export const TOWN_GROWTH_STAGE_STYLES: Readonly<
  Record<TownGrowthStage, { readonly label: string; readonly color: number }>
> = Object.freeze({
  idle: Object.freeze({ label: 'Idle', color: 0x94a3b8 }),
  growing: Object.freeze({ label: 'Growing', color: 0x22c55e }),
  ready: Object.freeze({ label: 'Building due', color: 0xfacc15 }),
  complete: Object.freeze({ label: 'Built out', color: 0x38bdf8 }),
});

export const TOWN_DEMAND_LEVEL_STYLES: Readonly<
  Record<TownDemandLevel, { readonly label: string; readonly color: number; readonly shape: TownDemandShape }>
> = Object.freeze({
  unsettled: Object.freeze({ label: 'No demand data', color: 0x94a3b8, shape: 'dot' as const }),
  shortage: Object.freeze({ label: 'Shortage', color: 0xef4444, shape: 'cross' as const }),
  partial: Object.freeze({ label: 'Partly served', color: 0xf59e0b, shape: 'diamond' as const }),
  served: Object.freeze({ label: 'Served', color: 0x22c55e, shape: 'ring' as const }),
});

export interface TownGrowthVisual {
  readonly supplyPoints: number;
  readonly spentPoints: number;
  // Unspent growth points ready to spend on buildings.
  readonly points: number;
  // Demand-adjusted points needed for one building.
  readonly pointsPerBuilding: number;
  // 0..1 progress from unspent points toward the next building.
  readonly progress: number;
  readonly pointsToNext: number;
  readonly buildingsAdded: number;
  readonly stage: TownGrowthStage;
  readonly stageLabel: string;
  readonly stageColor: number;
}

export interface TownDemandVisual {
  readonly settledDays: number;
  readonly rating: number;
  readonly satisfaction: number;
  readonly lastSatisfaction: number;
  readonly growthFactor: number;
  readonly level: TownDemandLevel;
  readonly levelLabel: string;
  readonly levelColor: number;
  readonly shape: TownDemandShape;
  readonly stock: TownDemandCounts;
  readonly dailyRates: TownDemandRates;
  readonly lastDayDemand: number;
  readonly lastDayShortage: number;
  // Total stock against total daily demand, clamped to 0..1.
  readonly stockFill: number;
}

export interface TownVisualState {
  readonly townId: number;
  readonly name: string;
  readonly kind: TownKind;
  readonly typeName: string;
  readonly buildings: number;
  readonly targetBuildings: number;
  readonly density: number;
  readonly densityLevel: TownDensityLevel;
  readonly colors: {
    readonly wall: number;
    readonly roof: number;
  };
  readonly growth: TownGrowthVisual;
  readonly demand: TownDemandVisual;
}

const DEMAND_CATEGORIES = ['food', 'goods', 'fuel', 'mail'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(1, value);
}

function finiteNonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function wholeNonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function readCountsField(raw: unknown): TownDemandCounts {
  const source = isRecord(raw) ? raw : {};
  return {
    food: wholeNonNegative(source.food),
    goods: wholeNonNegative(source.goods),
    fuel: wholeNonNegative(source.fuel),
    mail: wholeNonNegative(source.mail),
  };
}

function sumCounts(counts: TownDemandCounts): number {
  let total = 0;
  for (const category of DEMAND_CATEGORIES) total += counts[category];
  return total;
}

function hasSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function firstColor(colors: readonly number[] | undefined, fallback: number): number {
  return Array.isArray(colors) && colors.length > 0 && Number.isFinite(colors[0])
    ? colors[0]!
    : fallback;
}

// Density level from the clamped 0..1 building density.
export function getTownDensityLevel(density: number): TownDensityLevel {
  const value = clamp01(density);
  if (value <= 0) return 'sparse';
  if (value < TOWN_STATE_RULES.sparseBelow) return 'sparse';
  if (value < TOWN_STATE_RULES.denseBelow) return 'settled';
  if (value < 1 - 1e-9) return 'dense';
  return 'full';
}

// Read-only growth progress for one town. Never creates or changes townGrowth.
function readGrowthProgress(
  state: TownStateSource,
  townId: number,
): {
  supplyPoints: number;
  spentPoints: number;
  buildingsAdded: number;
} {
  const root = state.townGrowth;
  if (!isRecord(root) || !isRecord(root.towns)) {
    return { supplyPoints: 0, spentPoints: 0, buildingsAdded: 0 };
  }
  const entry = (root.towns as Record<string, unknown>)[String(townId)];
  if (!isRecord(entry)) return { supplyPoints: 0, spentPoints: 0, buildingsAdded: 0 };
  const supply = isRecord(entry.supply) ? entry.supply : {};
  const supplyPoints = finiteNonNegative(supply.growthPoints);
  const spentPoints = Math.min(supplyPoints, finiteNonNegative(entry.spentGrowthPoints));
  return {
    supplyPoints,
    spentPoints,
    buildingsAdded: wholeNonNegative(entry.buildingsAdded),
  };
}

// Read-only demand progress for one town. Never creates or changes townDemand.
function readDemandProgress(state: TownStateSource, townId: number): Record<string, unknown> | null {
  const root = state.townDemand;
  if (!isRecord(root) || !isRecord(root.towns)) return null;
  const entry = (root.towns as Record<string, unknown>)[String(townId)];
  return isRecord(entry) ? entry : null;
}

// Demand visual state from a raw TWN-003 progress entry (or null when the town has none).
// Mirrors townDemandRating, townGrowthFactor and townGrowthPointsPerBuilding read-only.
export function getTownDemandVisual(
  townKind: string,
  progress: unknown,
): TownDemandVisual {
  const type = getTownType(townKind);
  const rates = TOWN_DEMAND_RATES[type.id];
  const dailyRates: TownDemandRates = {
    food: rates.food,
    goods: rates.goods,
    fuel: rates.fuel,
    mail: rates.mail,
  };
  const entry = isRecord(progress) ? progress : {};
  const settledDays = wholeNonNegative(entry.settledDays);
  const lastSatisfaction = clamp01(
    typeof entry.lastSatisfaction === 'number' && Number.isFinite(entry.lastSatisfaction)
      ? entry.lastSatisfaction
      : 1,
  );
  const stock = readCountsField(entry.stock);
  const consumed = readCountsField(entry.consumed);
  const shortage = readCountsField(entry.shortage);

  const consumedTotal = sumCounts(consumed);
  const shortageTotal = sumCounts(shortage);
  const lifetime =
    settledDays === 0 || consumedTotal + shortageTotal <= 0
      ? 1
      : consumedTotal / (consumedTotal + shortageTotal);
  const rating =
    settledDays === 0
      ? 100
      : Math.max(
          0,
          Math.min(
            100,
            Math.round(
              (TOWN_DEMAND_RULES.lifetimeRatingWeight * lifetime +
                TOWN_DEMAND_RULES.lastDayRatingWeight * lastSatisfaction) *
                100,
            ),
          ),
        );
  const growthFactor =
    settledDays === 0
      ? 1
      : TOWN_DEMAND_RULES.growthFactorMin +
        (TOWN_DEMAND_RULES.growthFactorMax - TOWN_DEMAND_RULES.growthFactorMin) *
          lastSatisfaction;

  let level: TownDemandLevel;
  if (settledDays === 0) level = 'unsettled';
  else if (lastSatisfaction <= 0) level = 'shortage';
  else if (lastSatisfaction < 1 - 1e-9) level = 'partial';
  else level = 'served';
  const style = TOWN_DEMAND_LEVEL_STYLES[level];

  const totalStock = sumCounts(stock);
  const totalRates = sumCounts(dailyRates);
  const stockFill = totalRates > 0 ? clamp01(totalStock / totalRates) : 0;

  return Object.freeze({
    settledDays,
    rating,
    satisfaction: lifetime,
    lastSatisfaction,
    growthFactor,
    level,
    levelLabel: style.label,
    levelColor: style.color,
    shape: style.shape,
    stock: Object.freeze(stock),
    dailyRates: Object.freeze(dailyRates),
    lastDayDemand: wholeNonNegative(entry.lastDayDemand),
    lastDayShortage: wholeNonNegative(entry.lastDayShortage),
    stockFill,
  });
}

// Pure visual state for one town. Reads state and returns fresh frozen data without
// changing the simulation state.
export function getTownVisualState(state: TownStateSource, town: TownState): TownVisualState {
  const type: TownType = getTownType(town.kind);
  const buildings = Array.isArray(town.buildings) ? town.buildings.length : 0;
  const targetBuildings = Math.max(1, type.buildings);
  const density = clamp01(buildings / targetBuildings);
  const densityLevel = getTownDensityLevel(density);

  const rawGrowth = readGrowthProgress(state, town.id);
  const rawDemand = readDemandProgress(state, town.id);
  const demand = getTownDemandVisual(type.id, rawDemand);

  const pointsPerBuilding =
    demand.settledDays === 0
      ? TOWN_GROWTH_RULES.growthPointsPerBuilding
      : Math.max(
          1,
          Math.round(TOWN_GROWTH_RULES.growthPointsPerBuilding / demand.growthFactor),
        );
  const points = Math.max(0, rawGrowth.supplyPoints - rawGrowth.spentPoints);
  const progress = clamp01(points / pointsPerBuilding);

  let stage: TownGrowthStage;
  if (density >= 1 - 1e-9) stage = 'complete';
  else if (points >= pointsPerBuilding - 1e-9) stage = 'ready';
  else if (points > 0) stage = 'growing';
  else stage = 'idle';
  const stageStyle = TOWN_GROWTH_STAGE_STYLES[stage];

  const growth: TownGrowthVisual = Object.freeze({
    supplyPoints: rawGrowth.supplyPoints,
    spentPoints: rawGrowth.spentPoints,
    points,
    pointsPerBuilding,
    progress,
    pointsToNext: Math.max(0, pointsPerBuilding - points),
    buildingsAdded: rawGrowth.buildingsAdded,
    stage,
    stageLabel: stageStyle.label,
    stageColor: stageStyle.color,
  });

  return Object.freeze({
    townId: town.id,
    name: town.name,
    kind: town.kind,
    typeName: type.name,
    buildings,
    targetBuildings,
    density,
    densityLevel,
    colors: Object.freeze({
      wall: firstColor(type.wallColors, TOWN_STATE_RULES.fallbackWallColor),
      roof: firstColor(type.roofColors, TOWN_STATE_RULES.fallbackRoofColor),
    }),
    growth,
    demand,
  });
}

// Read the visual state of every town in the state. The source state is not changed.
export function readTownVisualStates(state: TownStateSource): readonly TownVisualState[] {
  const towns = Array.isArray(state?.towns) ? state.towns : [];
  return Object.freeze(towns.map((town) => getTownVisualState(state, town)));
}

// --- Marker overlay ---------------------------------------------------------------

interface MarkerGaugeNodes {
  readonly group: THREE.Group;
  readonly fill: THREE.Mesh;
  readonly fillMaterial: THREE.MeshLambertMaterial;
}

interface MarkerDemandNodes {
  readonly group: THREE.Group;
  readonly material: THREE.MeshLambertMaterial;
  shape: TownDemandShape | null;
}

interface MarkerNodes {
  readonly growth: MarkerGaugeNodes;
  readonly density: MarkerGaugeNodes;
  readonly base: THREE.Mesh;
  readonly baseMaterial: THREE.MeshLambertMaterial;
  readonly demand: MarkerDemandNodes;
}

const MARKERS = new WeakMap<THREE.Group, MarkerNodes>();

function createMarkerGauge(name: string, x: number): MarkerGaugeNodes {
  const style = TOWN_STATE_MARKER_STYLE;
  const group = new THREE.Group();
  group.name = name;
  group.position.set(x, style.gaugeBottom + style.gaugeHeight / 2, 0);

  const track = new THREE.Mesh(
    new THREE.BoxGeometry(style.gaugeWidth, style.gaugeHeight, style.gaugeDepth),
    new THREE.MeshLambertMaterial({ color: style.trackColor }),
  );
  track.name = `${name}-track`;
  group.add(track);

  const fillMaterial = new THREE.MeshLambertMaterial({ color: style.trackColor });
  const fill = new THREE.Mesh(
    new THREE.BoxGeometry(style.gaugeWidth - style.gaugeInset * 2, 1, style.gaugeDepth + 0.02),
    fillMaterial,
  );
  fill.name = `${name}-fill`;
  fill.visible = false;
  group.add(fill);
  return { group, fill, fillMaterial };
}

function disposeDemandShapes(demand: MarkerDemandNodes): void {
  for (const child of [...demand.group.children]) {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) mesh.geometry.dispose();
    demand.group.remove(child);
  }
}

function buildDemandShape(demand: MarkerDemandNodes, shape: TownDemandShape): void {
  if (demand.shape === shape) return;
  disposeDemandShapes(demand);
  demand.shape = shape;
  const material = demand.material;
  switch (shape) {
    case 'ring': {
      const mesh = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.032, 6, 16), material);
      mesh.name = 'town-marker-demand-ring';
      demand.group.add(mesh);
      break;
    }
    case 'cross': {
      for (const sign of [-1, 1]) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.065, 0.055), material);
        mesh.name = sign < 0 ? 'town-marker-demand-cross-a' : 'town-marker-demand-cross-b';
        mesh.rotation.z = sign * (Math.PI / 4);
        demand.group.add(mesh);
      }
      break;
    }
    case 'diamond': {
      const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.12, 0), material);
      mesh.name = 'town-marker-demand-diamond';
      demand.group.add(mesh);
      break;
    }
    case 'dot': {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), material);
      mesh.name = 'town-marker-demand-dot';
      demand.group.add(mesh);
      break;
    }
  }
}

// Build a town state marker group. It floats above the town center and is updated with
// updateTownStateMarker; add it to the scene root (not the rotating town mesh).
export function createTownStateMarker(): THREE.Group {
  const style = TOWN_STATE_MARKER_STYLE;
  const group = new THREE.Group();
  group.name = 'town-state-marker';

  const offset = (style.gaugeWidth + style.gaugeGap) / 2;
  const growth = createMarkerGauge('town-marker-growth', -offset);
  const density = createMarkerGauge('town-marker-density', offset);
  group.add(growth.group);
  group.add(density.group);

  const baseMaterial = new THREE.MeshLambertMaterial({ color: style.trackColor });
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(2 * offset + style.gaugeWidth, style.baseHeight, style.baseDepth),
    baseMaterial,
  );
  base.name = 'town-marker-base';
  base.position.set(0, style.baseHeight / 2, 0);
  group.add(base);

  const demandGroup = new THREE.Group();
  demandGroup.name = 'town-marker-demand';
  demandGroup.position.set(0, style.demandY, 0);
  group.add(demandGroup);
  const demand: MarkerDemandNodes = {
    group: demandGroup,
    material: new THREE.MeshLambertMaterial({ color: TOWN_DEMAND_LEVEL_STYLES.unsettled.color }),
    shape: null,
  };

  group.visible = false;
  group.userData = {};
  MARKERS.set(group, { growth, density, base, baseMaterial, demand });
  return group;
}

function applyMarkerGauge(
  gauge: MarkerGaugeNodes,
  fraction: number,
  color: number,
): void {
  const style = TOWN_STATE_MARKER_STYLE;
  const innerHeight = style.gaugeHeight - style.gaugeInset * 2;
  const height = clamp01(fraction) * innerHeight;
  const baseY = -style.gaugeHeight / 2 + style.gaugeInset;
  gauge.fill.visible = height > 0;
  gauge.fill.scale.y = height;
  gauge.fill.position.set(0, baseY + height / 2, style.gaugeDepth / 2 + 0.006);
  gauge.fillMaterial.color.setHex(color);
}

// Update a marker from a town visual state. Optional world coordinates place the marker
// above the town center.
export function updateTownStateMarker(
  marker: THREE.Group,
  visual: TownVisualState,
  worldX?: number,
  worldY?: number,
  worldZ?: number,
): void {
  const nodes = MARKERS.get(marker);
  if (!nodes) throw new Error('Town state marker was not created by createTownStateMarker.');

  applyMarkerGauge(nodes.growth, visual.growth.progress, visual.growth.stageColor);
  applyMarkerGauge(nodes.density, visual.density, visual.colors.roof);
  nodes.baseMaterial.color.setHex(visual.colors.wall);

  buildDemandShape(nodes.demand, visual.demand.shape);
  nodes.demand.material.color.setHex(visual.demand.levelColor);
  nodes.demand.group.userData = visual.demand;

  if (
    typeof worldX === 'number' &&
    typeof worldY === 'number' &&
    typeof worldZ === 'number' &&
    Number.isFinite(worldX) &&
    Number.isFinite(worldY) &&
    Number.isFinite(worldZ)
  ) {
    marker.position.set(worldX, worldY, worldZ);
  }

  marker.visible = true;
  marker.userData = visual;
}

// Free every geometry and material in a marker and detach it from its parent.
export function disposeTownStateMarker(marker: THREE.Group | null | undefined): void {
  if (!marker) return;
  MARKERS.delete(marker);
  marker.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  marker.clear();
  marker.removeFromParent();
}

// --- Incremental town growth layer ------------------------------------------------

interface TownRenderEntry {
  readonly root: THREE.Group;
  readonly buildings: THREE.Group;
  readonly marker: THREE.Group;
  kind: TownKind;
  renderedBuildings: number;
  batchCount: number;
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  root.clear();
}

function createTownRenderEntry(town: TownState): TownRenderEntry {
  const root = new THREE.Group();
  root.name = `town-state:${town.id}`;
  const buildings = new THREE.Group();
  buildings.name = `town-buildings-${town.id}`;
  root.add(buildings);
  const marker = createTownStateMarker();
  root.add(marker);
  return {
    root,
    buildings,
    marker,
    kind: town.kind,
    renderedBuildings: 0,
    batchCount: 0,
  };
}

// Keeps one persistent group per town and adds only new building batches as a town grows.
export class TownStateLayer {
  readonly group = new THREE.Group();
  private readonly entries = new Map<number, TownRenderEntry>();
  private states: readonly TownVisualState[] = Object.freeze([]);

  constructor() {
    this.group.name = 'town-state-layer';
  }

  // Sync all towns from the state. Existing building meshes stay untouched; only the
  // buildings added since the last sync are built. Returns the fresh visual states.
  sync(state: TownStateSource): readonly TownVisualState[] {
    const towns = Array.isArray(state?.towns) ? state.towns : [];
    const size = state.mapSize;
    const heights = state.heights;
    const seen = new Set<number>();
    const states: TownVisualState[] = [];

    for (const town of towns) {
      const visual = getTownVisualState(state, town);
      states.push(visual);
      seen.add(town.id);

      let entry = this.entries.get(town.id);
      if (entry && entry.kind !== town.kind) {
        this.removeEntry(town.id, entry);
        entry = undefined;
      }
      if (!entry) {
        entry = createTownRenderEntry(town);
        this.entries.set(town.id, entry);
        this.group.add(entry.root);
      }

      const count = visual.buildings;
      if (count < entry.renderedBuildings) {
        // Buildings went away (load or reset): rebuild this town only.
        for (const child of [...entry.buildings.children]) {
          disposeObjectTree(child);
          entry.buildings.remove(child);
        }
        entry.renderedBuildings = 0;
        entry.batchCount = 0;
      }

      if (count > entry.renderedBuildings) {
        const added = town.buildings.slice(entry.renderedBuildings);
        const batchTown: TownState = { ...town, buildings: added };
        const batchGroup = new THREE.Group();
        batchGroup.name = `town-batch-${town.id}-${entry.batchCount + 1}`;
        batchGroup.userData = {
          townId: town.id,
          firstBuildingIndex: entry.renderedBuildings,
          buildingCount: added.length,
        };
        const mesh = createTownMesh(batchTown, heights, size);
        batchGroup.add(mesh);
        entry.buildings.add(batchGroup);
        entry.batchCount += 1;
        entry.renderedBuildings = count;
      }

      // Place and update the marker above the town center tile.
      const centerHeight = heights[town.tile.y * size + town.tile.x];
      if (hasSize(centerHeight)) {
        updateTownStateMarker(
          entry.marker,
          visual,
          tileCenterX(town.tile.x, size),
          tileTopY(centerHeight) + TOWN_STATE_MARKER_STYLE.lift,
          tileCenterZ(town.tile.y, size),
        );
      } else {
        entry.marker.visible = false;
        entry.marker.userData = visual;
      }
    }

    // Remove towns that are no longer in the state.
    for (const id of [...this.entries.keys()]) {
      if (!seen.has(id)) {
        const entry = this.entries.get(id)!;
        this.removeEntry(id, entry);
      }
    }

    this.states = Object.freeze(states);
    return this.states;
  }

  private removeEntry(townId: number, entry: TownRenderEntry): void {
    disposeTownStateMarker(entry.marker);
    for (const child of [...entry.buildings.children]) {
      disposeObjectTree(child);
    }
    entry.buildings.clear();
    this.group.remove(entry.root);
    this.entries.delete(townId);
  }

  // Visual states from the last sync.
  getStates(): readonly TownVisualState[] {
    return this.states;
  }

  // Root group for one town, or undefined when the town is not rendered.
  getTownGroup(townId: number): THREE.Group | undefined {
    return this.entries.get(townId)?.root;
  }

  // Number of buildings the layer currently draws for one town.
  getRenderedBuildingCount(townId: number): number {
    return this.entries.get(townId)?.renderedBuildings ?? 0;
  }

  // Number of building batches (one per growth step) for one town.
  getBatchCount(townId: number): number {
    return this.entries.get(townId)?.batchCount ?? 0;
  }

  // Free every mesh and marker the layer owns and remove the entries.
  dispose(): void {
    for (const [id, entry] of [...this.entries.entries()]) {
      this.removeEntry(id, entry);
    }
    this.entries.clear();
    this.states = Object.freeze([]);
    this.group.clear();
    this.group.removeFromParent();
  }
}
