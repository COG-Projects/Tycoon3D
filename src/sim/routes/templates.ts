import {
  BOAT_CLASSES,
  PLANE_CLASSES,
  TRAIN_CLASSES,
  TRUCK_CLASSES,
  WAGON_CLASSES,
} from '../../data/vehicles/types';
import type { VehicleType } from '../../data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import { isTransportKind, type GroupId, type RouteId, type StopId, type TransportKind } from '../fleet/types';
import type { VehicleRegistry } from '../unlocks/registry';
import { validateRouteGroup } from './groups';
import { copyRouteOrders, validateRouteOrder, validateRoutePlan } from './plans';
import type { PlanCheckResult, RoutePlan } from './plans';
import type { OrderLoadRule, Route, RouteGroup, RouteOrder } from './types';

// FLT-006 route templates. A template stores a reusable route design: transport kind, stop
// calls with their load rules, vehicle class hints and (for trains and other modes) a consist
// recipe. Pure helpers return independent copies and never change their inputs. Plain TypeScript,
// no Three.js.
//
// FLT-015 amendment: templates carry the transport kind and a consist recipe. Groups stay
// transport-agnostic: a template applied to a group fills group.sharedOrders, so the group can
// still hold routes and vehicles of different transport kinds.

export interface RouteTemplateOrder {
  stopId: StopId;
  tile: { x: number; y: number };
  load: OrderLoadRule;
  waitTicks: number;
  cargoId: string | null;
}

// Lead vehicle type and ordered wagon types. Non-train templates have no wagons.
export interface TemplateConsistRecipe {
  typeId: string;
  wagonTypeIds: string[];
}

export interface RouteTemplate {
  id: number;
  name: string;
  transport: TransportKind;
  orders: RouteTemplateOrder[];
  vehicleClassHints: string[];
  consistRecipe: TemplateConsistRecipe | null;
}

export interface TemplateCheckResult extends PlanCheckResult {}

export type TemplateResult =
  | { ok: true; template: RouteTemplate }
  | { ok: false; errors: string[] };

export type TemplateRouteResult =
  | { ok: true; route: RoutePlan }
  | { ok: false; errors: string[] };

export type TemplateGroupResult =
  | { ok: true; group: RouteGroup }
  | { ok: false; errors: string[] };

export type TemplateOrdersResult =
  | { ok: true; orders: RouteOrder[] }
  | { ok: false; errors: string[] };

export interface SaveRouteTemplateOptions {
  id: number;
  name: string;
  vehicleClassHints?: readonly string[];
  consistRecipe?: TemplateConsistRecipe | null;
  registry?: VehicleRegistry;
}

export interface ApplyRouteTemplateOptions {
  id: RouteId;
  name: string;
  groupId?: GroupId | null;
  allocateId: () => number;
  registry?: VehicleRegistry;
}

export interface ApplyTemplateGroupOptions {
  id: GroupId;
  name: string;
  routeIds?: readonly RouteId[];
  vehicleIds?: readonly number[];
  color?: number | null;
  allocateId: () => number;
  registry?: VehicleRegistry;
}

// Vehicle class hints allowed for each transport kind. Train hints can name the locomotive
// class or a wagon class.
export const TEMPLATE_VEHICLE_CLASSES: Readonly<Record<TransportKind, readonly string[]>> = {
  truck: TRUCK_CLASSES,
  train: [...TRAIN_CLASSES, ...WAGON_CLASSES],
  plane: PLANE_CLASSES,
  boat: BOAT_CLASSES,
};

const TEMPLATE_PATCH_FIELDS = ['name', 'transport', 'orders', 'vehicleClassHints', 'consistRecipe'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isColor(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff;
}

// --- Validation ---

function validateTemplateOrder(raw: unknown, index: number): string[] {
  const label = `Template order ${index}`;
  if (!isRecord(raw)) return [`${label} must be an object.`];
  const errors: string[] = [];
  const allowed = ['stopId', 'tile', 'load', 'waitTicks', 'cargoId'];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) errors.push(`${label} has unknown field ${key}.`);
  }
  const candidate: Record<string, unknown> = {
    id: index + 1,
    stopId: raw.stopId,
    tile: raw.tile,
    load: raw.load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: raw.waitTicks,
    cargoId: raw.cargoId,
  };
  for (const error of validateRouteOrder(candidate)) errors.push(`${label}: ${error}`);
  return errors;
}

function validateClassHints(raw: unknown, transport: TransportKind, errors: string[]): void {
  if (!Array.isArray(raw)) {
    errors.push('Template vehicleClassHints must be a list.');
    return;
  }
  const allowed = TEMPLATE_VEHICLE_CLASSES[transport];
  const seen = new Set<string>();
  raw.forEach((hint: unknown, index: number) => {
    if (typeof hint !== 'string' || hint.trim().length === 0) {
      errors.push(`Template vehicleClassHints ${index} must be a non-empty string.`);
      return;
    }
    if (!allowed.includes(hint)) {
      errors.push(`Template vehicleClassHints ${index} is not a ${transport} vehicle class: ${hint}.`);
    }
    if (seen.has(hint)) errors.push(`Duplicate template vehicleClassHint: ${hint}.`);
    seen.add(hint);
  });
}

function validateConsistRecipe(
  raw: unknown,
  transport: TransportKind,
  registry: VehicleRegistry,
  errors: string[],
): void {
  if (raw === null) return;
  if (!isRecord(raw)) {
    errors.push('Template consistRecipe must be an object or null.');
    return;
  }
  const allowed = ['typeId', 'wagonTypeIds'];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) errors.push(`Template consistRecipe has unknown field ${key}.`);
  }
  const typeId = raw.typeId;
  if (typeof typeId !== 'string' || typeId.trim().length === 0) {
    errors.push('Template consistRecipe typeId must be a non-empty string.');
  } else {
    const type = registry.byId.get(typeId);
    if (!type) {
      errors.push(`Template consistRecipe has unknown vehicle type: ${typeId}.`);
    } else if (type.transport !== transport) {
      errors.push(`Template consistRecipe type ${typeId} is not a ${transport} vehicle.`);
    } else if (transport === 'train' && !isLoco(type)) {
      errors.push(`Template consistRecipe train lead type ${typeId} is not a locomotive.`);
    }
  }
  const wagons = raw.wagonTypeIds;
  if (!Array.isArray(wagons)) {
    errors.push('Template consistRecipe wagonTypeIds must be a list.');
    return;
  }
  if (transport !== 'train' && wagons.length > 0) {
    errors.push('Only a train consistRecipe takes wagonTypeIds.');
    return;
  }
  wagons.forEach((wagonId: unknown, index: number) => {
    if (typeof wagonId !== 'string' || wagonId.trim().length === 0) {
      errors.push(`Template consistRecipe wagonTypeIds ${index} must be a non-empty string.`);
      return;
    }
    const wagon = registry.byId.get(wagonId);
    if (!wagon) errors.push(`Template consistRecipe has unknown wagon type: ${wagonId}.`);
    else if (wagon.transport !== 'train' || !isWagon(wagon)) {
      errors.push(`Template consistRecipe wagon ${wagonId} is not a train wagon.`);
    }
  });
}

function isLoco(type: VehicleType): boolean {
  return type.transport === 'train' && 'role' in type && type.role === 'loco';
}

function isWagon(type: VehicleType): boolean {
  return type.transport === 'train' && 'role' in type && type.role === 'wagon';
}

// Check a complete route template: id, name, transport, orders, class hints and consist recipe.
export function validateRouteTemplate(
  raw: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): TemplateCheckResult {
  const errors: string[] = [];
  if (!isRecord(raw)) return { ok: false, errors: ['Route template must be an object.'] };
  if (!isPositiveInt(raw.id)) errors.push('Route template id must be a positive integer.');
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    errors.push('Route template name must be a non-empty string.');
  } else if (raw.name.length > 80) {
    errors.push('Route template name must be at most 80 characters.');
  }
  const transport = raw.transport;
  if (!isTransportKind(transport)) {
    errors.push(`Unknown route template transport: ${String(transport)}.`);
  }
  if (!Array.isArray(raw.orders)) {
    errors.push('Route template orders must be a list.');
  } else {
    raw.orders.forEach((order: unknown, index: number) => {
      for (const error of validateTemplateOrder(order, index)) errors.push(error);
    });
  }
  if (isTransportKind(transport)) {
    validateClassHints(raw.vehicleClassHints, transport, errors);
    validateConsistRecipe(raw.consistRecipe, transport, registry, errors);
  } else {
    if (!Array.isArray(raw.vehicleClassHints)) {
      errors.push('Template vehicleClassHints must be a list.');
    }
    if (raw.consistRecipe !== null && !isRecord(raw.consistRecipe)) {
      errors.push('Template consistRecipe must be an object or null.');
    }
  }
  const allowedKeys = ['id', 'name', 'transport', 'orders', 'vehicleClassHints', 'consistRecipe'];
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) errors.push(`Route template has unknown field ${key}.`);
  }
  return { ok: errors.length === 0, errors };
}

export function isValidRouteTemplate(
  raw: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): boolean {
  return validateRouteTemplate(raw, registry).ok;
}

// --- Copies ---

export function copyTemplateOrder(order: RouteTemplateOrder): RouteTemplateOrder {
  return {
    stopId: order.stopId,
    tile: { x: order.tile.x, y: order.tile.y },
    load: order.load,
    waitTicks: order.waitTicks,
    cargoId: order.cargoId,
  };
}

export function copyRouteTemplate(template: RouteTemplate): RouteTemplate {
  return {
    id: template.id,
    name: template.name,
    transport: template.transport,
    orders: template.orders.map(copyTemplateOrder),
    vehicleClassHints: [...template.vehicleClassHints],
    consistRecipe:
      template.consistRecipe === null
        ? null
        : {
            typeId: template.consistRecipe.typeId,
            wagonTypeIds: [...template.consistRecipe.wagonTypeIds],
          },
  };
}

function orderFromRoute(order: RouteOrder): RouteTemplateOrder {
  return {
    stopId: order.stopId,
    tile: { x: order.tile.x, y: order.tile.y },
    load: order.load,
    waitTicks: order.waitTicks,
    cargoId: order.cargoId,
  };
}

function buildTemplate(
  id: number,
  name: string,
  transport: TransportKind,
  sourceOrders: readonly RouteOrder[],
  options: Pick<SaveRouteTemplateOptions, 'vehicleClassHints' | 'consistRecipe'>,
  registry: VehicleRegistry,
): TemplateResult {
  let hints: string[] = [];
  if (options.vehicleClassHints !== undefined) {
    hints = [...options.vehicleClassHints];
  } else if (options.consistRecipe) {
    const lead = registry.byId.get(options.consistRecipe.typeId);
    if (lead) hints = [lead.vehicleClass];
  }
  const candidate: RouteTemplate = {
    id,
    name,
    transport,
    orders: sourceOrders.map(orderFromRoute),
    vehicleClassHints: hints,
    consistRecipe: options.consistRecipe
      ? {
          typeId: options.consistRecipe.typeId,
          wagonTypeIds: [...options.consistRecipe.wagonTypeIds],
        }
      : null,
  };
  const check = validateRouteTemplate(candidate, registry);
  if (!check.ok) return { ok: false, errors: check.errors };
  return { ok: true, template: copyRouteTemplate(candidate) };
}

// --- Save ---

// Save a route's stops and load rules as a reusable template. Vehicle class hints and a
// consist recipe are recorded with the transport kind.
export function saveRouteTemplate(
  route: unknown,
  options: SaveRouteTemplateOptions,
): TemplateResult {
  if (!isRecord(options)) return { ok: false, errors: ['Template options must be an object.'] };
  const check = validateRoutePlan(route);
  if (!check.ok) return { ok: false, errors: check.errors };
  const source = route as Route;
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  return buildTemplate(
    options.id,
    options.name ?? '',
    source.transport,
    source.orders,
    options,
    registry,
  );
}

// Save a group's shared orders as a template. The group must have shared orders and the caller
// names the transport kind the template is for.
export function saveGroupTemplate(
  group: unknown,
  transport: TransportKind,
  options: SaveRouteTemplateOptions,
): TemplateResult {
  if (!isRecord(options)) return { ok: false, errors: ['Template options must be an object.'] };
  const check = validateRouteGroup(group);
  if (!check.ok) return { ok: false, errors: check.errors };
  const source = group as RouteGroup;
  if (source.sharedOrders === null) {
    return { ok: false, errors: ['Route group has no shared orders to save as a template.'] };
  }
  if (!isTransportKind(transport)) {
    return { ok: false, errors: [`Unknown route template transport: ${String(transport)}.`] };
  }
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  return buildTemplate(
    options.id,
    options.name ?? '',
    transport,
    source.sharedOrders,
    options,
    registry,
  );
}

// --- Apply ---

function allocateOrderIds(
  template: RouteTemplate,
  allocateId: unknown,
): { ok: true; orders: RouteOrder[] } | { ok: false; errors: string[] } {
  if (typeof allocateId !== 'function') {
    return { ok: false, errors: ['Applying a template needs an id allocator.'] };
  }
  const used = new Set<number>();
  const orders: RouteOrder[] = [];
  for (let index = 0; index < template.orders.length; index++) {
    const source = template.orders[index];
    let id: unknown;
    try {
      id = (allocateId as () => number)();
    } catch (error) {
      return {
        ok: false,
        errors: [error instanceof Error ? error.message : 'Id allocator failed.'],
      };
    }
    if (!isPositiveInt(id)) return { ok: false, errors: ['Id allocator must return a positive integer.'] };
    if (used.has(id)) return { ok: false, errors: [`Id allocator returned a repeated id: ${id}.`] };
    used.add(id);
    orders.push({
      id,
      stopId: source.stopId,
      tile: { x: source.tile.x, y: source.tile.y },
      load: source.load,
      status: 'active',
      ghostTicks: 0,
      waitTicks: source.waitTicks,
      cargoId: source.cargoId,
    });
  }
  return { ok: true, orders };
}

// Apply a template to a new route. Template stop calls get fresh order ids from allocateId.
export function applyRouteTemplate(
  template: unknown,
  options: ApplyRouteTemplateOptions,
): TemplateRouteResult {
  if (!isRecord(options)) return { ok: false, errors: ['Apply options must be an object.'] };
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const check = validateRouteTemplate(template, registry);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = template as RouteTemplate;
  const allocated = allocateOrderIds(valid, options.allocateId);
  if (!allocated.ok) return { ok: false, errors: allocated.errors };
  const candidate: RoutePlan = {
    id: options.id,
    name: options.name,
    transport: valid.transport,
    groupId: options.groupId ?? null,
    orders: allocated.orders,
  };
  const planCheck = validateRoutePlan(candidate);
  if (!planCheck.ok) return { ok: false, errors: planCheck.errors };
  return { ok: true, route: { ...candidate, orders: copyRouteOrders(candidate.orders) } };
}

// Apply a template to a new group as its shared orders. Groups may hold routes and vehicles of
// any transport kind, so the template transport does not restrict group membership.
export function applyTemplateToGroup(
  template: unknown,
  options: ApplyTemplateGroupOptions,
): TemplateGroupResult {
  if (!isRecord(options)) return { ok: false, errors: ['Apply options must be an object.'] };
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const check = validateRouteTemplate(template, registry);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = template as RouteTemplate;
  const allocated = allocateOrderIds(valid, options.allocateId);
  if (!allocated.ok) return { ok: false, errors: allocated.errors };
  const routeIds = options.routeIds ? [...options.routeIds] : [];
  const vehicleIds = options.vehicleIds ? [...options.vehicleIds] : [];
  const color = options.color === undefined ? null : options.color;
  if (color !== null && !isColor(color)) {
    return { ok: false, errors: ['Route group color must be an integer from 0 to 16777215 or null.'] };
  }
  if (routeIds.some((id) => !isPositiveInt(id))) {
    return { ok: false, errors: ['Route group routeIds must be positive integers.'] };
  }
  if (vehicleIds.some((id) => !isPositiveInt(id))) {
    return { ok: false, errors: ['Route group vehicleIds must be positive integers.'] };
  }
  const candidate: RouteGroup = {
    id: options.id,
    name: options.name,
    routeIds,
    vehicleIds,
    sharedOrders: allocated.orders,
    color,
  };
  const groupCheck = validateRouteGroup(candidate);
  if (!groupCheck.ok) return { ok: false, errors: groupCheck.errors };
  return {
    ok: true,
    group: {
      ...candidate,
      routeIds: [...routeIds],
      vehicleIds: [...vehicleIds],
      sharedOrders: copyRouteOrders(allocated.orders),
    },
  };
}

// Allocate fresh order ids for a template's orders without building a route or group. The
// template itself is never changed.
export function instantiateTemplateOrders(
  template: unknown,
  allocateId: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): TemplateOrdersResult {
  if (typeof allocateId !== 'function') {
    return { ok: false, errors: ['Applying a template needs an id allocator.'] };
  }
  const check = validateRouteTemplate(template, registry);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = template as RouteTemplate;
  return allocateOrderIds(valid, allocateId);
}

// Apply a template's orders to an existing route plan. The route keeps its id, name, transport
// and group; the orders get fresh ids from allocateId and replace the route's own orders.
export function applyTemplateToRoutePlan(
  template: unknown,
  route: unknown,
  options: { allocateId: () => number; registry?: VehicleRegistry },
): TemplateRouteResult {
  if (!isRecord(options)) return { ok: false, errors: ['Apply options must be an object.'] };
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const check = validateRouteTemplate(template, registry);
  if (!check.ok) return { ok: false, errors: check.errors };
  const valid = template as RouteTemplate;
  if (!isRecord(route)) return { ok: false, errors: ['Route must be an object.'] };
  const source = route as unknown as Route;
  if (source.transport !== valid.transport) {
    return {
      ok: false,
      errors: [
        `Template transport ${valid.transport} does not match route transport ${String(source.transport)}.`,
      ],
    };
  }
  const allocated = instantiateTemplateOrders(valid, options.allocateId, registry);
  if (!allocated.ok) return { ok: false, errors: allocated.errors };
  const candidate: RoutePlan = {
    id: source.id,
    name: source.name,
    transport: source.transport,
    groupId: source.groupId ?? null,
    orders: allocated.orders,
  };
  const planCheck = validateRoutePlan(candidate);
  if (!planCheck.ok) return { ok: false, errors: planCheck.errors };
  return { ok: true, route: { ...candidate, orders: copyRouteOrders(candidate.orders) } };
}

// Apply a template's orders as an existing group's shared orders. Membership, name, color and
// member lists stay; the shared orders get fresh ids from allocateId.
export function applyTemplateToGroupOrders(
  template: unknown,
  group: unknown,
  options: { allocateId: () => number; registry?: VehicleRegistry },
): TemplateGroupResult {
  if (!isRecord(options)) return { ok: false, errors: ['Apply options must be an object.'] };
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const allocated = instantiateTemplateOrders(template, options.allocateId, registry);
  if (!allocated.ok) return { ok: false, errors: allocated.errors };
  if (!isRecord(group)) return { ok: false, errors: ['Route group must be an object.'] };
  const source = group as unknown as RouteGroup;
  const candidate: RouteGroup = {
    id: source.id,
    name: source.name,
    routeIds: Array.isArray(source.routeIds) ? [...source.routeIds] : source.routeIds,
    vehicleIds: Array.isArray(source.vehicleIds) ? [...source.vehicleIds] : source.vehicleIds,
    sharedOrders: allocated.orders,
    color: source.color === undefined ? null : source.color,
  };
  const groupCheck = validateRouteGroup(candidate);
  if (!groupCheck.ok) return { ok: false, errors: groupCheck.errors };
  return {
    ok: true,
    group: {
      ...candidate,
      sharedOrders: copyRouteOrders(allocated.orders),
    },
  };
}

// --- Edit ---

// Edit a template without changing the input. Patch fields: name, transport, orders,
// vehicleClassHints and consistRecipe. The merged template must pass validation.
export function editRouteTemplate(
  template: unknown,
  patch: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): TemplateResult {
  const check = validateRouteTemplate(template, registry);
  if (!check.ok) return { ok: false, errors: check.errors };
  if (!isRecord(patch)) return { ok: false, errors: ['Template patch must be an object.'] };
  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: false, errors: ['Template patch needs at least one field.'] };
  const errors: string[] = [];
  for (const key of keys) {
    if (!(TEMPLATE_PATCH_FIELDS as readonly string[]).includes(key)) {
      errors.push(`Template patch has unknown field ${key}.`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const current = template as RouteTemplate;
  const merged: unknown = { ...copyRouteTemplate(current), ...patch };
  const mergedCheck = validateRouteTemplate(merged, registry);
  if (!mergedCheck.ok) return { ok: false, errors: mergedCheck.errors };
  return { ok: true, template: copyRouteTemplate(merged as RouteTemplate) };
}

// Helper for callers that keep a list of templates: apply a patch by template id.
export function editTemplateInList(
  templates: readonly unknown[],
  templateId: number,
  patch: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): TemplateResult {
  if (!Array.isArray(templates)) return { ok: false, errors: ['Templates must be a list.'] };
  const index = templates.findIndex(
    (entry) => isRecord(entry) && entry.id === templateId,
  );
  if (index === -1) return { ok: false, errors: [`Route template ${templateId} was not found.`] };
  return editRouteTemplate(templates[index], patch, registry);
}

// Helper: does this template recipe match a vehicle's units? Used to compare saved designs with
// live vehicles without changing either.
export function matchesConsistRecipe(
  recipe: TemplateConsistRecipe | null,
  units: readonly { typeId: string }[],
): boolean {
  if (recipe === null || units.length === 0) return false;
  if (units[0].typeId !== recipe.typeId) return false;
  if (units.length - 1 !== recipe.wagonTypeIds.length) return false;
  for (let i = 0; i < recipe.wagonTypeIds.length; i++) {
    if (units[i + 1].typeId !== recipe.wagonTypeIds[i]) return false;
  }
  return true;
}

// Keep non-negative waitTicks helper available to callers that build template orders by hand.
export function isValidTemplateWaitTicks(value: unknown): value is number {
  return isNonNegativeInt(value);
}
