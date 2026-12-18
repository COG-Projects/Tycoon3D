import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { TOWN_TYPES, getTownType } from '../../src/data/towns';
import { createNewGameState } from '../../src/sim/core/state';
import {
  TOWN_DEMAND_LEVEL_STYLES,
  TOWN_GROWTH_STAGE_STYLES,
  TownStateLayer,
  createTownStateMarker,
  disposeTownStateMarker,
  getTownDemandVisual,
  getTownDensityLevel,
  getTownVisualState,
  readTownVisualStates,
  updateTownStateMarker,
  TOWN_STATE_MARKER_STYLE,
  TOWN_STATE_RULES,
  type TownDemandLevel,
  type TownStateSource,
  type TownVisualState,
} from '../../src/render/models/town/states';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import { Simulation } from '../../src/sim/simulation';
import { TOWN_DEMAND_RATES } from '../../src/sim/towns/demand';
import { deliverTownCargo } from '../../src/sim/towns/growth';
import { TOWN_GROWTH_RULES } from '../../src/sim/towns/growth';
import type { TownBuilding, TownState } from '../../src/sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';

function makeBuilding(tile: { x: number; y: number }, variant = 0, floors = 1): TownBuilding {
  return { tile: { ...tile }, variant, floors, rotation: 0 };
}

function makeTown(
  kind: TownState['kind'],
  buildings: TownBuilding[],
  id = 1,
  center = { x: 7, y: 7 },
): TownState {
  return {
    id,
    name: `Town ${id}`,
    kind,
    tile: { ...center },
    buildings,
  };
}

function makeWorld(towns: TownState[], size = 15): TownStateSource {
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: 50_000, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function makeBuildings(count: number, start = { x: 7, y: 7 }): TownBuilding[] {
  const buildings: TownBuilding[] = [];
  for (let i = 0; i < count; i++) {
    buildings.push(makeBuilding({ x: start.x + i, y: start.y }, i % 12, (i % 3) + 1));
  }
  return buildings;
}

function growthEntry(townId: number, growthPoints: number, spent: number, added: number) {
  return {
    townId,
    supply: {
      growthPoints,
      delivered: {},
      byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 },
    },
    spentGrowthPoints: spent,
    buildingsAdded: added,
  };
}

function demandEntry(
  townId: number,
  options: {
    settledDays: number;
    lastSatisfaction: number;
    stock?: Partial<Record<'food' | 'goods' | 'fuel' | 'mail', number>>;
    consumed?: Partial<Record<'food' | 'goods' | 'fuel' | 'mail', number>>;
    shortage?: Partial<Record<'food' | 'goods' | 'fuel' | 'mail', number>>;
  },
) {
  const zeros = () => ({ food: 0, goods: 0, fuel: 0, mail: 0 });
  return {
    townId,
    ticksIntoDay: 0,
    stock: { ...zeros(), ...options.stock },
    delivered: zeros(),
    consumed: { ...zeros(), ...options.consumed },
    shortage: { ...zeros(), ...options.shortage },
    deliveredByCargo: {},
    settledDays: options.settledDays,
    fullDays: 0,
    partialDays: 0,
    shortageDays: 0,
    lastDayDemand: 0,
    lastDayShortage: 0,
    lastSatisfaction: options.lastSatisfaction,
  };
}

function withGrowth(state: TownStateSource, towns: Record<string, unknown>): TownStateSource {
  return { ...state, townGrowth: { version: 1, towns: towns as never } } as TownStateSource;
}

function withDemand(state: TownStateSource, towns: Record<string, unknown>): TownStateSource {
  return { ...state, townDemand: { version: 1, towns: towns as never } } as TownStateSource;
}

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  return meshes;
}

function materialOf(mesh: THREE.Mesh): THREE.MeshLambertMaterial {
  return mesh.material as THREE.MeshLambertMaterial;
}

function trackedDisposals(meshes: readonly THREE.Mesh[]): {
  disposed: Map<THREE.BufferGeometry, number>;
  count: (geometry: THREE.BufferGeometry) => number;
} {
  const disposed = new Map<THREE.BufferGeometry, number>();
  for (const mesh of meshes) {
    if (disposed.has(mesh.geometry)) continue;
    disposed.set(mesh.geometry, 0);
    mesh.geometry.addEventListener('dispose', () => {
      disposed.set(mesh.geometry, (disposed.get(mesh.geometry) ?? 0) + 1);
    });
  }
  return {
    disposed,
    count: (geometry) => disposed.get(geometry) ?? 0,
  };
}

function findNamed(root: THREE.Object3D, name: string): THREE.Object3D {
  const found = root.getObjectByName(name);
  if (!found) throw new Error(`Missing object ${name}`);
  return found;
}

describe('VIS-007 town visual states and growth', () => {
  test('covers every data-driven town kind with density and neutral growth and demand state', () => {
    const kinds = TOWN_TYPES.map((type) => type.id);
    expect(kinds).toEqual(['village', 'town', 'city']);
    expect(TOWN_DEMAND_RATES.village).toEqual({ food: 2, goods: 1, fuel: 1, mail: 1 });

    for (const type of TOWN_TYPES) {
      const target = type.buildings;
      const counts: Array<[number, string]> = [
        [0, 'sparse'],
        [1, 'sparse'],
        [Math.ceil(target * 0.5), 'settled'],
        [Math.ceil(target * 0.8), 'dense'],
        [target, 'full'],
        [target + 5, 'full'],
      ];
      for (const [buildings, level] of counts) {
        const fraction = Math.min(1, buildings / target);
        const town = makeTown(type.id, makeBuildings(buildings));
        const state = makeWorld([town]);
        const before = JSON.stringify(state);
        const visual = getTownVisualState(state, town);
        expect(visual.townId).toBe(town.id);
        expect(visual.name).toBe(town.name);
        expect(visual.kind).toBe(type.id);
        expect(visual.typeName).toBe(type.name);
        expect(visual.targetBuildings).toBe(target);
        expect(visual.buildings).toBe(buildings);
        expect(visual.density).toBeCloseTo(Math.min(1, fraction), 9);
        expect(visual.densityLevel).toBe(level);
        expect(visual.colors.wall).toBe(type.wallColors[0]);
        expect(visual.colors.roof).toBe(type.roofColors[0]);

        // Missing growth and demand fields read as neutral without touching the state.
        expect(visual.growth.points).toBe(0);
        expect(visual.growth.pointsPerBuilding).toBe(TOWN_GROWTH_RULES.growthPointsPerBuilding);
        expect(visual.growth.progress).toBe(0);
        expect(visual.growth.stage).toBe(level === 'full' ? 'complete' : 'idle');
        expect(visual.growth.stageColor).toBe(
          TOWN_GROWTH_STAGE_STYLES[visual.growth.stage].color,
        );
        expect(visual.demand.level).toBe('unsettled');
        expect(visual.demand.rating).toBe(100);
        expect(visual.demand.growthFactor).toBe(1);
        expect(visual.demand.stockFill).toBe(0);
        expect(visual.demand.dailyRates).toEqual(TOWN_DEMAND_RATES[type.id]);
        expect(visual.demand.shape).toBe(TOWN_DEMAND_LEVEL_STYLES.unsettled.shape);
        expect(Object.isFrozen(visual)).toBe(true);
        expect(Object.isFrozen(visual.growth)).toBe(true);
        expect(Object.isFrozen(visual.demand)).toBe(true);
        expect(Object.isFrozen(visual.colors)).toBe(true);
        expect(JSON.stringify(state)).toBe(before);
        expect((state as TownStateSource).townGrowth).toBeUndefined();
        expect((state as TownStateSource).townDemand).toBeUndefined();
      }
    }

    expect(getTownDensityLevel(-1)).toBe('sparse');
    expect(getTownDensityLevel(0.33)).toBe('sparse');
    expect(getTownDensityLevel(TOWN_STATE_RULES.sparseBelow)).toBe('settled');
    expect(getTownDensityLevel(TOWN_STATE_RULES.denseBelow)).toBe('dense');
    expect(getTownDensityLevel(1)).toBe('full');
    expect(getTownDensityLevel(9)).toBe('full');
  });

  test('growth stages and demand-adjusted thresholds follow TWN-001 and TWN-003 rules', () => {
    const town = makeTown('village', makeBuildings(2));
    const base = makeWorld([town]);

    // Growing: 3 of 8 points, no settled demand.
    const growing = getTownVisualState(
      withGrowth(base, { 1: growthEntry(1, 3, 0, 0) }),
      town,
    );
    expect(growing.growth.points).toBe(3);
    expect(growing.growth.pointsPerBuilding).toBe(8);
    expect(growing.growth.progress).toBeCloseTo(3 / 8, 9);
    expect(growing.growth.pointsToNext).toBe(5);
    expect(growing.growth.stage).toBe('growing');
    expect(growing.growth.stageColor).toBe(TOWN_GROWTH_STAGE_STYLES.growing.color);

    // Ready: 8 unspent points mean a building is due on the next growth call.
    const ready = getTownVisualState(
      withGrowth(base, { 1: growthEntry(1, 8, 0, 0) }),
      town,
    );
    expect(ready.growth.progress).toBe(1);
    expect(ready.growth.pointsToNext).toBe(0);
    expect(ready.growth.stage).toBe('ready');
    expect(ready.growth.stageColor).toBe(TOWN_GROWTH_STAGE_STYLES.ready.color);

    // Spent points leave zero unspent, and buildingsAdded carries through.
    const spent = getTownVisualState(
      withGrowth(base, { 1: growthEntry(1, 16, 8, 1) }),
      town,
    );
    expect(spent.growth.points).toBe(8);
    expect(spent.growth.spentPoints).toBe(8);
    expect(spent.growth.buildingsAdded).toBe(1);
    expect(spent.growth.stage).toBe('ready');

    // Full village reports complete, even with a building due.
    const fullTown = makeTown('village', makeBuildings(getTownType('village').buildings));
    const full = getTownVisualState(
      withGrowth(makeWorld([fullTown]), { 1: growthEntry(1, 8, 0, 0) }),
      fullTown,
    );
    expect(full.densityLevel).toBe('full');
    expect(full.growth.stage).toBe('complete');
    expect(full.growth.stageColor).toBe(TOWN_GROWTH_STAGE_STYLES.complete.color);

    // Malformed growth values clamp and never produce negative or NaN values.
    const malformed = getTownVisualState(
      withGrowth(base, {
        1: {
          townId: 1,
          supply: { growthPoints: -5, delivered: {}, byCategory: {} },
          spentGrowthPoints: 99,
          buildingsAdded: -2,
        },
      }),
      town,
    );
    expect(malformed.growth.supplyPoints).toBe(0);
    expect(malformed.growth.spentPoints).toBe(0);
    expect(malformed.growth.points).toBe(0);
    expect(malformed.growth.buildingsAdded).toBe(0);
    expect(malformed.growth.stage).toBe('idle');
    // A growth entry for another town is ignored.
    const otherTown = getTownVisualState(
      withGrowth(base, { 99: growthEntry(99, 8, 0, 1) }),
      town,
    );
    expect(otherTown.growth.points).toBe(0);
    expect(otherTown.growth.buildingsAdded).toBe(0);

    // Demand: served (full satisfaction) speeds growth: 8 / 1.25 = 6.4 -> 6 points.
    const servedState = withDemand(base, {
      1: demandEntry(1, {
        settledDays: 2,
        lastSatisfaction: 1,
        stock: { food: 2, goods: 1 },
        consumed: { food: 8, goods: 4, fuel: 4, mail: 3 },
      }),
    });
    const served = getTownVisualState(servedState, town);
    expect(served.demand.level).toBe('served');
    expect(served.demand.rating).toBe(100);
    expect(served.demand.growthFactor).toBe(1.25);
    expect(served.demand.satisfaction).toBe(1);
    // Village daily rates total 5 (2 + 1 + 1 + 1); stock 2 + 1 = 3.
    expect(served.demand.stockFill).toBeCloseTo(3 / 5, 9);
    expect(served.demand.shape).toBe('ring');
    const servedThreshold = Math.round(TOWN_GROWTH_RULES.growthPointsPerBuilding / 1.25);
    expect(servedThreshold).toBe(6);
    const servedGrowth = getTownVisualState(
      withDemand(withGrowth(base, { 1: growthEntry(1, 3, 0, 0) }), {
        1: demandEntry(1, { settledDays: 1, lastSatisfaction: 1 }),
      }),
      town,
    );
    expect(servedGrowth.growth.pointsPerBuilding).toBe(6);
    expect(servedGrowth.growth.progress).toBeCloseTo(3 / 6, 9);
    expect(servedGrowth.growth.pointsToNext).toBe(3);
    expect(servedGrowth.growth.stage).toBe('growing');

    // Demand: shortage (no satisfaction) slows growth: 8 / 0.5 = 16 points.
    const shortage = getTownVisualState(
      withGrowth(
        withDemand(base, {
          1: demandEntry(1, {
            settledDays: 3,
            lastSatisfaction: 0,
            shortage: { food: 2, goods: 1, fuel: 1, mail: 1 },
          }),
        }),
        { 1: growthEntry(1, 12, 0, 0) },
      ),
      town,
    );
    expect(shortage.demand.level).toBe('shortage');
    expect(shortage.demand.rating).toBe(0);
    expect(shortage.demand.growthFactor).toBe(0.5);
    expect(shortage.demand.shape).toBe('cross');
    expect(shortage.growth.pointsPerBuilding).toBe(16);
    expect(shortage.growth.progress).toBeCloseTo(12 / 16, 9);
    expect(shortage.growth.pointsToNext).toBe(4);

    // Demand: partial service combines lifetime and last-day satisfaction.
    const partial = getTownVisualState(
      withDemand(base, {
        1: demandEntry(1, {
          settledDays: 3,
          lastSatisfaction: 0.5,
          consumed: { food: 4 },
          shortage: { food: 4, goods: 2, fuel: 2, mail: 2 },
        }),
      }),
      town,
    );
    // lifetime = 4 / (4 + 10) = 2/7; rating = round((0.6 * 2/7 + 0.4 * 0.5) * 100) = 37
    expect(partial.demand.satisfaction).toBeCloseTo(4 / 14, 9);
    expect(partial.demand.rating).toBe(37);
    expect(partial.demand.growthFactor).toBeCloseTo(0.875, 9);
    expect(partial.demand.level).toBe('partial');
    expect(partial.demand.shape).toBe('diamond');
    expect(partial.demand.levelColor).toBe(TOWN_DEMAND_LEVEL_STYLES.partial.color);
    expect(getTownDemandVisual('village', { settledDays: 1, lastSatisfaction: 0.5 }).level).toBe(
      'partial',
    );

    // Every demand level has a distinct shape and a non-positive-sentinel color.
    const shapes = new Set<string>();
    const colors = new Set<number>();
    for (const level of ['unsettled', 'shortage', 'partial', 'served'] as const) {
      shapes.add(TOWN_DEMAND_LEVEL_STYLES[level].shape);
      colors.add(TOWN_DEMAND_LEVEL_STYLES[level].color);
      expect(TOWN_DEMAND_LEVEL_STYLES[level].label.length).toBeGreaterThan(0);
    }
    expect(shapes.size).toBe(4);
    expect(colors.size).toBe(4);

    // Malformed demand values clamp instead of poisoning the numbers.
    const clamped = getTownDemandVisual('town', {
      settledDays: -4,
      lastSatisfaction: 7,
      stock: { food: -3, goods: 2.9, fuel: Number.NaN },
      consumed: { food: -2 },
      shortage: { food: -5 },
    });
    expect(clamped.level).toBe('unsettled');
    expect(clamped.rating).toBe(100);
    expect(clamped.growthFactor).toBe(1);
    // Town daily rates total 10 (4 + 2 + 2 + 2); stock is 2.
    expect(clamped.stock).toEqual({ food: 0, goods: 2, fuel: 0, mail: 0 });
    expect(clamped.stockFill).toBeCloseTo(2 / 10, 9);
    const clampedHigh = getTownDemandVisual('town', {
      settledDays: 1,
      lastSatisfaction: 7,
      stock: { food: 1000 },
    });
    expect(clampedHigh.level).toBe('served');
    expect(clampedHigh.lastSatisfaction).toBe(1);
    expect(clampedHigh.stockFill).toBe(1);
  });

  test('marker shows growth stage, density and demand state, and disposes its resources', () => {
    const style = TOWN_STATE_MARKER_STYLE;
    const town = makeTown('town', makeBuildings(8));
    const base = makeWorld([town]);
    const visual = getTownVisualState(
      withGrowth(
        withDemand(base, {
          1: demandEntry(1, {
            settledDays: 2,
            lastSatisfaction: 0.5,
            consumed: { food: 2 },
            shortage: { food: 2 },
          }),
        }),
        { 1: growthEntry(1, 4, 0, 0) },
      ),
      town,
    );
    expect(visual.growth.stage).toBe('growing');
    expect(visual.demand.level).toBe('partial');

    const marker = createTownStateMarker();
    expect(marker.name).toBe('town-state-marker');
    expect(marker.visible).toBe(false);
    updateTownStateMarker(marker, visual, 1.5, 4.2, -2.5);
    expect(marker.visible).toBe(true);
    expect(marker.position.x).toBe(1.5);
    expect(marker.position.y).toBe(4.2);
    expect(marker.position.z).toBe(-2.5);
    expect(marker.userData).toBe(visual);

    const innerHeight = style.gaugeHeight - style.gaugeInset * 2;
    const growthFill = findNamed(marker, 'town-marker-growth-fill') as THREE.Mesh;
    const densityFill = findNamed(marker, 'town-marker-density-fill') as THREE.Mesh;
    const basePlate = findNamed(marker, 'town-marker-base') as THREE.Mesh;
    const demand = findNamed(marker, 'town-marker-demand');

    expect(growthFill.visible).toBe(true);
    expect(growthFill.scale.y).toBeCloseTo(visual.growth.progress * innerHeight, 9);
    expect(materialOf(growthFill).color.getHex()).toBe(visual.growth.stageColor);
    expect(densityFill.visible).toBe(true);
    expect(densityFill.scale.y).toBeCloseTo(visual.density * innerHeight, 9);
    expect(materialOf(densityFill).color.getHex()).toBe(visual.colors.roof);
    expect(materialOf(basePlate).color.getHex()).toBe(visual.colors.wall);
    const diamond = findNamed(demand, 'town-marker-demand-diamond') as THREE.Mesh;
    expect(materialOf(diamond).color.getHex()).toBe(visual.demand.levelColor);
    expect(demand.userData).toBe(visual.demand);
    const demandY = demand.position.y;
    expect(demandY).toBe(style.demandY);
    expect((findNamed(marker, 'town-marker-growth') as THREE.Object3D).position.x).toBeLessThan(0);
    expect((findNamed(marker, 'town-marker-density') as THREE.Object3D).position.x).toBeGreaterThan(0);

    // The same demand shape keeps its geometry; a new shape replaces and disposes it.
    let diamondDisposals = 0;
    diamond.geometry.addEventListener('dispose', () => {
      diamondDisposals += 1;
    });
    updateTownStateMarker(marker, visual);
    expect(diamondDisposals).toBe(0);
    expect(findNamed(demand, 'town-marker-demand-diamond')).toBe(diamond);

    const shortage = getTownVisualState(
      withDemand(base, { 1: demandEntry(1, { settledDays: 1, lastSatisfaction: 0 }) }),
      town,
    );
    updateTownStateMarker(marker, shortage, 2, 5, 3);
    expect(diamondDisposals).toBe(1);
    expect(meshesOf(demand).map((mesh) => mesh.name)).toEqual([
      'town-marker-demand-cross-a',
      'town-marker-demand-cross-b',
    ]);
    expect(materialOf(meshesOf(demand)[0]!).color.getHex()).toBe(shortage.demand.levelColor);
    expect(marker.position.toArray()).toEqual([2, 5, 3]);

    // Growth stage color changes with the stage and the bar hides when empty.
    const ready = getTownVisualState(withGrowth(base, { 1: growthEntry(1, 8, 0, 0) }), town);
    updateTownStateMarker(marker, ready);
    expect(materialOf(growthFill).color.getHex()).toBe(TOWN_GROWTH_STAGE_STYLES.ready.color);
    expect(growthFill.scale.y).toBeCloseTo(innerHeight, 9);
    const idle = getTownVisualState(base, town);
    updateTownStateMarker(marker, idle);
    expect(growthFill.visible).toBe(false);
    expect(materialOf(growthFill).color.getHex()).toBe(TOWN_GROWTH_STAGE_STYLES.idle.color);

    // Every demand level renders its own shape name.
    const expectedNames: Record<TownDemandLevel, string> = {
      unsettled: 'town-marker-demand-dot',
      shortage: 'town-marker-demand-cross-a',
      partial: 'town-marker-demand-diamond',
      served: 'town-marker-demand-ring',
    };
    for (const level of ['unsettled', 'shortage', 'partial', 'served'] as const) {
      const state = getTownVisualState(
        level === 'unsettled'
          ? base
          : withDemand(base, {
              1: demandEntry(1, {
                settledDays: 1,
                lastSatisfaction: level === 'served' ? 1 : level === 'partial' ? 0.5 : 0,
              }),
            }),
        town,
      );
      expect(state.demand.level).toBe(level);
      updateTownStateMarker(marker, state);
      expect(meshesOf(demand).some((mesh) => mesh.name === expectedNames[level])).toBe(true);
    }

    // A foreign group is rejected.
    expect(() => updateTownStateMarker(new THREE.Group(), visual)).toThrow(
      'Town state marker was not created by createTownStateMarker.',
    );

    // Dispose detaches the marker and frees each overlay geometry and material once.
    const holder = new THREE.Group();
    holder.add(marker);
    const markerMeshes = meshesOf(marker);
    const materials = new Set<THREE.Material>();
    for (const mesh of markerMeshes) materials.add(mesh.material as THREE.Material);
    const geometryTracker = trackedDisposals(markerMeshes);
    const materialDisposed = new Map<THREE.Material, number>();
    for (const material of materials) {
      materialDisposed.set(material, 0);
      material.addEventListener('dispose', () => {
        materialDisposed.set(material, (materialDisposed.get(material) ?? 0) + 1);
      });
    }
    disposeTownStateMarker(marker);
    expect(marker.parent).toBeNull();
    expect(holder.children).toHaveLength(0);
    for (const geometry of geometryTracker.disposed.keys()) {
      expect(geometryTracker.count(geometry)).toBe(1);
    }
    for (const material of materials) expect(materialDisposed.get(material)).toBe(1);
    expect(() => disposeTownStateMarker(marker)).not.toThrow();
    expect(() => disposeTownStateMarker(null)).not.toThrow();
  });

  test('reads live simulation towns without creating growth or demand fields', () => {
    const sim = Simulation.newGame(7);
    const before = JSON.stringify(sim.state);
    expect((sim.state as TownStateSource).townGrowth).toBeUndefined();
    expect((sim.state as TownStateSource).townDemand).toBeUndefined();

    const visuals = readTownVisualStates(sim.state);
    expect(visuals).toHaveLength(sim.state.towns.length);
    expect(visuals.length).toBeGreaterThan(0);
    expect(JSON.stringify(sim.state)).toBe(before);
    expect((sim.state as TownStateSource).townGrowth).toBeUndefined();
    expect((sim.state as TownStateSource).townDemand).toBeUndefined();
    for (const visual of visuals) {
      const town = sim.state.towns.find((entry) => entry.id === visual.townId)!;
      expect(town).toBeDefined();
      expect(visual.kind).toBe(town.kind);
      expect(visual.buildings).toBe(town.buildings.length);
      expect(visual.targetBuildings).toBe(getTownType(town.kind).buildings);
      expect(visual.growth.stage).toBe(visual.density >= 1 ? 'complete' : 'idle');
      expect(visual.demand.level).toBe('unsettled');
    }
  });

  test('new buildings appear without rebuilding the whole world', () => {
    const sim = Simulation.newGame(7);
    const state = sim.state;
    const size = state.mapSize;
    const heights = state.heights;
    const layer = new TownStateLayer();
    const scene = new THREE.Group();
    scene.add(layer.group);

    const before = JSON.stringify(state);
    const initial = layer.sync(state);
    expect(initial).toHaveLength(state.towns.length);
    expect(layer.group.children).toHaveLength(state.towns.length);
    expect(JSON.stringify(state)).toBe(before);

    // Every town has one building batch and one visible marker above its center.
    const meshByTown = new Map<number, THREE.Mesh[]>();
    for (const town of state.towns) {
      const root = layer.getTownGroup(town.id)!;
      expect(root).toBeDefined();
      expect(root.name).toBe(`town-state:${town.id}`);
      expect(layer.getRenderedBuildingCount(town.id)).toBe(town.buildings.length);
      expect(layer.getBatchCount(town.id)).toBe(1);
      const meshes = meshesOf(root).filter((mesh) => mesh.name === 'town-buildings');
      expect(meshes.length).toBeGreaterThan(0);
      meshByTown.set(town.id, meshes);
      const marker = findNamed(root, 'town-state-marker');
      expect(marker.visible).toBe(true);
      const h = heights[town.tile.y * size + town.tile.x];
      expect(marker.position.x).toBeCloseTo(tileCenterX(town.tile.x, size), 9);
      expect(marker.position.y).toBeCloseTo(tileTopY(h) + TOWN_STATE_MARKER_STYLE.lift, 9);
      expect(marker.position.z).toBeCloseTo(tileCenterZ(town.tile.y, size), 9);
    }

    // Pick a town and grow it. Deliver goods in batches until at least one building is added.
    const grownTown = state.towns.find((town) => town.kind === 'city') ?? state.towns[0]!;
    const others = state.towns.filter((town) => town.id !== grownTown.id);
    const oldCount = grownTown.buildings.length;
    let added = 0;
    for (let attempt = 0; attempt < 12 && added === 0; attempt++) {
      const result = deliverTownCargo(state, grownTown.id, 'goods', 4, {
        growthPointsPerBuilding: TOWN_GROWTH_RULES.growthPointsPerBuilding,
      });
      added += result.buildingsAdded.length;
    }
    expect(added).toBeGreaterThan(0);
    expect(grownTown.buildings.length).toBe(oldCount + added);

    // Snapshot all old meshes and watch their geometry dispose events.
    const oldMeshes = new Set<THREE.Mesh>();
    for (const mesh of meshByTown.values()) for (const meshEntry of mesh) oldMeshes.add(meshEntry);
    const tracker = trackedDisposals([...oldMeshes]);
    const otherTownsSnapshot = new Map<number, { meshes: THREE.Mesh[]; batches: number }>();
    for (const town of others) {
      const root = layer.getTownGroup(town.id)!;
      otherTownsSnapshot.set(town.id, {
        meshes: meshesOf(root).filter((mesh) => mesh.name === 'town-buildings'),
        batches: layer.getBatchCount(town.id),
      });
    }

    const synced = layer.sync(state);
    const grownVisual = synced.find((visual) => visual.townId === grownTown.id)!;
    expect(grownVisual.buildings).toBe(oldCount + added);
    expect(grownVisual.growth.buildingsAdded).toBe(added);
    expect(layer.getRenderedBuildingCount(grownTown.id)).toBe(oldCount + added);
    expect(layer.getBatchCount(grownTown.id)).toBe(2);

    const grownRoot = layer.getTownGroup(grownTown.id)!;
    // The old meshes are the same objects, still attached, and their geometry was not disposed.
    for (const mesh of meshByTown.get(grownTown.id)!) {
      expect(mesh.parent).not.toBeNull();
      expect(meshesOf(grownRoot).includes(mesh)).toBe(true);
      expect(tracker.count(mesh.geometry)).toBe(0);
    }
    // One new batch holds only the new buildings and no old mesh was rebuilt.
    const newBatch = findNamed(grownRoot, `town-batch-${grownTown.id}-2`);
    expect(newBatch.userData.townId).toBe(grownTown.id);
    expect(newBatch.userData.firstBuildingIndex).toBe(oldCount);
    expect(newBatch.userData.buildingCount).toBe(added);
    expect(meshesOf(newBatch).some((mesh) => mesh.name === 'town-buildings')).toBe(true);
    const allGrownMeshes = meshesOf(grownRoot).filter((mesh) => mesh.name === 'town-buildings');
    expect(allGrownMeshes.length).toBe(meshByTown.get(grownTown.id)!.length + 1);
    for (const mesh of meshByTown.get(grownTown.id)!) expect(allGrownMeshes.includes(mesh)).toBe(true);
    // The marker shows the updated growth state.
    const grownMarker = findNamed(grownRoot, 'town-state-marker');
    expect((grownMarker.userData as TownVisualState).buildings).toBe(oldCount + added);

    // Every other town keeps its exact meshes and batch count.
    for (const town of others) {
      const root = layer.getTownGroup(town.id)!;
      const snapshot = otherTownsSnapshot.get(town.id)!;
      expect(layer.getBatchCount(town.id)).toBe(snapshot.batches);
      const currentMeshes = meshesOf(root).filter((mesh) => mesh.name === 'town-buildings');
      expect(currentMeshes).toHaveLength(snapshot.meshes.length);
      for (const mesh of snapshot.meshes) {
        expect(currentMeshes.includes(mesh)).toBe(true);
        expect(tracker.count(mesh.geometry)).toBe(0);
      }
    }

    // A sync with no changes adds no batches and no meshes.
    const grownMeshesBefore = meshesOf(grownRoot).length;
    layer.sync(state);
    expect(layer.getBatchCount(grownTown.id)).toBe(2);
    expect(meshesOf(grownRoot).length).toBe(grownMeshesBefore);

    // Removing a town from the state disposes only that town's meshes and marker.
    const smaller: TownStateSource = {
      ...state,
      towns: state.towns.filter((town) => town.id !== grownTown.id),
    };
    const grownTracker = trackedDisposals(meshesOf(grownRoot));
    const survivor = others[0]!;
    const survivorRoot = layer.getTownGroup(survivor.id)!;
    const survivorTracker = trackedDisposals(meshesOf(survivorRoot));
    layer.sync(smaller);
    expect(layer.getTownGroup(grownTown.id)).toBeUndefined();
    expect(layer.group.children).toHaveLength(others.length);
    for (const geometry of grownTracker.disposed.keys()) {
      expect(grownTracker.count(geometry)).toBe(1);
    }
    for (const geometry of survivorTracker.disposed.keys()) {
      expect(survivorTracker.count(geometry)).toBe(0);
    }

    // Dispose frees everything left and empties the layer.
    const remainingTracker = trackAllGeometries(scene);
    const remainingMaterials = new Set<THREE.Material>();
    for (const mesh of meshesOf(scene)) remainingMaterials.add(mesh.material as THREE.Material);
    const materialDisposed = new Map<THREE.Material, number>();
    for (const material of remainingMaterials) {
      materialDisposed.set(material, 0);
      material.addEventListener('dispose', () => {
        materialDisposed.set(material, (materialDisposed.get(material) ?? 0) + 1);
      });
    }
    layer.dispose();
    expect(layer.group.children).toHaveLength(0);
    expect(scene.children).toHaveLength(0);
    expect(layer.getStates()).toHaveLength(0);
    for (const geometry of remainingTracker.disposed.keys()) {
      expect(remainingTracker.count(geometry)).toBe(1);
    }
    for (const material of remainingMaterials) {
      expect(materialDisposed.get(material)).toBe(1);
    }
    expect(() => layer.dispose()).not.toThrow();
  });

  test('layer handles a kind change and a shrunk town by rebuilding only that town', () => {
    const town = makeTown('village', makeBuildings(3));
    const other = makeTown('town', makeBuildings(4), 2, { x: 2, y: 2 });
    const world = makeWorld([town, other]);
    const layer = new TownStateLayer();
    layer.sync(world);
    const layerGroup = layer.group;
    const otherRoot = layer.getTownGroup(other.id)!;
    const otherMeshes = meshesOf(otherRoot).filter((mesh) => mesh.name === 'town-buildings');
    const otherTracker = trackedDisposals(otherMeshes);

    // Same count and kind: no work on any town.
    layer.sync(world);
    expect(layer.getBatchCount(1)).toBe(1);
    expect(layer.getBatchCount(other.id)).toBe(1);

    // Load a snapshot where town 1 has fewer buildings: only town 1 is rebuilt.
    const shrunk = makeWorld([makeTown('village', makeBuildings(1)), other]);
    const firstRoot = layer.getTownGroup(town.id)!;
    const firstBuildingMeshes = meshesOf(firstRoot).filter(
      (mesh) => mesh.name === 'town-buildings',
    );
    const firstTracker = trackedDisposals(firstBuildingMeshes);
    layer.sync(shrunk);
    expect(layer.getRenderedBuildingCount(town.id)).toBe(1);
    expect(layer.getBatchCount(town.id)).toBe(1);
    for (const geometry of firstTracker.disposed.keys()) {
      expect(firstTracker.count(geometry)).toBe(1);
    }
    for (const geometry of otherTracker.disposed.keys()) {
      expect(otherTracker.count(geometry)).toBe(0);
    }
    const rebuiltOther = meshesOf(layer.getTownGroup(other.id)!).filter(
      (mesh) => mesh.name === 'town-buildings',
    );
    expect(rebuiltOther).toEqual(otherMeshes);

    // A town kind change rebuilds that town with a new center mesh kind.
    const changed = makeWorld([makeTown('city', makeBuildings(1)), other]);
    layer.sync(changed);
    expect(layer.getRenderedBuildingCount(town.id)).toBe(1);
    expect(layer.getStates()[0]!.kind).toBe('city');
    expect(layer.getStates()[0]!.growth.stage).toBe('idle');

    layer.dispose();
    expect(layerGroup.children).toHaveLength(0);
  });
});

function trackAllGeometries(root: THREE.Object3D): {
  disposed: Map<THREE.BufferGeometry, number>;
  count: (geometry: THREE.BufferGeometry) => number;
} {
  return trackedDisposals(meshesOf(root));
}
