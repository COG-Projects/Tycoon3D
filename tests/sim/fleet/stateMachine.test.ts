import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { SETTINGS } from '../../../src/data/settings';
import { addVehicle, createFleetState, validateFleetState } from '../../../src/sim/fleet/state';
import {
  ALL_ORDERS_INVALID_ALERT,
  createMachineStore,
  createTruckMovementHandler,
  DEFAULT_MOVEMENT_HANDLERS,
  replanVehicle,
  setVehicleOrderIndex,
  tickFleet,
  tickVehicle,
  type DriveRequest,
  type DriveResult,
  type MachineStore,
  type MovementHandler,
  type PlanLegResult,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopInfo,
} from '../../../src/sim/fleet/stateMachine';
import type {
  FleetState,
  TransportKind,
  VehicleState,
} from '../../../src/sim/fleet/types';
import {
  addPlanOrder,
  advanceGhostTimers,
  copyRouteOrders,
  createRoutePlan,
  getEffectiveOrders,
  getEffectiveOrdersForVehicle,
  getEffectivePlan,
  getRoutePlan,
  isValidRoutePlan,
  movePlanOrder,
  nextValidOrderIndex,
  reconcileOrderIndex,
  removePlanOrder,
  setGroupSharedOrders,
  updatePlanOrder,
  validateRouteOrder,
  validateRoutePlan,
  type OrderInput,
  type PlanEditResult,
  type RoutePlan,
} from '../../../src/sim/routes/plans';
import type { RouteGroup, RouteOrder } from '../../../src/sim/routes/types';
import type { TileCoord } from '../../../src/sim/types';

const DWELL = SETTINGS.stationDwellTicks;

// Mutable test world: the state machine reads it as StateMachineWorld.
interface TestWorld {
  mapSize: number;
  roads?: boolean[];
  stops?: StopInfo[];
  version?: number;
  data?: unknown;
}

function makeRoads(mapSize: number, tiles: TileCoord[]): boolean[] {
  const roads = new Array<boolean>(mapSize * mapSize).fill(false);
  for (const tile of tiles) {
    if (tile.x >= 0 && tile.y >= 0 && tile.x < mapSize && tile.y < mapSize) {
      roads[tile.y * mapSize + tile.x] = true;
    }
  }
  return roads;
}

function roadLine(mapSize: number, fromX: number, toX: number, y = 1): boolean[] {
  const tiles: TileCoord[] = [];
  for (let x = fromX; x <= toX; x++) tiles.push({ x, y });
  return makeRoads(mapSize, tiles);
}

function setRoad(roads: boolean[], mapSize: number, x: number, y: number, value: boolean): void {
  roads[y * mapSize + x] = value;
}

function stop(id: number, x: number, y = 1): StopInfo {
  return { id, tile: { x, y }, entryTile: { x, y } };
}

// Add a matching fleet stop so validateFleetState accepts active orders that point at it.
function addFleetStop(fleet: FleetState, id: number, tile: TileCoord): void {
  fleet.stops.push({
    id,
    kind: 'truck_stop',
    name: `Stop ${id}`,
    tile: { x: tile.x, y: tile.y },
    orientation: 0,
    tiles: [{ x: tile.x, y: tile.y }],
    bays: 1,
    industryId: null,
  });
}

function expectOk(result: PlanEditResult): RoutePlan {
  if (!result.ok) throw new Error(`Expected edit to pass: ${result.errors.join(' ')}`);
  return result.plan;
}

function expectEditErrors(result: PlanEditResult, fragment: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.errors.join(' ')).toContain(fragment);
}

function fixture(
  plan: RoutePlan,
  startTile: TileCoord,
  currentOrder: number,
): { fleet: FleetState; truck: VehicleState; machines: MachineStore } {
  const fleet = createFleetState();
  fleet.routes.push(plan);
  let next = 500;
  const truck = addVehicle(
    fleet,
    {
      name: 'Test truck',
      transport: 'truck',
      typeId: 'small_truck',
      routeId: plan.id,
      tile: startTile,
      currentOrder,
    },
    () => next++,
  );
  return { fleet, truck, machines: createMachineStore() };
}

// --- Synthetic movement handlers for non-truck modes and error cases ---

function manhattanPath(from: TileCoord, to: TileCoord): TileCoord[] {
  const path: TileCoord[] = [{ x: from.x, y: from.y }];
  let x = from.x;
  let y = from.y;
  while (x !== to.x) {
    x += Math.sign(to.x - x);
    path.push({ x, y });
  }
  while (y !== to.y) {
    y += Math.sign(to.y - y);
    path.push({ x, y });
  }
  return path;
}

// Advance along the vehicle path by a fixed step (0..1). Used by synthetic handlers.
function advanceAlongPath(request: DriveRequest, step: number): DriveResult {
  const vehicle = request.vehicle;
  const path = vehicle.path;
  const n = path.length;
  let progress = vehicle.progress + step;
  let pathIndex = vehicle.pathIndex;
  while (progress >= 1) {
    progress -= 1;
    if (pathIndex >= n - 2) {
      const from = path[n - 2];
      const to = path[n - 1];
      return {
        progress: 0,
        pathIndex: n - 1,
        tile: { x: to.x, y: to.y },
        lastDir: { dx: to.x - from.x, dy: to.y - from.y },
        arrived: true,
      };
    }
    pathIndex++;
  }
  const from = path[pathIndex];
  const to = path[pathIndex + 1];
  return {
    progress,
    pathIndex,
    tile: { x: from.x, y: from.y },
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
  };
}

interface HandlerCalls {
  plan: TransportKind[];
  drive: TransportKind[];
  pathChecks: number;
}

function makeDirectHandler(transport: TransportKind, calls: HandlerCalls, step = 0.5): MovementHandler {
  return {
    transport,
    planLeg(request) {
      calls.plan.push(transport);
      return { ok: true, path: manhattanPath(request.vehicle.tile, request.stop.entryTile) };
    },
    drive(request) {
      calls.drive.push(transport);
      return advanceAlongPath(request, step);
    },
    isPathUsable() {
      calls.pathChecks++;
      return true;
    },
  };
}

// --- Shared route plans ---

describe('route plans', () => {
  test('validates route plans, transports and order rules', () => {
    let next = 100;
    const plan = createRoutePlan(
      {
        id: 1,
        name: 'Town line',
        transport: 'truck',
        orders: [
          { stopId: 1, tile: { x: 2, y: 3 } },
          { stopId: 2, tile: { x: 4, y: 3 }, load: 'wait', waitTicks: 5 },
        ],
      },
      () => next++,
    );
    expect(plan.orders[0]).toEqual({
      id: 100,
      stopId: 1,
      tile: { x: 2, y: 3 },
      load: 'load',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    });
    expect(plan.orders[1].id).toBe(101);
    expect(plan.groupId).toBeNull();
    expect(validateRoutePlan(plan)).toEqual({ ok: true, errors: [] });
    expect(isValidRoutePlan(plan)).toBe(true);
    expect(validateRouteOrder(plan.orders[0])).toEqual([]);

    // Invalid route shape.
    expect(validateRoutePlan(null)).toEqual({ ok: false, errors: ['Route plan must be an object.'] });
    expect(validateRoutePlan({ ...plan, id: 0 }).ok).toBe(false);
    expect(validateRoutePlan({ ...plan, name: '  ' }).ok).toBe(false);
    const badTransport = validateRoutePlan({ ...plan, transport: 'hovercraft' });
    expect(badTransport.ok).toBe(false);
    expect(badTransport.errors).toContain('Unknown route transport: hovercraft.');
    expect(validateRoutePlan({ ...plan, groupId: 'g1' }).ok).toBe(false);
    const badOrders = validateRoutePlan({ ...plan, orders: 'none' });
    expect(badOrders.errors).toContain('Route orders must be a list.');

    // Order fields.
    const base = plan.orders[0];
    expect(validateRouteOrder({ ...base, id: 0 })).toContain('Order id must be a positive integer.');
    expect(validateRouteOrder({ ...base, stopId: -1 })).toContain('Order stopId must be a positive integer.');
    expect(validateRouteOrder({ ...base, tile: { x: 1.5, y: 2 } })).toContain('Order tile needs integer x and y.');
    expect(validateRouteOrder({ ...base, load: 'teleport' }).join(' ')).toContain('unknown load rule teleport');
    expect(validateRouteOrder({ ...base, waitTicks: 3 }).join(' ')).toContain(
      'waitTicks must be 0 unless load is wait.',
    );
    expect(validateRouteOrder({ ...base, load: 'wait', waitTicks: 0 }).join(' ')).toContain(
      'wait order needs positive waitTicks.',
    );
    expect(validateRouteOrder({ ...base, waitTicks: -1 }).join(' ')).toContain(
      'waitTicks must be a non-negative integer.',
    );
    expect(validateRouteOrder({ ...base, cargoId: '' }).join(' ')).toContain(
      'cargoId must be a non-empty string or null.',
    );
    expect(validateRouteOrder({ ...base, load: 'skip', cargoId: 'grain' }).join(' ')).toContain(
      'cargoId is only allowed on load or transfer orders.',
    );
    expect(validateRouteOrder({ ...base, load: 'noUnload' })).toEqual([]);
    expect(validateRouteOrder({ ...base, load: 'skipAlways' })).toEqual([]);
    for (const rule of ['noUnload', 'skipAlways'] as const) {
      expect(validateRouteOrder({ ...base, load: rule, cargoId: 'grain' }).join(' ')).toContain(
        'cargoId is only allowed on load or transfer orders.',
      );
      expect(validateRouteOrder({ ...base, load: rule, waitTicks: 2 }).join(' ')).toContain(
        'waitTicks must be 0 unless load is wait.',
      );
    }
    expect(validateRouteOrder({ ...base, load: 'transfer', cargoId: 'grain' })).toEqual([]);
    expect(validateRouteOrder({ ...base, load: 'load', cargoId: 'grain' })).toEqual([]);
    expect(validateRouteOrder({ ...base, status: 'gone' }).join(' ')).toContain(
      'status must be active, ghost or invalid.',
    );
    expect(validateRouteOrder({ ...base, ghostTicks: -2 }).join(' ')).toContain(
      'ghostTicks must be a non-negative integer.',
    );
    expect(validateRouteOrder('order')).toEqual(['Order must be an object.']);

    // Duplicate order ids in one route.
    const duplicate = validateRoutePlan({
      ...plan,
      orders: [base, { ...base, stopId: 9 }],
    });
    expect(duplicate.ok).toBe(false);
    expect(duplicate.errors).toContain(`Duplicate order id ${base.id}.`);

    // createRoutePlan failures.
    expect(() =>
      createRoutePlan({ id: 2, name: 'No ids', transport: 'truck', orders: [{ stopId: 1, tile: { x: 1, y: 1 } }] }),
    ).toThrow('Adding an order needs an id allocator');
    let same = 7;
    expect(() =>
      createRoutePlan(
        {
          id: 2,
          name: 'Dup ids',
          transport: 'truck',
          orders: [
            { id: 7, stopId: 1, tile: { x: 1, y: 1 } },
            { id: 7, stopId: 2, tile: { x: 2, y: 1 } },
          ],
        },
        () => same,
      ),
    ).toThrow('Duplicate order id 7');
    expect(() =>
      createRoutePlan({ id: 2, name: 'Bad transport', transport: 'hovercraft' as never, orders: [] }),
    ).toThrow('Unknown route transport: hovercraft.');
    expect(() =>
      createRoutePlan(
        { id: 2, name: 'Bad order', transport: 'truck', orders: [{ stopId: 1, tile: { x: 1, y: 1 }, load: 'wait' }] },
        () => 1,
      ),
    ).toThrow('wait order needs positive waitTicks');
    expect(() =>
      createRoutePlan(
        { id: 2, name: 'Bad allocator', transport: 'truck', orders: [{ stopId: 1, tile: { x: 1, y: 1 } }] },
        () => 0,
      ),
    ).toThrow('Order 0 id must be a positive integer.');

    // getRoutePlan validates and copies.
    const copy = getRoutePlan(plan);
    copy.orders[0].tile.x = 99;
    copy.orders[0].load = 'skip';
    copy.orders.pop();
    expect(plan.orders[0].tile).toEqual({ x: 2, y: 3 });
    expect(plan.orders[0].load).toBe('load');
    expect(plan.orders).toHaveLength(2);
    expect(() => getRoutePlan({ ...plan, transport: 'hovercraft' })).toThrow('Invalid route plan:');
    expect(() => getRoutePlan({ ...plan, orders: [{ ...base, id: 0 }] })).toThrow(
      'Invalid route plan: Order 0 id must be a positive integer.',
    );
  });

  test('add, move, remove and update edit a new plan and leave the input unchanged', () => {
    const base = createRoutePlan({
      id: 1,
      name: 'Loop',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 1, tile: { x: 2, y: 1 } },
        { id: 12, stopId: 2, tile: { x: 5, y: 1 } },
        { id: 13, stopId: 3, tile: { x: 8, y: 1 } },
      ],
    });
    const snapshot = JSON.stringify(base);

    // Add with an allocator at an index.
    let next = 20;
    const added = expectOk(addPlanOrder(base, { stopId: 4, tile: { x: 6, y: 1 } }, 1, () => next++));
    expect(added.orders.map((o) => o.id)).toEqual([11, 20, 12, 13]);
    expect(added.orders[1]).toMatchObject({ stopId: 4, load: 'load', status: 'active', cargoId: null });
    expect(base.orders.map((o) => o.id)).toEqual([11, 12, 13]);

    // Add with an explicit id appends by default.
    const appended = expectOk(addPlanOrder(base, { id: 30, stopId: 5, tile: { x: 9, y: 1 } }));
    expect(appended.orders.map((o) => o.id)).toEqual([11, 12, 13, 30]);

    // Add errors.
    expect(addPlanOrder(base, { stopId: 4, tile: { x: 6, y: 1 } })).toEqual({
      ok: false,
      errors: ['Adding an order needs an id allocator.'],
    });
    expectEditErrors(
      addPlanOrder(base, { stopId: 4, tile: { x: 6, y: 1 } }, 0, () => undefined as unknown as number),
      'Order id must be a positive integer.',
    );
    expectEditErrors(addPlanOrder(base, { stopId: 4, tile: { x: 6, y: 1 } }, 0, () => 0), 'Order id must be a positive integer.');
    expectEditErrors(addPlanOrder(base, { id: 11, stopId: 4, tile: { x: 6, y: 1 } }), 'Duplicate order id 11.');
    expectEditErrors(addPlanOrder(base, { id: 40, stopId: 4, tile: { x: 6, y: 1 } }, 4), 'out of range');
    expectEditErrors(addPlanOrder(base, { id: 41, stopId: 4, tile: { x: 6, y: 1 } }, -1), 'out of range');
    expectEditErrors(
      addPlanOrder(base, { id: 42, stopId: 4, tile: { x: 6, y: 1 }, load: 'wait' }),
      'wait order needs positive waitTicks',
    );
    expectEditErrors(addPlanOrder({ ...base, transport: 'hovercraft' }, { id: 43, stopId: 4, tile: { x: 6, y: 1 } }), 'Unknown route transport');
    expectEditErrors(
      addPlanOrder(base, { id: 44, stopId: 4, tile: { x: 6, y: 1 }, status: 'ghost', ghostTicks: -1 }),
      'ghostTicks must be a non-negative integer.',
    );
    const ghostAdded = expectOk(
      addPlanOrder(base, { id: 45, stopId: 4, tile: { x: 6, y: 1 }, status: 'ghost', ghostTicks: 3 }),
    );
    expect(ghostAdded.orders[3]).toMatchObject({ id: 45, status: 'ghost', ghostTicks: 3 });

    // Move.
    const moved = expectOk(movePlanOrder(base, 0, 2));
    expect(moved.orders.map((o) => o.id)).toEqual([12, 13, 11]);
    const movedBack = expectOk(movePlanOrder(moved, 2, 0));
    expect(movedBack.orders.map((o) => o.id)).toEqual([11, 12, 13]);
    expect(movePlanOrder(base, 0, 2).ok).toBe(true);
    expectEditErrors(movePlanOrder(base, 0, 3), 'toIndex 3 is out of range.');
    expectEditErrors(movePlanOrder(base, -1, 0), 'fromIndex -1 is out of range.');

    // Remove.
    const removed = expectOk(removePlanOrder(base, 1));
    expect(removed.orders.map((o) => o.id)).toEqual([11, 13]);
    expectEditErrors(removePlanOrder(base, 3), 'Order index 3 is out of range.');
    expectEditErrors(removePlanOrder(base, 0.5), 'out of range');
    const empty = expectOk(removePlanOrder(expectOk(removePlanOrder(expectOk(removePlanOrder(base, 0)), 0)), 0));
    expect(empty.orders).toEqual([]);
    expect(validateRoutePlan(empty).ok).toBe(true);

    // Update fields.
    const waited = expectOk(updatePlanOrder(base, 0, { load: 'wait', waitTicks: 12 }));
    expect(waited.orders[0]).toMatchObject({ id: 11, load: 'wait', waitTicks: 12, cargoId: null });
    const filtered = expectOk(updatePlanOrder(base, 1, { load: 'transfer', cargoId: 'grain' }));
    expect(filtered.orders[1]).toMatchObject({ load: 'transfer', cargoId: 'grain' });
    const retiled = expectOk(updatePlanOrder(base, 2, { tile: { x: 9, y: 4 }, stopId: 7 }));
    expect(retiled.orders[2]).toMatchObject({ stopId: 7, tile: { x: 9, y: 4 } });
    expectEditErrors(updatePlanOrder(base, 0, {}), 'Order patch needs at least one field.');
    expectEditErrors(updatePlanOrder(base, 0, { id: 99 }), 'unknown field id.');
    expectEditErrors(updatePlanOrder(base, 0, { stopId: 2, colour: 'red' } as never), 'unknown field colour.');
    expectEditErrors(updatePlanOrder(base, 0, { load: 'wait', waitTicks: 0 }), 'wait order needs positive waitTicks.');
    expectEditErrors(updatePlanOrder(base, 0, { waitTicks: 4 }), 'waitTicks must be 0 unless load is wait.');
    expectEditErrors(updatePlanOrder(base, 0, { load: 'wait', waitTicks: 5, cargoId: 'grain' }), 'cargoId is only allowed');
    expectEditErrors(updatePlanOrder(base, 5, { load: 'skip' }), 'Order index 5 is out of range.');
    expectEditErrors(updatePlanOrder(base, 0, null), 'Order patch must be an object.');

    // Every edit left the base plan untouched.
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  test('order helpers remap indexes after edits and ghost timers expire on the plan', () => {
    const orders: RouteOrder[] = [
      { id: 11, stopId: 1, tile: { x: 1, y: 1 }, load: 'load', status: 'active', ghostTicks: 0, waitTicks: 0, cargoId: null },
      { id: 12, stopId: 2, tile: { x: 2, y: 1 }, load: 'load', status: 'active', ghostTicks: 0, waitTicks: 0, cargoId: null },
      { id: 13, stopId: 3, tile: { x: 3, y: 1 }, load: 'load', status: 'active', ghostTicks: 0, waitTicks: 0, cargoId: null },
    ];
    const [a, b, c] = orders;
    const invalidB: RouteOrder = { ...b, status: 'invalid' };

    expect(nextValidOrderIndex([], 0)).toBe(-1);
    expect(nextValidOrderIndex(orders, 1, true)).toBe(1);
    expect(nextValidOrderIndex([a, invalidB, c], 1, true)).toBe(2);
    expect(nextValidOrderIndex([a, invalidB, c], 1, false)).toBe(2);
    expect(nextValidOrderIndex([a, invalidB, c], 2, false)).toBe(0);
    expect(nextValidOrderIndex([a, invalidB], 0, false)).toBe(0);
    expect(nextValidOrderIndex([{ ...a, status: 'invalid' }], 0, false)).toBe(-1);
    expect(nextValidOrderIndex([a], 0, false)).toBe(0);

    // Reconcile after insert / reorder / removal / invalidation.
    const inserted = [{ ...a, id: 14 }, a, b, c];
    expect(reconcileOrderIndex(orders, inserted, 0)).toBe(1);
    expect(reconcileOrderIndex(orders, inserted, 1)).toBe(2);
    expect(reconcileOrderIndex(orders, [b, c, a], 1)).toBe(0);
    expect(reconcileOrderIndex(orders, [b, c], 0)).toBe(0); // current a removed -> b at old position
    expect(reconcileOrderIndex(orders, [a, b], 2)).toBe(1); // current c removed -> clamp to b
    expect(reconcileOrderIndex(orders, [a, invalidB, c], 1)).toBe(2); // current b invalid -> c
    expect(reconcileOrderIndex(orders, [invalidB, c], 0)).toBe(1); // removed, next valid after invalid
    expect(reconcileOrderIndex(orders, [], 0)).toBe(-1);
    expect(reconcileOrderIndex(orders, [invalidB], 1)).toBe(-1);
    expect(reconcileOrderIndex([], orders, -1)).toBe(0);
    expect(reconcileOrderIndex(orders, orders, 9)).toBe(0); // stale index starts at 0

    // Ghost timers count down and turn ghost orders invalid.
    const ghostOrders: RouteOrder[] = [
      { ...a, status: 'ghost', ghostTicks: 3 },
      { ...b },
    ];
    expect(advanceGhostTimers(ghostOrders, 2)).toBe(0);
    expect(ghostOrders[0].status).toBe('ghost');
    expect(ghostOrders[0].ghostTicks).toBe(1);
    expect(advanceGhostTimers(ghostOrders, 1)).toBe(1);
    expect(ghostOrders[0].status).toBe('invalid');
    expect(ghostOrders[0].ghostTicks).toBe(0);
    expect(ghostOrders[1].status).toBe('active');
    expect(advanceGhostTimers(ghostOrders, 5)).toBe(0);
    expect(() => advanceGhostTimers(ghostOrders, -1)).toThrow('Ghost timer ticks must be a non-negative integer.');
  });

  test('group sharedOrders override the route plan for every member vehicle', () => {
    const plan = createRoutePlan({
      id: 1,
      name: 'Shared line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 1, tile: { x: 2, y: 1 } },
        { id: 12, stopId: 2, tile: { x: 5, y: 1 } },
      ],
    });
    const route = { ...plan, groupId: 5 };
    const baseGroup: RouteGroup = {
      id: 5,
      name: 'Convoy',
      routeIds: [1],
      vehicleIds: [],
      sharedOrders: null,
      color: null,
    };

    // No shared orders yet: the route plan is used.
    expect(getEffectiveOrders(route, [baseGroup]).map((o) => o.id)).toEqual([11, 12]);
    expect(getEffectivePlan(route, [baseGroup]).orders.map((o) => o.id)).toEqual([11, 12]);

    // Shared list [B, A] replaces the route plan and returns copies.
    const group = setGroupSharedOrders(baseGroup, [plan.orders[1], plan.orders[0]]);
    expect(baseGroup.sharedOrders).toBeNull();
    expect(group.sharedOrders?.map((o) => o.id)).toEqual([12, 11]);
    expect(getEffectiveOrders(route, [group]).map((o) => o.id)).toEqual([12, 11]);
    const effective = getEffectivePlan(route, [group]);
    expect(effective.orders.map((o) => o.id)).toEqual([12, 11]);
    effective.orders[0].tile.x = 99;
    expect(group.sharedOrders?.[0].tile.x).toBe(5);
    expect(plan.orders.map((o) => o.id)).toEqual([11, 12]);

    // Without groups or with another group id, the route plan is used.
    expect(getEffectiveOrders(route, []).map((o) => o.id)).toEqual([11, 12]);
    expect(getEffectiveOrders({ ...route, groupId: 99 }, [group]).map((o) => o.id)).toEqual([11, 12]);
    expect(getEffectiveOrders({ ...route, groupId: null }, [group]).map((o) => o.id)).toEqual([11, 12]);

    // Invalid shared orders are rejected by getEffectivePlan.
    const badGroup: RouteGroup = {
      ...group,
      sharedOrders: [{ ...plan.orders[0], load: 'wait', waitTicks: 0 }],
    };
    expect(() => getEffectivePlan(route, [badGroup])).toThrow('Invalid route plan: Order 0 wait order needs positive waitTicks.');

    // Vehicle-level group membership: a vehicle group with sharedOrders wins over the route plan
    // and over the route's own group.
    const ungroupedRoute = { ...plan, groupId: null };
    expect(getEffectiveOrdersForVehicle(ungroupedRoute, { groupId: 5 }, [group]).map((o) => o.id)).toEqual([12, 11]);
    expect(getEffectiveOrdersForVehicle(ungroupedRoute, { groupId: null }, [group]).map((o) => o.id)).toEqual([11, 12]);
    expect(getEffectiveOrdersForVehicle(ungroupedRoute, { groupId: 99 }, [group]).map((o) => o.id)).toEqual([11, 12]);
    const otherGroup: RouteGroup = { ...baseGroup, id: 6, sharedOrders: [copyRouteOrders(plan.orders)[1], copyRouteOrders(plan.orders)[0]] };
    const routeInGroup5 = { ...plan, groupId: 5 };
    expect(getEffectiveOrdersForVehicle(routeInGroup5, { groupId: 6 }, [group, otherGroup]).map((o) => o.id)).toEqual([12, 11]);
    expect(getEffectiveOrdersForVehicle(routeInGroup5, { groupId: 6 }, [group]).map((o) => o.id)).toEqual([12, 11]);
    expect(getEffectiveOrdersForVehicle(routeInGroup5, { groupId: 6 }, [baseGroup]).map((o) => o.id)).toEqual([11, 12]);
    const noShared: RouteGroup = { ...group, sharedOrders: null };
    expect(getEffectiveOrdersForVehicle(routeInGroup5, { groupId: 5 }, [noShared]).map((o) => o.id)).toEqual([11, 12]);

    // Clearing shared orders returns to the route plan.
    const cleared = setGroupSharedOrders(group, null);
    expect(cleared.sharedOrders).toBeNull();
    expect(group.sharedOrders).not.toBeNull();
    expect(getEffectiveOrders(route, [cleared]).map((o) => o.id)).toEqual([11, 12]);
  });
});

// --- State machine: shared route with two trucks ---

describe('fleet state machine', () => {
  test('two trucks on one shared route serve different stops without corrupting each other', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 10, 1);
    // IDs are globally unique in a fleet state: route 10, orders 11/12, stops 20/21, vehicles 500+.
    const stops = [stop(20, 2, 1), stop(21, 9, 1)];
    const plan = createRoutePlan({
      id: 10,
      name: 'Line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 20, tile: { x: 2, y: 1 } },
        { id: 12, stopId: 21, tile: { x: 9, y: 1 } },
      ],
    });
    const planSnapshot = JSON.stringify(plan);
    const { fleet, nextId } = (() => {
      const created = createFleetState();
      created.routes.push(plan);
      addFleetStop(created, 20, { x: 2, y: 1 });
      addFleetStop(created, 21, { x: 9, y: 1 });
      let next = 500;
      return { fleet: created, nextId: () => next++ };
    })();
    const truck1 = addVehicle(
      fleet,
      { name: 'Truck 1', transport: 'truck', typeId: 'small_truck', routeId: 10, tile: { x: 1, y: 1 }, currentOrder: 0 },
      nextId,
    );
    const truck2 = addVehicle(
      fleet,
      { name: 'Truck 2', transport: 'truck', typeId: 'small_truck', routeId: 10, tile: { x: 8, y: 1 }, currentOrder: 1 },
      nextId,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };

    // Truck 1 starts on order A, truck 2 on order B of the same shared plan.
    tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('driving');
    expect(truck2.status).toBe('driving');
    expect(truck1.currentOrder).toBe(0);
    expect(truck2.currentOrder).toBe(1);
    expect(truck1.path).toEqual([{ x: 1, y: 1 }, { x: 2, y: 1 }]);
    expect(truck2.path).toEqual([{ x: 8, y: 1 }, { x: 9, y: 1 }]);
    expect(truck1.path).not.toBe(truck2.path);

    // Editing truck 1's path array must not touch truck 2 or the shared plan.
    truck1.path.push({ x: 7, y: 7 });
    expect(truck2.path).not.toContainEqual({ x: 7, y: 7 });
    truck1.path.pop();

    const machine1 = machines.get(truck1.id)!;
    const machine2 = machines.get(truck2.id)!;
    expect(machine1).not.toBe(machine2);
    expect(machine1.currentOrderId).toBe(11);
    expect(machine2.currentOrderId).toBe(12);
    expect(machine1.planCount).toBe(1);
    expect(machine2.planCount).toBe(1);

    // Both drive one edge (2.2 tiles/sec, 10 ticks/sec -> 5 drive ticks) and arrive at different stops.
    for (let i = 0; i < 5; i++) tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('dwelling');
    expect(truck1.tile).toEqual({ x: 2, y: 1 });
    expect(truck1.currentOrder).toBe(0);
    expect(truck1.dwellTicks).toBe(DWELL);
    expect(truck1.dwellReason).toBe('dwell');
    expect(truck1.alert).toBeNull();
    expect(truck2.status).toBe('dwelling');
    expect(truck2.tile).toEqual({ x: 9, y: 1 });
    expect(truck2.currentOrder).toBe(1);
    expect(truck2.dwellTicks).toBe(DWELL);
    expect(truck2.dwellReason).toBe('dwell');
    expect(truck2.alert).toBeNull();
    expect(validateFleetState(fleet, mapSize)).not.toBeNull();

    // Dwell counts down for each truck on its own; neither tick touched the shared plan.
    for (let i = 0; i < DWELL - 1; i++) tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('dwelling');
    expect(truck1.dwellTicks).toBe(1);
    expect(truck2.status).toBe('dwelling');
    expect(truck2.dwellTicks).toBe(1);
    tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('dwelling');
    expect(truck1.dwellTicks).toBe(0);
    expect(truck2.status).toBe('dwelling');
    expect(truck2.dwellTicks).toBe(0);

    // Both leave for the next order in the shared plan (truck 1 -> B, truck 2 -> A).
    tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('driving');
    expect(truck1.currentOrder).toBe(1);
    expect(truck1.tile).toEqual({ x: 2, y: 1 });
    expect(truck1.path[truck1.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(truck2.status).toBe('driving');
    expect(truck2.currentOrder).toBe(0);
    expect(truck2.tile).toEqual({ x: 9, y: 1 });
    expect(truck2.path[truck2.path.length - 1]).toEqual({ x: 2, y: 1 });
    expect(JSON.stringify(plan)).toBe(planSnapshot);
    expect(fleet.routes[0].orders).toBe(plan.orders);

    // They drive across each other and arrive at the other stops.
    let guard = 0;
    while (
      !(truck1.status === 'dwelling' && truck1.tile.x === 9 && truck2.status === 'dwelling' && truck2.tile.x === 2) &&
      guard++ < 100
    ) {
      tickFleet(fleet.vehicles, fleet, machines, world, options);
    }
    expect(guard).toBeLessThan(100);
    expect(truck1.currentOrder).toBe(1);
    expect(truck1.tile).toEqual({ x: 9, y: 1 });
    expect(truck2.currentOrder).toBe(0);
    expect(truck2.tile).toEqual({ x: 2, y: 1 });
    // Each machine planned once per leg; no replans happened on the shared route.
    expect(machine1.planCount).toBe(2);
    expect(machine2.planCount).toBe(2);
    expect(JSON.stringify(plan)).toBe(planSnapshot);
    expect(validateFleetState(fleet, mapSize)).not.toBeNull();
  });

  test('shared plan edits remap each vehicle by order id and only replan the affected vehicle', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 10, 1);
    const stops = [stop(1, 2, 1), stop(2, 5, 1), stop(3, 8, 1)];
    let orderId = 100;
    const plan = createRoutePlan(
      {
        id: 1,
        name: 'City line',
        transport: 'truck',
        orders: [
          { stopId: 1, tile: { x: 2, y: 1 } },
          { stopId: 2, tile: { x: 5, y: 1 } },
          { stopId: 3, tile: { x: 8, y: 1 } },
        ],
      },
      () => orderId++,
    );
    expect(plan.orders.map((o) => o.id)).toEqual([100, 101, 102]);
    const { fleet, nextId } = (() => {
      const created = createFleetState();
      created.routes.push(plan);
      let next = 500;
      return { fleet: created, nextId: () => next++ };
    })();
    const truck1 = addVehicle(
      fleet,
      { name: 'Truck 1', transport: 'truck', typeId: 'small_truck', routeId: 1, tile: { x: 1, y: 1 }, currentOrder: 0 },
      nextId,
    );
    const truck2 = addVehicle(
      fleet,
      { name: 'Truck 2', transport: 'truck', typeId: 'small_truck', routeId: 1, tile: { x: 9, y: 1 }, currentOrder: 2 },
      nextId,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };

    // Truck 1 heads for A (order 100), truck 2 heads for C (order 102).
    tickVehicle(truck1, fleet, machines, world, options);
    tickVehicle(truck2, fleet, machines, world, options);
    tickVehicle(truck1, fleet, machines, world, options);
    tickVehicle(truck2, fleet, machines, world, options);
    expect(truck1.status).toBe('driving');
    expect(truck2.status).toBe('driving');
    expect(truck1.tile).toEqual({ x: 1, y: 1 });
    expect(truck2.tile).toEqual({ x: 9, y: 1 });
    expect(truck1.progress).toBeCloseTo(0.22, 5);
    expect(truck2.progress).toBeCloseTo(0.22, 5);
    const m1 = machines.get(truck1.id)!;
    const m2 = machines.get(truck2.id)!;
    expect(m1.planCount).toBe(1);
    expect(m2.planCount).toBe(1);

    // Insert a new stop call at index 0: both trucks keep their order id and their leg, only the
    // currentOrder index shifts.
    let nextOrderId = 200;
    const added = expectOk(addPlanOrder(plan, { stopId: 1, tile: { x: 2, y: 1 } }, 0, () => nextOrderId++));
    expect(added.orders.map((o) => o.id)).toEqual([200, 100, 101, 102]);
    fleet.routes[0].orders = added.orders;
    tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('driving');
    expect(truck1.currentOrder).toBe(1);
    expect(truck1.tile).toEqual({ x: 1, y: 1 });
    expect(truck2.status).toBe('driving');
    expect(truck2.currentOrder).toBe(3);
    expect(truck2.tile).toEqual({ x: 9, y: 1 });
    expect(m1.planCount).toBe(1);
    expect(m2.planCount).toBe(1);
    expect(m1.currentOrderId).toBe(100);
    expect(m2.currentOrderId).toBe(102);

    // Move the added order to the end: indexes shift back, nothing replans.
    const moved = expectOk(movePlanOrder(added, 0, 3));
    expect(moved.orders.map((o) => o.id)).toEqual([100, 101, 102, 200]);
    fleet.routes[0].orders = moved.orders;
    tickVehicle(truck1, fleet, machines, world, options);
    tickVehicle(truck2, fleet, machines, world, options);
    expect(truck1.currentOrder).toBe(0);
    expect(truck2.currentOrder).toBe(2);
    expect(m1.planCount).toBe(1);
    expect(m2.planCount).toBe(1);
    expect(m1.currentOrderId).toBe(100);
    expect(m2.currentOrderId).toBe(102);
    expect(truck1.progress).toBeCloseTo(0.66, 5);
    expect(truck2.progress).toBeCloseTo(0.66, 5);

    // Remove truck 1's current order A: truck 1 replans to the next order B from its own tile,
    // while truck 2 keeps its leg toward C.
    const removed = expectOk(removePlanOrder(moved, 0));
    expect(removed.orders.map((o) => o.id)).toEqual([101, 102, 200]);
    fleet.routes[0].orders = removed.orders;
    tickFleet(fleet.vehicles, fleet, machines, world, options);
    expect(truck1.status).toBe('driving');
    expect(truck1.currentOrder).toBe(0);
    expect(truck1.tile).toEqual({ x: 1, y: 1 });
    expect(truck1.path[0]).toEqual({ x: 1, y: 1 });
    expect(truck1.path[truck1.path.length - 1]).toEqual({ x: 5, y: 1 });
    expect(m1.currentOrderId).toBe(101);
    expect(m1.planCount).toBe(2);
    expect(truck2.status).toBe('driving');
    expect(truck2.currentOrder).toBe(1);
    expect(truck2.tile).toEqual({ x: 9, y: 1 });
    expect(truck2.progress).toBeCloseTo(0.88, 5);
    expect(m2.currentOrderId).toBe(102);
    expect(m2.planCount).toBe(1);

    // One more tick for truck 2 only: it arrives at C and dwells while truck 1 keeps heading to B.
    tickVehicle(truck2, fleet, machines, world, options);
    expect(truck2.status).toBe('dwelling');
    expect(truck2.tile).toEqual({ x: 8, y: 1 });
    expect(truck2.currentOrder).toBe(1);
    expect(truck2.dwellTicks).toBe(DWELL);
    expect(m2.planCount).toBe(1);

    // Changing the load rule on truck 1's current order does not replan it; on arrival the wait
    // order uses its own waitTicks as dwell time.
    const waited = expectOk(updatePlanOrder(removed, 0, { load: 'wait', waitTicks: 7 }));
    fleet.routes[0].orders = waited.orders;
    tickVehicle(truck1, fleet, machines, world, options);
    expect(truck1.status).toBe('driving');
    expect(m1.planCount).toBe(2);
    tickVehicle(truck2, fleet, machines, world, options);
    expect(truck2.status).toBe('dwelling');
    expect(truck2.dwellTicks).toBe(DWELL - 1);
    let guard = 0;
    while (truck1.status !== 'dwelling' && guard++ < 60) tickVehicle(truck1, fleet, machines, world, options);
    expect(guard).toBeLessThan(60);
    expect(truck1.tile).toEqual({ x: 5, y: 1 });
    expect(truck1.currentOrder).toBe(0);
    expect(truck1.dwellTicks).toBe(7);
    expect(truck1.dwellReason).toBe('dwell');
    expect(truck1.alert).toBeNull();
    expect(m1.planCount).toBe(2);
    tickVehicle(truck1, fleet, machines, world, options);
    expect(truck1.dwellTicks).toBe(6);

    // Remove truck 2's current order C while it dwells: truck 2 leaves and plans the next valid
    // order from its old position; truck 1 keeps dwelling at B untouched.
    const removed2 = expectOk(removePlanOrder(waited, 1));
    expect(removed2.orders.map((o) => o.id)).toEqual([101, 200]);
    fleet.routes[0].orders = removed2.orders;
    const planCountBefore = m1.planCount;
    const dwellBefore = truck1.dwellTicks;
    tickVehicle(truck2, fleet, machines, world, options);
    expect(truck2.status).toBe('driving');
    expect(truck2.currentOrder).toBe(1);
    expect(m2.currentOrderId).toBe(200);
    expect(m2.planCount).toBe(2);
    expect(truck2.tile).toEqual({ x: 8, y: 1 });
    expect(truck2.path[0]).toEqual({ x: 8, y: 1 });
    expect(truck2.path[truck2.path.length - 1]).toEqual({ x: 2, y: 1 });
    expect(truck2.alert).toBeNull();
    expect(truck2.dwellTicks).toBe(0);
    expect(truck2.dwellReason).toBeNull();
    tickVehicle(truck1, fleet, machines, world, options);
    expect(truck1.status).toBe('dwelling');
    expect(truck1.currentOrder).toBe(0);
    expect(truck1.dwellTicks).toBe(dwellBefore - 1);
    expect(m1.planCount).toBe(planCountBefore);

    // Removing every order stops both trucks cleanly.
    const gone = expectOk(removePlanOrder(expectOk(removePlanOrder(removed2, 0)), 0));
    expect(gone.orders).toEqual([]);
    fleet.routes[0].orders = gone.orders;
    tickFleet(fleet.vehicles, fleet, machines, world, options);
    for (const truck of [truck1, truck2]) {
      expect(truck.status).toBe('idle');
      expect(truck.currentOrder).toBe(-1);
      expect(truck.path).toEqual([]);
      expect(truck.pathIndex).toBe(0);
      expect(truck.progress).toBe(0);
      expect(truck.alert).toBeNull();
      expect(truck.dwellTicks).toBe(0);
      expect(truck.dwellReason).toBeNull();
    }
  });

  test('a vehicle with a group plan follows sharedOrders and edits to the group plan', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 10, 1);
    const stops = [stop(1, 2, 1), stop(2, 9, 1)];
    const plan = createRoutePlan({
      id: 1,
      name: 'Shared line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 1, tile: { x: 2, y: 1 } },
        { id: 12, stopId: 2, tile: { x: 9, y: 1 } },
      ],
    });
    const fleet = createFleetState();
    fleet.routes.push({ ...plan, groupId: 5 });
    const baseGroup: RouteGroup = {
      id: 5,
      name: 'Convoy',
      routeIds: [1],
      vehicleIds: [],
      sharedOrders: null,
      color: null,
    };
    // Group shared plan is [B, A], the opposite of the route plan.
    fleet.groups.push(setGroupSharedOrders(baseGroup, [copyRouteOrders(plan.orders)[1], copyRouteOrders(plan.orders)[0]]));
    let next = 500;
    const nextId = () => next++;
    const truck = addVehicle(
      fleet,
      { name: 'Shared truck', transport: 'truck', typeId: 'small_truck', routeId: 1, groupId: 5, tile: { x: 1, y: 1 }, currentOrder: 0 },
      nextId,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };

    tickVehicle(truck, fleet, machines, world, options);
    const machine = machines.get(truck.id)!;
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(machine.currentOrderId).toBe(12);
    expect(truck.path[0]).toEqual({ x: 1, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(fleet.routes[0].orders.map((o) => o.id)).toEqual([11, 12]);

    // A vehicle that belongs to the group follows its shared orders even when its own route has
    // no group and its own orders differ.
    const route2 = createRoutePlan({
      id: 2,
      name: 'Own line',
      transport: 'truck',
      orders: [
        { id: 21, stopId: 1, tile: { x: 2, y: 1 } },
        { id: 22, stopId: 2, tile: { x: 9, y: 1 } },
      ],
    });
    fleet.routes.push(route2);
    const groupedTruck = addVehicle(
      fleet,
      { name: 'Grouped truck', transport: 'truck', typeId: 'small_truck', routeId: 2, groupId: 5, tile: { x: 1, y: 1 }, currentOrder: 0 },
      nextId,
    );
    fleet.groups[0].vehicleIds.push(groupedTruck.id);
    tickVehicle(groupedTruck, fleet, machines, world, options);
    expect(groupedTruck.status).toBe('driving');
    expect(groupedTruck.currentOrder).toBe(0);
    expect(machines.get(groupedTruck.id)!.currentOrderId).toBe(12);
    expect(groupedTruck.path[groupedTruck.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(route2.orders.map((o) => o.id)).toEqual([21, 22]);

    // Replace the group plan with only A (order 12 removed): the truck replans to A in place.
    fleet.groups[0] = setGroupSharedOrders(fleet.groups[0], [copyRouteOrders(plan.orders)[0]]);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(machine.currentOrderId).toBe(11);
    expect(machine.planCount).toBe(2);
    expect(truck.tile).toEqual({ x: 1, y: 1 });
    expect(truck.path[0]).toEqual({ x: 1, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 2, y: 1 });
    expect(fleet.routes[0].orders.map((o) => o.id)).toEqual([11, 12]);
  });

  test('moving an order to another stop replans a driving truck from its current tile', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 10, 1);
    const stops = [stop(1, 2, 1), stop(2, 5, 1), stop(3, 9, 1)];
    const plan = createRoutePlan({
      id: 1,
      name: 'Move line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 1, tile: { x: 2, y: 1 } },
        { id: 12, stopId: 2, tile: { x: 5, y: 1 } },
      ],
    });
    const { fleet, truck, machines } = fixture(plan, { x: 1, y: 1 }, 0);
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };
    tickVehicle(truck, fleet, machines, world, options);
    tickVehicle(truck, fleet, machines, world, options);
    tickVehicle(truck, fleet, machines, world, options);
    const machine = machines.get(truck.id)!;
    expect(truck.status).toBe('driving');
    expect(truck.tile).toEqual({ x: 1, y: 1 });
    expect(truck.progress).toBeCloseTo(0.44, 5);
    expect(machine.planCount).toBe(1);

    // Retarget the current order from stop A to stop C: the truck keeps its tile and plans again.
    const originalOrders = copyRouteOrders(plan.orders);
    const retargeted = expectOk(updatePlanOrder(plan, 0, { stopId: 3, tile: { x: 9, y: 1 } }));
    fleet.routes[0].orders = retargeted.orders;
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.tile).toEqual({ x: 1, y: 1 });
    expect(truck.path[0]).toEqual({ x: 1, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(machine.planCount).toBe(2);
    expect(machine.currentOrderId).toBe(11);
    let guard = 0;
    while (truck.status !== 'dwelling' && guard++ < 80) tickVehicle(truck, fleet, machines, world, options);
    expect(guard).toBeLessThan(80);
    expect(truck.tile).toEqual({ x: 9, y: 1 });
    expect(truck.status).toBe('dwelling');
    expect(truck.alert).toBeNull();
    expect(machine.planCount).toBe(2);
    // The edit returned a new plan; the previous orders snapshot was never changed.
    expect(originalOrders[0].stopId).toBe(1);
    expect(originalOrders[0].tile).toEqual({ x: 2, y: 1 });
    expect(retargeted.orders[0].stopId).toBe(3);
    expect(retargeted.orders[1]).toEqual(originalOrders[1]);
  });

  test('path replan keeps the truck in place and retries after the road network changes', () => {
    const mapSize = 10;
    const roads = roadLine(mapSize, 1, 9, 1);
    const stopA = stop(1, 9, 1);
    const plan = createRoutePlan({
      id: 1,
      name: 'Long road',
      transport: 'truck',
      orders: [{ id: 11, stopId: 1, tile: { x: 9, y: 1 } }],
    });
    const { fleet, truck, machines } = fixture(plan, { x: 1, y: 1 }, 0);
    const world: TestWorld = { mapSize, roads, stops: [stopA], version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };
    tickVehicle(truck, fleet, machines, world, options); // plan
    for (let i = 0; i < 7; i++) tickVehicle(truck, fleet, machines, world, options); // drive 7 ticks
    // 7 * 0.22 = 1.54 tiles: pathIndex 1, tile x = 2, progress 0.54.
    const machine = machines.get(truck.id)!;
    expect(truck.status).toBe('driving');
    expect(truck.tile).toEqual({ x: 2, y: 1 });
    expect(truck.pathIndex).toBe(1);
    expect(truck.progress).toBeCloseTo(0.54, 5);
    expect(machine.planCount).toBe(1);

    // Version change with the road intact: the handler keeps the leg and the truck keeps driving.
    world.version = 1;
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.tile).toEqual({ x: 2, y: 1 });
    expect(truck.progress).toBeCloseTo(0.76, 5);
    expect(machine.planCount).toBe(1);
    expect(machine.plannedVersion).toBe(1);

    // Remove the road tiles ahead (x = 4..9) and bump the version: the leg is broken.
    for (let x = 4; x <= 9; x++) setRoad(roads, mapSize, x, 1, false);
    world.version = 2;
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.tile).toEqual({ x: 2, y: 1 }); // stays on its tile, not reset to the start
    expect(truck.path).toEqual([]);
    expect(truck.progress).toBe(0);
    expect(truck.alert).toBe('No route to stop 1 at (9,1). Waiting for a road connection.');
    expect(machine.planCount).toBe(2);
    expect(truck.currentOrder).toBe(0);
    expect(truck.lastDir).toEqual({ dx: 1, dy: 0 });

    // No change while waiting: the machine does not call planLeg again.
    tickVehicle(truck, fleet, machines, world, options);
    expect(machine.planCount).toBe(2);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toBe('No route to stop 1 at (9,1). Waiting for a road connection.');

    // A forced replan plans again from the same tile and keeps the waiting alert.
    replanVehicle(truck, fleet, machines, world, options);
    expect(machine.planCount).toBe(3);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.tile).toEqual({ x: 2, y: 1 });
    expect(truck.alert).toBe('No route to stop 1 at (9,1). Waiting for a road connection.');

    // Build a detour: (2,1) -> (2,2)..(9,2) -> (9,1).
    for (let x = 2; x <= 9; x++) setRoad(roads, mapSize, x, 2, true);
    setRoad(roads, mapSize, 9, 1, true);
    world.version = 3;
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.alert).toBeNull();
    expect(machine.planCount).toBe(4);
    expect(truck.path[0]).toEqual({ x: 2, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(truck.path.some((tile) => tile.y === 2)).toBe(true);
    expect(truck.path).not.toContainEqual({ x: 4, y: 1 });
    let guard = 0;
    while (truck.status !== 'dwelling' && guard++ < 120) tickVehicle(truck, fleet, machines, world, options);
    expect(guard).toBeLessThan(120);
    expect(truck.tile).toEqual({ x: 9, y: 1 });
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellTicks).toBe(DWELL);
    expect(truck.path).toEqual([]);
    expect(truck.currentOrder).toBe(0);
    expect(machine.planCount).toBe(4); // no replans while driving the detour
  });

  test('ghost, missing and inactive stops make the vehicle wait until the order or stop is usable', () => {
    const plan = createRoutePlan({
      id: 1,
      name: 'Wait line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 3, tile: { x: 3, y: 1 }, status: 'ghost', ghostTicks: 1 },
        { id: 12, stopId: 4, tile: { x: 4, y: 1 } },
      ],
    });
    const { fleet, truck, machines } = fixture(plan, { x: 0, y: 0 }, 0);
    const world: TestWorld = { mapSize: 8, stops: [], version: 0 };
    const calls: HandlerCalls = { plan: [], drive: [], pathChecks: 0 };
    const options: StateMachineOptions = { handlers: { truck: makeDirectHandler('truck', calls) } };

    tickVehicle(truck, fleet, machines, world, options);
    const machine = machines.get(truck.id)!;
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toBe('Stop removed at (3,1). Waiting for it to be rebuilt.');
    expect(truck.currentOrder).toBe(0);
    expect(machine.currentOrderId).toBe(11);
    expect(machine.planCount).toBe(1);
    expect(truck.path).toEqual([]);

    // Same version, no change: the machine does not plan again.
    tickVehicle(truck, fleet, machines, world, options);
    expect(machine.planCount).toBe(1);

    // The ghost timer on the shared plan runs out: the order becomes invalid and the truck skips it.
    expect(advanceGhostTimers(fleet.routes[0].orders, 1)).toBe(1);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toBe('Stop missing at (4,1). Waiting for a stop.');
    expect(truck.currentOrder).toBe(1);
    expect(machine.currentOrderId).toBe(12);
    expect(machine.planCount).toBe(2);

    // A stop appears at the order tile but is not connected yet.
    world.stops = [{ id: 4, tile: { x: 4, y: 1 }, entryTile: { x: 4, y: 1 }, active: false }];
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toBe('Stop 4 is not connected. Waiting for it to open.');
    expect(machine.planCount).toBe(3);
    tickVehicle(truck, fleet, machines, world, options);
    expect(machine.planCount).toBe(3);

    // The stop opens (even without a version bump): the truck plans its leg and starts driving.
    world.stops = [{ id: 4, tile: { x: 3 + 1, y: 1 }, entryTile: { x: 4, y: 1 }, active: true }];
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.alert).toBeNull();
    expect(machine.planCount).toBe(4);
    expect(truck.path[0]).toEqual({ x: 0, y: 0 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 4, y: 1 });

    // Mark that order invalid while driving: no valid order is left.
    const invalidated = expectOk(updatePlanOrder(fleet.routes[0], 1, { status: 'invalid' }));
    fleet.routes[0].orders = invalidated.orders;
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBe(ALL_ORDERS_INVALID_ALERT);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.path).toEqual([]);
    expect(machine.currentOrderId).toBeNull();
    expect(machine.planCount).toBe(4);
  });

  test('stop service controls dwell timing, full load waits with zero ticks, and counters follow trips', () => {
    const mapSize = 8;
    const roads = roadLine(mapSize, 1, 4, 1);
    const stops = [stop(1, 2, 1), stop(2, 4, 1)];
    const plan = createRoutePlan({
      id: 1,
      name: 'Load line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 1, tile: { x: 2, y: 1 }, load: 'full' },
        { id: 12, stopId: 2, tile: { x: 4, y: 1 } },
      ],
    });
    const fleet = createFleetState();
    fleet.routes.push(plan);
    let next = 500;
    const truck = addVehicle(
      fleet,
      {
        name: 'Loaded truck',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 1,
        tile: { x: 1, y: 1 },
        currentOrder: 0,
        units: [{ typeId: 'small_truck', cargo: { typeId: 'grain', amount: 2 } }],
      },
      () => next++,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    let dwellCalls = 0;
    let arrivals = 0;
    const options: StateMachineOptions = {
      handlers: DEFAULT_MOVEMENT_HANDLERS,
      stopService: {
        arrive(request) {
          arrivals++;
          if (request.stop.id === 1) {
            return { dwellTicks: 0, dwellReason: 'fullLoad', alert: 'Waiting for a full load.' };
          }
          return { dwellTicks: 2, dwellReason: 'dwell' };
        },
        dwell(request) {
          if (request.stop.id !== 1) return undefined;
          dwellCalls++;
          if (dwellCalls >= 3) return { leave: true, alert: null };
          return undefined;
        },
      },
    };

    tickVehicle(truck, fleet, machines, world, options); // plan
    let guard = 0;
    while (truck.status !== 'dwelling' && guard++ < 20) tickVehicle(truck, fleet, machines, world, options);
    expect(guard).toBeLessThan(20);
    expect(arrivals).toBe(1);
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual({ x: 2, y: 1 });
    expect(truck.dwellTicks).toBe(0);
    expect(truck.dwellReason).toBe('fullLoad');
    expect(truck.alert).toBe('Waiting for a full load.');
    expect(truck.tripDistance).toBe(1);
    expect(truck.tripTicks).toBe(6);
    expect(truck.ticksActive).toBe(6);

    // Full load dwell ticks are not trip ticks, and the truck waits with zero dwell ticks.
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellReason).toBe('fullLoad');
    expect(truck.dwellTicks).toBe(0);
    expect(truck.tripTicks).toBe(6);
    expect(truck.ticksActive).toBe(7);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('dwelling');
    expect(dwellCalls).toBe(2);
    expect(truck.ticksActive).toBe(8);
    expect(truck.tripTicks).toBe(6);

    // The third dwell call ends the wait: the truck leaves for the next order.
    tickVehicle(truck, fleet, machines, world, options);
    expect(dwellCalls).toBe(3);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(1);
    expect(truck.dwellTicks).toBe(0);
    expect(truck.dwellReason).toBeNull();
    expect(truck.alert).toBeNull();
    expect(truck.path[0]).toEqual({ x: 2, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 4, y: 1 });
    expect(truck.ticksActive).toBe(9);
    expect(truck.tripTicks).toBe(6);

    // Arriving at the second stop uses the service dwell timing (2 ticks).
    guard = 0;
    while (truck.status !== 'dwelling' && guard++ < 20) tickVehicle(truck, fleet, machines, world, options);
    expect(guard).toBeLessThan(20);
    expect(arrivals).toBe(2);
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual({ x: 4, y: 1 });
    expect(truck.currentOrder).toBe(1);
    expect(truck.dwellTicks).toBe(2);
    expect(truck.dwellReason).toBe('dwell');
    expect(truck.tripDistance).toBe(3);
    expect(truck.tripTicks).toBe(16);
    expect(truck.ticksActive).toBe(19);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.dwellTicks).toBe(1);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.dwellTicks).toBe(0);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 2, y: 1 });
  });

  test('each transport calls its own movement handler; missing handlers and mismatched routes alert', () => {
    const mapSize = 8;
    const stops = [stop(1, 1, 1), { id: 2, tile: { x: 4, y: 3 }, entryTile: { x: 4, y: 3 } }];
    const fleet = createFleetState();
    const routes: RoutePlan[] = [
      createRoutePlan({
        id: 1,
        name: 'Rail line',
        transport: 'train',
        orders: [
          { id: 11, stopId: 1, tile: { x: 1, y: 1 } },
          { id: 12, stopId: 2, tile: { x: 4, y: 3 } },
        ],
      }),
      createRoutePlan({ id: 2, name: 'Air line', transport: 'plane', orders: [{ id: 21, stopId: 1, tile: { x: 1, y: 1 } }] }),
      createRoutePlan({ id: 3, name: 'Sea line', transport: 'boat', orders: [{ id: 31, stopId: 1, tile: { x: 1, y: 1 } }] }),
      createRoutePlan({ id: 4, name: 'Road line', transport: 'truck', orders: [{ id: 41, stopId: 1, tile: { x: 1, y: 1 } }] }),
    ];
    fleet.routes.push(...routes);
    let next = 500;
    const nextId = () => next++;
    const train = addVehicle(fleet, { name: 'Train', transport: 'train', typeId: 'steam_loco', routeId: 1, tile: { x: 0, y: 0 }, currentOrder: 0 }, nextId);
    const plane = addVehicle(fleet, { name: 'Plane', transport: 'plane', typeId: 'crop_duster', routeId: 2, tile: { x: 0, y: 0 }, currentOrder: 0 }, nextId);
    const boat = addVehicle(fleet, { name: 'Boat', transport: 'boat', typeId: 'river_barge', routeId: 3, tile: { x: 0, y: 0 }, currentOrder: 0 }, nextId);
    const truck = addVehicle(fleet, { name: 'Truck', transport: 'truck', typeId: 'small_truck', routeId: 4, tile: { x: 0, y: 0 }, currentOrder: 0 }, nextId);
    const strayPlane = addVehicle(fleet, { name: 'Stray plane', transport: 'plane', typeId: 'crop_duster', routeId: 1, tile: { x: 6, y: 6 }, currentOrder: 0 }, nextId);
    const noRoute = addVehicle(fleet, { name: 'No route', transport: 'boat', typeId: 'river_barge', tile: { x: 2, y: 2 } }, nextId);
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, stops, version: 0 };
    const calls: HandlerCalls = { plan: [], drive: [], pathChecks: 0 };
    const options: StateMachineOptions = {
      handlers: {
        train: makeDirectHandler('train', calls),
        plane: makeDirectHandler('plane', calls),
        boat: makeDirectHandler('boat', calls),
      },
    };
    const active = [train, plane, boat, truck];
    tickFleet(active, fleet, machines, world, options);
    expect(calls.plan.slice().sort()).toEqual(['boat', 'plane', 'train']);
    expect(train.status).toBe('driving');
    expect(plane.status).toBe('driving');
    expect(boat.status).toBe('driving');
    expect(train.path[0]).toEqual({ x: 0, y: 0 });
    expect(train.path[train.path.length - 1]).toEqual({ x: 1, y: 1 });
    expect(plane.tile).toEqual({ x: 0, y: 0 });
    expect(boat.tile).toEqual({ x: 0, y: 0 });
    expect(machines.get(train.id)!.currentOrderId).toBe(11);
    // The truck has no handler: it stops with an alert instead of throwing.
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBe('No movement handler for truck.');
    expect(truck.currentOrder).toBe(0);
    expect(truck.path).toEqual([]);
    expect(machines.get(truck.id)!.planCount).toBe(0);

    let guard = 0;
    while ([train, plane, boat].some((v) => v.status !== 'dwelling') && guard++ < 20) {
      tickFleet(active, fleet, machines, world, options);
    }
    expect(guard).toBeLessThan(20);
    for (const vehicle of [train, plane, boat]) {
      expect(vehicle.status).toBe('dwelling');
      expect(vehicle.tile).toEqual({ x: 1, y: 1 });
      expect(vehicle.dwellTicks).toBe(DWELL);
      expect(vehicle.alert).toBeNull();
    }
    expect(calls.drive).toContain('train');
    expect(calls.drive).toContain('plane');
    expect(calls.drive).toContain('boat');
    expect(calls.drive).not.toContain('truck');
    expect(calls.plan).toHaveLength(3);

    // The truck keeps the same alert on later ticks without a handler.
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBe('No movement handler for truck.');
    expect(truck.path).toEqual([]);

    // A plane assigned to a train route is stopped with a clear alert.
    tickVehicle(strayPlane, fleet, machines, world, options);
    expect(strayPlane.status).toBe('idle');
    expect(strayPlane.alert).toBe('Route Rail line is a train route, not a plane route.');
    expect(strayPlane.currentOrder).toBe(-1);
    expect(strayPlane.path).toEqual([]);

    // A vehicle with no route stays idle; a missing route id is reported.
    tickVehicle(noRoute, fleet, machines, world, options);
    expect(noRoute.status).toBe('idle');
    expect(noRoute.alert).toBeNull();
    noRoute.routeId = 999;
    tickVehicle(noRoute, fleet, machines, world, options);
    expect(noRoute.status).toBe('idle');
    expect(noRoute.alert).toBe('Route 999 is missing.');
    expect(calls.plan).toHaveLength(3);
  });

  test('handler failures and invalid results give waiting alerts without throwing', () => {
    const world: TestWorld = { mapSize: 8, stops: [stop(1, 2, 1)], version: 0 };
    const scenario = (handler: MovementHandler) => {
      const plan = createRoutePlan({
        id: 1,
        name: 'Test line',
        transport: 'truck',
        orders: [{ id: 11, stopId: 1, tile: { x: 2, y: 1 } }],
      });
      const { fleet, truck, machines } = fixture(plan, { x: 1, y: 1 }, 0);
      tickVehicle(truck, fleet, machines, world, { handlers: { truck: handler } });
      return { fleet, truck, machines, machine: machines.get(truck.id)! };
    };
    const okHandler = (overrides: Partial<MovementHandler>): MovementHandler => ({
      transport: 'truck',
      planLeg: (request) => ({ ok: true, path: manhattanPath(request.vehicle.tile, request.stop.entryTile) }),
      drive: (request) => advanceAlongPath(request, 1),
      ...overrides,
    });

    const badStart = scenario(okHandler({ planLeg: () => ({ ok: true, path: [{ x: 3, y: 1 }, { x: 2, y: 1 }] }) }));
    expect(badStart.truck.status).toBe('waitingForRoute');
    expect(badStart.truck.alert).toBe('Movement handler returned a path that does not start at the vehicle tile.');
    expect(badStart.truck.path).toEqual([]);
    expect(badStart.machine.planCount).toBe(1);

    const throwsPlan = scenario(okHandler({ planLeg: () => { throw new Error('boom'); } }));
    expect(throwsPlan.truck.status).toBe('waitingForRoute');
    expect(throwsPlan.truck.alert).toBe('Movement handler for truck failed: boom');

    const emptyPath = scenario(okHandler({ planLeg: () => ({ ok: true, path: [] }) }));
    expect(emptyPath.truck.alert).toBe('Movement handler for truck returned an invalid path.');

    const nullResult = scenario(okHandler({ planLeg: () => null as unknown as PlanLegResult }));
    expect(nullResult.truck.alert).toBe('Movement handler for truck returned an invalid plan result.');

    const badTile = scenario(okHandler({ planLeg: () => ({ ok: true, path: [{ x: 1, y: 1 }, { x: 1.5, y: 1 }] }) }));
    expect(badTile.truck.alert).toBe('Movement handler for truck returned an invalid path.');

    const noAlert = scenario(okHandler({ planLeg: () => ({ ok: false, alert: null }) }));
    expect(noAlert.truck.status).toBe('waitingForRoute');
    expect(noAlert.truck.alert).toBe('No route to stop 1 at (2,1). Waiting for a route.');

    const ownAlert = scenario(okHandler({ planLeg: () => ({ ok: false, alert: 'Bridge is up.' }) }));
    expect(ownAlert.truck.alert).toBe('Bridge is up.');

    // Drive failures.
    const driveScenario = (handler: MovementHandler) => {
      const plan = createRoutePlan({
        id: 1,
        name: 'Test line',
        transport: 'truck',
        orders: [{ id: 11, stopId: 1, tile: { x: 2, y: 1 } }],
      });
      const { fleet, truck, machines } = fixture(plan, { x: 1, y: 1 }, 0);
      const options: StateMachineOptions = { handlers: { truck: handler } };
      tickVehicle(truck, fleet, machines, world, options);
      tickVehicle(truck, fleet, machines, world, options);
      return { truck, machine: machines.get(truck.id)! };
    };
    const badDrive = driveScenario(okHandler({ drive: (request) => ({ ...advanceAlongPath(request, 1), progress: 1.5 }) }));
    expect(badDrive.truck.status).toBe('waitingForRoute');
    expect(badDrive.truck.alert).toBe('Movement handler for truck returned an invalid drive step.');
    expect(badDrive.truck.path).toEqual([]);
    const pastEnd = driveScenario(okHandler({ drive: (request) => ({ ...advanceAlongPath(request, 1), pathIndex: 9 }) }));
    expect(pastEnd.truck.status).toBe('waitingForRoute');
    expect(pastEnd.truck.alert).toBe('Movement handler for truck returned an invalid drive step.');
    const throwsDrive = driveScenario(okHandler({ drive: () => { throw new Error('drive broke'); } }));
    expect(throwsDrive.truck.status).toBe('waitingForRoute');
    expect(throwsDrive.truck.alert).toBe('Movement handler for truck failed: drive broke');

    // A throwing isPathUsable check on a version change falls back to a fresh plan.
    const plan = createRoutePlan({
      id: 1,
      name: 'Version line',
      transport: 'truck',
      orders: [{ id: 11, stopId: 1, tile: { x: 2, y: 1 } }],
    });
    const { fleet, truck, machines } = fixture(plan, { x: 1, y: 1 }, 0);
    let plans = 0;
    const throwingCheck: MovementHandler = {
      transport: 'truck',
      planLeg: (request) => {
        plans++;
        return { ok: true, path: manhattanPath(request.vehicle.tile, request.stop.entryTile) };
      },
      drive: (request) => advanceAlongPath(request, 0.5),
      isPathUsable: () => { throw new Error('check broke'); },
    };
    const versionWorld: TestWorld = { mapSize: 8, stops: [stop(1, 2, 1)], version: 0 };
    tickVehicle(truck, fleet, machines, versionWorld, { handlers: { truck: throwingCheck } });
    tickVehicle(truck, fleet, machines, versionWorld, { handlers: { truck: throwingCheck } });
    expect(truck.status).toBe('driving');
    versionWorld.version = 1;
    tickVehicle(truck, fleet, machines, versionWorld, { handlers: { truck: throwingCheck } });
    expect(truck.status).toBe('driving');
    expect(truck.alert).toBeNull();
    expect(plans).toBe(2);
    expect(machines.get(truck.id)!.planCount).toBe(2);

    // The built-in truck handler reports a missing road network.
    const noRoadsPlan = createRoutePlan({
      id: 1,
      name: 'No roads',
      transport: 'truck',
      orders: [{ id: 11, stopId: 1, tile: { x: 2, y: 1 } }],
    });
    const noRoads = fixture(noRoadsPlan, { x: 1, y: 1 }, 0);
    tickVehicle(noRoads.truck, noRoads.fleet, noRoads.machines, world, { handlers: { truck: createTruckMovementHandler() } });
    expect(noRoads.truck.status).toBe('waitingForRoute');
    expect(noRoads.truck.alert).toBe('Road network is not available.');

    // Paused vehicles are not moved or counted by the route state machine.
    const pausedPlan = createRoutePlan({
      id: 1,
      name: 'Pause line',
      transport: 'truck',
      orders: [{ id: 11, stopId: 1, tile: { x: 2, y: 1 } }],
    });
    const paused = fixture(pausedPlan, { x: 1, y: 1 }, 0);
    paused.truck.status = 'paused';
    const activeBefore = paused.truck.ticksActive;
    tickVehicle(paused.truck, paused.fleet, paused.machines, world, { handlers: { truck: createTruckMovementHandler() } });
    expect(paused.truck.status).toBe('paused');
    expect(paused.truck.ticksActive).toBe(activeBefore);
    expect(paused.machines.size).toBe(0);
  });

  test('switching a driving truck to another route drops the old leg and serves the new stop', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 10, 1);
    const stops = [stop(20, 5, 1), stop(21, 9, 1)];
    const routeA = createRoutePlan({
      id: 10,
      name: 'First line',
      transport: 'truck',
      orders: [{ id: 11, stopId: 20, tile: { x: 5, y: 1 } }],
    });
    const routeB = createRoutePlan({
      id: 12,
      name: 'Second line',
      transport: 'truck',
      orders: [{ id: 13, stopId: 21, tile: { x: 9, y: 1 } }],
    });
    const fleet = createFleetState();
    fleet.routes.push(routeA, routeB);
    addFleetStop(fleet, 20, { x: 5, y: 1 });
    addFleetStop(fleet, 21, { x: 9, y: 1 });
    let next = 500;
    const truck = addVehicle(
      fleet,
      { name: 'Switcher', transport: 'truck', typeId: 'small_truck', routeId: 10, tile: { x: 1, y: 1 }, currentOrder: 0 },
      () => next++,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };
    tickVehicle(truck, fleet, machines, world, options);
    for (let i = 0; i < 7; i++) tickVehicle(truck, fleet, machines, world, options);
    const machine = machines.get(truck.id)!;
    expect(truck.status).toBe('driving');
    expect(truck.tile).toEqual({ x: 2, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 5, y: 1 });
    expect(machine.planCount).toBe(1);

    // Reassign the truck to route B while it is driving toward A: it must not finish the old leg
    // or dwell at A. It keeps its tile and plans a new leg to B's stop.
    truck.routeId = 12;
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.tile).toEqual({ x: 2, y: 1 });
    expect(truck.currentOrder).toBe(0);
    expect(machine.currentOrderId).toBe(13);
    expect(machine.planCount).toBe(2);
    expect(truck.path[0]).toEqual({ x: 2, y: 1 });
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(truck.path[truck.path.length - 1]).not.toEqual({ x: 5, y: 1 });

    let guard = 0;
    while (truck.status !== 'dwelling' && guard++ < 80) tickVehicle(truck, fleet, machines, world, options);
    expect(guard).toBeLessThan(80);
    expect(truck.tile).toEqual({ x: 9, y: 1 });
    expect(truck.status).toBe('dwelling');
    expect(machine.currentOrderId).toBe(13);
    expect(machine.planCount).toBe(2);
    expect(validateFleetState(fleet, mapSize)).not.toBeNull();
  });

  test('setVehicleOrderIndex retargets a vehicle to another order index on its plan', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 10, 1);
    const stops = [stop(1, 2, 1), stop(2, 9, 1)];
    const plan = createRoutePlan({
      id: 1,
      name: 'Retarget line',
      transport: 'truck',
      orders: [
        { id: 11, stopId: 1, tile: { x: 2, y: 1 } },
        { id: 12, stopId: 2, tile: { x: 9, y: 1 } },
      ],
    });
    const { fleet, truck, machines } = fixture(plan, { x: 1, y: 1 }, 0);
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };
    tickVehicle(truck, fleet, machines, world, options);
    const machine = machines.get(truck.id)!;
    expect(truck.status).toBe('driving');
    expect(machine.currentOrderId).toBe(11);
    expect(machine.planCount).toBe(1);

    // Retarget to order index 1 (order 12, stop B).
    setVehicleOrderIndex(truck, machines, 1);
    expect(truck.status).toBe('idle');
    expect(truck.currentOrder).toBe(1);
    expect(truck.path).toEqual([]);
    expect(truck.alert).toBeNull();
    expect(machine.currentOrderId).toBeNull();
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(1);
    expect(machine.currentOrderId).toBe(12);
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 9, y: 1 });
    expect(machine.planCount).toBe(2);

    // Index -1 lets the next tick resolve the first valid order again.
    setVehicleOrderIndex(truck, machines, -1);
    expect(truck.status).toBe('idle');
    expect(truck.currentOrder).toBe(-1);
    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(machine.currentOrderId).toBe(11);
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 2, y: 1 });
    expect(machine.planCount).toBe(3);

    expect(() => setVehicleOrderIndex(truck, machines, -2)).toThrow('Order index must be an integer >= -1.');
    expect(() => setVehicleOrderIndex(truck, machines, 1.5)).toThrow('Order index must be an integer >= -1.');
  });

  test('built-in truck handler uses the vehicle type speed including stage 2 trucks', () => {
    const mapSize = 8;
    const roads = roadLine(mapSize, 1, 5, 1);
    const stops = [stop(1, 5, 1)];
    const plan = createRoutePlan({
      id: 1,
      name: 'Stage 2 line',
      transport: 'truck',
      orders: [{ id: 11, stopId: 1, tile: { x: 5, y: 1 } }],
    });
    const fleet = createFleetState();
    fleet.routes.push(plan);
    let next = 500;
    const truck = addVehicle(
      fleet,
      { name: 'Yard tractor', transport: 'truck', typeId: 'yard_tractor', routeId: 1, tile: { x: 1, y: 1 }, currentOrder: 0 },
      () => next++,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const options: StateMachineOptions = { handlers: DEFAULT_MOVEMENT_HANDLERS };
    tickVehicle(truck, fleet, machines, world, options); // plan
    tickVehicle(truck, fleet, machines, world, options); // one drive tick at 1.7 tiles/s, 10 ticks/s
    expect(truck.status).toBe('driving');
    expect(truck.progress).toBeCloseTo(0.17, 5);
    expect(truck.tile).toEqual({ x: 1, y: 1 });
    expect(truck.path).toHaveLength(5);
  });

  test('a depot order drives to the depot and parks without stop service or advancing', () => {
    const mapSize = 12;
    const roads = roadLine(mapSize, 1, 7, 1);
    const stops = [stop(30, 5, 1), stop(31, 7, 1)];
    const plan = createRoutePlan({
      id: 20,
      name: 'Depot line',
      transport: 'truck',
      orders: [
        { id: 40, stopId: 30, tile: { x: 4, y: 1 }, target: 'depot' },
        { id: 41, stopId: 31, tile: { x: 7, y: 1 } },
      ],
    });
    expect(plan.orders[0]).toMatchObject({ target: 'depot', load: 'noLoad' });
    const fleet = createFleetState();
    fleet.routes.push(plan);
    let next = 500;
    const truck = addVehicle(
      fleet,
      {
        name: 'Depot truck',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 20,
        tile: { x: 1, y: 1 },
        currentOrder: 0,
      },
      () => next++,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    let arrivals = 0;
    let dwells = 0;
    const options: StateMachineOptions = {
      handlers: DEFAULT_MOVEMENT_HANDLERS,
      stopService: {
        arrive() {
          arrivals++;
          return { dwellTicks: 12, dwellReason: 'dwell' as const };
        },
        dwell() {
          dwells++;
          return { leave: true };
        },
      },
    };

    tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('driving');
    expect(truck.path[truck.path.length - 1]).toEqual({ x: 5, y: 1 });
    let guard = 0;
    while (truck.status === 'driving' && guard++ < 100) {
      tickVehicle(truck, fleet, machines, world, options);
    }
    expect(guard).toBeLessThan(100);
    expect(truck.status).toBe('idle');
    expect(truck.tile).toEqual({ x: 5, y: 1 });
    expect(truck.currentOrder).toBe(0);
    expect(truck.path).toEqual([]);
    expect(truck.dwellTicks).toBe(0);
    expect(truck.dwellReason).toBeNull();
    expect(truck.alert).toBeNull();
    expect(arrivals).toBe(0);
    expect(dwells).toBe(0);

    // The vehicle stays parked at the depot order instead of replaying or advancing it.
    const machine = machines.get(truck.id)!;
    const planCount = machine.planCount;
    for (let i = 0; i < 5; i++) tickVehicle(truck, fleet, machines, world, options);
    expect(truck.status).toBe('idle');
    expect(truck.tile).toEqual({ x: 5, y: 1 });
    expect(truck.currentOrder).toBe(0);
    expect(truck.path).toEqual([]);
    expect(machine.currentOrderId).toBe(40);
    expect(machine.planCount).toBe(planCount);
    expect(truck.ticksActive).toBeGreaterThan(0);
  });

  test('skipAlways passes a stop without stop service or dwell, noUnload still uses service', () => {
    const mapSize = 10;
    const roads = roadLine(mapSize, 1, 7, 1);
    const stops = [stop(1, 2, 1), stop(2, 4, 1), stop(3, 6, 1)];
    const plan = createRoutePlan({
      id: 21,
      name: 'Skip line',
      transport: 'truck',
      orders: [
        { id: 50, stopId: 1, tile: { x: 2, y: 1 }, load: 'skipAlways' },
        { id: 51, stopId: 2, tile: { x: 4, y: 1 }, load: 'noUnload' },
        { id: 52, stopId: 3, tile: { x: 6, y: 1 }, load: 'noLoad' },
      ],
    });
    const fleet = createFleetState();
    fleet.routes.push(plan);
    let next = 500;
    const truck = addVehicle(
      fleet,
      {
        name: 'Skip truck',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 21,
        tile: { x: 1, y: 1 },
        currentOrder: 0,
      },
      () => next++,
    );
    const machines = createMachineStore();
    const world: TestWorld = { mapSize, roads, stops, version: 0 };
    const arrivals: number[] = [];
    const dwells: number[] = [];
    const options: StateMachineOptions = {
      handlers: DEFAULT_MOVEMENT_HANDLERS,
      stopService: {
        arrive(request) {
          arrivals.push(request.stop.id);
          return { dwellTicks: 3, dwellReason: 'dwell' };
        },
        dwell(request) {
          dwells.push(request.stop.id);
          return undefined;
        },
      },
    };

    // The first order is skipAlways: the truck advances at the stop with no service or dwell.
    let guard = 0;
    while ((truck.currentOrder !== 1 || truck.status !== 'driving') && guard++ < 40) {
      tickVehicle(truck, fleet, machines, world, options);
    }
    expect(guard).toBeLessThan(40);
    expect(arrivals).toEqual([]);
    expect(dwells).toEqual([]);
    expect(truck.currentOrder).toBe(1);
    expect(truck.status).toBe('driving');
    expect(truck.dwellTicks).toBe(0);
    expect(truck.tile).toEqual({ x: 2, y: 1 });

    // The second order is noUnload: it still reaches stop service and dwells normally.
    guard = 0;
    while (!arrivals.includes(2) && guard++ < 40) {
      tickVehicle(truck, fleet, machines, world, options);
    }
    expect(guard).toBeLessThan(40);
    expect(arrivals).toEqual([2]);
    expect(truck.currentOrder).toBe(1);
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellTicks).toBe(3);
  });

  test('plan and state machine modules are plain TypeScript and do not import Three.js or render code', () => {
    for (const file of ['../../../src/sim/routes/plans.ts', '../../../src/sim/fleet/stateMachine.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).not.toMatch(/from\s+['"]three/);
      expect(source).not.toMatch(/import\s*\(\s*['"]three/);
      expect(source).not.toMatch(/from\s+['"][^'"]*\/render\//);
    }
  });
});
