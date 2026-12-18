import { AIRCRAFT_VEHICLE_TYPES } from '../../data/vehicles/aircraft';
import {
  isPlaneVehicleType,
  type CargoClass,
  type PlaneVehicleType,
} from '../../data/vehicles/types';
import { listAirports, type AirportKind } from '../../sim/air/airports';
import type { BuyVehicleRequest, VehicleActionResult } from '../../sim/fleet/actions';
import { buyVehicle } from '../../sim/fleet/actions';
import type { Depot } from '../../sim/fleet/types';
import {
  startRefit,
  type RefitActionResult,
  type RefitVehicleRequest,
} from '../../sim/fleet/refit';
import {
  serviceVehicle,
  type ServiceActionResult,
  type ServiceVehicleRequest,
} from '../../sim/fleet/service';
import type { GameState, TileCoord } from '../../sim/types';
import { createVehicleRegistry, type VehicleRegistry } from '../../sim/unlocks/registry';
import { formatMoney } from '../core/widgets';

// UI-018 aircraft dealer and hangar panel. Plain TypeScript, no Three.js.
//
// The panel shows aircraft range, speed, capacity and minimum airport, warns when a route leg
// is longer than the aircraft range, and buys, refits and services aircraft through the
// actions host only. It never changes game state itself.

export const AIRCRAFT_DEALER_REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...AIRCRAFT_VEHICLE_TYPES,
]);

export const AIRCRAFT_MIN_AIRPORT_LABELS: Readonly<Record<AirportKind, string>> = Object.freeze({
  airstrip: 'Airstrip',
  regional: 'Regional Airport',
  international: 'International Airport',
  hangar: 'Hangar (not an airport)',
});

// Hangars as the fleet depot list the buy, refit and service actions expect.
export function hangarFleet(state: GameState): Depot[] {
  const depots: Depot[] = [];
  for (const airport of listAirports(state)) {
    if (airport.kind !== 'hangar') continue;
    depots.push({
      id: airport.id,
      kind: 'hangar',
      tile: { x: airport.tile.x, y: airport.tile.y },
      orientation: 0,
      tiles: airport.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
    });
  }
  return depots;
}

export interface AircraftDealerTypeOption {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly vehicleClass: PlaneVehicleType['vehicleClass'];
  readonly era: number;
  readonly introYear: number;
  readonly purchaseCost: number;
  readonly runningCostPerDay: number;
  readonly reliability: number;
  readonly capacity: number;
  readonly speedTilesPerSec: number;
  readonly range: number;
  readonly minAirport: AirportKind;
  readonly cargoClasses: readonly CargoClass[];
}

export function listAircraftDealerTypes(
  registry: VehicleRegistry = AIRCRAFT_DEALER_REGISTRY,
): AircraftDealerTypeOption[] {
  const options: AircraftDealerTypeOption[] = [];
  for (const type of registry.types) {
    if (!isPlaneVehicleType(type)) continue;
    options.push({
      id: type.id,
      name: type.name,
      description: type.description,
      vehicleClass: type.vehicleClass,
      era: type.era,
      introYear: type.introYear,
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      reliability: type.reliability,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      range: type.range,
      minAirport: type.minAirport,
      cargoClasses: [...type.cargoClasses],
    });
  }
  return options;
}

export interface AircraftDealerStat {
  readonly key: 'capacity' | 'speed' | 'range' | 'minAirport' | 'price';
  readonly label: string;
  readonly value: string;
}

export interface AircraftDealerView {
  readonly typeId: string;
  readonly name: string;
  readonly vehicleClass: PlaneVehicleType['vehicleClass'];
  readonly capacity: number;
  readonly speed: number;
  readonly speedLabel: string;
  readonly range: number;
  readonly rangeLabel: string;
  readonly minAirport: AirportKind;
  readonly minAirportLabel: string;
  readonly runningCostPerDay: number;
  readonly reliability: number;
  readonly purchaseCost: number;
  readonly priceLabel: string;
  readonly cargoClasses: readonly CargoClass[];
  readonly stats: readonly AircraftDealerStat[];
}

export function buildAircraftDealerView(
  typeId: string | null | undefined,
  registry: VehicleRegistry = AIRCRAFT_DEALER_REGISTRY,
): AircraftDealerView | null {
  if (typeof typeId !== 'string' || typeId.trim() === '') return null;
  const type = registry.byId.get(typeId);
  if (!type || !isPlaneVehicleType(type)) return null;
  const speedLabel = `${type.speedTilesPerSec.toFixed(1)} tiles/s`;
  const rangeLabel = `${type.range} tiles`;
  const minAirportLabel = AIRCRAFT_MIN_AIRPORT_LABELS[type.minAirport];
  const priceLabel = formatMoney(type.purchaseCost);
  const stats: AircraftDealerStat[] = [
    { key: 'capacity', label: 'Capacity', value: `${type.capacity} units` },
    { key: 'speed', label: 'Speed', value: speedLabel },
    { key: 'range', label: 'Range', value: rangeLabel },
    { key: 'minAirport', label: 'Minimum airport', value: minAirportLabel },
    { key: 'price', label: 'Price', value: priceLabel },
  ];
  return {
    typeId: type.id,
    name: type.name,
    vehicleClass: type.vehicleClass,
    capacity: type.capacity,
    speed: type.speedTilesPerSec,
    speedLabel,
    range: type.range,
    rangeLabel,
    minAirport: type.minAirport,
    minAirportLabel,
    runningCostPerDay: type.runningCostPerDay,
    reliability: type.reliability,
    purchaseCost: type.purchaseCost,
    priceLabel,
    cargoClasses: [...type.cargoClasses],
    stats,
  };
}

export interface AircraftRangeWarning {
  readonly routeId: number;
  readonly routeName: string;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly distance: number;
  readonly range: number;
  readonly message: string;
}

function roundDistance(value: number): number {
  return Math.round(value * 100) / 100;
}

// Range warnings for one aircraft type on one plane route. Each leg is the straight-line
// distance between consecutive stop tiles, the same rule RD-020 flight legs use.
export function getAircraftRangeWarnings(
  state: GameState | null | undefined,
  typeId: string | null | undefined,
  routeId: number | null | undefined,
  registry: VehicleRegistry = AIRCRAFT_DEALER_REGISTRY,
): AircraftRangeWarning[] {
  if (!state || typeof typeId !== 'string' || routeId === null || routeId === undefined) return [];
  const type = registry.byId.get(typeId);
  if (!type || !isPlaneVehicleType(type)) return [];
  const routes = Array.isArray(state.routes) ? state.routes : [];
  const route = routes.find((candidate) => candidate && candidate.id === routeId);
  if (!route || route.transport !== 'plane') return [];
  const orders = Array.isArray(route.orders) ? route.orders : [];
  if (orders.length < 2) return [];
  const warnings: AircraftRangeWarning[] = [];
  for (let index = 0; index < orders.length; index++) {
    const fromOrder = orders[index];
    const toOrder = orders[(index + 1) % orders.length];
    if (!fromOrder || !toOrder || !fromOrder.tile || !toOrder.tile) continue;
    const from = { x: fromOrder.tile.x, y: fromOrder.tile.y };
    const to = { x: toOrder.tile.x, y: toOrder.tile.y };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    if (distance <= type.range + 1e-9) continue;
    const rounded = roundDistance(distance);
    warnings.push({
      routeId: route.id,
      routeName: route.name,
      fromIndex: index,
      toIndex: (index + 1) % orders.length,
      from,
      to,
      distance: rounded,
      range: type.range,
      message: `Range warning: ${type.name} (range ${type.range} tiles) cannot fly the ${rounded}-tile leg from (${from.x},${from.y}) to (${to.x},${to.y}) on ${route.name}.`,
    });
  }
  return warnings;
}

export interface AircraftDealerActions {
  buyAircraft(request: BuyVehicleRequest): VehicleActionResult;
  refitAircraft(request: RefitVehicleRequest): RefitActionResult;
  serviceAircraft(request: ServiceVehicleRequest): ServiceActionResult;
}

export type AircraftDealerActionResult =
  | VehicleActionResult
  | RefitActionResult
  | ServiceActionResult;

export interface AircraftDealerActionOptions {
  readonly registry?: VehicleRegistry;
}

function errorResult(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

// Default actions host: calls the real buy, refit and service actions with the state's
// hangars and the aircraft registry.
export function createAircraftDealerActions(
  state: GameState,
  options: AircraftDealerActionOptions = {},
): AircraftDealerActions {
  const registry = options.registry ?? AIRCRAFT_DEALER_REGISTRY;
  return {
    buyAircraft(request) {
      try {
        return buyVehicle(state, request, { registry, fleetDepots: hangarFleet(state) });
      } catch (error) {
        return errorResult(error);
      }
    },
    refitAircraft(request) {
      try {
        return startRefit(state, request, { registry, fleetDepots: hangarFleet(state) });
      } catch (error) {
        return errorResult(error);
      }
    },
    serviceAircraft(request) {
      try {
        return serviceVehicle(state, request, { registry, fleetDepots: hangarFleet(state) });
      } catch (error) {
        return errorResult(error);
      }
    },
  };
}

export interface AircraftDealerPanelOptions {
  readonly actions: AircraftDealerActions;
  readonly state?: GameState;
  readonly hangarId?: number | null;
  readonly registry?: VehicleRegistry;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export class AircraftDealerPanel {
  readonly id = 'aircraft-dealer';
  private readonly actions: AircraftDealerActions;
  private readonly state: GameState | undefined;
  private readonly registry: VehicleRegistry;
  private hangarId: number | null;
  private typeId: string | null = null;
  private routeId: number | null = null;
  private vehicleId: number | null = null;
  private refitTargetTypeId: string | null = null;
  private message: string | null = null;
  private error: string | null = null;
  private root: HTMLElement | null = null;
  private messageEl: HTMLElement | null = null;
  private statsEl: HTMLElement | null = null;
  private warningsEl: HTMLElement | null = null;
  private buyButton: HTMLButtonElement | null = null;
  private refitButton: HTMLButtonElement | null = null;
  private serviceButton: HTMLButtonElement | null = null;

  constructor(options: AircraftDealerPanelOptions) {
    this.actions = options.actions;
    this.state = options.state;
    this.registry = options.registry ?? AIRCRAFT_DEALER_REGISTRY;
    this.hangarId = options.hangarId ?? null;
  }

  getView(): AircraftDealerView | null {
    return buildAircraftDealerView(this.typeId, this.registry);
  }

  getHangarId(): number | null {
    return this.hangarId;
  }

  setHangarId(hangarId: number | null): void {
    this.hangarId = hangarId !== null && Number.isInteger(hangarId) && hangarId > 0 ? hangarId : null;
    this.render();
  }

  getRouteId(): number | null {
    return this.routeId;
  }

  setRouteId(routeId: number | null): void {
    this.routeId = routeId !== null && Number.isInteger(routeId) && routeId > 0 ? routeId : null;
    this.render();
  }

  getRangeWarnings(): AircraftRangeWarning[] {
    return getAircraftRangeWarnings(this.state, this.typeId, this.routeId, this.registry);
  }

  getMessage(): string | null {
    return this.message;
  }

  getError(): string | null {
    return this.error;
  }

  setType(typeId: string): boolean {
    const type = this.registry.byId.get(typeId);
    if (!type || !isPlaneVehicleType(type)) {
      this.error = `Unknown aircraft type: ${String(typeId)}.`;
      this.message = null;
      this.render();
      return false;
    }
    this.typeId = type.id;
    this.error = null;
    this.message = null;
    this.render();
    return true;
  }

  selectType(typeId: string): boolean {
    return this.setType(typeId);
  }

  setVehicle(vehicleId: number | null): void {
    this.vehicleId = vehicleId !== null && Number.isInteger(vehicleId) && vehicleId > 0 ? vehicleId : null;
    this.error = null;
    this.message = null;
    this.render();
  }

  setRefitTarget(typeId: string | null): void {
    if (typeId === null) {
      this.refitTargetTypeId = null;
    } else {
      const type = this.registry.byId.get(typeId);
      this.refitTargetTypeId = type && isPlaneVehicleType(type) ? type.id : null;
    }
    this.error = null;
    this.message = null;
    this.render();
  }

  buy(): AircraftDealerActionResult {
    const view = this.getView();
    if (!view) return this.fail('Choose an aircraft before buying.');
    if (this.hangarId === null) return this.fail('Choose a hangar before buying an aircraft.');
    const request: BuyVehicleRequest = {
      transport: 'plane',
      typeId: view.typeId,
      depotId: this.hangarId,
      ...(this.routeId !== null ? { routeId: this.routeId } : {}),
    };
    let result: AircraftDealerActionResult;
    try {
      result = this.actions.buyAircraft(request);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      const message = isRecord(result) && typeof result.error === 'string' && result.error.trim() !== ''
        ? result.error
        : 'Purchase failed.';
      return this.fail(message);
    }
    const cost = typeof result.cost === 'number' ? result.cost : view.purchaseCost;
    this.error = null;
    this.message = `Bought ${view.name} for ${formatMoney(cost)}.`;
    this.render();
    return result;
  }

  refit(): AircraftDealerActionResult {
    if (this.hangarId === null) return this.fail('Choose a hangar before refitting an aircraft.');
    if (this.vehicleId === null) return this.fail('Choose an aircraft to refit.');
    if (this.refitTargetTypeId === null) return this.fail('Choose a refit target type.');
    const request: RefitVehicleRequest = {
      vehicleId: this.vehicleId,
      depotId: this.hangarId,
      targetTypeId: this.refitTargetTypeId,
    };
    let result: AircraftDealerActionResult;
    try {
      result = this.actions.refitAircraft(request);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      const message = isRecord(result) && typeof result.error === 'string' && result.error.trim() !== ''
        ? result.error
        : 'Refit failed.';
      return this.fail(message);
    }
    const cost = typeof result.cost === 'number' ? result.cost : 0;
    this.error = null;
    this.message = `Refit started for ${formatMoney(cost)}.`;
    this.render();
    return result;
  }

  service(): AircraftDealerActionResult {
    if (this.hangarId === null) return this.fail('Choose a hangar before servicing an aircraft.');
    if (this.vehicleId === null) return this.fail('Choose an aircraft to service.');
    const request: ServiceVehicleRequest = {
      vehicleId: this.vehicleId,
      depotId: this.hangarId,
    };
    let result: AircraftDealerActionResult;
    try {
      result = this.actions.serviceAircraft(request);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      const message = isRecord(result) && typeof result.error === 'string' && result.error.trim() !== ''
        ? result.error
        : 'Service failed.';
      return this.fail(message);
    }
    const cost = typeof result.cost === 'number' ? result.cost : 0;
    this.error = null;
    this.message = `Serviced aircraft for ${formatMoney(cost)}.`;
    this.render();
    return result;
  }

  private fail(message: string): AircraftDealerActionResult {
    this.error = message;
    this.message = null;
    this.render();
    return { ok: false, error: message };
  }

  mount(root: HTMLElement): void {
    this.root = root;
    root.replaceChildren();
    const panel = makeElement('section', 'aircraft-dealer-panel');
    panel.dataset.panel = 'aircraft-dealer';
    panel.append(makeElement('h3', 'aircraft-dealer-title', 'Aircraft dealer'));

    const hangarLabel = makeElement('label', 'aircraft-dealer-field', 'Hangar');
    const hangarSelect = makeElement('select', 'aircraft-dealer-hangar');
    hangarSelect.dataset.action = 'hangar';
    const blankHangar = makeElement('option', undefined, 'Choose a hangar');
    blankHangar.value = '';
    hangarSelect.append(blankHangar);
    for (const airport of this.state ? listAirports(this.state) : []) {
      if (airport.kind !== 'hangar') continue;
      const option = makeElement('option', undefined, `${airport.name} (#${airport.id})`);
      option.value = String(airport.id);
      hangarSelect.append(option);
    }
    hangarSelect.addEventListener('change', () => {
      const value = Number(hangarSelect.value);
      this.setHangarId(Number.isInteger(value) && value > 0 ? value : null);
    });
    hangarLabel.append(hangarSelect);
    panel.append(hangarLabel);

    const typeLabel = makeElement('label', 'aircraft-dealer-field', 'Aircraft');
    const typeSelect = makeElement('select', 'aircraft-dealer-type');
    typeSelect.dataset.action = 'type';
    const blankType = makeElement('option', undefined, 'Choose an aircraft');
    blankType.value = '';
    typeSelect.append(blankType);
    for (const type of listAircraftDealerTypes(this.registry)) {
      const option = makeElement('option', undefined, `${type.name} (${type.vehicleClass})`);
      option.value = type.id;
      typeSelect.append(option);
    }
    typeSelect.addEventListener('change', () => {
      if (typeSelect.value === '') {
        this.typeId = null;
        this.error = null;
        this.message = null;
        this.render();
      } else {
        this.setType(typeSelect.value);
      }
    });
    typeLabel.append(typeSelect);
    panel.append(typeLabel);

    const routeLabel = makeElement('label', 'aircraft-dealer-field', 'Route');
    const routeSelect = makeElement('select', 'aircraft-dealer-route');
    routeSelect.dataset.action = 'route';
    const blankRoute = makeElement('option', undefined, 'No route');
    blankRoute.value = '';
    routeSelect.append(blankRoute);
    for (const route of this.state?.routes ?? []) {
      if (!route || route.transport !== 'plane') continue;
      const option = makeElement('option', undefined, route.name);
      option.value = String(route.id);
      routeSelect.append(option);
    }
    routeSelect.addEventListener('change', () => {
      const value = Number(routeSelect.value);
      this.setRouteId(Number.isInteger(value) && value > 0 ? value : null);
    });
    routeLabel.append(routeSelect);
    panel.append(routeLabel);

    const stats = makeElement('dl', 'aircraft-dealer-stats');
    panel.append(stats);
    this.statsEl = stats;

    const warnings = makeElement('div', 'aircraft-dealer-warnings');
    panel.append(warnings);
    this.warningsEl = warnings;

    const buyButton = makeElement('button', 'aircraft-dealer-buy', 'Buy aircraft');
    buyButton.type = 'button';
    buyButton.dataset.action = 'buy';
    buyButton.addEventListener('click', () => {
      this.buy();
    });
    panel.append(buyButton);
    this.buyButton = buyButton;

    const vehicleLabel = makeElement('label', 'aircraft-dealer-field', 'Owned aircraft');
    const vehicleSelect = makeElement('select', 'aircraft-dealer-vehicle');
    vehicleSelect.dataset.action = 'vehicle';
    const blankVehicle = makeElement('option', undefined, 'Choose an aircraft');
    blankVehicle.value = '';
    vehicleSelect.append(blankVehicle);
    for (const vehicle of this.state?.vehicles ?? []) {
      if (!vehicle || vehicle.transport !== 'plane') continue;
      const option = makeElement('option', undefined, `${vehicle.name} (#${vehicle.id})`);
      option.value = String(vehicle.id);
      vehicleSelect.append(option);
    }
    vehicleSelect.addEventListener('change', () => {
      const value = Number(vehicleSelect.value);
      this.setVehicle(Number.isInteger(value) && value > 0 ? value : null);
    });
    vehicleLabel.append(vehicleSelect);
    panel.append(vehicleLabel);

    const refitLabel = makeElement('label', 'aircraft-dealer-field', 'Refit target');
    const refitSelect = makeElement('select', 'aircraft-dealer-refit-target');
    refitSelect.dataset.action = 'refit-target';
    const blankRefit = makeElement('option', undefined, 'Choose target type');
    blankRefit.value = '';
    refitSelect.append(blankRefit);
    for (const type of listAircraftDealerTypes(this.registry)) {
      const option = makeElement('option', undefined, type.name);
      option.value = type.id;
      refitSelect.append(option);
    }
    refitSelect.addEventListener('change', () => {
      this.setRefitTarget(refitSelect.value === '' ? null : refitSelect.value);
    });
    refitLabel.append(refitSelect);
    panel.append(refitLabel);

    const refitButton = makeElement('button', 'aircraft-dealer-refit', 'Refit aircraft');
    refitButton.type = 'button';
    refitButton.dataset.action = 'refit';
    refitButton.addEventListener('click', () => {
      this.refit();
    });
    panel.append(refitButton);
    this.refitButton = refitButton;

    const serviceButton = makeElement('button', 'aircraft-dealer-service', 'Service aircraft');
    serviceButton.type = 'button';
    serviceButton.dataset.action = 'service';
    serviceButton.addEventListener('click', () => {
      this.service();
    });
    panel.append(serviceButton);
    this.serviceButton = serviceButton;

    const message = makeElement('p', 'aircraft-dealer-message');
    message.setAttribute('role', 'status');
    panel.append(message);
    this.messageEl = message;

    root.append(panel);
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
    this.messageEl = null;
    this.statsEl = null;
    this.warningsEl = null;
    this.buyButton = null;
    this.refitButton = null;
    this.serviceButton = null;
  }

  render(): void {
    const root = this.root;
    if (!root) return;
    const view = this.getView();
    const hangarSelect = root.querySelector('.aircraft-dealer-hangar') as HTMLSelectElement | null;
    if (hangarSelect) hangarSelect.value = this.hangarId === null ? '' : String(this.hangarId);
    const typeSelect = root.querySelector('.aircraft-dealer-type') as HTMLSelectElement | null;
    if (typeSelect) typeSelect.value = this.typeId ?? '';
    const routeSelect = root.querySelector('.aircraft-dealer-route') as HTMLSelectElement | null;
    if (routeSelect) routeSelect.value = this.routeId === null ? '' : String(this.routeId);
    const vehicleSelect = root.querySelector('.aircraft-dealer-vehicle') as HTMLSelectElement | null;
    if (vehicleSelect) vehicleSelect.value = this.vehicleId === null ? '' : String(this.vehicleId);
    const refitSelect = root.querySelector('.aircraft-dealer-refit-target') as HTMLSelectElement | null;
    if (refitSelect) refitSelect.value = this.refitTargetTypeId ?? '';

    if (this.statsEl) {
      this.statsEl.replaceChildren();
      if (view) {
        for (const stat of view.stats) {
          const row = makeElement('div', 'aircraft-dealer-stat');
          row.dataset.stat = stat.key;
          row.append(makeElement('dt', undefined, stat.label));
          row.append(makeElement('dd', undefined, stat.value));
          this.statsEl.append(row);
        }
      }
    }

    if (this.warningsEl) {
      this.warningsEl.replaceChildren();
      const warnings = this.getRangeWarnings();
      for (const warning of warnings) {
        const item = makeElement('p', 'aircraft-dealer-warning', warning.message);
        item.setAttribute('role', 'alert');
        this.warningsEl.append(item);
      }
    }

    if (this.messageEl) {
      this.messageEl.textContent = this.error ?? this.message ?? '';
      this.messageEl.className = this.error
        ? 'aircraft-dealer-message aircraft-dealer-error'
        : 'aircraft-dealer-message';
      if (this.error) this.messageEl.setAttribute('role', 'alert');
      else this.messageEl.setAttribute('role', 'status');
    }

    if (this.buyButton) {
      this.buyButton.disabled = view === null || this.hangarId === null;
      this.buyButton.title =
        this.hangarId === null ? 'Choose a hangar first.' : 'Buy this aircraft';
    }
    if (this.refitButton) {
      this.refitButton.disabled =
        this.hangarId === null || this.vehicleId === null || this.refitTargetTypeId === null;
    }
    if (this.serviceButton) {
      this.serviceButton.disabled = this.hangarId === null || this.vehicleId === null;
    }
  }
}

export function createAircraftDealerPanel(
  options: AircraftDealerPanelOptions,
): AircraftDealerPanel {
  return new AircraftDealerPanel(options);
}
