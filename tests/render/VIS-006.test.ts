import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getCargoType } from '../../src/data/cargoTypes';
import { getIndustryType, INDUSTRY_TYPES } from '../../src/data/industries';
import { createIndustryMesh } from '../../src/render/industryModels';
import {
  createIndustryStateVisual,
  disposeIndustryStateVisual,
  getIndustryEventVisual,
  getIndustryStockLevel,
  getIndustryVisualState,
  INDUSTRY_EVENT_HIGHLIGHT_DAYS,
  INDUSTRY_STATE_VISUAL_STYLE,
  INDUSTRY_STOCK_THRESHOLDS,
  industryEventInput,
  mountIndustryStateVisual,
  readIndustryVisualStates,
  updateIndustryStateVisual,
  type IndustryEventVisualInput,
  type IndustryVisualSource,
} from '../../src/render/models/industry/states';
import {
  closeIndustry,
  createIndustryEventWorld,
  expandIndustry,
  shrinkIndustry,
  changeIndustryRecipes,
} from '../../src/sim/cargo/events';
import { Simulation } from '../../src/sim/simulation';

function fakeIndustry(
  typeId: string,
  stock: number,
  inputStock: number,
  id = 1,
): IndustryVisualSource {
  return { id, typeId, stock, inputStock };
}

function meshesOf(group: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  return meshes;
}

function materialOf(mesh: THREE.Mesh): THREE.MeshLambertMaterial {
  return mesh.material as THREE.MeshLambertMaterial;
}

function nameOf(group: THREE.Object3D, name: string): THREE.Object3D {
  const found = group.getObjectByName(name);
  if (!found) throw new Error(`Missing object: ${name}`);
  return found;
}

describe('VIS-006 industry visual states', () => {
  test('covers every data-driven industry type with its model, kind, colors and cargo gauges', () => {
    expect(INDUSTRY_TYPES.length).toBe(24);
    for (const type of INDUSTRY_TYPES) {
      const state = getIndustryVisualState(type, fakeIndustry(type.id, 0, 0));
      expect(state.typeId).toBe(type.id);
      expect(state.typeName).toBe(type.name);
      expect(state.kind).toBe(type.kind);
      expect(state.model).toBe(type.model);
      expect(state.wallColor).toBe(type.wallColor);
      expect(state.roofColor).toBe(type.roofColor);
      expect(state.accentColor).toBe(type.accentColor);
      expect(state.description).toBe(type.description);
      expect(state.productionPerDay).toBe(type.productionPerDay);

      // String ids resolve through the same data registry.
      const byId = getIndustryVisualState(type.id, fakeIndustry(type.id, 0, 0));
      expect(byId).toEqual(state);

      if (type.kind === 'producer') {
        expect(state.output).not.toBeNull();
        expect(state.input).toBeNull();
        expect(state.output!.cargoId).toBe(type.outputCargoId);
        expect(state.output!.cap).toBe(type.maxStock);
        expect(state.output!.fillColor).toBe(getCargoType(type.outputCargoId!).color);
        expect(state.output!.cargoName).toBe(getCargoType(type.outputCargoId!).name);
      } else if (type.kind === 'processor') {
        expect(state.output).not.toBeNull();
        expect(state.input).not.toBeNull();
        expect(state.output!.cargoId).toBe(type.outputCargoId);
        expect(state.output!.cap).toBe(type.maxStock);
        expect(state.input!.cargoId).toBe(type.inputCargoId);
        expect(state.input!.cap).toBe(type.inputCap);
        expect(state.output!.fillColor).toBe(getCargoType(type.outputCargoId!).color);
        expect(state.input!.fillColor).toBe(getCargoType(type.inputCargoId!).color);
      } else {
        expect(type.kind).toBe('consumer');
        expect(state.output).toBeNull();
        expect(state.input).not.toBeNull();
        expect(state.input!.cargoId).toBe(type.inputCargoId);
        expect(state.input!.cap).toBe(type.inputCap);
        expect(state.input!.fillColor).toBe(getCargoType(type.inputCargoId!).color);
      }
      expect(state.event.kind).toBe('none');
      expect(state.event.shape).toBe('none');
      expect(Object.isFrozen(state)).toBe(true);
    }
  });

  test('stock level follows fixed thresholds and clamps malformed values', () => {
    expect(INDUSTRY_STOCK_THRESHOLDS).toEqual({ low: 0.25, medium: 0.75, full: 1 });
    expect(getIndustryStockLevel(0)).toBe('empty');
    expect(getIndustryStockLevel(-1)).toBe('empty');
    expect(getIndustryStockLevel(Number.NaN)).toBe('empty');
    expect(getIndustryStockLevel(0.01)).toBe('low');
    expect(getIndustryStockLevel(0.2499)).toBe('low');
    expect(getIndustryStockLevel(0.25)).toBe('medium');
    expect(getIndustryStockLevel(0.7499)).toBe('medium');
    expect(getIndustryStockLevel(0.75)).toBe('high');
    expect(getIndustryStockLevel(0.9999)).toBe('high');
    expect(getIndustryStockLevel(1)).toBe('full');
    expect(getIndustryStockLevel(1.5)).toBe('full');

    const farm = getIndustryType('farm');
    const cap = farm.maxStock;
    const fractions = [
      [0, 0, 'empty'],
      [cap * 0.1, 0.1, 'low'],
      [cap * 0.5, 0.5, 'medium'],
      [cap * 0.9, 0.9, 'high'],
      [cap, 1, 'full'],
    ] as const;
    for (const [stock, fraction, level] of fractions) {
      const state = getIndustryVisualState(farm, fakeIndustry('farm', stock, 0));
      expect(state.output!.fraction).toBeCloseTo(fraction, 9);
      expect(state.output!.level).toBe(level);
      expect(state.output!.empty).toBe(stock <= 0);
    }

    // Above-cap, negative and NaN values clamp to a valid gauge.
    const over = getIndustryVisualState(farm, fakeIndustry('farm', cap * 5, 0));
    expect(over.output!.amount).toBe(cap);
    expect(over.output!.fraction).toBe(1);
    expect(over.output!.level).toBe('full');
    const negative = getIndustryVisualState(farm, fakeIndustry('farm', -4, 0));
    expect(negative.output!.amount).toBe(0);
    expect(negative.output!.fraction).toBe(0);
    expect(negative.output!.level).toBe('empty');
    const nan = getIndustryVisualState(farm, fakeIndustry('farm', Number.NaN, 0));
    expect(nan.output!.amount).toBe(0);
    expect(nan.output!.fraction).toBe(0);
    expect(nan.output!.empty).toBe(true);

    // Processors show both output and input fractions from their own caps.
    const mill = getIndustryType('mill');
    const millState = getIndustryVisualState(mill, fakeIndustry('mill', mill.maxStock / 2, mill.inputCap / 4));
    expect(millState.output!.fraction).toBeCloseTo(0.5, 9);
    expect(millState.output!.level).toBe('medium');
    expect(millState.input!.fraction).toBeCloseTo(0.25, 9);
    expect(millState.input!.level).toBe('medium');

    // Unknown cargo ids fall back to the type accent color and keep the id as label.
    const synthetic = {
      ...farm,
      id: 'synthetic_farm_vis006',
      outputCargoId: 'unobtainium',
    };
    const syntheticState = getIndustryVisualState(synthetic, fakeIndustry(synthetic.id, 1, 0));
    expect(syntheticState.output!.cargoId).toBe('unobtainium');
    expect(syntheticState.output!.cargoName).toBe('unobtainium');
    expect(syntheticState.output!.fillColor).toBe(farm.accentColor);
  });

  test('event state shows every CRG-006 event kind and the closed state', () => {
    const kinds = ['open', 'expand', 'shrink', 'close', 'recipes'] as const;
    const shapes = new Set<string>();
    const colors = new Set<number>();
    for (const kind of kinds) {
      const state = getIndustryEventVisual({ open: true, lastEvent: kind, lastEventDay: 5, currentDay: 5 });
      expect(state.kind).toBe(kind);
      expect(state.open).toBe(true);
      expect(state.closed).toBe(false);
      expect(state.active).toBe(true);
      expect(state.shape).not.toBe('none');
      expect(state.label.length).toBeGreaterThan(0);
      shapes.add(state.shape);
      colors.add(state.color);
    }
    // Every event kind has a distinct shape; colors are distinct too except where a shape carries it.
    expect(shapes.size).toBe(kinds.length);
    expect(colors.size).toBe(kinds.length);

    const none = getIndustryEventVisual();
    expect(none).toMatchObject({ kind: 'none', open: true, closed: false, active: false, shape: 'none', daysSince: null });
    const nullInput = getIndustryEventVisual(null);
    expect(nullInput.kind).toBe('none');

    // Invalid kinds are ignored and do not make an unknown marker.
    const invalid = getIndustryEventVisual({ open: true, lastEvent: 'meltdown' as never });
    expect(invalid.kind).toBe('none');
    expect(invalid.shape).toBe('none');

    // A closed industry always shows the closed marker, even with another last event.
    const closed = getIndustryEventVisual({
      open: false,
      lastEvent: 'expand',
      lastEventDay: 9,
      currentDay: 9,
    });
    expect(closed.kind).toBe('close');
    expect(closed.closed).toBe(true);
    expect(closed.open).toBe(false);
    expect(closed.active).toBe(true);
    expect(closed.shape).toBe('cross');
    expect(closed.label).toBe('Closed');

    // Recent notices stay highlighted through the highlight window, then fade out.
    expect(INDUSTRY_EVENT_HIGHLIGHT_DAYS).toBe(3);
    for (const daysSince of [0, 1, 2, 3]) {
      const recent = getIndustryEventVisual({
        open: true,
        lastEvent: 'expand',
        lastEventDay: 10,
        currentDay: 10 + daysSince,
      });
      expect(recent.active).toBe(true);
      expect(recent.daysSince).toBe(daysSince);
      expect(recent.shape).toBe('arrow_up');
    }
    const old = getIndustryEventVisual({ open: true, lastEvent: 'expand', lastEventDay: 10, currentDay: 14 });
    expect(old.kind).toBe('expand');
    expect(old.active).toBe(false);
    expect(old.daysSince).toBe(4);
    expect(old.shape).toBe('arrow_up');

    // An event without a day cannot expire and stays highlighted.
    const undated = getIndustryEventVisual({ open: true, lastEvent: 'recipes' });
    expect(undated.kind).toBe('recipes');
    expect(undated.active).toBe(true);
    expect(undated.daysSince).toBeNull();
  });

  test('reads live simulation industries without changing state and maps CRG-006 events', () => {
    const sim = Simulation.newGame(7);
    const before = JSON.stringify(sim.state);
    const states = readIndustryVisualStates(sim);
    expect(states.length).toBe(sim.state.industries.length);
    expect(states.length).toBeGreaterThan(0);
    expect(JSON.stringify(sim.state)).toBe(before);

    for (const state of states) {
      const industry = sim.state.industries.find((entry) => entry.id === state.industryId)!;
      const type = getIndustryType(industry.typeId);
      expect(industry).toBeDefined();
      expect(state.typeId).toBe(industry.typeId);
      expect(state.model).toBe(type.model);
      expect(state.kind).toBe(type.kind);
      if (state.output) {
        expect(state.output.fraction).toBeCloseTo(industry.stock / type.maxStock, 9);
        expect(state.output.amount).toBeCloseTo(industry.stock, 9);
      } else {
        expect(type.kind).toBe('consumer');
      }
      if (state.input) {
        expect(state.input.fraction).toBeCloseTo(
          type.inputCap > 0 ? industry.inputStock / type.inputCap : 0,
          9,
        );
        expect(state.input.amount).toBeCloseTo(
          type.inputCap > 0 ? Math.min(type.inputCap, industry.inputStock) : 0,
          9,
        );
      } else {
        expect(type.kind).toBe('producer');
      }
    }
    expect(JSON.stringify(sim.state)).toBe(before);

    // CRG-006 event world inputs feed the live lookup keyed by String(industry.id).
    const farm = sim.state.industries.find((entry) => entry.typeId === 'farm')!;
    const mill = sim.state.industries.find((entry) => entry.typeId === 'mill')!;
    const world = createIndustryEventWorld(
      [
        { id: String(farm.id), typeId: 'farm' },
        { id: 'mill-event', typeId: 'mill' },
      ],
      { seed: 3, day: 2 },
    );
    expandIndustry(world, String(farm.id));
    shrinkIndustry(world, 'mill-event');
    changeIndustryRecipes(world, 'mill-event', ['mill_grain']);
    const farmInput = industryEventInput(world, String(farm.id));
    expect(farmInput.open).toBe(true);
    expect(farmInput.lastEvent).toBe('expand');
    expect(farmInput.lastEventDay).toBe(2);
    expect(farmInput.currentDay).toBe(2);
    const millInput = industryEventInput(world, 'mill-event');
    expect(millInput.lastEvent).toBe('recipes');
    expect(millInput.currentDay).toBe(2);

    closeIndustry(world, 'mill-event');
    const closedInput = industryEventInput(world, 'mill-event');
    expect(closedInput).toEqual({ open: false, lastEvent: 'close', lastEventDay: 2, currentDay: 2 });

    const lookup = new Map<string, IndustryEventVisualInput>([
      [String(farm.id), farmInput],
      [String(mill.id), industryEventInput(world, 'mill-event')],
    ]);
    const eventStates = readIndustryVisualStates(sim, lookup);
    const farmState = eventStates.find((state) => state.industryId === farm.id)!;
    const millState = eventStates.find((state) => state.industryId === mill.id)!;
    expect(farmState.event.kind).toBe('expand');
    expect(farmState.event.shape).toBe('arrow_up');
    expect(farmState.event.active).toBe(true);
    expect(millState.event.kind).toBe('close');
    expect(millState.event.closed).toBe(true);
    expect(millState.event.shape).toBe('cross');
    // Other industries without a lookup entry stay in the normal running state.
    const other = eventStates.find(
      (state) => state.industryId !== farm.id && state.industryId !== mill.id,
    )!;
    expect(other.event.kind).toBe('none');
    expect(other.event.shape).toBe('none');

    // Missing event worlds fall back to open and no event.
    expect(industryEventInput(world, 'missing-industry')).toEqual({
      open: true,
      lastEvent: null,
      lastEventDay: null,
      currentDay: 2,
    });
    // A plain record lookup works the same as a Map.
    const record = readIndustryVisualStates(sim, { [String(farm.id)]: farmInput });
    expect(record.find((state) => state.industryId === farm.id)!.event.kind).toBe('expand');
    expect(JSON.stringify(sim.state)).toBe(before);
  });

  test('builds gauge and event meshes for producers, processors and consumers', () => {
    const style = INDUSTRY_STATE_VISUAL_STYLE;
    const farm = getIndustryType('farm');
    const visual = createIndustryStateVisual();
    expect(visual.name).toBe('industry-state');
    expect(visual.visible).toBe(false);

    // Producer: one stock gauge, no input gauge, type accent base.
    const farmState = updateIndustryStateVisual(visual, farm, fakeIndustry('farm', farm.maxStock * 0.5, 0));
    expect(visual.visible).toBe(true);
    expect(visual.userData).toEqual(farmState);
    const stockGroup = nameOf(visual, 'industry-state-stock');
    const stockFill = nameOf(visual, 'industry-state-stock-fill') as THREE.Mesh;
    const stockTrack = nameOf(visual, 'industry-state-stock-track') as THREE.Mesh;
    const inputGroup = nameOf(visual, 'industry-state-input');
    const base = nameOf(visual, 'industry-state-base') as THREE.Mesh;
    const eventGroup = nameOf(visual, 'industry-state-event');
    expect(stockGroup.visible).toBe(true);
    expect(inputGroup.visible).toBe(false);
    expect(stockGroup.position.x).toBeCloseTo(0, 9);
    expect(stockGroup.position.y).toBeCloseTo(style.gaugeY + style.gaugeHeight / 2, 9);
    expect(stockFill.visible).toBe(true);
    expect(stockFill.scale.y).toBeCloseTo(0.5 * (style.gaugeHeight - style.fillInset * 2), 9);
    expect(stockFill.position.y).toBeCloseTo(-style.gaugeHeight / 2 + style.fillInset + stockFill.scale.y / 2, 9);
    expect(materialOf(stockFill).color.getHex()).toBe(getCargoType(farm.outputCargoId!).color);
    expect(materialOf(stockTrack).color.getHex()).toBe(style.trackColor);
    expect(base.visible).toBe(true);
    expect(base.scale.x).toBeCloseTo(style.gaugeWidth + style.gaugePadding * 2, 9);
    expect(materialOf(base).color.getHex()).toBe(farm.accentColor);
    expect(eventGroup.visible).toBe(false);
    expect(stockGroup.userData).toEqual(farmState.output);

    // Empty stock hides the fill bar but keeps the gauge and reports empty.
    const emptyState = updateIndustryStateVisual(visual, farm, fakeIndustry('farm', 0, 0));
    expect(stockFill.visible).toBe(false);
    expect(emptyState.output!.level).toBe('empty');
    expect(stockGroup.visible).toBe(true);

    // Processor: two side-by-side gauges split around the center.
    const mill = getIndustryType('mill');
    updateIndustryStateVisual(visual, mill, fakeIndustry('mill', mill.maxStock, mill.inputCap));
    const millStock = nameOf(visual, 'industry-state-stock');
    const millInput = nameOf(visual, 'industry-state-input');
    const expectX = (style.gaugeWidth + style.gaugeGap) / 2;
    expect(millStock.visible).toBe(true);
    expect(millInput.visible).toBe(true);
    expect(millStock.position.x).toBeCloseTo(-expectX, 9);
    expect(millInput.position.x).toBeCloseTo(expectX, 9);
    const millInputFill = nameOf(visual, 'industry-state-input-fill') as THREE.Mesh;
    expect(materialOf(millInputFill).color.getHex()).toBe(getCargoType(mill.inputCargoId!).color);
    expect(millInputFill.scale.y).toBeCloseTo(style.gaugeHeight - style.fillInset * 2, 9);
    const millBase = nameOf(visual, 'industry-state-base') as THREE.Mesh;
    expect(millBase.scale.x).toBeCloseTo(
      2 * style.gaugeWidth + style.gaugeGap + style.gaugePadding * 2,
      9,
    );
    expect(materialOf(millBase).color.getHex()).toBe(mill.accentColor);

    // Consumer: one input gauge, no stock gauge. Live consumer types have inputCap 0,
    // so the gauge stays visible as an empty track.
    const market = getIndustryType('market');
    expect(market.inputCap).toBe(0);
    updateIndustryStateVisual(visual, market, fakeIndustry('market', 0, market.inputCap / 2));
    const marketStock = nameOf(visual, 'industry-state-stock');
    const marketInput = nameOf(visual, 'industry-state-input');
    expect(marketStock.visible).toBe(false);
    expect(marketInput.visible).toBe(true);
    expect(marketInput.position.x).toBeCloseTo(0, 9);
    expect(visual.userData.input.fraction).toBe(0);
    expect(visual.userData.input.level).toBe('empty');
    expect((nameOf(visual, 'industry-state-input-fill') as THREE.Mesh).visible).toBe(false);
    // A consumer type with a non-zero input cap fills the same gauge from its data.
    const stockedConsumer = { ...market, id: 'synthetic_consumer_vis006', inputCap: 8 };
    updateIndustryStateVisual(visual, stockedConsumer, fakeIndustry(stockedConsumer.id, 0, 4));
    expect(visual.userData.input.fraction).toBeCloseTo(0.5, 9);
    expect(visual.userData.input.level).toBe('medium');
    expect((nameOf(visual, 'industry-state-input-fill') as THREE.Mesh).visible).toBe(true);

    // Event markers: shape changes swap geometry, same shape keeps it.
    const closed = updateIndustryStateVisual(visual, market, fakeIndustry('market', 0, 0), {
      open: false,
      lastEvent: 'shrink',
      lastEventDay: 4,
      currentDay: 4,
    });
    expect(closed.event.kind).toBe('close');
    expect(closed.event.shape).toBe('cross');
    expect(eventGroup.visible).toBe(true);
    expect(namedMeshCount(eventGroup, 'industry-state-event-cross')).toBe(2);
    expect(materialOf(nameOf(eventGroup, 'industry-state-event-cross-a') as THREE.Mesh).color.getHex()).toBe(
      closed.event.color,
    );
    const crossGeometry = (nameOf(eventGroup, 'industry-state-event-cross-a') as THREE.Mesh).geometry;
    let crossDisposals = 0;
    crossGeometry.addEventListener('dispose', () => {
      crossDisposals += 1;
    });
    // Same shape update keeps the geometry allocated.
    updateIndustryStateVisual(visual, market, fakeIndustry('market', 0, 0), { open: false, currentDay: 5 });
    expect(crossDisposals).toBe(0);
    expect((nameOf(eventGroup, 'industry-state-event-cross-a') as THREE.Mesh).geometry).toBe(crossGeometry);

    for (const kind of ['open', 'expand', 'shrink', 'recipes'] as const) {
      const state = updateIndustryStateVisual(visual, market, fakeIndustry('market', 0, 0), {
        open: true,
        lastEvent: kind,
        lastEventDay: 1,
        currentDay: 1,
      });
      expect(state.event.kind).toBe(kind);
      const shapeMeshes = meshesOf(eventGroup);
      expect(shapeMeshes.length).toBeGreaterThan(0);
      const expectedPrefix =
        kind === 'open'
          ? 'industry-state-event-ring'
          : kind === 'expand'
            ? 'industry-state-event-arrow-up'
            : kind === 'shrink'
              ? 'industry-state-event-arrow-down'
              : 'industry-state-event-diamond';
      expect(shapeMeshes.every((mesh) => mesh.name === expectedPrefix)).toBe(true);
      expect(materialOf(shapeMeshes[0]!).color.getHex()).toBe(state.event.color);
    }
    // The first cross geometry was disposed when the shape changed.
    expect(crossDisposals).toBe(1);

    // Returning to no event hides the marker and frees its geometry.
    const none = updateIndustryStateVisual(visual, market, fakeIndustry('market', 0, 0));
    expect(none.event.shape).toBe('none');
    expect(eventGroup.visible).toBe(false);
    expect(eventGroup.children).toHaveLength(0);

    // A foreign group is rejected instead of silently failing.
    expect(() => updateIndustryStateVisual(new THREE.Group(), market, fakeIndustry('market', 0, 0))).toThrow(
      'Industry state visual was not created by createIndustryStateVisual.',
    );

    disposeIndustryStateVisual(visual);
    expect(meshesOf(visual)).toHaveLength(0);
    expect(visual.parent).toBeNull();
  });

  test('mounts on an industry model group and disposes all overlay resources separately', () => {
    const mill = getIndustryType('mill');
    const model = createIndustryMesh(mill, 1);
    expect(model.name).toBe('industry:mill');
    const baseMeshes = meshesOf(model).length;
    const overlay = mountIndustryStateVisual(model, mill, fakeIndustry('mill', mill.maxStock, mill.inputCap / 2), {
      open: true,
      lastEvent: 'expand',
      lastEventDay: 6,
      currentDay: 7,
    });
    expect(overlay.parent).toBe(model);
    expect(model.getObjectByName('industry-state')).toBe(overlay);
    expect(meshesOf(model).length).toBeGreaterThan(baseMeshes);
    expect(overlay.userData.event.active).toBe(true);
    expect(overlay.userData.event.daysSince).toBe(1);

    // The base model meshes are untouched and still present.
    expect(meshesOf(model).some((mesh) => mesh.name === 'industry:mill' || !mesh.name.startsWith('industry-state'))).toBe(true);

    // Track every overlay resource and confirm dispose frees each exactly once.
    const overlayMeshes = meshesOf(overlay);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    for (const mesh of overlayMeshes) {
      geometries.add(mesh.geometry);
      const material = mesh.material;
      if (Array.isArray(material)) for (const entry of material) materials.add(entry);
      else materials.add(material);
    }
    const disposed = new Map<object, number>();
    for (const geometry of geometries) {
      disposed.set(geometry, 0);
      geometry.addEventListener('dispose', () => disposed.set(geometry, (disposed.get(geometry) ?? 0) + 1));
    }
    for (const material of materials) {
      disposed.set(material, 0);
      material.addEventListener('dispose', () => disposed.set(material, (disposed.get(material) ?? 0) + 1));
    }
    const baseGeometry = (model.getObjectByName('industry:mill') ??
      meshesOf(model).find((mesh) => !mesh.name.startsWith('industry-state'))!) as THREE.Mesh;

    disposeIndustryStateVisual(overlay);
    expect(overlay.parent).toBeNull();
    expect(model.getObjectByName('industry-state')).toBeUndefined();
    for (const geometry of geometries) expect(disposed.get(geometry)).toBe(1);
    for (const material of materials) expect(disposed.get(material)).toBe(1);
    expect(() => disposeIndustryStateVisual(overlay)).not.toThrow();
    expect(() => disposeIndustryStateVisual(null)).not.toThrow();
    expect(model.children.length).toBeGreaterThan(0);
    expect(baseGeometry).toBeDefined();
  });
});

function namedMeshCount(group: THREE.Object3D, prefix: string): number {
  return meshesOf(group).filter((mesh) => mesh.name.startsWith(prefix)).length;
}
