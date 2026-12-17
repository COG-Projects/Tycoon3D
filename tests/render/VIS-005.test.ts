import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getTruckType } from '../../src/data/truckTypes';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import {
  TRUCK_ANIMATION_DEFAULTS,
  TruckAnimator,
  type TruckAnimationInput,
} from '../../src/render/models/truck/animation';
import { createTruckMesh } from '../../src/render/truck';
import { Simulation } from '../../src/sim/simulation';
import type { TruckPose, TruckState } from '../../src/sim/types';

function makeTruck(overrides: Partial<TruckState> = {}): TruckState {
  return {
    id: 1,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile: { x: 5, y: 5 },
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

function makePose(overrides: Partial<TruckPose> = {}): TruckPose {
  return {
    x: 1.5,
    y: 1.5,
    dirX: 0,
    dirY: 1,
    from: { x: 1, y: 1 },
    to: { x: 1, y: 2 },
    progress: 0.5,
    ...overrides,
  };
}

function flatHeights(size = 4, height = 1): number[] {
  return new Array<number>(size * size).fill(height);
}

function cylinderWheelsOf(truck: THREE.Group): THREE.Mesh[] {
  const wheels: THREE.Mesh[] = [];
  for (const child of truck.children) {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) continue;
    if ((mesh.geometry as THREE.CylinderGeometry).type === 'CylinderGeometry') wheels.push(mesh);
  }
  return wheels;
}

function wheelOffsetY(wheel: THREE.Object3D): number {
  return wheel.position.y - 0.095;
}

function averageOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function baseInput(overrides: Partial<TruckAnimationInput> = {}): TruckAnimationInput {
  return {
    pose: makePose(),
    mapSize: 4,
    heights: flatHeights(),
    moving: false,
    dt: 0.05,
    ...overrides,
  };
}

describe('VIS-005 truck animation', () => {
  test('wraps truck parts, spins wheels and smoothly turns with steered front wheels', () => {
    const truck = createTruckMesh(getTruckType('small_truck'));
    const originalWheels = cylinderWheelsOf(truck);
    expect(originalWheels.length).toBe(4);
    const beforeChildren = [...truck.children];
    expect(beforeChildren.length).toBe(9);
    const glass = beforeChildren[7];
    const cargo = truck.getObjectByName('cargo');
    const cab = truck.getObjectByName('cab');
    const alert = truck.getObjectByName('alert');
    expect(cargo).toBeDefined();
    expect(cab).toBeDefined();
    expect(alert).toBeDefined();

    const animator = new TruckAnimator(truck);
    expect(animator.wheels.length).toBe(4);
    expect(animator.body).not.toBeNull();
    expect(animator.body!.name).toBe('truck-animation-body');
    expect(animator.body!.parent).toBe(truck);
    expect(truck.children.length).toBe(5);
    expect(animator.body!.children.length).toBe(5);
    for (const wheel of animator.wheels) {
      expect(wheel.parent).toBe(truck);
      expect(wheel.rotation.order).toBe('YXZ');
    }
    expect(truck.getObjectByName('cargo')).toBe(cargo);
    expect(truck.getObjectByName('cab')).toBe(cab);
    expect(truck.getObjectByName('alert')).toBe(alert);
    expect(animator.body!.getObjectByName('cargo')).toBe(cargo);
    expect(animator.body!.children).toEqual(
      beforeChildren.filter((child) => !originalWheels.includes(child as THREE.Mesh)),
    );
    expect(animator.body!.children).toContain(glass);
    expect(truck.rotation.order).toBe('YXZ');

    // First frame on flat ground: place the truck and face +Z without spinning.
    const still = animator.update(baseInput());
    expect(still.moving).toBe(false);
    expect(still.speed).toBe(0);
    expect(still.yaw).toBeCloseTo(0, 10);
    expect(still.pitch).toBeCloseTo(0, 10);
    expect(still.roll).toBeCloseTo(0, 10);
    expect(still.y).toBeCloseTo(0.45, 10);
    expect(still.wheelSpin).toBe(0);
    expect(still.steer).toBe(0);
    expect(still.suspension.length).toBe(4);
    expect(still.suspension.every((value) => Math.abs(value) < 1e-12)).toBe(true);
    expect(Object.isFrozen(still)).toBe(true);
    expect(Object.isFrozen(still.suspension)).toBe(true);
    expect(truck.position.x).toBeCloseTo(tileCenterX(1.5, 4), 10);
    expect(truck.position.z).toBeCloseTo(tileCenterZ(1.5, 4), 10);
    expect(truck.position.y).toBeCloseTo(0.45, 10);
    expect(truck.rotation.y).toBeCloseTo(0, 10);
    expect(truck.rotation.x).toBeCloseTo(0, 10);
    expect(truck.rotation.z).toBeCloseTo(0, 10);

    // A snapshot is a copy, not a live view of mutable internals.
    const oldYaw = still.yaw;

    // Straight driving spins every wheel by distance / radius.
    const speed = 2;
    const driving = animator.update(
      baseInput({ moving: true, speedTilesPerSec: speed, dt: 0.05 }),
    );
    const expectedSpin = (speed * 0.05) / TRUCK_ANIMATION_DEFAULTS.wheelRadius;
    expect(driving.wheelSpin).toBeCloseTo(expectedSpin, 6);
    expect(driving.steer).toBeCloseTo(0, 10);
    for (const wheel of animator.wheels) {
      expect(wheel.rotation.x).toBeCloseTo(expectedSpin, 6);
      expect(wheel.rotation.y).toBeCloseTo(0, 10);
    }

    // Pausing keeps the wheel angle.
    const paused = animator.update(baseInput({ moving: false, dt: 0.05 }));
    expect(paused.wheelSpin).toBeCloseTo(expectedSpin, 6);
    for (const wheel of animator.wheels) {
      expect(wheel.rotation.x).toBeCloseTo(expectedSpin, 6);
    }

    // Turning from +Z toward +X interpolates yaw and steers the front wheels only.
    const turningPose = makePose({ dirX: 1, dirY: 0, from: { x: 1, y: 1 }, to: { x: 2, y: 1 } });
    const turning = animator.update(
      baseInput({ pose: turningPose, moving: true, speedTilesPerSec: speed, dt: 0.05 }),
    );
    expect(turning.yaw).toBeGreaterThan(0);
    expect(turning.yaw).toBeLessThan(Math.PI / 2);
    expect(turning.steer).toBeGreaterThan(0);
    expect(turning.steer).toBeLessThanOrEqual(TRUCK_ANIMATION_DEFAULTS.maxSteer);
    for (const wheel of animator.wheels) {
      if (wheel.position.z > 0) {
        expect(wheel.rotation.y).toBeCloseTo(turning.steer, 10);
      } else {
        expect(wheel.rotation.y).toBe(0);
      }
      expect(wheel.rotation.x).toBeCloseTo(turning.wheelSpin, 10);
    }
    expect(truck.rotation.y).toBeCloseTo(turning.yaw, 10);
    expect(oldYaw).toBe(0);
    expect(still.yaw).toBe(0);

    // Steady frames converge to the new heading, center the steering and keep rolling.
    let current = turning;
    for (let i = 0; i < 40; i++) {
      current = animator.update(
        baseInput({ pose: turningPose, moving: true, speedTilesPerSec: speed, dt: 0.05 }),
      );
    }
    expect(current.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(Math.abs(current.steer)).toBeLessThan(1e-3);
    expect(truck.rotation.y).toBeCloseTo(Math.PI / 2, 6);
    for (const wheel of animator.wheels) {
      expect(wheel.rotation.x).toBeCloseTo(current.wheelSpin, 10);
      if (wheel.position.z < 0) expect(wheel.rotation.y).toBe(0);
    }
    expect(current.wheelSpin).not.toBeCloseTo(turning.wheelSpin, 3);
    // +X heading puts the truck at the next interpolated tile position.
    expect(truck.position.x).toBeCloseTo(tileCenterX(1.5, 4), 10);
    expect(truck.position.z).toBeCloseTo(tileCenterZ(1.5, 4), 10);

    // A zero, negative or NaN dt is a no-op after the first frame.
    for (const dt of [0, -0.1, Number.NaN]) {
      const noop = animator.update(
        baseInput({ pose: turningPose, moving: true, speedTilesPerSec: speed, dt }),
      );
      expect(noop.yaw).toBeCloseTo(current.yaw, 12);
      expect(noop.pitch).toBeCloseTo(current.pitch, 12);
      expect(noop.roll).toBeCloseTo(current.roll, 12);
      expect(noop.y).toBeCloseTo(current.y, 12);
      expect(noop.wheelSpin).toBeCloseTo(current.wheelSpin, 12);
      expect(noop.steer).toBeCloseTo(current.steer, 12);
      expect(noop.suspension).toEqual(current.suspension);
    }
  });

  test('pitches, rolls and compresses suspension on slopes with interpolated response', () => {
    const truck = createTruckMesh(getTruckType('small_truck'));
    const animator = new TruckAnimator(truck);
    const wheels = animator.wheels;

    // Start flat facing +Z.
    const flat = animator.update(
      baseInput({ groundAt: () => 0.45, moving: false, dt: 0.05 }),
    );
    expect(flat.pitch).toBeCloseTo(0, 10);
    expect(flat.roll).toBeCloseTo(0, 10);
    expect(flat.y).toBeCloseTo(0.45, 10);

    // Plane rising toward +X and +Z: front (+Z) and +X side are uphill.
    const groundAt = (x: number, z: number): number => 0.47 + 0.3 * x + 0.2 * z;
    const targetPitch = -Math.atan(0.2);
    const targetRoll = Math.atan(0.3);
    const firstSlope = animator.update(baseInput({ groundAt, moving: false, dt: 0.05 }));

    // First slope frame is interpolated, not snapped to the target.
    expect(firstSlope.pitch).toBeLessThan(0);
    expect(firstSlope.pitch).toBeGreaterThan(targetPitch);
    expect(firstSlope.roll).toBeGreaterThan(0);
    expect(firstSlope.roll).toBeLessThan(targetRoll);
    expect(firstSlope.y).toBeGreaterThan(0.45);
    expect(firstSlope.y).toBeLessThan(0.47);
    expect(truck.rotation.x).toBeCloseTo(firstSlope.pitch, 10);
    expect(truck.rotation.z).toBeCloseTo(firstSlope.roll, 10);
    expect(truck.position.y).toBeCloseTo(firstSlope.y, 10);

    // Suspension load transfer: uphill wheels extend, downhill wheels compress.
    for (const wheel of wheels) {
      const offset = wheelOffsetY(wheel);
      expect(Math.abs(offset)).toBeGreaterThan(1e-4);
      expect(Math.abs(offset)).toBeLessThanOrEqual(TRUCK_ANIMATION_DEFAULTS.maxSuspension);
    }
    const frontOffsets = wheels.filter((w) => w.position.z > 0).map(wheelOffsetY);
    const rearOffsets = wheels.filter((w) => w.position.z < 0).map(wheelOffsetY);
    expect(averageOf(frontOffsets)).toBeLessThan(0);
    expect(averageOf(rearOffsets)).toBeGreaterThan(0);
    const plusXOffsets = wheels.filter((w) => w.position.x > 0).map(wheelOffsetY);
    const minusXOffsets = wheels.filter((w) => w.position.x < 0).map(wheelOffsetY);
    expect(averageOf(plusXOffsets)).toBeLessThan(0);
    expect(averageOf(minusXOffsets)).toBeGreaterThan(0);
    expect(truck.getObjectByName('cargo')!.parent).toBe(animator.body!);

    // Convergence keeps suspension inside its travel and settles body and tilt.
    let slope = firstSlope;
    for (let i = 0; i < 40; i++) {
      slope = animator.update(baseInput({ groundAt, moving: false, dt: 0.05 }));
    }
    expect(slope.pitch).toBeCloseTo(targetPitch, 5);
    expect(slope.roll).toBeCloseTo(targetRoll, 5);
    expect(slope.y).toBeCloseTo(0.47, 5);
    expect(truck.rotation.x).toBeCloseTo(targetPitch, 5);
    expect(truck.rotation.z).toBeCloseTo(targetRoll, 5);
    for (const value of slope.suspension) {
      expect(Number.isFinite(value)).toBe(true);
      expect(Math.abs(value)).toBeLessThanOrEqual(TRUCK_ANIMATION_DEFAULTS.maxSuspension);
    }
    // No forward speed on the slope: wheels do not spin.
    expect(slope.wheelSpin).toBe(0);
    for (const wheel of wheels) expect(wheel.rotation.x).toBe(0);

    // Returning to a bumpy surface: over a single-frame ridge, a wheel compresses.
    const ridge = (x: number, z: number): number => {
      const bump = x > 0 && z > 0 ? 0.08 : 0;
      return 0.47 + 0.3 * x + 0.2 * z + bump;
    };
    const bumpFrame = animator.update(baseInput({ groundAt: ridge, moving: false, dt: 0.05 }));
    const frontPlusX = wheels.find((w) => w.position.x > 0 && w.position.z > 0)!;
    expect(wheelOffsetY(frontPlusX)).toBeGreaterThan(
      slope.suspension[wheels.indexOf(frontPlusX)] - 1e-12,
    );
    expect(bumpFrame.suspension.length).toBe(4);

    // Pose of null stops animation without throwing or moving the truck.
    const beforeNull = animator.state;
    const nullState = animator.update({
      pose: null,
      mapSize: 4,
      heights: flatHeights(),
      moving: true,
      speedTilesPerSec: 5,
      dt: 0.05,
    });
    expect(nullState.moving).toBe(false);
    expect(nullState.speed).toBe(0);
    expect(truck.position.x).toBeCloseTo(tileCenterX(1.5, 4), 10);
    expect(truck.rotation.x).toBeCloseTo(beforeNull.pitch, 10);
    expect(truck.rotation.z).toBeCloseTo(beforeNull.roll, 10);
  });

  test('samples height grids bilinearly when no ground callback is given', () => {
    const size = 4;
    const heights = flatHeights(size, 1);
    // Column x = 2 is one level higher than the rest of the map.
    for (let y = 0; y < size; y++) heights[y * size + 2] = 2;
    const original = [...heights];
    const truck = createTruckMesh(getTruckType('small_truck'));
    const animator = new TruckAnimator(truck);
    // Facing +X puts the truck front at +X; at x = 1.5 the front samples between
    // the 1-high and 2-high columns and the rear samples closer to the 1-high column.
    const pose = makePose({ dirX: 1, dirY: 0, from: { x: 1, y: 1 }, to: { x: 2, y: 1 } });
    const state = animator.update(baseInput({ pose, heights, moving: false, dt: 0.05 }));

    expect(state.yaw).toBeCloseTo(Math.PI / 2, 10);
    // At the truck center x = 1.5 between tile columns 1 and 2: tileTopY = 0.45..0.9.
    // Front wheels (x = +0.25) get 0.7875; rear wheels (x = -0.22) get 0.576; center 0.675.
    expect(state.y).toBeCloseTo(0.675, 10);
    expect(state.pitch).toBeCloseTo(-Math.atan((0.7875 - 0.576) / 0.47), 6);
    expect(state.pitch).toBeCloseTo(-Math.atan(0.45), 6);
    expect(state.pitch).toBeLessThan(-0.35);
    expect(state.roll).toBeCloseTo(0, 6);
    expect(truck.position.y).toBeCloseTo(0.675, 10);
    expect(truck.rotation.x).toBeCloseTo(state.pitch, 10);
    expect(heights).toEqual(original);

    // A flat grid settles back to no tilt on the tile top at the current height level.
    let flatState = animator.state;
    for (let i = 0; i < 40; i++) {
      flatState = animator.update(
        baseInput({ pose, heights: flatHeights(size, 1), moving: false, dt: 0.05 }),
      );
    }
    expect(flatState.yaw).toBeCloseTo(Math.PI / 2, 10);
    expect(flatState.pitch).toBeCloseTo(0, 5);
    expect(flatState.roll).toBeCloseTo(0, 5);
    expect(flatState.y).toBeCloseTo(0.45, 5);
    expect(truck.position.y).toBeCloseTo(0.45, 5);
  });

  test('updateFromSimulation reads pose without changing simulation state', () => {
    const emptySim = Simulation.newGame(1);
    const emptyAnimator = new TruckAnimator(createTruckMesh(getTruckType('small_truck')));
    const emptyState = emptyAnimator.updateFromSimulation(emptySim, 0.05);
    expect(emptyState.moving).toBe(false);
    expect(emptyState.speed).toBe(0);
    expect(emptyState.wheelSpin).toBe(0);

    const sim = Simulation.newGame(7);
    const path = [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 7, y: 5 },
    ];
    const order = [{ id: 1, stopId: 1, tile: { x: 7, y: 5 }, load: 'load' as const, status: 'active' as const, ghostTicks: 0 }];
    const truck = makeTruck({
      tile: { x: 5, y: 5 },
      lastDir: { dx: 1, dy: 0 },
      path,
      orders: order as unknown as TruckState['orders'],
      currentOrder: 0,
      pathIndex: 0,
      progress: 0.5,
      status: 'driving',
    });
    sim.state.truck = truck;
    for (const tile of path) Object.freeze(tile);
    Object.freeze(path);
    Object.freeze(truck.tile);
    Object.freeze(truck.lastDir);
    Object.freeze(truck.orders);
    Object.freeze(truck);

    const beforeTruck = JSON.stringify(truck);
    const beforeMoney = sim.state.money;
    const beforeHeights = [...sim.state.heights];
    const beforeRoads = [...sim.state.roads];

    const animator = new TruckAnimator(createTruckMesh(getTruckType('small_truck')));
    const speed = getTruckType('small_truck').speedTilesPerSec;
    const first = animator.updateFromSimulation(sim, 0.05);
    expect(first.moving).toBe(true);
    expect(first.speed).toBe(speed);
    expect(first.yaw).toBeCloseTo(Math.PI / 2, 10);
    expect(first.wheelSpin).toBeCloseTo((speed * 0.05) / TRUCK_ANIMATION_DEFAULTS.wheelRadius, 6);
    expect(animator.truck.position.x).toBeCloseTo(tileCenterX(5.5, sim.state.mapSize), 10);
    expect(animator.truck.position.z).toBeCloseTo(tileCenterZ(5, sim.state.mapSize), 10);
    expect(animator.truck.rotation.y).toBeCloseTo(Math.PI / 2, 10);
    for (const wheel of animator.wheels) {
      expect(wheel.rotation.x).toBeCloseTo(first.wheelSpin, 10);
      expect(wheel.rotation.y).toBe(0);
    }

    const second = animator.updateFromSimulation(sim, 0.05);
    expect(second.wheelSpin).toBeCloseTo(
      ((speed * 0.05) / TRUCK_ANIMATION_DEFAULTS.wheelRadius) * 2,
      6,
    );
    expect(second.yaw).toBeCloseTo(Math.PI / 2, 10);
    expect(second.steer).toBeCloseTo(0, 10);

    expect(JSON.stringify(truck)).toBe(beforeTruck);
    expect(sim.state.truck).toBe(truck);
    expect(sim.state.money).toBe(beforeMoney);
    expect(sim.state.heights).toEqual(beforeHeights);
    expect(sim.state.roads).toEqual(beforeRoads);

    // A parked or dwelling truck steers straight and does not spin its wheels.
    const parkedSim = Simulation.newGame(7);
    parkedSim.state.truck = makeTruck({
      status: 'dwelling',
      tile: { x: 5, y: 5 },
      lastDir: { dx: 0, dy: 1 },
      dwellTicks: 3,
    });
    const parkedAnimator = new TruckAnimator(createTruckMesh(getTruckType('small_truck')));
    const parked = parkedAnimator.updateFromSimulation(parkedSim, 0.05);
    expect(parked.moving).toBe(false);
    expect(parked.speed).toBe(0);
    expect(parked.wheelSpin).toBe(0);
    expect(parked.yaw).toBeCloseTo(0, 10);
    for (const wheel of parkedAnimator.wheels) expect(wheel.rotation.x).toBe(0);
  });
});
