import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { CameraRig } from '../../src/render/cameraRig';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  CAMERA_FOLLOW_DEFAULTS,
  CameraFollowController,
  createCameraFollowController,
  FOLLOW_LOOK_HEIGHT,
  readFollowTarget,
  TOP_DOWN_PITCH,
  TOP_DOWN_YAW,
  type CameraFollowOptions,
} from '../../src/render/core/cameraFollow';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord, TruckState } from '../../src/sim/types';

const SIZE = 8;
const FLAT_HEIGHT = 2;
const FLAT_GROUND = tileTopY(FLAT_HEIGHT);

function idx(x: number, y: number): number {
  return y * SIZE + x;
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(11);
  sim.state.mapSize = SIZE;
  sim.state.heights = new Array<number>(SIZE * SIZE).fill(FLAT_HEIGHT);
  sim.state.roads = new Array<boolean>(SIZE * SIZE).fill(false);
  sim.state.truck = null;
  sim.state.vehicles = [];
  sim.state.routes = [];
  sim.state.groups = [];
  return sim;
}

function makeTruck(tile: TileCoord, overrides: Partial<TruckState> = {}): TruckState {
  return {
    id: 1,
    name: 'Truck 1',
    typeId: 'small_truck',
    tile: { x: tile.x, y: tile.y },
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

function makeVehicle(
  id: number,
  name: string,
  tile: TileCoord,
  overrides: Partial<VehicleState> = {},
): VehicleState {
  return {
    id,
    name,
    transport: 'truck',
    typeId: 'small_truck',
    units: [{ id: id + 1000, typeId: 'small_truck', condition: 1, mileage: 0, ageTicks: 0, cargo: null }],
    routeId: null,
    groupId: null,
    tile: { x: tile.x, y: tile.y },
    lastDir: { dx: 1, dy: 0 },
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
    ...overrides,
  };
}

function makeRig(): CameraRig {
  const camera = new THREE.PerspectiveCamera(45, 1280 / 720, 0.1, 800);
  return new CameraRig(camera);
}

function ndcOf(rig: CameraRig, x: number, y: number, z: number): THREE.Vector3 {
  rig.camera.updateMatrixWorld();
  rig.camera.updateProjectionMatrix();
  return new THREE.Vector3(x, y, z).project(rig.camera);
}

function expectCameraLooksAtTarget(rig: CameraRig): void {
  const target = rig.target;
  const ndc = ndcOf(rig, target.x, target.y, target.z);
  expect(ndc.x).toBeCloseTo(0, 3);
  expect(ndc.y).toBeCloseTo(0, 3);
  expect(rig.camera.position.distanceTo(target)).toBeCloseTo(rig.distance, 3);
}

function expectTopDownCamera(rig: CameraRig, pitch: number): void {
  const target = rig.target;
  const position = rig.camera.position;
  const horizontal = Math.hypot(position.x - target.x, position.z - target.z);
  expect(position.y - target.y).toBeCloseTo(Math.sin(pitch) * rig.distance, 4);
  expect(horizontal).toBeCloseTo(Math.cos(pitch) * rig.distance, 4);
  expect(horizontal).toBeLessThan(1);
  const direction = new THREE.Vector3();
  rig.camera.getWorldDirection(direction);
  expect(direction.y).toBeLessThan(-0.999);
  // Slight south offset, so the camera's up on screen is north (-Z).
  expect(direction.z).toBeLessThan(0);
  expect(direction.x).toBeCloseTo(0, 4);
  // The focus point sits in the middle of the screen, ready for map clicks.
  const ndc = ndcOf(rig, target.x, target.y, target.z);
  expect(ndc.x).toBeCloseTo(0, 3);
  expect(ndc.y).toBeCloseTo(0, 3);
}

describe('VIS-010 camera follow and top-down mode', () => {
  test('readFollowTarget reads the legacy truck and fleet vehicles without changing the sim', () => {
    const sim = makeSim();
    // Row y = 1 rises from height 2 at tile (1,1) to height 4 at tile (3,1).
    sim.state.heights[idx(1, 1)] = 2;
    sim.state.heights[idx(3, 1)] = 4;
    sim.state.truck = makeTruck({ x: 1, y: 1 }, {
      id: 3,
      name: 'Truck 3',
      status: 'driving',
      path: [
        { x: 1, y: 1 },
        { x: 3, y: 1 },
      ],
      pathIndex: 0,
      progress: 0.5,
      lastDir: { dx: 1, dy: 0 },
    });
    const before = JSON.stringify(sim.state.truck);
    Object.freeze(sim.state.truck);

    const target = readFollowTarget(sim);
    expect(target).not.toBeNull();
    expect(Object.isFrozen(target)).toBe(true);
    expect(target!.vehicleId).toBeNull();
    expect(target!.name).toBe('Truck 3');
    expect(target!.tile).toEqual({ x: 1, y: 1 });
    expect(Object.isFrozen(target!.tile)).toBe(true);
    expect(target!.poseX).toBeCloseTo(2, 6);
    expect(target!.poseY).toBeCloseTo(1, 6);
    expect(target!.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(target!.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    const expectedGround = tileTopY(2) + (tileTopY(4) - tileTopY(2)) * 0.5;
    expect(target!.y).toBeCloseTo(expectedGround + FOLLOW_LOOK_HEIGHT, 6);
    expect(target!.dirX).toBe(2);
    expect(target!.dirY).toBe(0);
    // Reading the frozen truck did not change it.
    expect(JSON.stringify(sim.state.truck)).toBe(before);

    // A parked truck stands on its tile and an empty name falls back.
    sim.state.truck = makeTruck({ x: 2, y: 3 }, { name: '', status: 'idle' });
    const parked = readFollowTarget(sim)!;
    expect(parked.name).toBe('Truck');
    expect(parked.poseX).toBe(2);
    expect(parked.poseY).toBe(3);
    expect(parked.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(parked.z).toBeCloseTo(tileCenterZ(3, SIZE), 6);
    expect(parked.y).toBeCloseTo(FLAT_GROUND + FOLLOW_LOOK_HEIGHT, 6);
    expect(parked.dirX).toBe(1);
    expect(parked.dirY).toBe(0);

    // A dormant driving state (bad path index) also falls back to the tile.
    sim.state.truck = makeTruck({ x: 2, y: 3 }, {
      status: 'driving',
      path: [{ x: 2, y: 3 }],
      pathIndex: 0,
      progress: 0.4,
    });
    expect(readFollowTarget(sim)!.poseX).toBe(2);
    expect(readFollowTarget(sim)!.poseY).toBe(3);

    // No truck and no matching vehicle give null; invalid IDs give null too.
    sim.state.truck = null;
    expect(readFollowTarget(sim)).toBeNull();
    expect(readFollowTarget(sim, 7)).toBeNull();
    expect(readFollowTarget(sim, 0)).toBeNull();
    expect(readFollowTarget(sim, -2)).toBeNull();
    expect(readFollowTarget(sim, 1.5)).toBeNull();
    sim.state.vehicles = [makeVehicle(7, 'Truck 7', { x: 4, y: 4 })];
    expect(readFollowTarget(sim, 8)).toBeNull();

    const fleetSim = makeSim();
    fleetSim.state.heights[idx(4, 4)] = 2;
    fleetSim.state.heights[idx(4, 6)] = 4;
    fleetSim.state.vehicles = [
      makeVehicle(7, 'Truck 7', { x: 4, y: 4 }, {
        status: 'driving',
        path: [
          { x: 4, y: 4 },
          { x: 4, y: 6 },
        ],
        pathIndex: 0,
        progress: 0.25,
      }),
    ];
    const beforeFleet = JSON.stringify(fleetSim.state.vehicles);
    const fleetTarget = readFollowTarget(fleetSim, 7)!;
    expect(fleetTarget.vehicleId).toBe(7);
    expect(fleetTarget.name).toBe('Truck 7');
    expect(fleetTarget.tile).toEqual({ x: 4, y: 4 });
    expect(fleetTarget.poseX).toBeCloseTo(4, 6);
    expect(fleetTarget.poseY).toBeCloseTo(4.5, 6);
    expect(fleetTarget.x).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(fleetTarget.z).toBeCloseTo(tileCenterZ(4.5, SIZE), 6);
    expect(fleetTarget.y).toBeCloseTo(tileTopY(2) + (tileTopY(4) - tileTopY(2)) * 0.25 + FOLLOW_LOOK_HEIGHT, 6);
    expect(fleetTarget.dirX).toBe(0);
    expect(fleetTarget.dirY).toBe(2);
    expect(JSON.stringify(fleetSim.state.vehicles)).toBe(beforeFleet);

    // Fleet vehicles without a name fall back to the ID; parked vehicles use their tile.
    fleetSim.state.vehicles = [makeVehicle(9, '  ', { x: 2, y: 6 })];
    const unnamed = readFollowTarget(fleetSim, 9)!;
    expect(unnamed.name).toBe('Vehicle 9');
    expect(unnamed.poseX).toBe(2);
    expect(unnamed.poseY).toBe(6);
    expect(unnamed.y).toBeCloseTo(FLAT_GROUND + FOLLOW_LOOK_HEIGHT, 6);
  });

  test('follows the legacy truck smoothly and orbits freely around it', () => {
    const sim = makeSim();
    sim.state.truck = makeTruck({ x: 1, y: 1 }, {
      name: 'Truck 1',
      status: 'driving',
      path: [
        { x: 1, y: 1 },
        { x: 3, y: 1 },
      ],
      pathIndex: 0,
      progress: 0.5,
    });
    const rig = makeRig();
    const controller = createCameraFollowController(rig);
    expect(controller).toBeInstanceOf(CameraFollowController);
    expect(controller.rig).toBe(rig);
    expect(controller.view).toBe('orbit');
    expect(controller.isTopDown).toBe(false);
    expect(controller.following).toBe(false);
    expect(controller.followVehicleId).toBeNull();
    expect(controller.followTarget).toBeNull();
    expect(controller.followSmoothing).toBe(CAMERA_FOLLOW_DEFAULTS.followSmoothing);

    // Invalid vehicle IDs are rejected.
    expect(controller.followVehicle(0)).toBe(false);
    expect(controller.followVehicle(-4)).toBe(false);
    expect(controller.followVehicle(2.5)).toBe(false);
    expect(controller.following).toBe(false);

    // Start following the legacy truck: the first update snaps the target to the truck.
    expect(controller.followVehicle()).toBe(true);
    expect(controller.following).toBe(true);
    expect(controller.followVehicleId).toBeNull();
    expect(controller.followVehicle()).toBe(true);
    const first = controller.update(sim, 0.016);
    expect(first).not.toBeNull();
    expect(controller.followTarget).toEqual(first);
    expect(first!.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(first!.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(first!.y).toBeCloseTo(FLAT_GROUND + FOLLOW_LOOK_HEIGHT, 6);
    expect(rig.target.x).toBeCloseTo(first!.x, 6);
    expect(rig.target.y).toBeCloseTo(first!.y, 6);
    expect(rig.target.z).toBeCloseTo(first!.z, 6);
    expectCameraLooksAtTarget(rig);
    // Camera keeps its orbit orientation and distance while following.
    expect(rig.yaw).toBeCloseTo(Math.PI / 4, 6);
    expect(rig.pitch).toBeCloseTo(0.9, 6);
    expect(rig.distance).toBe(30);

    // The truck moves one tile east: the target eases toward it, not jump.
    const truck = sim.state.truck!;
    truck.tile = { x: 3, y: 1 };
    truck.path = [
      { x: 3, y: 1 },
      { x: 5, y: 1 },
    ];
    truck.pathIndex = 0;
    truck.progress = 0.5;
    const goalX = tileCenterX(4, SIZE);
    const goalZ = tileCenterZ(1, SIZE);
    const factor = 1 - Math.exp(-controller.followSmoothing * 0.016);
    const expectedX = first!.x + (goalX - first!.x) * factor;
    const eased = controller.update(sim, 0.016)!;
    expect(eased.x).toBeCloseTo(goalX, 6);
    expect(rig.target.x).toBeCloseTo(expectedX, 5);
    expect(rig.target.x).toBeGreaterThan(first!.x);
    expect(rig.target.x).toBeLessThan(goalX);
    expect(rig.target.z).toBeCloseTo(goalZ, 6);
    expectCameraLooksAtTarget(rig);

    // After enough frames the target converges on the moving truck.
    for (let i = 0; i < 200; i++) controller.update(sim, 0.016);
    expect(rig.target.x).toBeCloseTo(goalX, 4);
    expect(rig.target.z).toBeCloseTo(goalZ, 4);

    // A zero or invalid dt never moves the target while following.
    const beforeZero = { x: rig.target.x, y: rig.target.y, z: rig.target.z };
    controller.update(sim, 0);
    controller.update(sim, Number.NaN);
    controller.update(sim, -1);
    expect(rig.target.x).toBe(beforeZero.x);
    expect(rig.target.z).toBe(beforeZero.z);

    // Pan keys are ignored while following, but orbit and tilt keys turn the camera.
    controller.update(sim, 0.1, new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft']));
    expect(rig.target.x).toBeCloseTo(goalX, 4);
    expect(rig.target.z).toBeCloseTo(goalZ, 4);
    const yawBefore = rig.yaw;
    const pitchBefore = rig.pitch;
    controller.update(sim, 0.1, new Set(['KeyQ', 'KeyZ']));
    expect(rig.yaw).toBeCloseTo(yawBefore + 1.6 * 0.1, 6);
    expect(rig.pitch).toBeCloseTo(pitchBefore + 1.2 * 0.1, 6);
    expect(rig.target.x).toBeCloseTo(goalX, 4);
    expect(rig.target.z).toBeCloseTo(goalZ, 4);

    // Free orbit drag around the followed truck.
    const yawBeforeDrag = rig.yaw;
    const pitchBeforeDrag = rig.pitch;
    expect(controller.orbitBy(100, 20)).toBe(true);
    expect(rig.yaw).toBeCloseTo(yawBeforeDrag - 100 * 0.006, 6);
    expect(rig.pitch).toBeCloseTo(pitchBeforeDrag + 20 * 0.004, 6);
    expect(rig.target.x).toBeCloseTo(goalX, 4);
    expect(rig.target.z).toBeCloseTo(goalZ, 4);
    expectCameraLooksAtTarget(rig);
    // Panning is ignored while following.
    const targetBeforePan = { x: rig.target.x, z: rig.target.z };
    expect(controller.panByPixels(50, 30, 720)).toBe(false);
    expect(rig.target.x).toBe(targetBeforePan.x);
    expect(rig.target.z).toBe(targetBeforePan.z);
    // Zoom still works while following.
    const distanceBeforeZoom = rig.distance;
    expect(controller.zoomBy(-200)).toBe(true);
    expect(rig.distance).toBeLessThan(distanceBeforeZoom);

    // Stopping follow leaves the camera where it was and returns free control.
    controller.stopFollow();
    expect(controller.following).toBe(false);
    expect(controller.followTarget).toBeNull();
    const stayedX = rig.target.x;
    const stayedZ = rig.target.z;
    truck.tile = { x: 1, y: 5 };
    truck.status = 'idle';
    truck.path = [];
    expect(controller.update(sim, 0.1)).toBeNull();
    expect(rig.target.x).toBe(stayedX);
    expect(rig.target.z).toBe(stayedZ);
    const panYaw = rig.yaw;
    controller.update(sim, 0.1, new Set(['KeyW']));
    expect(rig.target.x === stayedX && rig.target.z === stayedZ).toBe(false);
    expect(controller.orbitBy(0, 0)).toBe(true);
    expect(rig.yaw).toBeCloseTo(panYaw, 6);
    expect(controller.panByPixels(10, 10, 720)).toBe(true);

    // toggleFollow selects and releases; a sold legacy truck releases automatically.
    expect(controller.toggleFollow()).toBe(true);
    expect(controller.following).toBe(true);
    expect(controller.toggleFollow()).toBe(false);
    expect(controller.following).toBe(false);
    expect(controller.followVehicle()).toBe(true);
    controller.update(sim, 0.016);
    expect(controller.followTarget).not.toBeNull();
    sim.state.truck = null;
    const targetX = rig.target.x;
    const targetZ = rig.target.z;
    expect(controller.update(sim, 0.016)).toBeNull();
    expect(controller.following).toBe(false);
    expect(controller.followTarget).toBeNull();
    expect(rig.target.x).toBe(targetX);
    expect(rig.target.z).toBe(targetZ);
  });

  test('follows a selected fleet vehicle by ID and releases cleanly when it is removed', () => {
    const sim = makeSim();
    sim.state.heights[idx(4, 4)] = 2;
    sim.state.heights[idx(4, 6)] = 4;
    sim.state.vehicles = [
      makeVehicle(7, 'Truck 7', { x: 4, y: 4 }, {
        status: 'driving',
        path: [
          { x: 4, y: 4 },
          { x: 4, y: 6 },
        ],
        pathIndex: 0,
        progress: 0.25,
      }),
      makeVehicle(8, 'Truck 8', { x: 1, y: 1 }),
    ];
    const rig = makeRig();
    const controller = new CameraFollowController(rig, { smoothing: 14 });
    expect(controller.followSmoothing).toBe(14);

    expect(controller.followVehicle(7)).toBe(true);
    expect(controller.followVehicleId).toBe(7);
    expect(controller.followVehicle(7)).toBe(true);
    const target = controller.update(sim, 0.016)!;
    expect(target).not.toBeNull();
    expect(target.vehicleId).toBe(7);
    expect(target.name).toBe('Truck 7');
    expect(rig.target.x).toBeCloseTo(tileCenterX(4, SIZE), 6);
    expect(rig.target.z).toBeCloseTo(tileCenterZ(4.5, SIZE), 6);
    expect(rig.target.y).toBeCloseTo(
      tileTopY(2) + (tileTopY(4) - tileTopY(2)) * 0.25 + FOLLOW_LOOK_HEIGHT,
      6,
    );
    expect(controller.followTarget!.vehicleId).toBe(7);
    expectCameraLooksAtTarget(rig);

    // The truck drives on: the follow target updates and the camera eases toward it.
    const vehicle = sim.state.vehicles.find((entry) => entry.id === 7)!;
    vehicle.progress = 0.75;
    const goalZ = tileCenterZ(5.5, SIZE);
    const goalY = tileTopY(2) + (tileTopY(4) - tileTopY(2)) * 0.75 + FOLLOW_LOOK_HEIGHT;
    const zBefore = rig.target.z;
    controller.update(sim, 0.05);
    expect(rig.target.z).toBeGreaterThan(zBefore);
    expect(rig.target.z).toBeLessThan(goalZ);
    for (let i = 0; i < 200; i++) controller.update(sim, 0.05);
    expect(rig.target.z).toBeCloseTo(goalZ, 4);
    expect(rig.target.y).toBeCloseTo(goalY, 4);
    expect(controller.followTarget!.poseY).toBeCloseTo(5.5, 6);

    // Switching to another vehicle snaps to it on the next update.
    expect(controller.followVehicle(8)).toBe(true);
    expect(controller.followVehicleId).toBe(8);
    const other = controller.update(sim, 0.016)!;
    expect(other.vehicleId).toBe(8);
    expect(other.name).toBe('Truck 8');
    expect(rig.target.x).toBeCloseTo(tileCenterX(1, SIZE), 6);
    expect(rig.target.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(rig.target.y).toBeCloseTo(FLAT_GROUND + FOLLOW_LOOK_HEIGHT, 6);

    // Back to truck 7, let it converge, then remove it: follow releases and the camera stays.
    controller.followVehicle(7);
    for (let i = 0; i < 200; i++) controller.update(sim, 0.05);
    const cameraBefore = rig.camera.position.clone();
    const targetBefore = rig.target.clone();
    sim.state.vehicles = sim.state.vehicles.filter((entry) => entry.id !== 7);
    expect(controller.update(sim, 0.016)).toBeNull();
    expect(controller.following).toBe(false);
    expect(controller.followVehicleId).toBeNull();
    expect(controller.followTarget).toBeNull();
    expect(rig.target.x).toBe(targetBefore.x);
    expect(rig.target.y).toBe(targetBefore.y);
    expect(rig.target.z).toBe(targetBefore.z);
    expect(rig.camera.position.x).toBe(cameraBefore.x);
    expect(rig.camera.position.y).toBe(cameraBefore.y);
    expect(rig.camera.position.z).toBe(cameraBefore.z);

    // A missing vehicle releases on the first update and never snaps the target.
    const keptX = rig.target.x;
    const keptZ = rig.target.z;
    expect(controller.followVehicle(999)).toBe(true);
    expect(controller.update(sim, 0.016)).toBeNull();
    expect(controller.following).toBe(false);
    expect(rig.target.x).toBe(keptX);
    expect(rig.target.z).toBe(keptZ);

    // toggleFollow works for a fleet vehicle too.
    expect(controller.toggleFollow(8)).toBe(true);
    expect(controller.followVehicleId).toBe(8);
    expect(controller.toggleFollow(8)).toBe(false);
    expect(controller.following).toBe(false);
  });

  test('top-down mode is a locked north-up view that works without orbit and returns to orbit', () => {
    const sim = makeSim();
    sim.state.truck = makeTruck({ x: 1, y: 1 }, {
      name: 'Truck 1',
      status: 'driving',
      path: [
        { x: 1, y: 1 },
        { x: 3, y: 1 },
      ],
      pathIndex: 0,
      progress: 0.5,
    });
    const rig = makeRig();
    const controller = new CameraFollowController(rig);
    const initialYaw = rig.yaw;
    const initialPitch = rig.pitch;
    expect(initialYaw).toBeCloseTo(Math.PI / 4, 6);
    expect(initialPitch).toBeCloseTo(0.9, 6);
    expect(TOP_DOWN_PITCH).toBeLessThan(Math.PI / 2);
    expect(TOP_DOWN_PITCH).toBeGreaterThan(1.5);
    expect(TOP_DOWN_YAW).toBe(0);

    // Straight from a fresh controller, with no orbit input at all: top-down works.
    expect(controller.enterTopDown()).toBe('topDown');
    expect(controller.view).toBe('topDown');
    expect(controller.isTopDown).toBe(true);
    expect(controller.activeTopDownPitch).toBe(TOP_DOWN_PITCH);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expect(rig.distance).toBe(30);
    expectTopDownCamera(rig, TOP_DOWN_PITCH);

    // Calling enterTopDown again keeps the saved orbit orientation.
    expect(controller.enterTopDown()).toBe('topDown');
    expect(rig.yaw).toBe(0);

    // Orbit drags are ignored in top-down, so clicks are never stolen by orbit input.
    const positionBeforeOrbit = rig.camera.position.clone();
    expect(controller.orbitBy(300, 120)).toBe(false);
    expect(controller.orbitBy(Number.NaN, 10)).toBe(false);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expect(rig.camera.position.x).toBe(positionBeforeOrbit.x);
    expect(rig.camera.position.y).toBe(positionBeforeOrbit.y);
    expect(rig.camera.position.z).toBe(positionBeforeOrbit.z);

    // Keyboard pan in top-down moves along the map axes; orbit and tilt keys do nothing.
    controller.update(sim, 0.1, new Set(['KeyW', 'KeyD', 'ArrowLeft', 'KeyQ', 'KeyZ']));
    expect(rig.target.x).toBeCloseTo(0, 6);
    expect(rig.target.z).toBeCloseTo(-30 * 0.6 * 0.1, 6);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    controller.update(sim, 0.1, new Set(['KeyD']));
    expect(rig.target.x).toBeCloseTo(30 * 0.6 * 0.1, 6);
    expect(rig.target.z).toBeCloseTo(-30 * 0.6 * 0.1, 6);
    controller.update(sim, 0.1, new Set(['ArrowDown', 'ArrowRight']));
    // A diagonal pan is normalized, so each axis moves by speed / sqrt(2).
    const diagonal = (30 * 0.6 * 0.1) / Math.SQRT2;
    expect(rig.target.z).toBeCloseTo(-30 * 0.6 * 0.1 + diagonal, 6);
    expect(rig.target.x).toBeCloseTo(30 * 0.6 * 0.1 + diagonal, 6);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expectTopDownCamera(rig, TOP_DOWN_PITCH);

    // Pixel drag pans the map with yaw 0, and zoom works without orbit.
    const fovRad = (rig.camera.fov * Math.PI) / 180;
    const worldPerPixel = (2 * rig.distance * Math.tan(fovRad / 2)) / 720;
    const xBeforePan = rig.target.x;
    const zBeforePan = rig.target.z;
    expect(controller.panByPixels(10, 0, 720)).toBe(true);
    expect(rig.target.x).toBeCloseTo(xBeforePan - 10 * worldPerPixel, 5);
    expect(rig.target.z).toBeCloseTo(zBeforePan, 6);
    expect(controller.panByPixels(0, 10, 720)).toBe(true);
    expect(rig.target.z).toBeCloseTo(zBeforePan - 10 * worldPerPixel, 5);
    expect(controller.panByPixels(Number.NaN, 0, 720)).toBe(false);
    expect(controller.zoomBy(100)).toBe(true);
    expect(rig.distance).toBeCloseTo(30 * Math.exp(100 * 0.0012), 5);
    expectTopDownCamera(rig, TOP_DOWN_PITCH);
    expect(controller.zoomBy(-100)).toBe(true);
    expect(rig.distance).toBeCloseTo(30, 4);
    expect(controller.zoomBy(Number.NaN)).toBe(false);

    // Following a truck works in top-down: the camera looks straight down at it.
    expect(controller.followVehicle()).toBe(true);
    const followed = controller.update(sim, 0.016)!;
    expect(followed).not.toBeNull();
    expect(rig.target.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(rig.target.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(rig.target.y).toBeCloseTo(FLAT_GROUND + FOLLOW_LOOK_HEIGHT, 6);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expectTopDownCamera(rig, TOP_DOWN_PITCH);
    // Pan input is ignored while following, orbit drags stay ignored, zoom still works.
    controller.update(sim, 0.1, new Set(['KeyW', 'KeyD', 'KeyQ']));
    expect(rig.target.x).toBeCloseTo(tileCenterX(2, SIZE), 6);
    expect(rig.target.z).toBeCloseTo(tileCenterZ(1, SIZE), 6);
    expect(controller.orbitBy(100, 100)).toBe(false);
    expect(controller.zoomBy(-50)).toBe(true);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);

    // The truck drives: top-down follow eases toward it and stays locked.
    const truck = sim.state.truck!;
    truck.path = [
      { x: 3, y: 1 },
      { x: 5, y: 1 },
    ];
    truck.pathIndex = 0;
    truck.progress = 0.5;
    truck.tile = { x: 3, y: 1 };
    for (let i = 0; i < 200; i++) controller.update(sim, 0.05);
    expect(rig.target.x).toBeCloseTo(tileCenterX(4, SIZE), 4);
    expect(rig.target.z).toBeCloseTo(tileCenterZ(1, SIZE), 4);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expectTopDownCamera(rig, TOP_DOWN_PITCH);

    // The lock is enforced on update even after an external yaw or pitch change.
    controller.stopFollow();
    rig.yaw = 1.2;
    rig.pitch = 0.5;
    controller.update(sim, 0.016);
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expectTopDownCamera(rig, TOP_DOWN_PITCH);

    // Returning to orbit restores the orientation saved when top-down started.
    expect(controller.enterOrbit()).toBe('orbit');
    expect(controller.view).toBe('orbit');
    expect(controller.isTopDown).toBe(false);
    expect(rig.yaw).toBe(initialYaw);
    expect(rig.pitch).toBe(initialPitch);
    expectCameraLooksAtTarget(rig);

    // Free orbit in orbit mode: drag, keyboard rotate and tilt with pitch limits.
    const orbitX = rig.camera.position.x;
    expect(controller.orbitBy(150, 30)).toBe(true);
    expect(rig.yaw).toBeCloseTo(initialYaw - 150 * 0.006, 6);
    expect(rig.pitch).toBeCloseTo(initialPitch + 30 * 0.004, 6);
    expect(rig.camera.position.x).not.toBe(orbitX);
    expectCameraLooksAtTarget(rig);
    controller.orbitBy(0, 10000);
    expect(rig.pitch).toBeCloseTo(1.45, 6);
    controller.orbitBy(0, -10000);
    expect(rig.pitch).toBeCloseTo(0.25, 6);
    controller.orbitBy(0, 50);
    const yawBeforeKeys = rig.yaw;
    const pitchBeforeKeys = rig.pitch;
    controller.update(sim, 0.1, new Set(['KeyE', 'KeyX', 'KeyW']));
    expect(rig.yaw).toBeCloseTo(yawBeforeKeys - 1.6 * 0.1, 6);
    expect(rig.pitch).toBeCloseTo(pitchBeforeKeys - 1.2 * 0.1, 6);

    // toggleTopDown round-trips and saves the orbit orientation of each entry.
    const savedYaw = rig.yaw;
    const savedPitch = rig.pitch;
    expect(controller.toggleTopDown()).toBe('topDown');
    expect(rig.yaw).toBe(0);
    expect(rig.pitch).toBe(TOP_DOWN_PITCH);
    expect(controller.orbitBy(200, 200)).toBe(false);
    expect(controller.toggleTopDown()).toBe('orbit');
    expect(rig.yaw).toBeCloseTo(savedYaw, 6);
    expect(rig.pitch).toBeCloseTo(savedPitch, 6);
    expect(controller.toggleTopDown()).toBe('topDown');
    expect(rig.yaw).toBe(0);
    expect(controller.toggleTopDown()).toBe('orbit');
    expect(rig.yaw).toBeCloseTo(savedYaw, 6);
    expect(rig.pitch).toBeCloseTo(savedPitch, 6);
    expect(controller.enterOrbit()).toBe('orbit');

    // Custom options: invalid values fall back to defaults, a valid custom pitch is used.
    const custom = new CameraFollowController(makeRig(), {
      smoothing: 4,
      topDownPitch: 1.54,
    } satisfies CameraFollowOptions);
    expect(custom.followSmoothing).toBe(4);
    expect(custom.activeTopDownPitch).toBe(1.54);
    const customRig = custom.rig;
    custom.enterTopDown();
    expect(customRig.pitch).toBe(1.54);
    expectTopDownCamera(customRig, 1.54);
    const fallback = new CameraFollowController(makeRig(), {
      smoothing: -1,
      topDownPitch: Math.PI / 2,
    });
    expect(fallback.followSmoothing).toBe(CAMERA_FOLLOW_DEFAULTS.followSmoothing);
    expect(fallback.activeTopDownPitch).toBe(TOP_DOWN_PITCH);
  });
});
