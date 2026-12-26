import * as THREE from 'three';
import { getIndustryType } from '../../data/industries';
import { findTruckMirror, getLiveTruckView } from '../../sim/fleet/state';
import type { Simulation } from '../../sim/simulation';
import type { TileCoord } from '../../sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from '../coords';

// VIS-008 decluttered labels and nameplates.
//
// Labels are screen-space nameplates for the truck, truck stops and industries. The layer
// is purely visual:
// - collectLabelItems(sim) reads names and world positions from the simulation without
//   changing it.
// - layoutLabels(items, camera, options) projects labels with the camera, fades and hides
//   distant labels by kind, then greedily removes screen-space overlaps in priority order
//   (truck before stop before industry). It also reports why labels were hidden.
// - LabelLayer keeps the toggle state and runs collection + layout.
// - LabelOverlay (or createLabelOverlay) renders the visible labels as HTML nameplates on
//   a container element. Nameplates use a fixed pixel font size, opaque dark pill and kind
//   color, so they stay readable when the camera looks straight down or zooms out.
// The renderer can wire this module later; nothing here changes renderer or simulation code.

export type LabelKind = 'truck' | 'stop' | 'industry';

export type LabelHiddenReason = 'toggle' | 'offscreen' | 'distance' | 'declutter' | 'cap';

export interface LabelItem {
  readonly id: string;
  readonly kind: LabelKind;
  readonly text: string;
  // World-space anchor above the object.
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tile: TileCoord;
  readonly priority: number;
}

export interface LabelLayoutOptions {
  readonly visible?: boolean;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly maxLabels?: number;
  // Base camera distance at which labels of a kind are fully faded out.
  readonly maxDistance?: number;
  // Fraction of maxDistance where the fade starts.
  readonly fadeStartRatio?: number;
  readonly kindDistanceScale?: Partial<Record<LabelKind, number>>;
  readonly labelHeight?: number;
  readonly charWidth?: number;
  readonly horizontalPadding?: number;
  readonly screenPaddingX?: number;
  readonly screenPaddingY?: number;
}

export interface LabelViewport {
  readonly width: number;
  readonly height: number;
}

export interface PlacedLabel {
  readonly item: LabelItem;
  readonly screenX: number;
  readonly screenY: number;
  readonly width: number;
  readonly height: number;
  readonly distance: number;
  readonly alpha: number;
  readonly visible: boolean;
  readonly reason: LabelHiddenReason | null;
}

export interface LabelLayout {
  readonly visible: boolean;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly labels: readonly PlacedLabel[];
  readonly visibleLabels: readonly PlacedLabel[];
  readonly hiddenCount: number;
  readonly counts: Readonly<Record<LabelHiddenReason, number>>;
}

export const LABEL_KIND_PRIORITY: Readonly<Record<LabelKind, number>> = Object.freeze({
  truck: 3,
  stop: 2,
  industry: 1,
});

export const LABEL_WORLD_OFFSET: Readonly<Record<LabelKind, number>> = Object.freeze({
  truck: 1.25,
  stop: 1.15,
  industry: 1.85,
});

export const LABEL_KIND_DISTANCE_SCALE: Readonly<Record<LabelKind, number>> = Object.freeze({
  truck: 1.2,
  stop: 1.05,
  industry: 0.85,
});

export const LABEL_KIND_COLORS: Readonly<Record<LabelKind, string>> = Object.freeze({
  truck: '#2563eb',
  stop: '#0f766e',
  industry: '#b45309',
});

export const LABEL_LAYOUT_DEFAULTS = Object.freeze({
  visible: true,
  viewportWidth: 1280,
  viewportHeight: 720,
  maxLabels: 24,
  maxDistance: 90,
  fadeStartRatio: 0.72,
  labelHeight: 24,
  charWidth: 7.2,
  horizontalPadding: 22,
  screenPaddingX: 10,
  screenPaddingY: 6,
});

// Fixed pixel nameplate style. Screen-space sizing keeps labels readable at top-down zoom.
export const LABEL_STYLE = Object.freeze({
  fontSizePx: 12,
  fontWeight: 700,
  lineHeight: 1.2,
  padding: '4px 9px',
  borderRadius: '999px',
  background: 'rgba(15, 23, 42, 0.86)',
  color: '#f8fafc',
  borderWidthPx: 1,
  fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  transform: 'translate(-50%, -115%)',
  pointerEvents: 'none',
  userSelect: 'none',
  whiteSpace: 'nowrap',
  boxShadow: '0 1px 4px rgba(0, 0, 0, 0.35)',
  textShadow: '0 1px 1px rgba(0, 0, 0, 0.55)',
});

interface ResolvedLayoutOptions {
  readonly visible: boolean;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly maxLabels: number;
  readonly maxDistance: number;
  readonly fadeStartRatio: number;
  readonly kindDistanceScale: Record<LabelKind, number>;
  readonly labelHeight: number;
  readonly charWidth: number;
  readonly horizontalPadding: number;
  readonly screenPaddingX: number;
  readonly screenPaddingY: number;
}

function positiveNumber(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function resolveOptions(options: LabelLayoutOptions): ResolvedLayoutOptions {
  const d = LABEL_LAYOUT_DEFAULTS;
  const scale = options.kindDistanceScale ?? {};
  const scaleFor = (kind: LabelKind): number =>
    positiveNumber(scale[kind], LABEL_KIND_DISTANCE_SCALE[kind]);
  const fadeRaw = options.fadeStartRatio;
  const fadeStartRatio =
    typeof fadeRaw === 'number' && Number.isFinite(fadeRaw)
      ? Math.max(0, Math.min(0.999, fadeRaw))
      : d.fadeStartRatio;
  const maxLabelsRaw = options.maxLabels;
  const maxLabels =
    typeof maxLabelsRaw === 'number' && Number.isFinite(maxLabelsRaw)
      ? Math.max(0, Math.floor(maxLabelsRaw))
      : d.maxLabels;
  return {
    visible: options.visible ?? d.visible,
    viewportWidth: positiveNumber(options.viewportWidth, d.viewportWidth),
    viewportHeight: positiveNumber(options.viewportHeight, d.viewportHeight),
    maxLabels,
    maxDistance: positiveNumber(options.maxDistance, d.maxDistance),
    fadeStartRatio,
    kindDistanceScale: {
      truck: scaleFor('truck'),
      stop: scaleFor('stop'),
      industry: scaleFor('industry'),
    },
    labelHeight: positiveNumber(options.labelHeight, d.labelHeight),
    charWidth: positiveNumber(options.charWidth, d.charWidth),
    horizontalPadding: Math.max(0, options.horizontalPadding ?? d.horizontalPadding),
    screenPaddingX: Math.max(0, options.screenPaddingX ?? d.screenPaddingX),
    screenPaddingY: Math.max(0, options.screenPaddingY ?? d.screenPaddingY),
  };
}

function labelWidth(text: string, options: ResolvedLayoutOptions): number {
  return Math.max(44, text.length * options.charWidth + options.horizontalPadding);
}

function tileGround(heights: readonly number[], size: number, tile: TileCoord): number | null {
  if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return null;
  const h = heights[tile.y * size + tile.x];
  if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) return null;
  return tileTopY(h);
}

// Read names and world anchors for the truck, truck stops and industries.
export function collectLabelItems(sim: Simulation): readonly LabelItem[] {
  const { mapSize: size, heights, stations, industries } = sim.state;
  // The live truck label comes from the truck's fleet vehicle in state.vehicles.
  const truck = findTruckMirror(sim.state);
  const items: LabelItem[] = [];

  if (truck) {
    const pose = sim.getTruckPose();
    const tile = Object.freeze({ x: truck.tile.x, y: truck.tile.y });
    let x: number;
    let z: number;
    let ground: number;
    if (pose) {
      x = tileCenterX(pose.x, size);
      z = tileCenterZ(pose.y, size);
      const fromGround = tileGround(heights, size, pose.from);
      const toGround = tileGround(heights, size, pose.to);
      const a = fromGround ?? toGround ?? 0;
      const b = toGround ?? fromGround ?? 0;
      ground = a + (b - a) * pose.progress;
    } else {
      x = tileCenterX(truck.tile.x, size);
      z = tileCenterZ(truck.tile.y, size);
      ground = tileGround(heights, size, truck.tile) ?? 0;
    }
    const text = truck.name && truck.name.trim().length > 0 ? truck.name : 'Truck';
    // Label keys keep the legacy truck view id while that view exists so existing label
    // ids stay unchanged (tests/render/VIS-008.test.ts); fleet-only games use the vehicle id.
    const legacyId = getLiveTruckView(sim.state)?.id;
    items.push(
      Object.freeze({
        id: `truck:${legacyId ?? truck.id}`,
        kind: 'truck' as const,
        text,
        x,
        y: ground + LABEL_WORLD_OFFSET.truck,
        z,
        tile,
        priority: LABEL_KIND_PRIORITY.truck,
      }),
    );
  }

  for (const station of stations) {
    const ground = tileGround(heights, size, station.tile);
    if (ground === null) continue;
    items.push(
      Object.freeze({
        id: `stop:${station.id}`,
        kind: 'stop' as const,
        text: sim.stationName(station),
        x: tileCenterX(station.tile.x, size),
        y: ground + LABEL_WORLD_OFFSET.stop,
        z: tileCenterZ(station.tile.y, size),
        tile: Object.freeze({ x: station.tile.x, y: station.tile.y }),
        priority: LABEL_KIND_PRIORITY.stop,
      }),
    );
  }

  for (const industry of industries) {
    const ground = tileGround(heights, size, industry.tile);
    if (ground === null) continue;
    items.push(
      Object.freeze({
        id: `industry:${industry.id}`,
        kind: 'industry' as const,
        text: getIndustryType(industry.typeId).name,
        x: tileCenterX(industry.tile.x, size),
        y: ground + LABEL_WORLD_OFFSET.industry,
        z: tileCenterZ(industry.tile.y, size),
        tile: Object.freeze({ x: industry.tile.x, y: industry.tile.y }),
        priority: LABEL_KIND_PRIORITY.industry,
      }),
    );
  }

  return Object.freeze(items);
}

interface CollisionRect {
  readonly x1: number;
  readonly x2: number;
  readonly y1: number;
  readonly y2: number;
}

interface DraftLabel {
  placed: PlacedLabel;
  rect: CollisionRect | null;
}

function emptyCounts(): Record<LabelHiddenReason, number> {
  return { toggle: 0, offscreen: 0, distance: 0, declutter: 0, cap: 0 };
}

function freezeLayout(
  visible: boolean,
  options: ResolvedLayoutOptions,
  labels: PlacedLabel[],
  counts: Record<LabelHiddenReason, number>,
): LabelLayout {
  const frozenLabels = Object.freeze(labels);
  const visibleLabels = Object.freeze(labels.filter((label) => label.visible));
  const hiddenCount = labels.reduce((sum, label) => sum + (label.visible ? 0 : 1), 0);
  return Object.freeze({
    visible,
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    labels: frozenLabels,
    visibleLabels,
    hiddenCount,
    counts: Object.freeze({ ...counts }),
  });
}

// Project and declutter labels for one camera frame. Pure: it reads the camera and items
// and returns a new layout without changing either.
export function layoutLabels(
  items: readonly LabelItem[],
  camera: THREE.Camera,
  options: LabelLayoutOptions = {},
): LabelLayout {
  const resolved = resolveOptions(options);
  if (!resolved.visible) {
    const counts = emptyCounts();
    counts.toggle = items.length;
    const labels = items.map((item) =>
      Object.freeze({
        item,
        screenX: 0,
        screenY: 0,
        width: labelWidth(item.text, resolved),
        height: resolved.labelHeight,
        distance: 0,
        alpha: 0,
        visible: false,
        reason: 'toggle' as const,
      }),
    );
    return freezeLayout(false, resolved, labels, counts);
  }

  camera.updateMatrixWorld();
  const world = new THREE.Vector3();
  const drafts: DraftLabel[] = [];
  const counts = emptyCounts();
  const width = resolved.viewportWidth;
  const height = resolved.viewportHeight;

  for (const item of items) {
    const w = labelWidth(item.text, resolved);
    const h = resolved.labelHeight;
    world.set(item.x, item.y, item.z);
    const distance = camera.position.distanceTo(world);
    world.project(camera);
    const valid = Number.isFinite(world.x) && Number.isFinite(world.y) && Number.isFinite(world.z);
    const screenX = valid ? (world.x * 0.5 + 0.5) * width : 0;
    const screenY = valid ? (-world.y * 0.5 + 0.5) * height : 0;

    let reason: LabelHiddenReason | null = null;
    let alpha = 0;
    const clipped = !valid || world.z < -1 || world.z > 1;
    const outside =
      screenX + w / 2 < 0 ||
      screenX - w / 2 > width ||
      screenY < 0 ||
      screenY - h * 1.2 > height;
    if (clipped || outside) {
      reason = 'offscreen';
    } else {
      const scale = resolved.kindDistanceScale[item.kind];
      const effectiveMax = resolved.maxDistance * scale;
      const fadeStart = effectiveMax * resolved.fadeStartRatio;
      if (!Number.isFinite(distance) || distance >= effectiveMax) {
        reason = 'distance';
      } else if (distance <= fadeStart || effectiveMax - fadeStart <= 1e-6) {
        alpha = 1;
      } else {
        alpha = Math.max(0, Math.min(1, (effectiveMax - distance) / (effectiveMax - fadeStart)));
        if (alpha <= 0.02) {
          alpha = 0;
          reason = 'distance';
        }
      }
    }

    const hidden = reason !== null;
    if (reason !== null) counts[reason] += 1;
    const placed: PlacedLabel = Object.freeze({
      item,
      screenX,
      screenY,
      width: w,
      height: h,
      distance,
      alpha: hidden ? 0 : alpha,
      visible: false,
      reason,
    });
    const rect: CollisionRect | null =
      reason !== null
        ? null
        : {
            x1: screenX - w / 2 - resolved.screenPaddingX / 2,
            x2: screenX + w / 2 + resolved.screenPaddingX / 2,
            y1: screenY - h * 1.2 - resolved.screenPaddingY / 2,
            y2: screenY + resolved.screenPaddingY / 2,
          };
    drafts.push({ placed, rect });
  }

  drafts.sort(
    (a, b) =>
      b.placed.item.priority - a.placed.item.priority ||
      a.placed.distance - b.placed.distance ||
      a.placed.item.id.localeCompare(b.placed.item.id),
  );

  const accepted: CollisionRect[] = [];
  const finalLabels: PlacedLabel[] = [];
  for (const draft of drafts) {
    let placed = draft.placed;
    if (placed.reason !== null) {
      finalLabels.push(placed);
      continue;
    }
    if (accepted.length >= resolved.maxLabels) {
      counts.cap += 1;
      finalLabels.push(Object.freeze({ ...placed, visible: false, alpha: 0, reason: 'cap' as const }));
      continue;
    }
    const rect = draft.rect!;
    const collides = accepted.some(
      (other) =>
        rect.x1 < other.x2 && rect.x2 > other.x1 && rect.y1 < other.y2 && rect.y2 > other.y1,
    );
    if (collides) {
      counts.declutter += 1;
      finalLabels.push(
        Object.freeze({ ...placed, visible: false, alpha: 0, reason: 'declutter' as const }),
      );
      continue;
    }
    placed = Object.freeze({ ...placed, visible: true, reason: null });
    accepted.push(rect);
    finalLabels.push(placed);
  }

  return freezeLayout(true, resolved, finalLabels, counts);
}

export interface LabelLayerOptions extends LabelLayoutOptions {}

// Stateful label layer: keeps the toggle state and the latest collected items.
export class LabelLayer {
  private readonly options: LabelLayoutOptions;
  private isVisible: boolean;
  private lastItems: readonly LabelItem[] = Object.freeze([]);

  constructor(options: LabelLayerOptions = {}) {
    this.options = { ...options };
    this.isVisible = options.visible ?? LABEL_LAYOUT_DEFAULTS.visible;
  }

  get visible(): boolean {
    return this.isVisible;
  }

  get items(): readonly LabelItem[] {
    return this.lastItems;
  }

  setVisible(visible: boolean): void {
    this.isVisible = !!visible;
  }

  toggle(): boolean {
    this.isVisible = !this.isVisible;
    return this.isVisible;
  }

  update(sim: Simulation, camera: THREE.Camera, viewport?: Partial<LabelViewport>): LabelLayout {
    const items = collectLabelItems(sim);
    this.lastItems = items;
    return layoutLabels(items, camera, {
      ...this.options,
      visible: this.isVisible,
      ...(viewport?.width !== undefined ? { viewportWidth: viewport.width } : {}),
      ...(viewport?.height !== undefined ? { viewportHeight: viewport.height } : {}),
    });
  }
}

export function createLabelLayer(options: LabelLayerOptions = {}): LabelLayer {
  return new LabelLayer(options);
}

export interface LabelOverlayOptions extends LabelLayoutOptions {
  // Optional document override for tests. Defaults to the global document.
  readonly document?: Document;
}

// HTML nameplate overlay. Elements are created once per label id and updated in place.
export class LabelOverlay {
  readonly container: HTMLElement;
  readonly layer: LabelLayer;
  private readonly doc: Document;
  private readonly elements = new Map<string, HTMLElement>();

  constructor(container: HTMLElement, options: LabelOverlayOptions = {}) {
    if (!container) throw new Error('Label overlay needs a container element.');
    const doc =
      options.document ?? (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('Label overlay needs a document.');
    this.container = container;
    this.doc = doc;
    this.layer = new LabelLayer(options);
  }

  get visible(): boolean {
    return this.layer.visible;
  }

  setVisible(visible: boolean): void {
    this.layer.setVisible(visible);
    if (!visible) {
      for (const element of this.elements.values()) {
        element.hidden = true;
        element.style.display = 'none';
      }
    }
  }

  toggle(): boolean {
    const next = !this.visible;
    this.setVisible(next);
    return next;
  }

  update(sim: Simulation, camera: THREE.Camera, viewport?: Partial<LabelViewport>): LabelLayout {
    const layout = this.layer.update(sim, camera, viewport);
    const seen = new Set<string>();
    for (const placed of layout.labels) {
      const id = placed.item.id;
      seen.add(id);
      let element = this.elements.get(id);
      if (!element) {
        element = this.doc.createElement('div');
        element.className = `vis008-label vis008-label-${placed.item.kind}`;
        this.applyStyle(element, placed.item.kind);
        this.container.appendChild(element);
        this.elements.set(id, element);
      }
      if (element.textContent !== placed.item.text) element.textContent = placed.item.text;
      if (placed.visible) {
        element.hidden = false;
        element.style.display = 'block';
        element.style.left = `${placed.screenX.toFixed(1)}px`;
        element.style.top = `${placed.screenY.toFixed(1)}px`;
        element.style.opacity = placed.alpha.toFixed(3);
      } else {
        element.hidden = true;
        element.style.display = 'none';
      }
    }
    for (const [id, element] of [...this.elements]) {
      if (seen.has(id)) continue;
      this.container.removeChild(element);
      this.elements.delete(id);
    }
    return layout;
  }

  dispose(): void {
    for (const element of this.elements.values()) {
      this.container.removeChild(element);
    }
    this.elements.clear();
  }

  private applyStyle(element: HTMLElement, kind: LabelKind): void {
    const style = element.style;
    style.position = 'absolute';
    style.padding = LABEL_STYLE.padding;
    style.borderRadius = LABEL_STYLE.borderRadius;
    style.border = `${LABEL_STYLE.borderWidthPx}px solid ${LABEL_KIND_COLORS[kind]}`;
    style.background = LABEL_STYLE.background;
    style.color = LABEL_STYLE.color;
    style.fontFamily = LABEL_STYLE.fontFamily;
    style.fontSize = `${LABEL_STYLE.fontSizePx}px`;
    style.fontWeight = String(LABEL_STYLE.fontWeight);
    style.lineHeight = String(LABEL_STYLE.lineHeight);
    style.whiteSpace = LABEL_STYLE.whiteSpace;
    style.pointerEvents = LABEL_STYLE.pointerEvents;
    style.userSelect = LABEL_STYLE.userSelect;
    style.transform = LABEL_STYLE.transform;
    style.transformOrigin = '50% 100%';
    style.boxShadow = LABEL_STYLE.boxShadow;
    style.textShadow = LABEL_STYLE.textShadow;
    style.zIndex = '10';
    style.display = 'none';
  }
}

export function createLabelOverlay(
  container: HTMLElement,
  options: LabelOverlayOptions = {},
): LabelOverlay {
  return new LabelOverlay(container, options);
}
