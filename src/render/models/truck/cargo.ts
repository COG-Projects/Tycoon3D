import * as THREE from 'three';
import type { CargoClass } from '../../../data/cargo/catalog';
import { getStage1CargoData } from '../../../data/cargo/stage1';
import { getCargoType } from '../../../data/cargoTypes';
import { getTruckType } from '../../../data/truckTypes';
import { findTruckMirror } from '../../../sim/fleet/state';
import type { Simulation } from '../../../sim/simulation';

// Visual-only truck cargo gauge. A vertical bar shows how full the truck is (the cargo
// type color fills the bar), and a class badge shows the cargo class with its own color
// and shape. The gauge is built around its local origin with +Z facing out, so a truck
// model can mount it on a cargo box face. It reads simulation state and never writes it.

export type CargoClassShape = 'crate' | 'pile' | 'drop' | 'crystal' | 'ingot' | 'envelope';

export interface CargoClassStyle {
  readonly id: CargoClass;
  readonly label: string;
  readonly color: number;
  readonly shape: CargoClassShape;
}

// One distinct color and shape for every live cargo class. Shapes make the class readable
// even when colors are close or the player cannot tell colors apart.
export const CARGO_CLASS_STYLES: Readonly<Record<CargoClass, CargoClassStyle>> = Object.freeze({
  general: Object.freeze({ id: 'general', label: 'General', color: 0x93c5fd, shape: 'crate' }),
  bulk: Object.freeze({ id: 'bulk', label: 'Bulk', color: 0xf59e0b, shape: 'pile' }),
  liquid: Object.freeze({ id: 'liquid', label: 'Liquid', color: 0x38bdf8, shape: 'drop' }),
  chilled: Object.freeze({ id: 'chilled', label: 'Chilled', color: 0x67e8f9, shape: 'crystal' }),
  heavy: Object.freeze({ id: 'heavy', label: 'Heavy', color: 0xc084fc, shape: 'ingot' }),
  mail: Object.freeze({ id: 'mail', label: 'Mail', color: 0xfde047, shape: 'envelope' }),
});

export const EMPTY_FILL_COLOR = 0x334155;
export const EMPTY_CLASS_COLOR = 0x64748b;
export const CARGO_FILL_BAR_MAX_HEIGHT = 0.21;

const TRACK_WIDTH = 0.1;
const TRACK_HEIGHT = 0.24;
const TRACK_DEPTH = 0.02;
const TRACK_CENTER_Y = -0.0475;
const BAR_WIDTH = 0.086;
const BAR_DEPTH = 0.012;
const BAR_BASE_Y = -0.105;
const BADGE_WIDTH = 0.1;
const BADGE_HEIGHT = 0.08;
const BADGE_DEPTH = 0.022;
const BADGE_CENTER_Y = 0.1275;
const STRIPE_HEIGHT = 0.016;
const STRIPE_CENTER_Y = TRACK_CENTER_Y - TRACK_HEIGHT / 2 - 0.012;
const FRONT_Z = 0.014;
const BADGE_FRONT_Z = 0.021;

export interface CargoFillData {
  readonly cargoTypeId: string | null;
  readonly cargoName: string;
  readonly cargoClass: CargoClass | null;
  readonly className: string;
  readonly amount: number;
  readonly capacity: number;
  readonly fraction: number;
  readonly fillColor: number;
  readonly classColor: number;
}

interface CargoFillVisualState {
  readonly bar: THREE.Mesh;
  readonly marker: THREE.Mesh;
  readonly stripe: THREE.Mesh;
  readonly barMaterial: THREE.MeshLambertMaterial;
  readonly markerMaterial: THREE.MeshLambertMaterial;
  readonly stripeMaterial: THREE.MeshLambertMaterial;
  markerClass: CargoClass | null;
}

const VISUAL_STATES = new WeakMap<THREE.Group, CargoFillVisualState>();

export function getCargoClassStyle(cargoClass: CargoClass): CargoClassStyle {
  const style = (CARGO_CLASS_STYLES as Partial<Record<string, CargoClassStyle>>)[cargoClass];
  if (!style) throw new Error(`Unknown cargo class: ${String(cargoClass)}`);
  return style;
}

function emptyCargoFill(capacity: number): CargoFillData {
  return Object.freeze({
    cargoTypeId: null,
    cargoName: 'Empty',
    cargoClass: null,
    className: 'Empty',
    amount: 0,
    capacity,
    fraction: 0,
    fillColor: EMPTY_FILL_COLOR,
    classColor: EMPTY_CLASS_COLOR,
  });
}

// Build the immutable view of one truck load. Amount is clamped to 0..capacity so a
// malformed value cannot overfill or reverse the bar. Missing cargo gives an empty gauge.
export function getCargoFillData(
  cargoTypeId: string | null,
  amount: number,
  capacity: number,
): CargoFillData {
  if (!Number.isFinite(capacity) || capacity <= 0) {
    throw new RangeError('Truck capacity must be a positive number.');
  }
  if (cargoTypeId === null) return emptyCargoFill(capacity);

  const cargo = getCargoType(cargoTypeId);
  const cargoClass = getStage1CargoData(cargoTypeId).cargoClass;
  const style = getCargoClassStyle(cargoClass);
  const safeAmount = Number.isFinite(amount) ? Math.min(capacity, Math.max(0, amount)) : 0;
  return Object.freeze({
    cargoTypeId,
    cargoName: cargo.name,
    cargoClass,
    className: style.label,
    amount: safeAmount,
    capacity,
    fraction: safeAmount / capacity,
    fillColor: cargo.color,
    classColor: style.color,
  });
}

// Read the live truck cargo from its fleet vehicle without changing simulation state.
export function readTruckCargoFill(sim: Simulation): CargoFillData | null {
  const truck = findTruckMirror(sim.state);
  if (!truck) return null;
  const capacity = getTruckType(truck.typeId).capacity;
  const cargo = truck.units[0]?.cargo ?? null;
  return getCargoFillData(cargo ? cargo.typeId : null, cargo ? cargo.amount : 0, capacity);
}

function createClassGeometry(shape: CargoClassShape): THREE.BufferGeometry {
  switch (shape) {
    case 'crate':
      return new THREE.BoxGeometry(0.056, 0.048, 0.018);
    case 'pile':
      return new THREE.ConeGeometry(0.036, 0.06, 5);
    case 'drop':
      return new THREE.SphereGeometry(0.032, 8, 6);
    case 'crystal':
      return new THREE.OctahedronGeometry(0.038);
    case 'ingot':
      return new THREE.CylinderGeometry(0.03, 0.036, 0.052, 6);
    case 'envelope':
      return new THREE.BoxGeometry(0.06, 0.04, 0.014);
  }
}

function initialVisualData(): CargoFillData {
  return emptyCargoFill(0);
}

// Build a cargo gauge group. Add it as a child of a truck cargo box (or place it near
// the truck) and call updateCargoFillVisual every frame from the renderer sync.
export function createCargoFillVisual(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'cargo-fill';

  const trackMat = new THREE.MeshLambertMaterial({ color: 0x1b222b });
  const track = new THREE.Mesh(
    new THREE.BoxGeometry(TRACK_WIDTH, TRACK_HEIGHT, TRACK_DEPTH),
    trackMat,
  );
  track.name = 'cargo-fill-track';
  track.position.set(0, TRACK_CENTER_Y, 0);
  group.add(track);

  const barMaterial = new THREE.MeshLambertMaterial({ color: EMPTY_FILL_COLOR });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(BAR_WIDTH, 1, BAR_DEPTH), barMaterial);
  bar.name = 'cargo-fill-bar';
  bar.position.set(0, TRACK_CENTER_Y + BAR_BASE_Y, FRONT_Z);
  bar.scale.y = 0;
  bar.visible = false;
  group.add(bar);

  const badgeMat = new THREE.MeshLambertMaterial({ color: 0x1b222b });
  const badge = new THREE.Mesh(
    new THREE.BoxGeometry(BADGE_WIDTH, BADGE_HEIGHT, BADGE_DEPTH),
    badgeMat,
  );
  badge.name = 'cargo-fill-badge';
  badge.position.set(0, BADGE_CENTER_Y, 0);
  group.add(badge);

  const markerMaterial = new THREE.MeshLambertMaterial({ color: EMPTY_CLASS_COLOR });
  const marker = new THREE.Mesh(createClassGeometry('crate'), markerMaterial);
  marker.name = 'cargo-fill-class';
  marker.position.set(0, BADGE_CENTER_Y, BADGE_FRONT_Z);
  marker.visible = false;
  group.add(marker);

  const stripeMaterial = new THREE.MeshLambertMaterial({ color: EMPTY_CLASS_COLOR });
  const stripe = new THREE.Mesh(
    new THREE.BoxGeometry(TRACK_WIDTH, STRIPE_HEIGHT, TRACK_DEPTH + 0.004),
    stripeMaterial,
  );
  stripe.name = 'cargo-fill-class-stripe';
  stripe.position.set(0, STRIPE_CENTER_Y, 0.004);
  stripe.visible = false;
  group.add(stripe);

  group.userData = initialVisualData();
  VISUAL_STATES.set(group, {
    bar,
    marker,
    stripe,
    barMaterial,
    markerMaterial,
    stripeMaterial,
    markerClass: null,
  });
  return group;
}

// Update the gauge from the live simulation truck. Returns the new fill data, or null
// when there is no truck. The simulation state is only read.
export function updateCargoFillVisual(visual: THREE.Group, sim: Simulation): CargoFillData | null {
  const state = VISUAL_STATES.get(visual);
  if (!state) throw new Error('Cargo fill visual was not created by createCargoFillVisual.');

  const data = readTruckCargoFill(sim);
  if (!data) {
    visual.visible = false;
    state.bar.visible = false;
    state.marker.visible = false;
    state.stripe.visible = false;
    state.bar.scale.y = 0;
    state.bar.position.y = TRACK_CENTER_Y + BAR_BASE_Y;
    visual.userData = initialVisualData();
    return null;
  }

  visual.visible = true;
  const fillHeight = data.fraction * CARGO_FILL_BAR_MAX_HEIGHT;
  state.bar.visible = data.fraction > 0;
  state.bar.scale.y = fillHeight;
  state.bar.position.y = TRACK_CENTER_Y + BAR_BASE_Y + fillHeight / 2;
  state.barMaterial.color.setHex(data.fillColor);
  state.bar.userData = {
    cargoTypeId: data.cargoTypeId,
    amount: data.amount,
    capacity: data.capacity,
    fraction: data.fraction,
  };

  if (data.cargoClass) {
    const style = getCargoClassStyle(data.cargoClass);
    if (state.markerClass !== data.cargoClass) {
      const oldGeometry = state.marker.geometry;
      state.marker.geometry = createClassGeometry(style.shape);
      oldGeometry.dispose();
      state.markerClass = data.cargoClass;
    }
    state.marker.visible = true;
    state.stripe.visible = true;
    state.markerMaterial.color.setHex(style.color);
    state.stripeMaterial.color.setHex(style.color);
    state.marker.userData = {
      cargoClass: data.cargoClass,
      className: style.label,
      shape: style.shape,
    };
  } else {
    state.marker.visible = false;
    state.stripe.visible = false;
    state.marker.userData = {};
  }

  visual.userData = data;
  return data;
}

// Free every geometry and material in a cargo gauge group.
export function disposeCargoFillVisual(visual: THREE.Group): void {
  VISUAL_STATES.delete(visual);
  visual.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  visual.clear();
}
