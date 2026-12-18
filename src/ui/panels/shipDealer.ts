import {
  CARGO_CLASSES,
  type BoatVehicleType,
  type CargoClass,
} from '../../data/vehicles/types';
import { SHIP_VEHICLE_TYPES } from '../../data/vehicles/ships';
import type { BuyVehicleRequest } from '../../sim/fleet/actions';
import { FLEET_VEHICLE_REGISTRY, buyVehicle } from '../../sim/fleet/actions';
import { startRefit, type RefitVehicleRequest } from '../../sim/fleet/refit';
import { serviceVehicle, type ServiceVehicleRequest } from '../../sim/fleet/service';
import type { Depot } from '../../sim/fleet/types';
import type { ActionResult, GameState } from '../../sim/types';
import { createVehicleRegistry, type VehicleRegistry } from '../../sim/unlocks/registry';
import { listDocks } from '../../sim/water/docks';
import { formatMoney } from '../core/widgets';

// UI-017 boatyard panel: buy ships, refit them to another ship type and service them.
// Plain TypeScript, no Three.js. The panel changes no game state itself; it sends requests
// to the actions host and shows action errors and success messages.

export interface ShipDealerActionResult extends ActionResult {
  readonly cost?: number;
  readonly quote?: { readonly cost?: number };
}

export interface ShipDealerActions {
  buyShip(request: BuyVehicleRequest): ShipDealerActionResult;
  refitShip(request: RefitVehicleRequest): ShipDealerActionResult;
  serviceShip(request: ServiceVehicleRequest): ShipDealerActionResult;
}

function buildShipRegistry(): VehicleRegistry {
  const byId = new Map(FLEET_VEHICLE_REGISTRY.types.map((type) => [type.id, type]));
  for (const type of SHIP_VEHICLE_TYPES) if (!byId.has(type.id)) byId.set(type.id, type);
  return createVehicleRegistry([...byId.values()]);
}

export const SHIP_DEALER_REGISTRY: VehicleRegistry = buildShipRegistry();

// Boatyards as the fleet depot list the buy, refit and service actions expect.
export function boatyardFleet(state: GameState): Depot[] {
  const depots: Depot[] = [];
  for (const dock of listDocks(state)) {
    if (dock.kind !== 'boatyard') continue;
    depots.push({
      id: dock.id,
      kind: 'boatyard',
      tile: { x: dock.tile.x, y: dock.tile.y },
      orientation: 0,
      tiles: dock.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
    });
  }
  return depots;
}

export interface ShipDealerActionOptions {
  readonly registry?: VehicleRegistry;
}

// Default actions host: wraps the real buy, refit and service actions with the state's
// boatyards and a registry that includes every ship type.
export function createShipDealerActions(
  state: GameState,
  options: ShipDealerActionOptions = {},
): ShipDealerActions {
  const registry = options.registry ?? SHIP_DEALER_REGISTRY;
  return {
    buyShip(request) {
      try {
        const result = buyVehicle(state, request, {
          fleetDepots: boatyardFleet(state),
          registry,
        });
        return { ok: result.ok, ...(result.error ? { error: result.error } : {}), ...(result.cost !== undefined ? { cost: result.cost } : {}) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    refitShip(request) {
      try {
        const result = startRefit(state, request, {
          fleetDepots: boatyardFleet(state),
          registry,
        }) as ShipDealerActionResult;
        return result;
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    serviceShip(request) {
      try {
        const result = serviceVehicle(state, request, {
          fleetDepots: boatyardFleet(state),
          registry,
        }) as ShipDealerActionResult;
        return result;
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

export interface ShipDealerShipInfo {
  readonly id: string;
  readonly name: string;
  readonly shipClass: string;
  readonly era: number;
  readonly draft: number;
  readonly capacity: number;
  readonly speed: number;
  readonly price: number;
  readonly runningCostPerDay: number;
  readonly cargoClasses: readonly CargoClass[];
}

export interface ShipDealerStat {
  readonly key: 'draft' | 'capacity' | 'speed' | 'price';
  readonly label: string;
  readonly value: string;
}

export interface ShipDealerVehicleOption {
  readonly id: number;
  readonly name: string;
  readonly typeId: string;
  readonly condition: number;
}

export interface ShipDealerView {
  readonly ships: readonly ShipDealerShipInfo[];
  readonly selectedShipId: string | null;
  readonly selectedShip: ShipDealerShipInfo | null;
  readonly stats: readonly ShipDealerStat[];
  readonly vehicles: readonly ShipDealerVehicleOption[];
  readonly selectedVehicleId: number | null;
  readonly refitTargetId: string | null;
  readonly cargoClasses: readonly CargoClass[];
  readonly message: string | null;
  readonly error: string | null;
}

export function listShipDealerShips(
  registry: VehicleRegistry = SHIP_DEALER_REGISTRY,
): ShipDealerShipInfo[] {
  const out: ShipDealerShipInfo[] = [];
  for (const type of registry.types) {
    if (type.transport !== 'boat') continue;
    const ship = type as BoatVehicleType;
    out.push({
      id: ship.id,
      name: ship.name,
      shipClass: ship.vehicleClass,
      era: ship.era,
      draft: ship.draft,
      capacity: ship.capacity,
      speed: ship.speedTilesPerSec,
      price: ship.purchaseCost,
      runningCostPerDay: ship.runningCostPerDay,
      cargoClasses: [...ship.cargoClasses],
    });
  }
  return out;
}

export function getShipDealerInfo(
  id: string,
  registry: VehicleRegistry = SHIP_DEALER_REGISTRY,
): ShipDealerShipInfo | null {
  const type = registry.byId.get(id);
  if (!type || type.transport !== 'boat') return null;
  const ship = type as BoatVehicleType;
  return {
    id: ship.id,
    name: ship.name,
    shipClass: ship.vehicleClass,
    era: ship.era,
    draft: ship.draft,
    capacity: ship.capacity,
    speed: ship.speedTilesPerSec,
    price: ship.purchaseCost,
    runningCostPerDay: ship.runningCostPerDay,
    cargoClasses: [...ship.cargoClasses],
  };
}

export function shipDealerStats(info: ShipDealerShipInfo): ShipDealerStat[] {
  return [
    { key: 'draft', label: 'Draft', value: String(info.draft) },
    { key: 'capacity', label: 'Capacity', value: `${info.capacity} units` },
    { key: 'speed', label: 'Speed', value: `${info.speed.toFixed(1)} tiles/s` },
    { key: 'price', label: 'Price', value: formatMoney(info.price) },
  ];
}

export interface ShipDealerPanelOptions {
  readonly actions: ShipDealerActions;
  readonly depotId?: number | null;
  readonly registry?: VehicleRegistry;
  readonly vehicles?: readonly ShipDealerVehicleOption[];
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

function errorText(result: unknown, fallback: string): string {
  if (isRecord(result) && typeof result.error === 'string' && result.error.trim() !== '') {
    return result.error;
  }
  return fallback;
}

function resultCost(result: unknown): number | null {
  if (!isRecord(result)) return null;
  if (typeof result.cost === 'number' && Number.isFinite(result.cost)) return result.cost;
  const quote = result.quote;
  if (isRecord(quote) && typeof quote.cost === 'number' && Number.isFinite(quote.cost)) {
    return quote.cost;
  }
  return null;
}

export class ShipDealerPanel {
  readonly id = 'ship-dealer';
  private readonly actions: ShipDealerActions;
  private readonly registry: VehicleRegistry;
  private depotId: number | null;
  private vehicles: ShipDealerVehicleOption[] = [];
  private ships: ShipDealerShipInfo[] = [];
  private selectedShipId: string | null = null;
  private selectedVehicleId: number | null = null;
  private refitTargetId: string | null = null;
  private message: string | null = null;
  private error: string | null = null;
  private root: HTMLElement | null = null;

  constructor(options: ShipDealerPanelOptions) {
    this.actions = options.actions;
    this.depotId = options.depotId ?? null;
    this.registry = options.registry ?? SHIP_DEALER_REGISTRY;
    this.ships = listShipDealerShips(this.registry);
    this.selectedShipId = this.ships[0]?.id ?? null;
    this.setVehicles(options.vehicles ?? []);
  }

  getView(): ShipDealerView {
    const selectedShip = this.selectedShipId
      ? getShipDealerInfo(this.selectedShipId, this.registry)
      : null;
    return {
      ships: this.ships.map((ship) => ({ ...ship, cargoClasses: [...ship.cargoClasses] })),
      selectedShipId: this.selectedShipId,
      selectedShip,
      stats: selectedShip ? shipDealerStats(selectedShip) : [],
      vehicles: this.vehicles.map((vehicle) => ({ ...vehicle })),
      selectedVehicleId: this.selectedVehicleId,
      refitTargetId: this.refitTargetId,
      cargoClasses: [...CARGO_CLASSES],
      message: this.message,
      error: this.error,
    };
  }

  getDepotId(): number | null {
    return this.depotId;
  }

  setDepotId(depotId: number | null): void {
    this.depotId = depotId !== null && Number.isInteger(depotId) && depotId > 0 ? depotId : null;
    this.render();
  }

  setVehicles(vehicles: readonly ShipDealerVehicleOption[]): void {
    const valid: ShipDealerVehicleOption[] = [];
    for (const vehicle of vehicles) {
      if (!vehicle) continue;
      if (!Number.isInteger(vehicle.id) || vehicle.id <= 0) continue;
      valid.push({
        id: vehicle.id,
        name: String(vehicle.name ?? `Ship ${vehicle.id}`),
        typeId: this.registry.byId.get(vehicle.typeId)?.transport === 'boat'
          ? vehicle.typeId
          : vehicle.typeId,
        condition: Number.isFinite(vehicle.condition)
          ? Math.max(0, Math.min(1, vehicle.condition))
          : 0,
      });
    }
    this.vehicles = valid;
    if (this.selectedVehicleId !== null && !valid.some((entry) => entry.id === this.selectedVehicleId)) {
      this.selectedVehicleId = valid[0]?.id ?? null;
    }
    if (this.selectedVehicleId === null && valid.length > 0) {
      this.selectedVehicleId = valid[0]!.id;
    }
    this.render();
  }

  setSelectedVehicle(vehicleId: number | null): void {
    if (vehicleId === null) {
      this.selectedVehicleId = null;
      this.render();
      return;
    }
    const found = this.vehicles.find((entry) => entry.id === vehicleId);
    if (!found) {
      this.error = `Unknown ship vehicle: ${vehicleId}.`;
      this.message = null;
      this.render();
      return;
    }
    this.selectedVehicleId = found.id;
    this.error = null;
    this.render();
  }

  selectShip(typeId: string): boolean {
    const info = getShipDealerInfo(typeId, this.registry);
    if (!info) {
      this.error = `Unknown ship type: ${typeId}.`;
      this.message = null;
      this.render();
      return false;
    }
    this.selectedShipId = info.id;
    this.error = null;
    this.message = null;
    this.render();
    return true;
  }

  setRefitTarget(typeId: string | null): boolean {
    if (typeId === null) {
      this.refitTargetId = null;
      this.render();
      return true;
    }
    const info = getShipDealerInfo(typeId, this.registry);
    if (!info) {
      this.error = `Unknown ship type: ${typeId}.`;
      this.message = null;
      this.render();
      return false;
    }
    this.refitTargetId = info.id;
    this.error = null;
    this.message = null;
    this.render();
    return true;
  }

  getMessage(): string | null {
    return this.message;
  }

  getError(): string | null {
    return this.error;
  }

  private fail(message: string, result: ShipDealerActionResult = { ok: false, error: message }): ShipDealerActionResult {
    this.error = message;
    this.message = null;
    this.render();
    return { ...result, ok: false, error: message };
  }

  buy(): ShipDealerActionResult {
    const info = this.selectedShipId ? getShipDealerInfo(this.selectedShipId, this.registry) : null;
    if (!info) return this.fail('Choose a ship type before buying.');
    if (this.depotId === null) return this.fail('Choose a boatyard before buying a ship.');
    let result: ShipDealerActionResult;
    try {
      result = this.actions.buyShip({
        transport: 'boat',
        typeId: info.id,
        depotId: this.depotId,
      });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      return this.fail(errorText(result, 'Purchase failed.'), result);
    }
    const cost = resultCost(result) ?? info.price;
    this.error = null;
    this.message = `Bought ${info.name} for ${formatMoney(cost)}.`;
    this.render();
    return result;
  }

  refit(vehicleId?: number | null): ShipDealerActionResult {
    const id = vehicleId ?? this.selectedVehicleId;
    if (id === null || !Number.isInteger(id) || id <= 0) {
      return this.fail('Choose a ship to refit.');
    }
    if (this.depotId === null) return this.fail('Choose a boatyard before refitting a ship.');
    const target = this.refitTargetId
      ? getShipDealerInfo(this.refitTargetId, this.registry)
      : null;
    if (!target) return this.fail('Choose a refit target ship type.');
    let result: ShipDealerActionResult;
    try {
      result = this.actions.refitShip({
        vehicleId: id,
        depotId: this.depotId,
        targetTypeId: target.id,
      });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      return this.fail(errorText(result, 'Refit failed.'), result);
    }
    const cost = resultCost(result);
    this.error = null;
    this.message =
      cost !== null
        ? `Started ${target.name} refit for ${formatMoney(cost)}.`
        : `Started ${target.name} refit.`;
    this.render();
    return result;
  }

  service(vehicleId?: number | null): ShipDealerActionResult {
    const id = vehicleId ?? this.selectedVehicleId;
    if (id === null || !Number.isInteger(id) || id <= 0) {
      return this.fail('Choose a ship to service.');
    }
    if (this.depotId === null) return this.fail('Choose a boatyard before servicing a ship.');
    let result: ShipDealerActionResult;
    try {
      result = this.actions.serviceShip({ vehicleId: id, depotId: this.depotId });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!isRecord(result) || result.ok !== true) {
      return this.fail(errorText(result, 'Service failed.'), result);
    }
    const cost = resultCost(result);
    this.error = null;
    this.message =
      cost !== null ? `Serviced ship for ${formatMoney(cost)}.` : 'Serviced ship.';
    this.render();
    return result;
  }

  mount(root: HTMLElement): void {
    this.root = root;
    root.replaceChildren();
    const panel = makeElement('section', 'ship-dealer-panel');
    panel.dataset.panel = 'ship-dealer';
    panel.append(makeElement('h3', 'ship-dealer-title', 'Boatyard'));

    const shipField = makeElement('label', 'ship-dealer-field', 'Ship type');
    const shipSelect = makeElement('select', 'ship-dealer-type');
    shipSelect.dataset.action = 'ship-type';
    for (const ship of this.ships) {
      const option = makeElement('option', undefined, `${ship.name} (${formatMoney(ship.price)})`);
      option.value = ship.id;
      shipSelect.append(option);
    }
    shipSelect.addEventListener('change', () => {
      this.selectShip(shipSelect.value);
    });
    shipField.append(shipSelect);
    panel.append(shipField);

    const stats = makeElement('dl', 'ship-dealer-stats');
    panel.append(stats);

    const buyButton = makeElement('button', 'ship-dealer-buy', 'Buy ship');
    buyButton.type = 'button';
    buyButton.dataset.action = 'buy';
    buyButton.addEventListener('click', () => {
      this.buy();
    });
    panel.append(buyButton);

    const vehicleField = makeElement('label', 'ship-dealer-field', 'Ship in fleet');
    const vehicleSelect = makeElement('select', 'ship-dealer-vehicle');
    vehicleSelect.dataset.action = 'vehicle';
    vehicleSelect.addEventListener('change', () => {
      const id = Number(vehicleSelect.value);
      this.setSelectedVehicle(Number.isInteger(id) && id > 0 ? id : null);
    });
    vehicleField.append(vehicleSelect);
    panel.append(vehicleField);

    const targetField = makeElement('label', 'ship-dealer-field', 'Refit to');
    const targetSelect = makeElement('select', 'ship-dealer-refit-target');
    targetSelect.dataset.action = 'refit-target';
    const blank = makeElement('option', undefined, 'Choose target');
    blank.value = '';
    targetSelect.append(blank);
    for (const ship of this.ships) {
      const option = makeElement('option', undefined, ship.name);
      option.value = ship.id;
      targetSelect.append(option);
    }
    targetSelect.addEventListener('change', () => {
      this.setRefitTarget(targetSelect.value || null);
    });
    targetField.append(targetSelect);
    panel.append(targetField);

    const actions = makeElement('div', 'ship-dealer-actions');
    const refitButton = makeElement('button', 'ship-dealer-refit', 'Refit ship');
    refitButton.type = 'button';
    refitButton.dataset.action = 'refit';
    refitButton.addEventListener('click', () => {
      this.refit();
    });
    const serviceButton = makeElement('button', 'ship-dealer-service', 'Service ship');
    serviceButton.type = 'button';
    serviceButton.dataset.action = 'service';
    serviceButton.addEventListener('click', () => {
      this.service();
    });
    actions.append(refitButton, serviceButton);
    panel.append(actions);

    const message = makeElement('p', 'ship-dealer-message');
    message.setAttribute('role', 'status');
    panel.append(message);

    root.append(panel);
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
  }

  render(): void {
    const root = this.root;
    if (!root) return;
    const view = this.getView();
    const shipSelect = root.querySelector('.ship-dealer-type') as HTMLSelectElement | null;
    if (shipSelect) shipSelect.value = this.selectedShipId ?? '';
    const vehicleSelect = root.querySelector('.ship-dealer-vehicle') as HTMLSelectElement | null;
    if (vehicleSelect) {
      vehicleSelect.replaceChildren();
      const blank = makeElement('option', undefined, 'Choose ship');
      blank.value = '';
      vehicleSelect.append(blank);
      for (const vehicle of view.vehicles) {
        const option = makeElement('option', undefined, vehicle.name);
        option.value = String(vehicle.id);
        vehicleSelect.append(option);
      }
      vehicleSelect.value = this.selectedVehicleId !== null ? String(this.selectedVehicleId) : '';
    }
    const targetSelect = root.querySelector('.ship-dealer-refit-target') as HTMLSelectElement | null;
    if (targetSelect) targetSelect.value = view.refitTargetId ?? '';
    const stats = root.querySelector('.ship-dealer-stats');
    if (stats) {
      stats.replaceChildren();
      for (const stat of view.stats) {
        const row = makeElement('div', 'ship-dealer-stat');
        row.dataset.stat = stat.key;
        row.append(makeElement('dt', undefined, stat.label));
        row.append(makeElement('dd', undefined, stat.value));
        stats.append(row);
      }
    }
    const message = root.querySelector('.ship-dealer-message');
    if (message) {
      message.textContent = this.error ?? this.message ?? '';
      message.className = this.error
        ? 'ship-dealer-message ship-dealer-error'
        : 'ship-dealer-message';
      if (this.error) message.setAttribute('role', 'alert');
      else message.setAttribute('role', 'status');
    }
    const buy = root.querySelector('.ship-dealer-buy') as HTMLButtonElement | null;
    if (buy) buy.disabled = view.selectedShip === null || this.depotId === null;
    const refit = root.querySelector('.ship-dealer-refit') as HTMLButtonElement | null;
    const service = root.querySelector('.ship-dealer-service') as HTMLButtonElement | null;
    const needVehicle = this.selectedVehicleId === null || this.depotId === null;
    if (refit) refit.disabled = needVehicle || view.refitTargetId === null;
    if (service) service.disabled = needVehicle;
  }
}

export function createShipDealerPanel(options: ShipDealerPanelOptions): ShipDealerPanel {
  return new ShipDealerPanel(options);
}
