import {
  isTrainLocoType,
  isTrainWagonType,
  type CargoClass,
} from '../../data/vehicles/types';
import type { BuyVehicleRequest, VehicleActionResult } from '../../sim/fleet/actions';
import { buyVehicle } from '../../sim/fleet/actions';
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
import type { Depot } from '../../sim/fleet/types';
import { listRailDepots } from '../../sim/rail/depots';
import type { GameState } from '../../sim/types';
import type { VehicleRegistry } from '../../sim/unlocks/registry';
import { formatMoney } from '../core/widgets';
import {
  addConsistWagon,
  buildConsistView,
  clearConsistWagons,
  createConsistBuilder,
  DEALERSHIP_VEHICLE_REGISTRY,
  removeConsistWagon,
  setConsistLoco,
  type ConsistBuilderState,
  type DealershipConsistWagon,
} from './dealershipCards';

// UI-016 train depot panel: buy a locomotive and consist, add or remove wagons and show
// live capacity, speed, hill, range and price. Plain TypeScript, no Three.js.
//
// The panel changes no game state itself. It sends one BuyVehicleRequest to the actions
// host and shows the action error when the purchase fails.

export type TrainDepotActionResult =
  | VehicleActionResult
  | RefitActionResult
  | ServiceActionResult;

export interface TrainDepotActions {
  buyTrain(request: BuyVehicleRequest): TrainDepotActionResult;
  refitTrain?(request: RefitVehicleRequest): TrainDepotActionResult;
  serviceTrain?(request: ServiceVehicleRequest): TrainDepotActionResult;
}

export interface TrainDepotActionOptions {
  readonly registry?: VehicleRegistry;
}

// Rail depots as the fleet depot list the buy action expects.
export function railDepotFleet(state: GameState): Depot[] {
  const depots: Depot[] = [];
  for (const depot of listRailDepots(state)) {
    depots.push({
      id: depot.id,
      kind: 'rail_depot',
      tile: { x: depot.tile.x, y: depot.tile.y },
      orientation: 0,
      tiles: depot.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
    });
  }
  return depots;
}

// Default actions host: calls the real buy, refit and service actions with the state's rail
// depots.
export function createTrainDepotActions(
  state: GameState,
  options: TrainDepotActionOptions = {},
): TrainDepotActions {
  const registry = options.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  return {
    buyTrain(request) {
      try {
        return buyVehicle(state, request, {
          fleetDepots: railDepotFleet(state),
          ...(options.registry ? { registry: options.registry } : {}),
        });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    refitTrain(request) {
      try {
        return startRefit(state, request, { registry, fleetDepots: railDepotFleet(state) });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    serviceTrain(request) {
      try {
        return serviceVehicle(state, request, { registry, fleetDepots: railDepotFleet(state) });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

export interface TrainDepotStat {
  readonly key: 'capacity' | 'speed' | 'hill' | 'range' | 'price';
  readonly label: string;
  readonly value: string;
}

export interface TrainDepotView {
  readonly locoTypeId: string;
  readonly locoName: string;
  readonly wagonTypeIds: readonly string[];
  readonly wagonCount: number;
  readonly maxWagons: number;
  readonly wagons: readonly DealershipConsistWagon[];
  readonly capacity: number;
  readonly capacityByCargoClass: Readonly<Record<CargoClass, number>>;
  readonly speed: number;
  readonly hill: number;
  readonly hillEmpty: number;
  readonly range: string;
  readonly runningCostPerDay: number;
  readonly purchaseCost: number;
  readonly canAddWagon: boolean;
  readonly stats: readonly TrainDepotStat[];
}

export interface TrainDepotLocoOption {
  readonly id: string;
  readonly name: string;
  readonly maxSpeed: number;
  readonly maxWagons: number;
}

export interface TrainDepotWagonOption {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  readonly speedLimit: number;
  readonly cargoClasses: readonly CargoClass[];
}

// Rail trains have no route leg range limit; the range row is always shown as unlimited.
export const TRAIN_RANGE_LABEL = 'Unlimited on rail network';

export function buildTrainDepotView(
  builder: unknown,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): TrainDepotView | null {
  const consist = buildConsistView(builder, registry);
  if (!consist) return null;
  const stats: TrainDepotStat[] = [
    { key: 'capacity', label: 'Capacity', value: `${consist.capacity} units` },
    { key: 'speed', label: 'Speed', value: `${consist.speed.toFixed(1)} tiles/s` },
    {
      key: 'hill',
      label: 'Hill',
      value: `${consist.hill} loaded / ${consist.hillEmpty} empty`,
    },
    { key: 'range', label: 'Range', value: TRAIN_RANGE_LABEL },
    { key: 'price', label: 'Price', value: formatMoney(consist.purchaseCost) },
  ];
  return {
    locoTypeId: consist.locoTypeId,
    locoName: consist.locoName,
    wagonTypeIds: [...consist.wagonTypeIds],
    wagonCount: consist.wagonCount,
    maxWagons: consist.maxWagons,
    wagons: consist.wagons.map((wagon) => ({
      ...wagon,
      cargoClasses: [...wagon.cargoClasses],
    })),
    capacity: consist.capacity,
    capacityByCargoClass: { ...consist.capacityByCargoClass },
    speed: consist.speed,
    hill: consist.hill,
    hillEmpty: consist.hillEmpty,
    range: TRAIN_RANGE_LABEL,
    runningCostPerDay: consist.runningCostPerDay,
    purchaseCost: consist.purchaseCost,
    canAddWagon: consist.canAddWagon,
    stats,
  };
}

export function listTrainDepotLocos(
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): TrainDepotLocoOption[] {
  const options: TrainDepotLocoOption[] = [];
  for (const type of registry.types) {
    if (!isTrainLocoType(type)) continue;
    options.push({
      id: type.id,
      name: type.name,
      maxSpeed: type.maxSpeed,
      maxWagons: type.maxWagons,
    });
  }
  return options;
}

export function listTrainDepotWagons(
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): TrainDepotWagonOption[] {
  const options: TrainDepotWagonOption[] = [];
  for (const type of registry.types) {
    if (!isTrainWagonType(type)) continue;
    options.push({
      id: type.id,
      name: type.name,
      capacity: type.capacity,
      speedLimit: type.speedLimit,
      cargoClasses: [...type.cargoClasses],
    });
  }
  return options;
}

export interface TrainDepotPanelOptions {
  readonly actions: TrainDepotActions;
  readonly depotId?: number | null;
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

export class TrainDepotPanel {
  readonly id = 'train-depot';
  private readonly actions: TrainDepotActions;
  private readonly registry: VehicleRegistry;
  private builder: ConsistBuilderState = createConsistBuilder(null);
  private depotId: number | null;
  private message: string | null = null;
  private error: string | null = null;
  private root: HTMLElement | null = null;
  private messageEl: HTMLElement | null = null;
  private buyButton: HTMLButtonElement | null = null;
  private statsEl: HTMLElement | null = null;
  private wagonsEl: HTMLElement | null = null;

  constructor(options: TrainDepotPanelOptions) {
    this.actions = options.actions;
    this.depotId = options.depotId ?? null;
    this.registry = options.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  }

  getConsist(): ConsistBuilderState {
    return { locoTypeId: this.builder.locoTypeId, wagonTypeIds: [...this.builder.wagonTypeIds] };
  }

  getView(): TrainDepotView | null {
    return buildTrainDepotView(this.builder, this.registry);
  }

  getDepotId(): number | null {
    return this.depotId;
  }

  setDepotId(depotId: number | null): void {
    this.depotId = depotId !== null && Number.isInteger(depotId) && depotId > 0 ? depotId : null;
    this.render();
  }

  getMessage(): string | null {
    return this.message;
  }

  getError(): string | null {
    return this.error;
  }

  setLoco(typeId: string): boolean {
    const result = setConsistLoco(this.builder, typeId, this.registry);
    if (!result.ok) {
      this.error = result.error;
      this.message = null;
      this.render();
      return false;
    }
    this.builder = result.builder;
    this.error = null;
    this.message = null;
    this.render();
    return true;
  }

  selectLoco(typeId: string): boolean {
    return this.setLoco(typeId);
  }

  addWagon(typeId: string): boolean {
    const result = addConsistWagon(this.builder, typeId, this.registry);
    if (!result.ok) {
      this.error = result.error;
      this.message = null;
      this.render();
      return false;
    }
    this.builder = result.builder;
    this.error = null;
    this.message = null;
    this.render();
    return true;
  }

  removeWagon(index: number): boolean {
    const result = removeConsistWagon(this.builder, index);
    if (!result.ok) {
      this.error = result.error;
      this.message = null;
      this.render();
      return false;
    }
    this.builder = result.builder;
    this.error = null;
    this.message = null;
    this.render();
    return true;
  }

  clearWagons(): void {
    this.builder = clearConsistWagons(this.builder);
    this.error = null;
    this.message = null;
    this.render();
  }

  buy(): TrainDepotActionResult {
    const view = this.getView();
    if (!view) {
      return this.fail('Choose a locomotive before buying a train.');
    }
    if (this.depotId === null) {
      return this.fail('Choose a rail depot before buying a train.');
    }
    const request: BuyVehicleRequest = {
      transport: 'train',
      depotId: this.depotId,
      typeId: view.locoTypeId,
      wagonTypeIds: [...view.wagonTypeIds],
    };
    let result: TrainDepotActionResult;
    try {
      result = this.actions.buyTrain({
        transport: request.transport,
        depotId: request.depotId,
        typeId: request.typeId,
        wagonTypeIds: request.wagonTypeIds ? [...request.wagonTypeIds] : [],
      });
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
    this.message = `Bought ${view.locoName} with ${view.wagonCount} wagon${view.wagonCount === 1 ? '' : 's'} for ${formatMoney(cost)}.`;
    this.render();
    return result;
  }

  private fail(message: string): TrainDepotActionResult {
    this.error = message;
    this.message = null;
    this.render();
    return { ok: false, error: message };
  }

  mount(root: HTMLElement): void {
    this.root = root;
    root.replaceChildren();
    const panel = makeElement('section', 'train-depot-panel');
    panel.dataset.panel = 'train-depot';
    const heading = makeElement('h3', 'train-depot-title', 'Train depot');
    panel.append(heading);

    const locoLabel = makeElement('label', 'train-depot-field', 'Locomotive');
    const locoSelect = makeElement('select', 'train-depot-loco');
    locoSelect.dataset.action = 'loco';
    const blank = makeElement('option', undefined, 'Choose a locomotive');
    blank.value = '';
    locoSelect.append(blank);
    for (const loco of listTrainDepotLocos(this.registry)) {
      const option = makeElement('option', undefined, `${loco.name} (max ${loco.maxWagons} wagons)`);
      option.value = loco.id;
      locoSelect.append(option);
    }
    locoSelect.addEventListener('change', () => {
      this.setLoco(locoSelect.value);
    });
    locoLabel.append(locoSelect);
    panel.append(locoLabel);

    const wagonsSection = makeElement('div', 'train-depot-wagons');
    panel.append(wagonsSection);
    this.wagonsEl = wagonsSection;

    const addRow = makeElement('div', 'train-depot-add-row');
    for (const wagon of listTrainDepotWagons(this.registry)) {
      const addButton = makeElement('button', 'train-depot-add-wagon', `+ ${wagon.name}`);
      addButton.type = 'button';
      addButton.dataset.action = 'add-wagon';
      addButton.dataset.wagonType = wagon.id;
      addButton.title = `${wagon.capacity} units, speed limit ${wagon.speedLimit}`;
      addButton.addEventListener('click', () => {
        this.addWagon(wagon.id);
      });
      addRow.append(addButton);
    }
    panel.append(addRow);

    const stats = makeElement('dl', 'train-depot-stats');
    panel.append(stats);
    this.statsEl = stats;

    const message = makeElement('p', 'train-depot-message');
    message.setAttribute('role', 'status');
    panel.append(message);
    this.messageEl = message;

    const buyButton = makeElement('button', 'train-depot-buy', 'Buy train');
    buyButton.type = 'button';
    buyButton.dataset.action = 'buy';
    buyButton.addEventListener('click', () => {
      this.buy();
    });
    panel.append(buyButton);
    this.buyButton = buyButton;

    root.append(panel);
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
    this.messageEl = null;
    this.buyButton = null;
    this.statsEl = null;
    this.wagonsEl = null;
  }

  render(): void {
    const root = this.root;
    if (!root) return;
    const view = this.getView();
    const locoSelect = root.querySelector('.train-depot-loco') as HTMLSelectElement | null;
    if (locoSelect) locoSelect.value = this.builder.locoTypeId ?? '';
    if (this.wagonsEl) {
      this.wagonsEl.replaceChildren();
      if (!view) {
        this.wagonsEl.append(
          makeElement('p', 'train-depot-empty', 'Pick a locomotive to start a consist.'),
        );
      } else {
        this.wagonsEl.append(
          makeElement(
            'p',
            'train-depot-count',
            `${view.wagonCount} of ${view.maxWagons} wagons`,
          ),
        );
        const list = makeElement('ul', 'train-depot-wagon-list');
        view.wagons.forEach((wagon, index) => {
          const row = makeElement('li', 'train-depot-wagon-row');
          row.dataset.index = String(index);
          row.append(
            makeElement(
              'span',
              'train-depot-wagon-name',
              `${wagon.name} (${wagon.capacity} units, limit ${wagon.speedLimit})`,
            ),
          );
          const remove = makeElement('button', 'train-depot-remove-wagon', 'Remove');
          remove.type = 'button';
          remove.dataset.action = 'remove-wagon';
          remove.dataset.index = String(index);
          remove.addEventListener('click', () => {
            this.removeWagon(index);
          });
          row.append(remove);
          list.append(row);
        });
        this.wagonsEl.append(list);
      }
    }
    if (this.statsEl) {
      this.statsEl.replaceChildren();
      if (view) {
        for (const stat of view.stats) {
          const row = makeElement('div', 'train-depot-stat');
          row.dataset.stat = stat.key;
          row.append(makeElement('dt', undefined, stat.label));
          row.append(makeElement('dd', undefined, stat.value));
          this.statsEl.append(row);
        }
      }
    }
    if (this.messageEl) {
      this.messageEl.textContent = this.error ?? this.message ?? '';
      this.messageEl.className = this.error
        ? 'train-depot-message train-depot-error'
        : 'train-depot-message';
      if (this.error) this.messageEl.setAttribute('role', 'alert');
      else this.messageEl.setAttribute('role', 'status');
    }
    if (this.buyButton) {
      this.buyButton.disabled = view === null || this.depotId === null;
      this.buyButton.title = this.depotId === null ? 'Choose a rail depot first.' : 'Buy this train';
    }
  }
}

export function createTrainDepotPanel(options: TrainDepotPanelOptions): TrainDepotPanel {
  return new TrainDepotPanel(options);
}
