import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getIndustryType } from '../../src/data/industries';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  collectLabelItems,
  createLabelLayer,
  createLabelOverlay,
  LabelLayer,
  LabelOverlay,
  LABEL_KIND_COLORS,
  LABEL_KIND_PRIORITY,
  LABEL_LAYOUT_DEFAULTS,
  LABEL_STYLE,
  LABEL_WORLD_OFFSET,
  layoutLabels,
  type LabelItem,
  type LabelKind,
} from '../../src/render/layers/labels';
import { findTruckMirror } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import type {
  IndustryState,
  StationState,
  TileCoord,
  TruckState,
} from '../../src/sim/types';

function makeTruck(tile: TileCoord, overrides: Partial<TruckState> = {}): TruckState {
  return {
    id: 1,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile,
    lastDir: { dx: 1, dy: 0 },
    orders: [],
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    cargo: null,
    tripDistance: 0,
    tripTicks: 0,
    alert: null,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
    ...overrides,
  };
}

function makeItem(
  kind: LabelKind,
  id: string,
  text: string,
  x = 0,
  z = 0,
  y = LABEL_WORLD_OFFSET[kind],
): LabelItem {
  return Object.freeze({
    id,
    kind,
    text,
    x,
    y,
    z,
    tile: { x: 0, y: 0 },
    priority: LABEL_KIND_PRIORITY[kind],
  });
}

function topDownCamera(
  x: number,
  z: number,
  height: number,
  targetY = 0,
  width = 1000,
  heightPx = 700,
): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, width / heightPx, 0.1, 1000);
  camera.up.set(0, 0, -1);
  camera.position.set(x, targetY + height, z);
  camera.lookAt(x, targetY, z);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

interface FlatSpot {
  a: TileCoord;
  b: TileCoord;
  c: TileCoord;
  height: number;
}

function findFlatSpot(sim: Simulation): FlatSpot {
  const size = sim.state.mapSize;
  const heights = sim.state.heights;
  for (let y = 4; y < size - 6; y++) {
    for (let x = 4; x < size - 6; x++) {
      const h = heights[y * size + x];
      if (h <= 0) continue;
      if (
        heights[y * size + (x + 2)] === h &&
        heights[(y + 2) * size + x] === h
      ) {
        return { a: { x, y }, b: { x: x + 2, y }, c: { x, y: y + 2 }, height: h };
      }
    }
  }
  throw new Error('No flat land spot found');
}

interface LabelWorld {
  sim: Simulation;
  spot: FlatSpot;
  industry: IndustryState;
  station: StationState;
  truck: TruckState;
}

function makeLabelWorld(seed = 11): LabelWorld {
  const sim = Simulation.newGame(seed);
  const spot = findFlatSpot(sim);
  const industry: IndustryState = {
    id: 501,
    typeId: 'farm',
    tile: spot.a,
    rotation: 0,
    tiles: [spot.a],
    stock: 0,
    inputStock: 0,
  };
  const station: StationState = {
    id: 601,
    tile: spot.b,
    orientation: 0,
    industryId: 501,
    waiting: 0,
  };
  const truck = makeTruck(spot.c, { id: 7, name: 'Truck 7' });
  sim.state.industries = [industry];
  sim.state.stations = [station];
  sim.state.truck = truck;
  return { sim, spot, industry, station, truck };
}

interface FakeElement {
  style: Record<string, string>;
  className: string;
  textContent: string;
  hidden: boolean;
  children: FakeElement[];
  appendChild(child: FakeElement): void;
  removeChild(child: FakeElement): void;
}

function makeFakeElement(): FakeElement {
  return {
    style: {},
    className: '',
    textContent: '',
    hidden: false,
    children: [],
    appendChild(child: FakeElement) {
      this.children.push(child);
    },
    removeChild(child: FakeElement) {
      const index = this.children.indexOf(child);
      if (index < 0) throw new Error('FakeElement: child not found');
      this.children.splice(index, 1);
    },
  };
}

function makeFakeDom(): { container: FakeElement; doc: { createElement: (tag: string) => FakeElement } } {
  return {
    container: makeFakeElement(),
    doc: { createElement: () => makeFakeElement() },
  };
}

describe('VIS-008 decluttered labels and nameplates', () => {
  test('collects truck, stop and industry names with anchors and never mutates the simulation', () => {
    const { sim, spot, industry, station } = makeLabelWorld();
    const size = sim.state.mapSize;
    const truck = sim.state.truck!;
    const fleetTruck = findTruckMirror(sim.state);
    expect(fleetTruck).not.toBeNull();
    expect(fleetTruck!.id).not.toBe(truck.id);
    const before = JSON.stringify({
      truck,
      stations: sim.state.stations,
      industries: sim.state.industries,
    });
    Object.freeze(truck);
    Object.freeze(station);
    Object.freeze(industry);

    const items = collectLabelItems(sim);
    expect(Object.isFrozen(items)).toBe(true);
    expect(items).toHaveLength(3);
    for (const item of items) expect(Object.isFrozen(item)).toBe(true);
    expect(new Set(items.map((i) => i.id)).size).toBe(3);

    const truckItem = items.find((i) => i.kind === 'truck')!;
    expect(truckItem.id).toBe(`truck:${fleetTruck!.id}`);
    expect(truckItem.text).toBe('Truck 7');
    expect(truckItem.priority).toBe(LABEL_KIND_PRIORITY.truck);
    expect(truckItem.tile).toEqual(spot.c);
    expect(truckItem.x).toBeCloseTo(tileCenterX(spot.c.x, size), 6);
    expect(truckItem.z).toBeCloseTo(tileCenterZ(spot.c.y, size), 6);
    expect(truckItem.y).toBeCloseTo(
      tileTopY(spot.height) + LABEL_WORLD_OFFSET.truck,
      6,
    );

    const stopItem = items.find((i) => i.kind === 'stop')!;
    expect(stopItem.id).toBe('stop:601');
    expect(stopItem.priority).toBe(LABEL_KIND_PRIORITY.stop);
    expect(stopItem.text).toBe(sim.stationName(station));
    expect(stopItem.text).toContain(getIndustryType('farm').name);
    expect(stopItem.text).toContain(`(${spot.b.x},${spot.b.y})`);
    expect(stopItem.x).toBeCloseTo(tileCenterX(spot.b.x, size), 6);
    expect(stopItem.z).toBeCloseTo(tileCenterZ(spot.b.y, size), 6);
    expect(stopItem.y).toBeCloseTo(tileTopY(spot.height) + LABEL_WORLD_OFFSET.stop, 6);

    const industryItem = items.find((i) => i.kind === 'industry')!;
    expect(industryItem.id).toBe('industry:501');
    expect(industryItem.text).toBe(getIndustryType('farm').name);
    expect(industryItem.priority).toBe(LABEL_KIND_PRIORITY.industry);
    expect(industryItem.x).toBeCloseTo(tileCenterX(spot.a.x, size), 6);
    expect(industryItem.z).toBeCloseTo(tileCenterZ(spot.a.y, size), 6);
    expect(industryItem.y).toBeCloseTo(
      tileTopY(spot.height) + LABEL_WORLD_OFFSET.industry,
      6,
    );

    expect(
      JSON.stringify({
        truck: sim.state.truck,
        stations: sim.state.stations,
        industries: sim.state.industries,
      }),
    ).toBe(before);

    // Moving trucks follow the interpolated pose along the path and empty names fall back.
    const next = { x: spot.c.x + 1, y: spot.c.y };
    sim.state.truck = makeTruck(spot.c, {
      id: 8,
      name: '',
      status: 'driving',
      path: [spot.c, next],
      pathIndex: 0,
      progress: 0.5,
    });
    const movedVehicle = findTruckMirror(sim.state);
    expect(movedVehicle).not.toBeNull();
    expect(movedVehicle!.id).toBe(fleetTruck!.id);
    const moved = collectLabelItems(sim).find((i) => i.kind === 'truck')!;
    expect(moved.id).toBe(`truck:${movedVehicle!.id}`);
    expect(moved.id).not.toBe('truck:8');
    expect(moved.text).toBe('Truck');
    expect(moved.x).toBeCloseTo(tileCenterX(spot.c.x + 0.5, size), 6);
    expect(moved.z).toBeCloseTo(tileCenterZ(spot.c.y, size), 6);
  });

  test('declutters overlapped labels by priority and shows separated labels', () => {
    const camera = topDownCamera(0, 0, 30);
    const stacked = [
      makeItem('industry', 'industry:1', 'Grain Farm', 0, 0, 1.85),
      makeItem('stop', 'stop:1', 'Truck stop (1,1)', 0, 0, 1.15),
      makeItem('truck', 'truck:1', 'Truck 1', 0, 0, 1.25),
    ];
    const layout = layoutLabels(stacked, camera, {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    expect(layout.visible).toBe(true);
    expect(layout.labels).toHaveLength(3);
    expect(layout.visibleLabels.map((l) => l.item.id)).toEqual(['truck:1']);
    expect(layout.counts.declutter).toBe(2);
    expect(layout.counts.offscreen).toBe(0);
    expect(layout.hiddenCount).toBe(2);

    const truck = layout.labels.find((l) => l.item.id === 'truck:1')!;
    expect(truck.visible).toBe(true);
    expect(truck.reason).toBeNull();
    expect(truck.alpha).toBe(1);
    expect(truck.screenX).toBeCloseTo(500, 1);
    expect(truck.screenY).toBeCloseTo(350, 1);
    expect(layout.labels.find((l) => l.item.id === 'stop:1')!.reason).toBe('declutter');
    expect(layout.labels.find((l) => l.item.id === 'industry:1')!.reason).toBe('declutter');
    expect(layout.labels.find((l) => l.item.id === 'stop:1')!.visible).toBe(false);

    const separated = [
      makeItem('truck', 'truck:1', 'Truck 1', -12, 0, 1.25),
      makeItem('industry', 'industry:1', 'Grain Farm', 0, 0, 1.85),
      makeItem('stop', 'stop:1', 'Truck stop (1,1)', 12, 0, 1.15),
    ];
    const spreadCamera = topDownCamera(0, 0, 50);
    const spread = layoutLabels(separated, spreadCamera, {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    expect(spread.visibleLabels).toHaveLength(3);
    expect(spread.hiddenCount).toBe(0);
    expect(spread.counts).toEqual({
      toggle: 0,
      offscreen: 0,
      distance: 0,
      declutter: 0,
      cap: 0,
    });
    for (const placed of spread.visibleLabels) {
      expect(placed.visible).toBe(true);
      expect(placed.reason).toBeNull();
      expect(placed.alpha).toBe(1);
      expect(placed.width).toBeGreaterThanOrEqual(44);
      expect(placed.height).toBe(LABEL_LAYOUT_DEFAULTS.labelHeight);
    }

    // Deterministic across repeated frames.
    expect(
      layoutLabels(stacked, camera, { viewportWidth: 1000, viewportHeight: 700 }),
    ).toEqual(layout);
  });

  test('distance-based decluttering hides far labels, fades mid-range labels and keeps top-down labels crisp', () => {
    const items = [
      makeItem('truck', 'truck:1', 'Truck 1', -24, 0, 1.25),
      makeItem('stop', 'stop:1', 'Truck stop (1,1)', 0, 0, 1.15),
      makeItem('industry', 'industry:1', 'Grain Farm', 24, 0, 1.85),
    ];

    // Far zoom: the industry range ends first, then stops, then trucks.
    const farCamera = topDownCamera(0, 0, 80);
    const far = layoutLabels(items, farCamera, {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    expect(far.visibleLabels.map((l) => l.item.id).sort()).toEqual(['stop:1', 'truck:1']);
    const farIndustry = far.labels.find((l) => l.item.id === 'industry:1')!;
    expect(farIndustry.visible).toBe(false);
    expect(farIndustry.reason).toBe('distance');
    expect(farIndustry.alpha).toBe(0);
    expect(far.counts.distance).toBe(1);
    expect(far.counts.declutter).toBe(0);
    const farStop = far.labels.find((l) => l.item.id === 'stop:1')!;
    const farTruck = far.labels.find((l) => l.item.id === 'truck:1')!;
    expect(farStop.visible).toBe(true);
    expect(farStop.alpha).toBeGreaterThan(0);
    expect(farStop.alpha).toBeLessThanOrEqual(1);
    expect(farTruck.visible).toBe(true);
    expect(farTruck.alpha).toBeGreaterThan(0);
    expect(farTruck.alpha).toBeLessThanOrEqual(1);

    // Mid zoom: labels past their fade start are still visible but faded.
    const fadeCamera = topDownCamera(0, 0, 72);
    const fade = layoutLabels(items, fadeCamera, {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    expect(fade.counts.distance).toBe(0);
    expect(fade.visibleLabels).toHaveLength(3);
    const fadeIndustry = fade.labels.find((l) => l.item.id === 'industry:1')!;
    const fadeStop = fade.labels.find((l) => l.item.id === 'stop:1')!;
    const fadeTruck = fade.labels.find((l) => l.item.id === 'truck:1')!;
    expect(fadeIndustry.visible).toBe(true);
    expect(fadeIndustry.alpha).toBeGreaterThan(0);
    expect(fadeIndustry.alpha).toBeLessThan(1);
    expect(fadeStop.alpha).toBeGreaterThan(0);
    expect(fadeStop.alpha).toBeLessThan(1);
    expect(fadeTruck.alpha).toBe(1);
    const expectedIndustry =
      (LABEL_LAYOUT_DEFAULTS.maxDistance * 0.85 - fadeIndustry.distance) /
      (LABEL_LAYOUT_DEFAULTS.maxDistance * 0.85 * (1 - LABEL_LAYOUT_DEFAULTS.fadeStartRatio));
    expect(fadeIndustry.alpha).toBeCloseTo(expectedIndustry, 2);

    // Near top-down zoom: labels stay crisp with the same pixel footprint.
    const nearItem = makeItem('industry', 'industry:1', 'Grain Farm', 0, 0, 1.85);
    const near = layoutLabels([nearItem], topDownCamera(0, 0, 12), {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    const farSingle = layoutLabels([nearItem], topDownCamera(0, 0, 72), {
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    const nearLabel = near.visibleLabels[0]!;
    const farLabel = farSingle.visibleLabels[0]!;
    expect(nearLabel.visible).toBe(true);
    expect(nearLabel.alpha).toBe(1);
    expect(nearLabel.width).toBe(farLabel.width);
    expect(nearLabel.height).toBe(farLabel.height);
    expect(nearLabel.width).toBeGreaterThanOrEqual(44);
    expect(nearLabel.height).toBe(LABEL_LAYOUT_DEFAULTS.labelHeight);
    expect(nearLabel.screenX).toBeCloseTo(500, 0);
    expect(nearLabel.screenY).toBeCloseTo(350, 0);
    expect(nearLabel.alpha).toBeGreaterThan(farLabel.alpha);
    expect(LABEL_STYLE.fontSizePx).toBeGreaterThanOrEqual(12);
    expect(LABEL_STYLE.fontWeight).toBeGreaterThanOrEqual(600);
    expect(LABEL_STYLE.background).toContain('rgba(');
    expect(LABEL_STYLE.color).toBe('#f8fafc');

    // Label cap keeps the highest priority labels first.
    const capped = layoutLabels(items, fadeCamera, {
      viewportWidth: 1000,
      viewportHeight: 700,
      maxLabels: 1,
    });
    expect(capped.visibleLabels.map((l) => l.item.id)).toEqual(['truck:1']);
    expect(capped.counts.cap).toBe(2);
    expect(capped.hiddenCount).toBe(2);

    // Off-screen labels are hidden and counted.
    const off = layoutLabels(
      [makeItem('truck', 'truck:off', 'Truck Off', 500, 0, 1.25)],
      topDownCamera(0, 0, 30),
      { viewportWidth: 1000, viewportHeight: 700 },
    );
    expect(off.visibleLabels).toHaveLength(0);
    expect(off.labels[0]!.reason).toBe('offscreen');
    expect(off.counts.offscreen).toBe(1);
  });

  test('labels toggle off and on and LabelLayer keeps state across frames', () => {
    const { sim, spot } = makeLabelWorld();
    const size = sim.state.mapSize;
    const fleetTruck = findTruckMirror(sim.state);
    expect(fleetTruck).not.toBeNull();
    const camera = topDownCamera(
      tileCenterX(spot.a.x, size),
      tileCenterZ(spot.a.y, size),
      10,
      tileTopY(spot.height),
      1200,
      800,
    );

    const layer = createLabelLayer({ viewportWidth: 1200, viewportHeight: 800 });
    expect(layer).toBeInstanceOf(LabelLayer);
    expect(layer.visible).toBe(true);

    const on = layer.update(sim, camera);
    expect(on.visible).toBe(true);
    expect(layer.items).toHaveLength(3);
    expect(layer.items.map((i) => i.id).sort()).toEqual([
      'industry:501',
      'stop:601',
      `truck:${fleetTruck!.id}`,
    ]);
    expect(on.visibleLabels).toHaveLength(3);

    layer.setVisible(false);
    expect(layer.visible).toBe(false);
    const off = layer.update(sim, camera);
    expect(off.visible).toBe(false);
    expect(off.visibleLabels).toHaveLength(0);
    expect(off.labels.every((l) => !l.visible && l.reason === 'toggle' && l.alpha === 0)).toBe(true);
    expect(off.counts.toggle).toBe(3);
    expect(off.hiddenCount).toBe(3);

    expect(layer.toggle()).toBe(true);
    const back = layer.update(sim, camera);
    expect(back.visible).toBe(true);
    expect(back.visibleLabels).toHaveLength(3);
    expect(back.counts.toggle).toBe(0);

    const hiddenLayer = new LabelLayer({ visible: false, viewportWidth: 1200, viewportHeight: 800 });
    expect(hiddenLayer.visible).toBe(false);
    expect(hiddenLayer.update(sim, camera).visible).toBe(false);

    // Pure layout honors the same toggle.
    const items = collectLabelItems(sim);
    const pureOff = layoutLabels(items, camera, {
      visible: false,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    expect(pureOff.visible).toBe(false);
    expect(pureOff.visibleLabels).toHaveLength(0);
    expect(pureOff.counts.toggle).toBe(items.length);
  });

  test('LabelOverlay renders readable nameplates, toggles, reuses, removes and disposes elements', () => {
    const { sim, spot } = makeLabelWorld();
    const size = sim.state.mapSize;
    const camera = topDownCamera(
      tileCenterX(spot.a.x, size),
      tileCenterZ(spot.a.y, size),
      10,
      tileTopY(spot.height),
      1200,
      800,
    );
    const { container, doc } = makeFakeDom();
    const overlay = createLabelOverlay(container as unknown as HTMLElement, {
      document: doc as unknown as Document,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    expect(overlay).toBeInstanceOf(LabelOverlay);

    const layout = overlay.update(sim, camera);
    expect(layout.visibleLabels).toHaveLength(3);
    expect(container.children).toHaveLength(3);
    const texts = container.children.map((el) => el.textContent);
    expect(texts).toContain('Truck 7');
    expect(texts).toContain(getIndustryType('farm').name);
    expect(texts).toContain(sim.stationName(sim.state.stations[0]!));
    expect(texts.filter((t) => t.includes(`(${spot.b.x},${spot.b.y})`))).toHaveLength(1);

    const visibleElements = container.children.filter((el) => !el.hidden);
    expect(visibleElements).toHaveLength(3);
    for (const el of visibleElements) {
      expect(el.style.position).toBe('absolute');
      expect(el.style.fontSize).toBe(`${LABEL_STYLE.fontSizePx}px`);
      expect(Number(el.style.fontWeight)).toBeGreaterThanOrEqual(600);
      expect(el.style.background).toBe(LABEL_STYLE.background);
      expect(el.style.color).toBe(LABEL_STYLE.color);
      expect(el.style.transform).toBe(LABEL_STYLE.transform);
      expect(el.style.display).toBe('block');
      expect(parseFloat(el.style.left)).toBeGreaterThanOrEqual(0);
      expect(parseFloat(el.style.left)).toBeLessThanOrEqual(1200);
      expect(parseFloat(el.style.top)).toBeGreaterThanOrEqual(0);
      expect(parseFloat(el.style.top)).toBeLessThanOrEqual(800);
      expect(Number(el.style.opacity)).toBeCloseTo(1, 2);
    }

    const truckEl = container.children.find((el) => el.textContent === 'Truck 7')!;
    expect(truckEl.className).toContain('vis008-label-truck');
    expect(truckEl.style.border).toContain(LABEL_KIND_COLORS.truck);
    const stopEl = container.children.find((el) => el.className.includes('vis008-label-stop'))!;
    expect(stopEl.style.border).toContain(LABEL_KIND_COLORS.stop);
    const industryEl = container.children.find((el) =>
      el.className.includes('vis008-label-industry'),
    )!;
    expect(industryEl.style.border).toContain(LABEL_KIND_COLORS.industry);

    // Repeated updates reuse the same elements.
    const firstRefs = container.children.slice();
    overlay.update(sim, camera);
    expect(container.children).toHaveLength(3);
    expect(container.children[0]).toBe(firstRefs[0]);
    expect(container.children[1]).toBe(firstRefs[1]);
    expect(container.children[2]).toBe(firstRefs[2]);

    // Zooming closer top-down keeps the same fixed pixel font size.
    const closeCamera = topDownCamera(
      tileCenterX(spot.a.x, size),
      tileCenterZ(spot.a.y, size),
      8,
      tileTopY(spot.height),
      1200,
      800,
    );
    const zoomLayout = overlay.update(sim, closeCamera);
    expect(zoomLayout.visibleLabels.length).toBeGreaterThan(0);
    for (const el of container.children) {
      expect(el.style.fontSize).toBe(`${LABEL_STYLE.fontSizePx}px`);
    }

    // Toggling off hides every element at once and stays off on later frames.
    expect(overlay.visible).toBe(true);
    expect(overlay.toggle()).toBe(false);
    expect(overlay.visible).toBe(false);
    for (const el of container.children) {
      expect(el.hidden).toBe(true);
      expect(el.style.display).toBe('none');
    }
    const hiddenLayout = overlay.update(sim, camera);
    expect(hiddenLayout.visible).toBe(false);
    expect(hiddenLayout.visibleLabels).toHaveLength(0);
    expect(hiddenLayout.labels.every((l) => l.reason === 'toggle')).toBe(true);
    for (const el of container.children) expect(el.hidden).toBe(true);

    // Toggling back on shows the current labels again.
    expect(overlay.toggle()).toBe(true);
    const shownLayout = overlay.update(sim, camera);
    expect(shownLayout.visibleLabels).toHaveLength(3);
    expect(container.children.filter((el) => !el.hidden)).toHaveLength(3);

    // Removing a truck removes its stale nameplate on the next frame.
    sim.state.truck = null;
    overlay.update(sim, camera);
    expect(container.children).toHaveLength(2);
    expect(container.children.some((el) => el.textContent === 'Truck 7')).toBe(false);

    // Disposal clears every generated element from the container.
    overlay.dispose();
    expect(container.children).toHaveLength(0);
  });
});
