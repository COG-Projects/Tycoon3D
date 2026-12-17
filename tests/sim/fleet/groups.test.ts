import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createFleetState, validateFleetState } from '../../../src/sim/fleet/state';
import {
  addGroupOrder,
  addRouteToGroup,
  addVehicleToGroup,
  createGroup,
  getGroup,
  getGroupRoutes,
  getGroupTransportKinds,
  getGroupVehicles,
  moveGroupOrder,
  reconcileGroupVehicles,
  removeGroup,
  removeGroupOrder,
  removeRouteFromGroup,
  removeVehicleFromGroup,
  renameGroup,
  setGroupColor,
  shareGroupOrders,
  shareGroupOrdersFromRoute,
  stopGroupSharing,
  updateGroupOrder,
  type CreateGroupInput,
  type GroupActionResult,
} from '../../../src/sim/fleet/groups';
import { getEffectiveOrders, getEffectiveOrdersForVehicle } from '../../../src/sim/routes/plans';
import {
  addSharedOrder,
  cloneOrdersWithNewIds,
  collectSharedOrderIds,
  copyRouteGroup,
  getSharedOrders,
  isValidRouteGroup,
  moveSharedOrder,
  removeSharedOrder,
  shareOrders,
  stopSharingOrders,
  updateSharedOrder,
  validateRouteGroup,
  type GroupOrdersEditResult,
} from '../../../src/sim/routes/groups';
import type { FleetState, Stop, StopKind, TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import type { Route, RouteGroup, RouteOrder } from '../../../src/sim/routes/types';

// --- Helpers ---

function counter(start = 10000): () => number {
  let next = start;
  return () => next++;
}

function makeOrder(
  id: number,
  stopId: number,
  tile: { x: number; y: number },
  extra: Partial<RouteOrder> = {},
): RouteOrder {
  return {
    id,
    stopId,
    tile: { x: tile.x, y: tile.y },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
    ...extra,
  };
}

function makeStop(id: number, kind: StopKind, x: number, y: number): Stop {
  return {
    id,
    kind,
    name: `Stop ${id}`,
    tile: { x, y },
    orientation: 0,
    tiles: [{ x, y }],
    bays: 1,
    industryId: null,
  };
}

function makeRoute(
  id: number,
  name: string,
  transport: TransportKind,
  orders: RouteOrder[],
): Route {
  return { id, name, transport, orders, groupId: null };
}

function makeVehicle(
  id: number,
  transport: TransportKind,
  routeId: number | null,
  currentOrder: number,
  groupId: number | null = null,
): VehicleState {
  return {
    id,
    name: `${transport} ${id}`,
    transport,
    typeId: `${transport}_type`,
    units: [
      {
        id: id * 10 + 1,
        typeId: `${transport}_type`,
        condition: 1,
        mileage: 0,
        ageTicks: 0,
        cargo: null,
      },
    ],
    routeId,
    groupId,
    tile: { x: 0, y: 0 },
    lastDir: { dx: 0, dy: 0 },
    currentOrder,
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
  };
}

// Fleet with truck, train and plane routes, five vehicles of four transport kinds and five stops.
// Route 201 (truck): orders 301 -> stop 101, 302 -> stop 102.
// Route 202 (train): orders 311 -> stop 103, 312 -> stop 101.
// Route 203 (plane): order 321 -> stop 105.
// Vehicles: 401 truck route 201 order 0; 402 truck route 201 order 1; 403 train route 202 order 0;
// 404 plane route 203 order 0; 405 boat with no route.
function makeFleet(): FleetState {
  const fleet = createFleetState();
  fleet.stops.push(
    makeStop(101, 'truck_stop', 1, 1),
    makeStop(102, 'truck_stop', 4, 1),
    makeStop(103, 'rail_station', 7, 2),
    makeStop(104, 'dock', 9, 5),
    makeStop(105, 'airport', 12, 6),
  );
  fleet.routes.push(
    makeRoute(201, 'Truck Line', 'truck', [
      makeOrder(301, 101, { x: 1, y: 1 }),
      makeOrder(302, 102, { x: 4, y: 1 }, { load: 'full' }),
    ]),
    makeRoute(202, 'Rail Line', 'train', [
      makeOrder(311, 103, { x: 7, y: 2 }),
      makeOrder(312, 101, { x: 1, y: 1 }, { load: 'transfer', cargoId: 'grain' }),
    ]),
    makeRoute(203, 'Air Link', 'plane', [makeOrder(321, 105, { x: 12, y: 6 })]),
  );
  fleet.vehicles.push(
    makeVehicle(401, 'truck', 201, 0),
    makeVehicle(402, 'truck', 201, 1),
    makeVehicle(403, 'train', 202, 0),
    makeVehicle(404, 'plane', 203, 0),
    makeVehicle(405, 'boat', null, -1),
  );
  return fleet;
}

function baseGroup(overrides: Partial<RouteGroup> = {}): RouteGroup {
  return {
    id: 5,
    name: 'Convoy',
    routeIds: [1],
    vehicleIds: [2],
    sharedOrders: null,
    color: null,
    ...overrides,
  };
}

function groupResult(result: GroupActionResult): RouteGroup {
  if (!result.ok) throw new Error(`Expected a group: ${result.errors.join(' ')}`);
  return result.group;
}

function pureGroup(result: GroupOrdersEditResult): RouteGroup {
  if (!result.ok) throw new Error(`Expected a group: ${result.errors.join(' ')}`);
  return result.group;
}

function expectFailure(result: unknown, fragment: string): void {
  const failure = result as { ok: boolean; errors?: string[] };
  expect(failure.ok).toBe(false);
  expect(Array.isArray(failure.errors)).toBe(true);
  expect((failure.errors ?? []).join(' ')).toContain(fragment);
}

function orderIds(orders: readonly RouteOrder[]): number[] {
  return orders.map((order) => order.id);
}

function withoutIds(orders: readonly RouteOrder[]): Array<Omit<RouteOrder, 'id'>> {
  return orders.map(({ id: _id, ...rest }) => rest);
}

// --- Route group validation, copies and pure shared order edits ---

describe('route group validation and copies', () => {
  test('validateRouteGroup accepts a complete group and reports every broken field', () => {
    const group = baseGroup({ sharedOrders: [makeOrder(10, 1, { x: 1, y: 1 })] });
    expect(validateRouteGroup(group)).toEqual({ ok: true, errors: [] });
    expect(isValidRouteGroup(group)).toBe(true);
    expect(validateRouteGroup(baseGroup({ color: 0 })).ok).toBe(true);
    expect(validateRouteGroup(baseGroup({ color: 0xffffff })).ok).toBe(true);
    expect(isValidRouteGroup(null)).toBe(false);
    expect(isValidRouteGroup([])).toBe(false);
    expect(validateRouteGroup(null)).toEqual({ ok: false, errors: ['Route group must be an object.'] });
    expect(validateRouteGroup([])).toEqual({ ok: false, errors: ['Route group must be an object.'] });

    const bad = validateRouteGroup({
      id: 0,
      name: '   ',
      routeIds: [1, 1, -2],
      vehicleIds: 'x',
      color: 0x1000000,
      sharedOrders: 'no',
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors).toContain('Route group id must be a positive integer.');
    expect(bad.errors).toContain('Route group name must be a non-empty string.');
    expect(bad.errors).toContain('Route group routeIds must contain positive integer ids.');
    expect(bad.errors).toContain('Route group routeIds has duplicate id 1.');
    expect(bad.errors).toContain('Route group vehicleIds must be a list.');
    expect(bad.errors).toContain('Route group color must be an integer from 0 to 16777215 or null.');
    expect(bad.errors).toContain('Route group sharedOrders must be a list or null.');
    expect(validateRouteGroup(baseGroup({ color: 1.5 })).errors).toContain(
      'Route group color must be an integer from 0 to 16777215 or null.',
    );

    const badShared = validateRouteGroup(
      baseGroup({
        sharedOrders: [
          makeOrder(10, 1, { x: 1, y: 1 }),
          makeOrder(10, 2, { x: 2, y: 2 }),
          makeOrder(11, 3, { x: 3, y: 3 }, { load: 'wait', waitTicks: 0 }),
          null as unknown as RouteOrder,
        ],
      }),
    );
    expect(badShared.ok).toBe(false);
    expect(badShared.errors).toContain('Duplicate shared order id 10.');
    expect(badShared.errors).toContain('Shared order 2: Order wait order needs positive waitTicks.');
    expect(badShared.errors).toContain('Shared order 3 must be an object.');
  });

  test('copyRouteGroup and getSharedOrders return independent copies', () => {
    const original = baseGroup({
      routeIds: [2, 1],
      vehicleIds: [4, 3],
      color: 0x123456,
      sharedOrders: [makeOrder(10, 1, { x: 1, y: 1 }), makeOrder(11, 2, { x: 2, y: 2 })],
    });
    const copy = copyRouteGroup(original);
    expect(copy).toEqual(original);
    expect(copy).not.toBe(original);
    expect(copy.routeIds).not.toBe(original.routeIds);
    expect(copy.vehicleIds).not.toBe(original.vehicleIds);
    expect(copy.sharedOrders).not.toBe(original.sharedOrders);
    expect(copy.sharedOrders?.[0]).not.toBe(original.sharedOrders?.[0]);
    expect(copy.sharedOrders?.[0].tile).not.toBe(original.sharedOrders?.[0].tile);
    copy.routeIds.push(9);
    copy.vehicleIds.push(9);
    copy.sharedOrders![0].tile.x = 99;
    copy.sharedOrders![0].cargoId = 'milk';
    expect(original.routeIds).toEqual([2, 1]);
    expect(original.vehicleIds).toEqual([4, 3]);
    expect(original.sharedOrders?.[0].tile.x).toBe(1);
    expect(original.sharedOrders?.[0].cargoId).toBeNull();

    const shared = getSharedOrders(original);
    expect(orderIds(shared ?? [])).toEqual([10, 11]);
    shared![0].stopId = 77;
    expect(original.sharedOrders?.[0].stopId).toBe(1);
    expect(collectSharedOrderIds(original)).toEqual([10, 11]);

    const plain = baseGroup();
    expect(getSharedOrders(plain)).toBeNull();
    expect(collectSharedOrderIds(plain)).toEqual([]);
    const plainCopy = copyRouteGroup(plain);
    expect(plainCopy.sharedOrders).toBeNull();
    expect(plainCopy.routeIds).not.toBe(plain.routeIds);
  });

  test('cloneOrdersWithNewIds gives fresh ids and validates orders, allocators and reservations', () => {
    const source = [
      makeOrder(10, 1, { x: 1, y: 1 }, { load: 'wait', waitTicks: 20 }),
      makeOrder(11, 2, { x: 2, y: 2 }, { load: 'load', cargoId: 'grain' }),
    ];
    const cloned = cloneOrdersWithNewIds(source, counter(500));
    expect(cloned.ok).toBe(true);
    if (cloned.ok) {
      expect(orderIds(cloned.orders)).toEqual([500, 501]);
      expect(cloned.orders[0]).toEqual({ ...source[0], id: 500 });
      expect(cloned.orders[1]).toEqual({ ...source[1], id: 501 });
      expect(cloned.orders[0]).not.toBe(source[0]);
      expect(cloned.orders[0].tile).not.toBe(source[0].tile);
      cloned.orders[0].tile.x = 70;
    }
    expect(source[0].tile.x).toBe(1);
    expect(source.map((order) => order.id)).toEqual([10, 11]);

    // Fresh ids may not repeat a source id, a reserved id or an earlier new id.
    expect(cloneOrdersWithNewIds(source, () => 10)).toEqual({
      ok: false,
      errors: ['Id allocator returned an id already in use: 10.'],
    });
    expect(cloneOrdersWithNewIds(source, () => 11, new Set([11]))).toEqual({
      ok: false,
      errors: ['Id allocator returned an id already in use: 11.'],
    });
    expect(cloneOrdersWithNewIds(source, () => 501, new Set([501]))).toEqual({
      ok: false,
      errors: ['Id allocator returned an id already in use: 501.'],
    });
    // An allocator that repeats its own answer fails on the second order.
    expect(cloneOrdersWithNewIds(source, () => 700).ok).toBe(false);
    let calls = 0;
    const repeat = (): number => {
      calls++;
      return 700;
    };
    const repeated = cloneOrdersWithNewIds(source, repeat);
    expect(repeated).toEqual({
      ok: false,
      errors: ['Id allocator returned an id already in use: 700.'],
    });
    expect(calls).toBe(2);

    expect(cloneOrdersWithNewIds(source, undefined)).toEqual({
      ok: false,
      errors: ['Copying orders needs an id allocator.'],
    });
    expect(cloneOrdersWithNewIds('nope', counter(900))).toEqual({
      ok: false,
      errors: ['Orders must be a list.'],
    });
    expect(cloneOrdersWithNewIds(source, () => 0)).toEqual({
      ok: false,
      errors: ['Id allocator must return a positive integer.'],
    });
    expect(cloneOrdersWithNewIds(source, () => Number.NaN).ok).toBe(false);
    const throwing = (): number => {
      throw new Error('no ids left');
    };
    expect(cloneOrdersWithNewIds(source, throwing)).toEqual({ ok: false, errors: ['no ids left'] });
    expect(cloneOrdersWithNewIds([], counter(900))).toEqual({ ok: true, orders: [] });

    const invalid = [
      { ...makeOrder(1, 1, { x: 1, y: 1 }), status: 'bad' } as unknown as RouteOrder,
    ];
    const invalidResult = cloneOrdersWithNewIds(invalid, counter(900));
    expect(invalidResult.ok).toBe(false);
    if (!invalidResult.ok) {
      expect(invalidResult.errors.join(' ')).toContain('Shared order 0: Order status must be active, ghost or invalid.');
    }
  });

  test('shareOrders and stopSharingOrders are pure and validated', () => {
    const orders = [makeOrder(10, 1, { x: 1, y: 1 }), makeOrder(11, 2, { x: 2, y: 2 })];
    const group = baseGroup({ sharedOrders: null });

    const shared = shareOrders(group, orders, counter(900));
    const sharedGroup = pureGroup(shared);
    expect(orderIds(sharedGroup.sharedOrders ?? [])).toEqual([900, 901]);
    expect(sharedGroup.sharedOrders?.[0]).toEqual({ ...orders[0], id: 900 });
    expect(sharedGroup.sharedOrders?.[1]).toEqual({ ...orders[1], id: 901 });
    expect(sharedGroup.sharedOrders?.[0]).not.toBe(orders[0]);
    expect(group.sharedOrders).toBeNull();
    expect(sharedGroup).not.toBe(group);
    expect(sharedGroup.routeIds).not.toBe(group.routeIds);

    expect(shareOrders(sharedGroup, orders, counter(910))).toEqual({
      ok: false,
      errors: ['Group already shares orders.'],
    });
    expectFailure(
      shareOrders(group, [makeOrder(1, 1, { x: 1, y: 1 }, { load: 'wait', waitTicks: 0 })], counter(920)),
      'Shared order 0: Order wait order needs positive waitTicks.',
    );
    expect(shareOrders(group, 'not a list', counter(920))).toEqual({
      ok: false,
      errors: ['Orders must be a list.'],
    });
    expectFailure(shareOrders(group, orders, undefined), 'Copying orders needs an id allocator.');
    expect(shareOrders(group, orders, () => 10)).toEqual({
      ok: false,
      errors: ['Id allocator returned an id already in use: 10.'],
    });
    expect(shareOrders(null, orders, counter(900)).ok).toBe(false);

    const stopped = stopSharingOrders(sharedGroup);
    const stoppedGroup = pureGroup(stopped);
    expect(stoppedGroup.sharedOrders).toBeNull();
    expect(stoppedGroup.id).toBe(sharedGroup.id);
    expect(stoppedGroup.name).toBe(sharedGroup.name);
    expect(stoppedGroup.routeIds).toEqual(sharedGroup.routeIds);
    expect(stoppedGroup.routeIds).not.toBe(sharedGroup.routeIds);
    expect(sharedGroup.sharedOrders).toHaveLength(2);
    expect(stoppedGroup).not.toBe(sharedGroup);
    const plainStopped = pureGroup(stopSharingOrders(group));
    expect(plainStopped.sharedOrders).toBeNull();
    expect(plainStopped).not.toBe(group);
    expect(stopSharingOrders(null).ok).toBe(false);
  });

  test('pure shared order edits add, remove, move and update copies of a sharing group', () => {
    const orders = [makeOrder(10, 1, { x: 1, y: 1 }), makeOrder(11, 2, { x: 2, y: 2 })];
    const sharedGroup = pureGroup(shareOrders(baseGroup({ sharedOrders: null }), orders, counter(900)));
    expect(orderIds(sharedGroup.sharedOrders ?? [])).toEqual([900, 901]);

    // Groups that do not share orders reject every shared order edit.
    const plain = baseGroup({ sharedOrders: null });
    const noShareInput = { stopId: 3, tile: { x: 3, y: 3 } };
    expect(addSharedOrder(plain, noShareInput, 0, counter(1))).toEqual({
      ok: false,
      errors: ['Group does not share orders.'],
    });
    expect(removeSharedOrder(plain, 0)).toEqual({ ok: false, errors: ['Group does not share orders.'] });
    expect(moveSharedOrder(plain, 0, 1)).toEqual({ ok: false, errors: ['Group does not share orders.'] });
    expect(updateSharedOrder(plain, 0, { status: 'ghost' })).toEqual({
      ok: false,
      errors: ['Group does not share orders.'],
    });
    expect(addSharedOrder(baseGroup({ id: 0, sharedOrders: orders }), noShareInput, 0, counter(1)).ok).toBe(false);

    // Add with a new id at an index, and with an explicit id appended.
    const added = addSharedOrder(
      sharedGroup,
      { stopId: 3, tile: { x: 3, y: 3 }, load: 'wait', waitTicks: 12 },
      1,
      counter(950),
    );
    const addedGroup = pureGroup(added);
    expect(orderIds(addedGroup.sharedOrders ?? [])).toEqual([900, 950, 901]);
    expect(addedGroup.sharedOrders?.[1]).toEqual({
      id: 950,
      stopId: 3,
      tile: { x: 3, y: 3 },
      load: 'wait',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 12,
      cargoId: null,
    });
    expect(orderIds(sharedGroup.sharedOrders ?? [])).toEqual([900, 901]);
    expect(addedGroup).not.toBe(sharedGroup);
    const appended = pureGroup(addSharedOrder(sharedGroup, { id: 960, stopId: 3, tile: { x: 3, y: 3 } }));
    expect(orderIds(appended.sharedOrders ?? [])).toEqual([900, 901, 960]);
    expect(addSharedOrder(sharedGroup, { stopId: 3, tile: { x: 3, y: 3 } })).toEqual({
      ok: false,
      errors: ['Adding an order needs an id allocator.'],
    });
    expect(addSharedOrder(sharedGroup, { stopId: 3, tile: { x: 3, y: 3 } }, undefined, () => 0).ok).toBe(false);
    expect(addSharedOrder(sharedGroup, { id: 900, stopId: 3, tile: { x: 3, y: 3 } })).toEqual({
      ok: false,
      errors: ['Duplicate order id 900.'],
    });
    expectFailure(
      addSharedOrder(sharedGroup, { id: 970, stopId: 0, tile: { x: 3, y: 3 } }),
      'Order stopId must be a positive integer.',
    );
    expectFailure(
      addSharedOrder(sharedGroup, { id: 971, stopId: 3, tile: { x: 3, y: 3 } }, 9),
      'Order index 9 is out of range.',
    );
    expectFailure(addSharedOrder(sharedGroup, null, 0, counter(972)), 'Order input must be an object.');

    // Remove and move.
    const removed = pureGroup(removeSharedOrder(sharedGroup, 0));
    expect(orderIds(removed.sharedOrders ?? [])).toEqual([901]);
    expect(removeSharedOrder(sharedGroup, 5)).toEqual({
      ok: false,
      errors: ['Order index 5 is out of range.'],
    });
    expect(removeSharedOrder(sharedGroup, -1).ok).toBe(false);
    const moved = pureGroup(moveSharedOrder(sharedGroup, 0, 1));
    expect(orderIds(moved.sharedOrders ?? [])).toEqual([901, 900]);
    expect(moved.sharedOrders?.[0]).toEqual({ ...orders[1], id: 901 });
    expect(moved.sharedOrders?.[1]).toEqual({ ...orders[0], id: 900 });
    expect(moveSharedOrder(sharedGroup, 0, 2).ok).toBe(false);
    expect(moveSharedOrder(sharedGroup, -1, 0).ok).toBe(false);
    expect(orderIds(sharedGroup.sharedOrders ?? [])).toEqual([900, 901]);

    // Update keeps the order id and validates the merged order.
    const filtered = pureGroup(updateSharedOrder(sharedGroup, 0, { cargoId: 'grain' }));
    expect(filtered.sharedOrders?.[0].id).toBe(900);
    expect(filtered.sharedOrders?.[0].cargoId).toBe('grain');
    expect(filtered.sharedOrders?.[0].load).toBe('load');
    expect(sharedGroup.sharedOrders?.[0].cargoId).toBeNull();
    const waited = pureGroup(updateSharedOrder(sharedGroup, 1, { load: 'wait', waitTicks: 25 }));
    expect(waited.sharedOrders?.[1]).toMatchObject({ id: 901, load: 'wait', waitTicks: 25, cargoId: null });
    expect(waited.sharedOrders?.[0]).toEqual({ ...orders[0], id: 900 });
    expectFailure(updateSharedOrder(sharedGroup, 1, { load: 'wait', waitTicks: 0 }), 'wait order needs positive waitTicks');
    expectFailure(updateSharedOrder(sharedGroup, 0, { waitTicks: 5 }), 'waitTicks must be 0 unless load is wait');
    expectFailure(updateSharedOrder(sharedGroup, 0, { colour: 'red' }), 'unknown field colour');
    expectFailure(updateSharedOrder(sharedGroup, 0, {}), 'needs at least one field');
    expectFailure(updateSharedOrder(sharedGroup, 0, null), 'must be an object');
    expectFailure(updateSharedOrder(sharedGroup, 9, { status: 'ghost' }), 'out of range');
    expect(orderIds(sharedGroup.sharedOrders ?? [])).toEqual([900, 901]);
  });
});

// --- Fleet groups: lifecycle, membership and mixed transport kinds ---

describe('fleet group lifecycle and membership', () => {
  test('createGroup allocates an id, validates input and links members', () => {
    const fleet = makeFleet();
    const result = createGroup(
      fleet,
      { name: '  Chain  ', color: 0x336699, routeIds: [202, 201], vehicleIds: [403, 401] },
      counter(10000),
    );
    const group = groupResult(result);
    expect(group).toEqual({
      id: 10000,
      name: 'Chain',
      routeIds: [201, 202],
      vehicleIds: [401, 403],
      sharedOrders: null,
      color: 0x336699,
    });
    expect(fleet.groups).toEqual([group]);
    expect(fleet.routes.find((route) => route.id === 201)!.groupId).toBe(10000);
    expect(fleet.routes.find((route) => route.id === 202)!.groupId).toBe(10000);
    expect(fleet.routes.find((route) => route.id === 203)!.groupId).toBeNull();
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 401)!.groupId).toBe(10000);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 403)!.groupId).toBe(10000);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 402)!.groupId).toBeNull();
    expect(getGroup(fleet, 10000)).toBe(group);
    expect(getGroup(fleet, 999)).toBeNull();

    const second = groupResult(createGroup(fleet, { name: 'Empty' }, counter(10100)));
    expect(second).toEqual({
      id: 10100,
      name: 'Empty',
      routeIds: [],
      vehicleIds: [],
      sharedOrders: null,
      color: null,
    });
    expect(fleet.groups).toHaveLength(2);

    // Creating a group moves listed members out of their earlier group.
    const third = groupResult(
      createGroup(fleet, { name: 'Moved', routeIds: [202], vehicleIds: [401] }, counter(10200)),
    );
    expect(third.id).toBe(10200);
    expect(third.routeIds).toEqual([202]);
    expect(third.vehicleIds).toEqual([401]);
    expect(fleet.groups.find((entry) => entry.id === 10000)!.routeIds).toEqual([201]);
    expect(fleet.groups.find((entry) => entry.id === 10000)!.vehicleIds).toEqual([403]);
    expect(fleet.routes.find((route) => route.id === 202)!.groupId).toBe(10200);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 401)!.groupId).toBe(10200);
  });

  test('createGroup reports invalid input and allocator problems without changing the fleet', () => {
    const fleet = makeFleet();
    expect(createGroup(fleet, null as unknown as CreateGroupInput, counter(1))).toEqual({
      ok: false,
      errors: ['Group input must be an object.'],
    });
    const bad = createGroup(
      fleet,
      {
        name: ' ',
        color: 0x1000000,
        routeIds: [201, 201, 999],
        vehicleIds: [401, 0, 888],
      } as unknown as CreateGroupInput,
      counter(1),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toContain('Group name must be a non-empty string.');
      expect(bad.errors).toContain('Group color must be an integer from 0 to 16777215 or null.');
      expect(bad.errors).toContain('Group routeIds has duplicate id 201.');
      expect(bad.errors).toContain('Unknown route 999.');
      expect(bad.errors).toContain('Group vehicleIds must contain positive integer ids.');
      expect(bad.errors).toContain('Unknown vehicle 888.');
    }
    const badLists = createGroup(
      fleet,
      { name: 'Bad lists', routeIds: 'x', vehicleIds: {} } as unknown as CreateGroupInput,
      counter(1),
    );
    expect(badLists.ok).toBe(false);
    if (!badLists.ok) {
      expect(badLists.errors).toContain('Group routeIds must be a list.');
      expect(badLists.errors).toContain('Group vehicleIds must be a list.');
    }
    expect(createGroup(fleet, { name: 'Float color', color: 1.5 }, counter(1)).ok).toBe(false);

    expect(createGroup(fleet, { name: 'No ids' })).toEqual({
      ok: false,
      errors: ['Group creation needs an id allocator.'],
    });
    expect(createGroup(fleet, { name: 'Zero id' }, () => 0)).toEqual({
      ok: false,
      errors: ['Id allocator must return a positive integer.'],
    });
    expect(createGroup(fleet, { name: 'Taken id' }, () => 201)).toEqual({
      ok: false,
      errors: ['Id 201 is already used.'],
    });
    const throwing = (): number => {
      throw new Error('boom');
    };
    expect(createGroup(fleet, { name: 'Throws' }, throwing)).toEqual({
      ok: false,
      errors: ['boom'],
    });
    expect(fleet.groups).toHaveLength(0);
    expect(fleet.routes.every((route) => route.groupId === null)).toBe(true);
    expect(fleet.vehicles.every((vehicle) => vehicle.groupId === null)).toBe(true);
  });

  test('groups mix transport kinds and moving or removing members stays in sync', () => {
    const fleet = makeFleet();
    const chain = groupResult(createGroup(fleet, { name: 'Chain' }, counter(10000)));
    const other = groupResult(createGroup(fleet, { name: 'Other' }, counter(10001)));

    expect(groupResult(addRouteToGroup(fleet, chain.id, 201)).routeIds).toEqual([201]);
    expect(groupResult(addRouteToGroup(fleet, chain.id, 202)).routeIds).toEqual([201, 202]);
    expect(groupResult(addVehicleToGroup(fleet, chain.id, 401)).vehicleIds).toEqual([401]);
    expect(groupResult(addVehicleToGroup(fleet, chain.id, 404)).vehicleIds).toEqual([401, 404]);
    expect(groupResult(addVehicleToGroup(fleet, chain.id, 405)).vehicleIds).toEqual([401, 404, 405]);
    // Put the vehicle kinds in non-canonical order: kinds still come back in canonical order.
    expect(getGroupTransportKinds(fleet, chain.id)).toEqual(['truck', 'train', 'plane', 'boat']);
    expect(getGroupRoutes(fleet, chain.id).map((route) => route.id)).toEqual([201, 202]);
    expect(getGroupVehicles(fleet, chain.id).map((vehicle) => vehicle.id)).toEqual([401, 404, 405]);
    expect(getGroupTransportKinds(fleet, other.id)).toEqual([]);
    expect(getGroupTransportKinds(fleet, 999)).toEqual([]);
    expect(getGroupRoutes(fleet, 999)).toEqual([]);
    expect(getGroupVehicles(fleet, 999)).toEqual([]);
    expect(fleet.routes.find((route) => route.id === 201)!.groupId).toBe(chain.id);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 404)!.groupId).toBe(chain.id);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 405)!.groupId).toBe(chain.id);

    // Adding a member again is a no-op that returns the group.
    const againRoute = groupResult(addRouteToGroup(fleet, chain.id, 201));
    expect(againRoute.routeIds).toEqual([201, 202]);
    expect(againRoute.vehicleIds).toEqual([401, 404, 405]);
    expect(groupResult(addVehicleToGroup(fleet, chain.id, 401)).vehicleIds).toEqual([401, 404, 405]);

    // Moving a route or vehicle to another group removes it from the old group.
    expect(groupResult(addRouteToGroup(fleet, other.id, 202)).routeIds).toEqual([202]);
    expect(getGroup(fleet, chain.id)!.routeIds).toEqual([201]);
    expect(fleet.routes.find((route) => route.id === 202)!.groupId).toBe(other.id);
    expect(groupResult(addVehicleToGroup(fleet, other.id, 401)).vehicleIds).toEqual([401]);
    expect(getGroup(fleet, chain.id)!.vehicleIds).toEqual([404, 405]);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 401)!.groupId).toBe(other.id);

    // Removing members detaches them.
    expect(groupResult(removeRouteFromGroup(fleet, other.id, 202)).routeIds).toEqual([]);
    expect(fleet.routes.find((route) => route.id === 202)!.groupId).toBeNull();
    expect(groupResult(removeVehicleFromGroup(fleet, other.id, 401)).vehicleIds).toEqual([]);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 401)!.groupId).toBeNull();
    expect(getGroupTransportKinds(fleet, other.id)).toEqual([]);

    // After moving the train route out, the chain group has the truck route and plane/boat vehicles.
    expect(getGroupTransportKinds(fleet, chain.id)).toEqual(['truck', 'plane', 'boat']);

    expect(removeRouteFromGroup(fleet, other.id, 202)).toEqual({
      ok: false,
      errors: ['Route 202 is not in group 10001.'],
    });
    expect(removeVehicleFromGroup(fleet, other.id, 401)).toEqual({
      ok: false,
      errors: ['Vehicle 401 is not in group 10001.'],
    });
    expect(addRouteToGroup(fleet, 999, 201)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(addRouteToGroup(fleet, chain.id, 999)).toEqual({ ok: false, errors: ['Unknown route 999.'] });
    expect(addVehicleToGroup(fleet, 999, 401)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(addVehicleToGroup(fleet, chain.id, 999)).toEqual({
      ok: false,
      errors: ['Unknown vehicle 999.'],
    });
    expect(removeRouteFromGroup(fleet, 999, 201)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(removeRouteFromGroup(fleet, chain.id, 999)).toEqual({ ok: false, errors: ['Unknown route 999.'] });
    expect(removeVehicleFromGroup(fleet, 999, 401)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(removeVehicleFromGroup(fleet, chain.id, 999)).toEqual({
      ok: false,
      errors: ['Unknown vehicle 999.'],
    });
    expect(removeGroup(fleet, 999)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
  });

  test('renameGroup, setGroupColor and removeGroup detach members', () => {
    const fleet = makeFleet();
    const group = groupResult(
      createGroup(fleet, { name: 'Line', routeIds: [201, 202], vehicleIds: [401, 403] }, counter(10000)),
    );
    expect(groupResult(renameGroup(fleet, group.id, '  Renamed  ')).name).toBe('Renamed');
    expect(group.name).toBe('Renamed');
    expect(renameGroup(fleet, group.id, '')).toEqual({
      ok: false,
      errors: ['Group name must be a non-empty string.'],
    });
    expect(renameGroup(fleet, group.id, 5 as unknown as string)).toEqual({
      ok: false,
      errors: ['Group name must be a non-empty string.'],
    });
    expect(renameGroup(fleet, 999, 'x')).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(groupResult(setGroupColor(fleet, group.id, 0xabcdef)).color).toBe(0xabcdef);
    expect(groupResult(setGroupColor(fleet, group.id, null)).color).toBeNull();
    expect(setGroupColor(fleet, group.id, -1)).toEqual({
      ok: false,
      errors: ['Group color must be an integer from 0 to 16777215 or null.'],
    });
    expect(setGroupColor(fleet, group.id, 0x1000000).ok).toBe(false);
    expect(setGroupColor(fleet, 999, 0)).toEqual({ ok: false, errors: ['Unknown group 999.'] });

    const removed = groupResult(removeGroup(fleet, group.id));
    expect(removed.id).toBe(group.id);
    expect(fleet.groups).toEqual([]);
    expect(getGroup(fleet, group.id)).toBeNull();
    expect(fleet.routes.find((route) => route.id === 201)!.groupId).toBeNull();
    expect(fleet.routes.find((route) => route.id === 202)!.groupId).toBeNull();
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 401)!.groupId).toBeNull();
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 403)!.groupId).toBeNull();
    expect(getGroupRoutes(fleet, group.id)).toEqual([]);
    expect(getGroupVehicles(fleet, group.id)).toEqual([]);
  });
});

// --- Fleet shared orders ---

describe('fleet shared orders', () => {
  test('shareGroupOrdersFromRoute clones orders with fresh ids and every member follows them', () => {
    const fleet = makeFleet();
    const group = groupResult(
      createGroup(fleet, { name: 'Chain', routeIds: [201, 202], vehicleIds: [401, 403] }, counter(10000)),
    );
    const sourceRoute = fleet.routes.find((route) => route.id === 201)!;
    const sourceOrdersBefore = JSON.parse(JSON.stringify(sourceRoute.orders)) as RouteOrder[];

    const shared = groupResult(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(20000)));
    expect(orderIds(shared.sharedOrders ?? [])).toEqual([20000, 20001]);
    expect(shared.sharedOrders).toEqual([
      { ...sourceRoute.orders[0], id: 20000 },
      { ...sourceRoute.orders[1], id: 20001 },
    ]);
    expect(shared.sharedOrders?.[0]).not.toBe(sourceRoute.orders[0]);
    expect(shared.sharedOrders?.[0].tile).not.toBe(sourceRoute.orders[0].tile);
    // The source route keeps its own orders while sharing.
    expect(sourceRoute.orders).toEqual(sourceOrdersBefore);
    expect(orderIds(sourceRoute.orders)).toEqual([301, 302]);

    // Every member route follows the shared list, including via a vehicle group.
    expect(orderIds(getEffectiveOrders(fleet.routes.find((route) => route.id === 201)!, fleet.groups))).toEqual([
      20000, 20001,
    ]);
    expect(orderIds(getEffectiveOrders(fleet.routes.find((route) => route.id === 202)!, fleet.groups))).toEqual([
      20000, 20001,
    ]);
    expect(
      orderIds(
        getEffectiveOrdersForVehicle(
          fleet.routes.find((route) => route.id === 201)!,
          fleet.vehicles.find((vehicle) => vehicle.id === 402)!,
          fleet.groups,
        ),
      ),
    ).toEqual([20000, 20001]);
    expect(
      orderIds(
        getEffectiveOrdersForVehicle(
          fleet.routes.find((route) => route.id === 202)!,
          fleet.vehicles.find((vehicle) => vehicle.id === 403)!,
          fleet.groups,
        ),
      ),
    ).toEqual([20000, 20001]);
    // A route outside the group keeps its own orders.
    expect(orderIds(getEffectiveOrders(fleet.routes.find((route) => route.id === 203)!, fleet.groups))).toEqual([
      321,
    ]);
    expect(getGroupTransportKinds(fleet, group.id)).toEqual(['truck', 'train']);

    // A group that does not share orders uses the route orders.
    const plainFleet = makeFleet();
    const plainGroup = groupResult(createGroup(plainFleet, { name: 'Plain', routeIds: [201] }, counter(10000)));
    expect(orderIds(getEffectiveOrders(plainFleet.routes[0], plainFleet.groups))).toEqual([301, 302]);
    expect(plainGroup.sharedOrders).toBeNull();

    // Sharing a second time or with missing targets fails cleanly.
    expect(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(21000))).toEqual({
      ok: false,
      errors: ['Group already shares orders.'],
    });
    expect(shareGroupOrdersFromRoute(fleet, 999, 201, counter(1))).toEqual({
      ok: false,
      errors: ['Unknown group 999.'],
    });
    expect(shareGroupOrdersFromRoute(fleet, group.id, 999, counter(1))).toEqual({
      ok: false,
      errors: ['Unknown route 999.'],
    });
    expect(orderIds(getGroup(fleet, group.id)!.sharedOrders ?? [])).toEqual([20000, 20001]);

    // A route added to the sharing group joins the shared plan; a route leaving falls back to
    // its own orders.
    const withPlane = groupResult(addRouteToGroup(fleet, group.id, 203));
    expect(withPlane.routeIds).toEqual([201, 202, 203]);
    expect(orderIds(getEffectiveOrders(fleet.routes.find((route) => route.id === 203)!, fleet.groups))).toEqual([
      20000, 20001,
    ]);
    expect(
      orderIds(
        getEffectiveOrdersForVehicle(
          fleet.routes.find((route) => route.id === 203)!,
          fleet.vehicles.find((vehicle) => vehicle.id === 404)!,
          fleet.groups,
        ),
      ),
    ).toEqual([20000, 20001]);
    expect(groupResult(removeRouteFromGroup(fleet, group.id, 203)).routeIds).toEqual([201, 202]);
    expect(orderIds(getEffectiveOrders(fleet.routes.find((route) => route.id === 203)!, fleet.groups))).toEqual([
      321,
    ]);
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 404)!.currentOrder).toBe(0);
  });

  test('sharing validates source orders, stops and fresh allocator ids without changing the fleet', () => {
    const fleet = makeFleet();
    const group = groupResult(createGroup(fleet, { name: 'Chain', routeIds: [201] }, counter(10000)));
    const validOrders = [makeOrder(50, 101, { x: 1, y: 1 }), makeOrder(51, 102, { x: 4, y: 1 })];

    expect(shareGroupOrders(fleet, group.id, validOrders, undefined)).toEqual({
      ok: false,
      errors: ['Sharing orders needs an id allocator.'],
    });
    const throwing = (): number => {
      throw new Error('allocator offline');
    };
    expect(shareGroupOrders(fleet, group.id, validOrders, throwing)).toEqual({
      ok: false,
      errors: ['allocator offline'],
    });
    expect(shareGroupOrders(fleet, group.id, validOrders, () => 0)).toEqual({
      ok: false,
      errors: ['Id allocator must return a positive integer.'],
    });
    // Allocator returning an existing fleet id (route 201).
    expect(shareGroupOrders(fleet, group.id, validOrders, () => 201)).toEqual({
      ok: false,
      errors: ['Id 201 is already used.'],
    });
    // Allocator repeating its own answer within one copy.
    expect(shareGroupOrders(fleet, group.id, validOrders, () => 30000)).toEqual({
      ok: false,
      errors: ['Id 30000 is already used.'],
    });
    expectFailure(
      shareGroupOrders(
        fleet,
        group.id,
        [{ ...makeOrder(50, 101, { x: 1, y: 1 }), load: 'wait', waitTicks: 0 }],
        counter(31000),
      ),
      'wait order needs positive waitTicks',
    );
    expectFailure(
      shareGroupOrders(fleet, group.id, [makeOrder(50, 999, { x: 9, y: 9 })], counter(31000)),
      'unknown stop 999',
    );
    expect(shareGroupOrders(fleet, 999, validOrders, counter(31000))).toEqual({
      ok: false,
      errors: ['Unknown group 999.'],
    });

    // None of the failures changed the fleet or consumed a shared order list.
    expect(fleet.groups).toHaveLength(1);
    expect(getGroup(fleet, group.id)!.sharedOrders).toBeNull();
    expect(orderIds(fleet.routes.find((route) => route.id === 201)!.orders)).toEqual([301, 302]);

    // A valid explicit share then succeeds and keeps active stops valid.
    const shared = groupResult(shareGroupOrders(fleet, group.id, validOrders, counter(32000)));
    expect(orderIds(shared.sharedOrders ?? [])).toEqual([32000, 32001]);
    expect(shared.sharedOrders?.[0]).toEqual({ ...validOrders[0], id: 32000 });
    expect(shared.sharedOrders?.[1]).toEqual({ ...validOrders[1], id: 32001 });
  });

  test('editing shared orders updates members by order id and rejects bad edits', () => {
    const fleet = makeFleet();
    const group = groupResult(
      createGroup(fleet, { name: 'Chain', routeIds: [201, 202], vehicleIds: [401, 403] }, counter(10000)),
    );
    groupResult(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(20000)));
    const vehicle = (id: number): VehicleState => fleet.vehicles.find((entry) => entry.id === id)!;
    const route = (id: number): Route => fleet.routes.find((entry) => entry.id === id)!;
    const sharedIds = (): number[] => orderIds(getGroup(fleet, group.id)!.sharedOrders ?? []);
    const memberEffectiveIds = (): number[][] => [
      orderIds(getEffectiveOrders(route(201), fleet.groups)),
      orderIds(getEffectiveOrders(route(202), fleet.groups)),
      orderIds(getEffectiveOrdersForVehicle(route(201), vehicle(402), fleet.groups)),
      orderIds(getEffectiveOrdersForVehicle(route(202), vehicle(403), fleet.groups)),
    ];
    expect(sharedIds()).toEqual([20000, 20001]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([0, 1, 0]);

    // Append with a new id: existing orders keep their ids and indexes.
    const appended = groupResult(
      addGroupOrder(
        fleet,
        group.id,
        { stopId: 103, tile: { x: 7, y: 2 }, load: 'wait', waitTicks: 15 },
        undefined,
        counter(30000),
      ),
    );
    expect(orderIds(appended.sharedOrders ?? [])).toEqual([20000, 20001, 30000]);
    expect(appended.sharedOrders?.[2]).toEqual({
      id: 30000,
      stopId: 103,
      tile: { x: 7, y: 2 },
      load: 'wait',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 15,
      cargoId: null,
    });
    expect(sharedIds()).toEqual([20000, 20001, 30000]);
    for (const ids of memberEffectiveIds()) expect(ids).toEqual([20000, 20001, 30000]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([0, 1, 0]);
    expect(orderIds(route(201).orders)).toEqual([301, 302]);
    expect(orderIds(route(202).orders)).toEqual([311, 312]);

    // Insert an explicit-id order before the current order of vehicle 402: its index follows
    // the same order ID (20001 moves from index 1 to index 2).
    const inserted = groupResult(
      addGroupOrder(fleet, group.id, { id: 30050, stopId: 103, tile: { x: 7, y: 2 }, load: 'noLoad' }, 1),
    );
    expect(orderIds(inserted.sharedOrders ?? [])).toEqual([20000, 30050, 20001, 30000]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([0, 2, 0]);
    for (const ids of memberEffectiveIds()) expect(ids).toEqual([20000, 30050, 20001, 30000]);

    // Move the first order to the end: every member keeps its current order ID at the new index.
    const moved = groupResult(moveGroupOrder(fleet, group.id, 0, 3));
    expect(orderIds(moved.sharedOrders ?? [])).toEqual([30050, 20001, 30000, 20000]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([3, 1, 3]);
    for (const ids of memberEffectiveIds()) expect(ids).toEqual([30050, 20001, 30000, 20000]);
    expect(orderIds(route(201).orders)).toEqual([301, 302]);

    // Remove the first order: indexes shift with the remaining order IDs.
    const removed = groupResult(removeGroupOrder(fleet, group.id, 0));
    expect(orderIds(removed.sharedOrders ?? [])).toEqual([20001, 30000, 20000]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([2, 0, 2]);
    for (const ids of memberEffectiveIds()) expect(ids).toEqual([20001, 30000, 20000]);

    // Remove the current order of vehicles 401/403 (order 20000 at index 2): they move to the
    // valid order now at their old position.
    const removedCurrent = groupResult(removeGroupOrder(fleet, group.id, 2));
    expect(orderIds(removedCurrent.sharedOrders ?? [])).toEqual([20001, 30000]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([1, 0, 1]);
    expect(vehicle(401).currentOrder).toBe(1);
    expect(vehicle(402).currentOrder).toBe(0);
    for (const ids of memberEffectiveIds()) expect(ids).toEqual([20001, 30000]);

    // Update the order at index 1 in place: its ID stays 30000 and indexes do not move.
    const updated = groupResult(updateGroupOrder(fleet, group.id, 1, { load: 'wait', waitTicks: 25 }));
    expect(orderIds(updated.sharedOrders ?? [])).toEqual([20001, 30000]);
    expect(updated.sharedOrders?.[1]).toMatchObject({ id: 30000, load: 'wait', waitTicks: 25, cargoId: null });
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([1, 0, 1]);
    for (const ids of memberEffectiveIds()) expect(ids).toEqual([20001, 30000]);

    // Failed edits leave the shared list, routes and member indexes unchanged.
    const before = JSON.stringify(getGroup(fleet, group.id)!.sharedOrders);
    expectFailure(
      addGroupOrder(fleet, group.id, { id: 30000, stopId: 101, tile: { x: 1, y: 1 }, load: 'load' }),
      'Duplicate order id 30000.',
    );
    expectFailure(
      addGroupOrder(fleet, group.id, { id: 301, stopId: 101, tile: { x: 1, y: 1 }, load: 'load' }),
      'Id 301 is already used.',
    );
    expectFailure(
      addGroupOrder(fleet, group.id, { stopId: 101, tile: { x: 1, y: 1 } }),
      'Adding an order needs an id allocator.',
    );
    expectFailure(
      addGroupOrder(
        fleet,
        group.id,
        { stopId: 101, tile: { x: 1, y: 1 }, load: 'load' },
        undefined,
        () => 201,
      ),
      'Id 201 is already used.',
    );
    expectFailure(
      addGroupOrder(fleet, group.id, { stopId: 999, tile: { x: 9, y: 9 }, load: 'load' }, undefined, counter(31000)),
      'unknown stop 999',
    );
    expectFailure(addGroupOrder(fleet, group.id, null, 0, counter(31100)), 'Order input must be an object.');
    expectFailure(updateGroupOrder(fleet, group.id, 1, { load: 'wait', waitTicks: 0 }), 'waitTicks');
    expectFailure(updateGroupOrder(fleet, group.id, 1, { colour: 'red' }), 'unknown field colour');
    expectFailure(updateGroupOrder(fleet, group.id, 1, { stopId: 999 }), 'unknown stop 999');
    expectFailure(updateGroupOrder(fleet, group.id, 9, { load: 'noLoad' }), 'out of range');
    expectFailure(removeGroupOrder(fleet, group.id, 9), 'out of range');
    expectFailure(moveGroupOrder(fleet, group.id, 0, 9), 'out of range');
    expectFailure(addGroupOrder(fleet, group.id, { id: 32000, stopId: 101, tile: { x: 1, y: 1 } }, 9), 'out of range');
    expect(JSON.stringify(getGroup(fleet, group.id)!.sharedOrders)).toBe(before);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([1, 0, 1]);

    expect(addGroupOrder(fleet, 999, { id: 33000, stopId: 101, tile: { x: 1, y: 1 } })).toEqual({
      ok: false,
      errors: ['Unknown group 999.'],
    });
    expect(removeGroupOrder(fleet, 999, 0)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(moveGroupOrder(fleet, 999, 0, 1)).toEqual({ ok: false, errors: ['Unknown group 999.'] });
    expect(updateGroupOrder(fleet, 999, 0, { load: 'noLoad' })).toEqual({
      ok: false,
      errors: ['Unknown group 999.'],
    });

    // A group without shared orders rejects edits that need the shared list.
    const plainFleet = makeFleet();
    const plain = groupResult(
      createGroup(plainFleet, { name: 'Plain', routeIds: [201] }, counter(10000)),
    );
    expect(addGroupOrder(plainFleet, plain.id, { id: 34000, stopId: 101, tile: { x: 1, y: 1 } })).toEqual({
      ok: false,
      errors: ['Group does not share orders.'],
    });
    expect(removeGroupOrder(plainFleet, plain.id, 0)).toEqual({
      ok: false,
      errors: ['Group does not share orders.'],
    });
  });

  test('stopGroupSharing copies the shared plan into member routes and keeps members running', () => {
    const fleet = makeFleet();
    const group = groupResult(
      createGroup(fleet, { name: 'Chain', routeIds: [201, 202], vehicleIds: [401, 403] }, counter(10000)),
    );
    groupResult(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(20000)));
    groupResult(
      addGroupOrder(
        fleet,
        group.id,
        { stopId: 103, tile: { x: 7, y: 2 }, load: 'wait', waitTicks: 15 },
        undefined,
        counter(30000),
      ),
    );
    groupResult(moveGroupOrder(fleet, group.id, 0, 2));
    groupResult(updateGroupOrder(fleet, group.id, 1, { load: 'wait', waitTicks: 25 }));
    const beforeStop = getGroup(fleet, group.id)!.sharedOrders!;
    expect(orderIds(beforeStop)).toEqual([20001, 30000, 20000]);
    expect(beforeStop[1]).toMatchObject({ id: 30000, load: 'wait', waitTicks: 25 });
    const vehicle = (id: number): VehicleState => fleet.vehicles.find((entry) => entry.id === id)!;
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([2, 0, 2]);

    const stopped = groupResult(stopGroupSharing(fleet, group.id, counter(40000)));
    expect(stopped.sharedOrders).toBeNull();
    expect(getGroup(fleet, group.id)!.sharedOrders).toBeNull();
    const route201 = fleet.routes.find((route) => route.id === 201)!;
    const route202 = fleet.routes.find((route) => route.id === 202)!;
    // Each member route gets the shared plan in the same order with fresh, unique order IDs.
    expect(orderIds(route201.orders)).toEqual([40000, 40001, 40002]);
    expect(orderIds(route202.orders)).toEqual([40003, 40004, 40005]);
    expect(withoutIds(route201.orders)).toEqual(withoutIds(beforeStop));
    expect(withoutIds(route202.orders)).toEqual(withoutIds(beforeStop));
    expect(route201.orders[0]).not.toBe(beforeStop[0]);
    expect(route201.orders[0].tile).not.toBe(beforeStop[0].tile);
    const allIds = [...orderIds(route201.orders), ...orderIds(route202.orders), ...orderIds(beforeStop)];
    expect(new Set(allIds).size).toBe(allIds.length);

    // Effective plans now come from each route's own copy, in the same order sequence.
    expect(orderIds(getEffectiveOrders(route201, fleet.groups))).toEqual([40000, 40001, 40002]);
    expect(orderIds(getEffectiveOrders(route202, fleet.groups))).toEqual([40003, 40004, 40005]);
    expect(withoutIds(getEffectiveOrders(route202, fleet.groups))).toEqual(withoutIds(beforeStop));
    // Member vehicle indexes are preserved through the ID change.
    expect(getEffectiveOrdersForVehicle(route202, vehicle(403), fleet.groups).map((order) => order.stopId)).toEqual(
      beforeStop.map((order) => order.stopId),
    );
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([2, 0, 2]);

    // The fleet is save-valid after the split: no repeated IDs, stops exist, indexes fit.
    expect(validateFleetState(fleet)).not.toBeNull();

    // Stopping again needs no allocator and changes nothing.
    const again = groupResult(stopGroupSharing(fleet, group.id));
    expect(again.sharedOrders).toBeNull();
    expect(orderIds(route201.orders)).toEqual([40000, 40001, 40002]);
    expect(orderIds(route202.orders)).toEqual([40003, 40004, 40005]);

    // Sharing again from a member route copies its current orders with fresh IDs.
    const reshared = groupResult(shareGroupOrdersFromRoute(fleet, group.id, 202, counter(50000)));
    expect(orderIds(reshared.sharedOrders ?? [])).toEqual([50000, 50001, 50002]);
    expect(orderIds(route202.orders)).toEqual([40003, 40004, 40005]);
    expect(orderIds(getEffectiveOrders(route201, fleet.groups))).toEqual([50000, 50001, 50002]);
    expect(orderIds(getEffectiveOrders(route202, fleet.groups))).toEqual([50000, 50001, 50002]);
    expect([vehicle(401).currentOrder, vehicle(402).currentOrder, vehicle(403).currentOrder]).toEqual([2, 0, 2]);
    expect(validateFleetState(fleet)).not.toBeNull();

    expect(stopGroupSharing(fleet, 999, counter(51000))).toEqual({ ok: false, errors: ['Unknown group 999.'] });
  });

  test('stopGroupSharing copies the plan into vehicle routes outside routeIds and rolls back on allocator failure', () => {
    // Group holds only a plane vehicle; its route 203 is not in group.routeIds.
    const fleet = makeFleet();
    const group = groupResult(createGroup(fleet, { name: 'Vehicle group', vehicleIds: [404] }, counter(10000)));
    groupResult(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(20000)));
    const route203 = fleet.routes.find((route) => route.id === 203)!;
    const vehicle404 = fleet.vehicles.find((vehicle) => vehicle.id === 404)!;
    expect(orderIds(route203.orders)).toEqual([321]);
    expect(vehicle404.currentOrder).toBe(0);
    expect(
      orderIds(getEffectiveOrdersForVehicle(route203, vehicle404, fleet.groups)),
    ).toEqual([20000, 20001]);

    const stopped = groupResult(stopGroupSharing(fleet, group.id, counter(30000)));
    expect(stopped.sharedOrders).toBeNull();
    expect(orderIds(route203.orders)).toEqual([30000, 30001]);
    expect(withoutIds(route203.orders)).toEqual([
      { ...makeOrder(20000, 101, { x: 1, y: 1 }) },
      { ...makeOrder(20001, 102, { x: 4, y: 1 }, { load: 'full' }) },
    ].map(({ id: _id, ...rest }) => rest));
    expect(orderIds(getEffectiveOrdersForVehicle(route203, vehicle404, fleet.groups))).toEqual([30000, 30001]);
    expect(vehicle404.currentOrder).toBe(0);
    // Unrelated route 201 keeps its own orders.
    expect(orderIds(fleet.routes.find((route) => route.id === 201)!.orders)).toEqual([301, 302]);

    // Allocator failure while copying rolls back: routes, group and indexes stay unchanged.
    const rollbackFleet = makeFleet();
    const rollbackGroup = groupResult(
      createGroup(rollbackFleet, { name: 'Rollback', routeIds: [201, 202] }, counter(10000)),
    );
    groupResult(shareGroupOrdersFromRoute(rollbackFleet, rollbackGroup.id, 201, counter(20000)));
    const beforeRoutes = rollbackFleet.routes.map((route) => JSON.parse(JSON.stringify(route.orders)));
    const beforeVehicle = rollbackFleet.vehicles.find((vehicle) => vehicle.id === 401)!.currentOrder;

    expect(stopGroupSharing(rollbackFleet, rollbackGroup.id)).toEqual({
      ok: false,
      errors: ['Stopping shared orders needs an id allocator.'],
    });
    expect(stopGroupSharing(rollbackFleet, rollbackGroup.id, () => 301)).toEqual({
      ok: false,
      errors: ['Id 301 is already used.'],
    });
    expectFailure(stopGroupSharing(rollbackFleet, rollbackGroup.id, () => 0), 'positive integer');
    // The first route copy succeeded (2 ids) before the second failed; nothing may be committed.
    let ids = 40000;
    const failOnThird = (): number => {
      ids++;
      return ids === 40002 ? 201 : ids;
    };
    expect(stopGroupSharing(rollbackFleet, rollbackGroup.id, failOnThird)).toEqual({
      ok: false,
      errors: ['Id 201 is already used.'],
    });
    expect(rollbackFleet.routes.map((route) => route.orders)).toEqual(beforeRoutes);
    expect(orderIds(getGroup(rollbackFleet, rollbackGroup.id)!.sharedOrders ?? [])).toEqual([20000, 20001]);
    expect(rollbackFleet.vehicles.find((vehicle) => vehicle.id === 401)!.currentOrder).toBe(beforeVehicle);
    expect(rollbackFleet.vehicles.map((vehicle) => vehicle.currentOrder)).toEqual([0, 1, 0, 0, -1]);
  });

  test('removeGroup on a sharing group detaches members and restores their own route orders', () => {
    const fleet = makeFleet();
    const group = groupResult(
      createGroup(fleet, { name: 'Chain', routeIds: [201, 202], vehicleIds: [401, 403] }, counter(10000)),
    );
    groupResult(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(20000)));
    groupResult(
      addGroupOrder(
        fleet,
        group.id,
        { stopId: 103, tile: { x: 7, y: 2 }, load: 'noLoad' },
        undefined,
        counter(30000),
      ),
    );
    // Shared plan becomes [20001, 30000, 20000]; 401 and 403 follow order 20000 at index 2.
    groupResult(moveGroupOrder(fleet, group.id, 0, 2));
    expect([fleet.vehicles[0].currentOrder, fleet.vehicles[1].currentOrder, fleet.vehicles[2].currentOrder]).toEqual([
      2, 0, 2,
    ]);

    const removed = groupResult(removeGroup(fleet, group.id));
    expect(removed.id).toBe(group.id);
    expect(getGroup(fleet, group.id)).toBeNull();
    expect(fleet.groups).toEqual([]);
    expect(fleet.routes.find((route) => route.id === 201)!.groupId).toBeNull();
    expect(fleet.routes.find((route) => route.id === 202)!.groupId).toBeNull();
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 401)!.groupId).toBeNull();
    expect(fleet.vehicles.find((vehicle) => vehicle.id === 403)!.groupId).toBeNull();

    // Members fall back to their own route orders, with indexes remapped by position.
    const route201 = fleet.routes.find((route) => route.id === 201)!;
    const route202 = fleet.routes.find((route) => route.id === 202)!;
    expect(orderIds(getEffectiveOrders(route201, fleet.groups))).toEqual([301, 302]);
    expect(orderIds(getEffectiveOrders(route202, fleet.groups))).toEqual([311, 312]);
    expect([fleet.vehicles[0].currentOrder, fleet.vehicles[1].currentOrder, fleet.vehicles[2].currentOrder]).toEqual([
      1, 0, 1,
    ]);
    expect(validateFleetState(fleet)).not.toBeNull();
  });

  test('reconcileGroupVehicles remaps member indexes after a pure shared order edit', () => {
    const fleet = makeFleet();
    const group = groupResult(
      createGroup(fleet, { name: 'Chain', routeIds: [201, 202], vehicleIds: [401, 403] }, counter(10000)),
    );
    groupResult(shareGroupOrdersFromRoute(fleet, group.id, 201, counter(20000)));
    const oldOrders = getGroup(fleet, group.id)!.sharedOrders!;
    expect(orderIds(oldOrders)).toEqual([20000, 20001]);

    // Simulate an edit made with the pure route-group helpers, stored without the fleet wrapper.
    const index = fleet.groups.findIndex((entry) => entry.id === group.id);
    const movedGroup = pureGroup(moveSharedOrder(fleet.groups[index], 0, 1));
    fleet.groups[index] = movedGroup;
    expect(orderIds(getGroup(fleet, group.id)!.sharedOrders ?? [])).toEqual([20001, 20000]);
    // Indexes are stale until reconciled.
    expect([fleet.vehicles[0].currentOrder, fleet.vehicles[1].currentOrder, fleet.vehicles[2].currentOrder]).toEqual([
      0, 1, 0,
    ]);

    expect(reconcileGroupVehicles(fleet, group.id, oldOrders)).toEqual({ ok: true, changed: 3 });
    // Vehicle 401 (order 20000) moves 0 -> 1; 402 (order 20001) moves 1 -> 0; 403 (order 20000) 0 -> 1.
    expect([fleet.vehicles[0].currentOrder, fleet.vehicles[1].currentOrder, fleet.vehicles[2].currentOrder]).toEqual([
      1, 0, 1,
    ]);
    // Reconciling against the live order list as the previous list changes nothing.
    const liveOrders = getGroup(fleet, group.id)!.sharedOrders!;
    expect(reconcileGroupVehicles(fleet, group.id, liveOrders)).toEqual({ ok: true, changed: 0 });

    expect(reconcileGroupVehicles(fleet, 999, oldOrders)).toEqual({
      ok: false,
      errors: ['Unknown group 999.'],
    });
    expect(reconcileGroupVehicles(fleet, group.id, 'x' as unknown as RouteOrder[])).toEqual({
      ok: false,
      errors: ['Previous orders must be a list.'],
    });
  });
});

describe('source purity', () => {
  test('group modules are plain TypeScript with no Three.js or render imports', () => {
    for (const relative of ['../../../src/sim/routes/groups.ts', '../../../src/sim/fleet/groups.ts']) {
      const source = readFileSync(new URL(relative, import.meta.url), 'utf8');
      expect(source).not.toMatch(/from\s+['"]three/);
      expect(source).not.toMatch(/import\s*\(\s*['"]three/);
      expect(source).not.toMatch(/from\s+['"][^'"]*\/render\//);
    }
  });
});
