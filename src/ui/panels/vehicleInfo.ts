import type { GameState } from '../../sim/types';
import type { FleetState } from '../../sim/fleet/types';
import {
  FLEET_STATUS_LABELS,
  buildFleetListView,
  type FleetRowView,
  type FleetUnitView,
} from './fleetList';

// UI-025 vehicle info panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// Shows the type, status, cargo, route and profit of a selected vehicle. Row data comes from
// the shared fleet list view builder (buildFleetListView), so names, status, cargo, route and
// profit stay in one place. The panel is read-only: the view builder and the panel never
// write to the game state.

export interface VehicleInfoUnit {
  readonly unitId: number;
  readonly typeId: string;
  readonly typeName: string;
  readonly role: string | null;
  readonly conditionText: string;
  readonly cargoText: string;
}

export interface VehicleInfoView {
  readonly vehicleId: number;
  readonly name: string;
  readonly transport: string;
  readonly transportLabel: string;
  readonly typeId: string;
  readonly typeName: string;
  readonly vehicleClass: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly cargoId: string | null;
  readonly cargoName: string;
  readonly cargoAmount: number;
  readonly capacity: number;
  readonly fillPercent: number;
  readonly cargoText: string;
  readonly routeId: number | null;
  readonly routeName: string;
  readonly profit: number;
  readonly profitPerDay: number;
  readonly profitText: string;
  readonly alert: string | null;
  readonly alertText: string;
  readonly conditionText: string;
  readonly ageText: string;
  readonly unitSummary: string;
  readonly units: readonly VehicleInfoUnit[];
  readonly routeSummary: string;
  readonly profitSummary: string;
  readonly typeSummary: string;
  readonly statusSummary: string;
  readonly cargoSummary: string;
}

export interface VehicleInfoInput {
  readonly state: GameState;
  readonly vehicleId: number | null | undefined;
}

// --- Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readUnits(row: FleetRowView): VehicleInfoUnit[] {
  return (row.units ?? []).map((unit: FleetUnitView) => ({
    unitId: unit.unitId,
    typeId: unit.typeId,
    typeName: unit.typeName,
    role: unit.role,
    conditionText: unit.conditionText,
    cargoText: unit.cargoText,
  }));
}

function statusText(row: FleetRowView): string {
  if (row.statusLabel) return row.statusLabel;
  return FLEET_STATUS_LABELS[row.status] ?? row.status;
}

// --- View builder ---

/**
 * Build the read-only vehicle info view. Returns null when the vehicle id is not in the
 * state. Throws TypeError for a malformed state or vehicle id.
 */
export function buildVehicleInfoView(state: GameState, vehicleId: number): VehicleInfoView | null {
  if (!Number.isInteger(vehicleId) || vehicleId < 1) {
    throw new TypeError('Vehicle info needs a positive integer vehicle id.');
  }
  if (
    !isRecord(state) ||
    !Array.isArray((state as unknown as FleetState).vehicles) ||
    !Array.isArray((state as unknown as FleetState).routes) ||
    !Array.isArray((state as unknown as FleetState).groups)
  ) {
    throw new TypeError('Vehicle info needs a game state with vehicles, routes and groups.');
  }
  const fleet = state as unknown as FleetState;
  const view = buildFleetListView({ fleet });
  const row = view.rows.find((entry) => entry.vehicleId === vehicleId) ?? null;
  if (!row) return null;

  const statusLabel = statusText(row);
  const routeSummary = row.routeId === null ? 'No route' : row.routeName || `Route ${row.routeId}`;
  const profitSummary = row.profitText;
  const typeSummary = [row.typeName, row.vehicleClass, row.era !== null ? `era ${row.era}` : '']
    .filter((part) => part !== '')
    .join(' · ');
  const statusSummary = row.alert ? `${statusLabel} · ${row.alert}` : statusLabel;
  const cargoSummary =
    row.cargoAmount > 0
      ? `${row.cargoText} of ${row.capacity} (${row.fillPercent}%)`
      : `Empty of ${row.capacity}`;

  return {
    vehicleId: row.vehicleId,
    name: row.name,
    transport: row.transport,
    transportLabel: row.transportLabel,
    typeId: row.typeId,
    typeName: row.typeName,
    vehicleClass: row.vehicleClass,
    status: row.status,
    statusLabel,
    cargoId: row.cargoId,
    cargoName: row.cargoName,
    cargoAmount: row.cargoAmount,
    capacity: row.capacity,
    fillPercent: row.fillPercent,
    cargoText: row.cargoText,
    routeId: row.routeId,
    routeName: row.routeName,
    profit: row.profit,
    profitPerDay: row.profitPerDay,
    profitText: row.profitText,
    alert: row.alert,
    alertText: row.alertText,
    conditionText: row.conditionText,
    ageText: row.ageText,
    unitSummary: row.unitSummary,
    units: readUnits(row),
    routeSummary,
    profitSummary,
    typeSummary,
    statusSummary,
    cargoSummary,
  };
}

// --- DOM helpers ---

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class VehicleInfoPanel {
  readonly id = 'vehicleInfo';

  private root: HTMLElement | null = null;
  private vehicleId: number | null = null;
  private view: VehicleInfoView | null = null;
  private message: { readonly kind: 'info' | 'error'; readonly text: string } | null = null;

  mount(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Vehicle info panel needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) this.root.replaceChildren();
    this.root = root;
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
  }

  update(input: VehicleInfoInput): void {
    if (!isRecord(input)) {
      throw new TypeError('Vehicle info update needs a state and a vehicle id.');
    }
    this.vehicleId = input.vehicleId ?? null;
    this.message = null;
    this.view = null;
    if (this.vehicleId !== null) {
      try {
        this.view = buildVehicleInfoView(input.state, this.vehicleId);
        if (!this.view) {
          this.message = { kind: 'info', text: `Vehicle ${this.vehicleId} was not found.` };
        }
      } catch (error) {
        this.message = {
          kind: 'error',
          text: error instanceof Error ? error.message : 'Cannot read vehicle info.',
        };
      }
    }
    this.render();
  }

  getView(): VehicleInfoView | null {
    return this.view;
  }

  getMessage(): { readonly kind: 'info' | 'error'; readonly text: string } | null {
    return this.message ? { ...this.message } : null;
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    const panel = el('div', 'vehicle-info');
    panel.dataset.vehicleId = this.vehicleId !== null ? String(this.vehicleId) : '';
    panel.dataset.hasVehicle = this.view ? 'true' : 'false';

    const title = el('h3', 'vehicle-info-title');
    title.textContent = this.view ? this.view.name : 'Vehicle info';
    panel.append(title);

    if (this.message) {
      const message = el('p', `vehicle-info-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    if (this.view) {
      panel.dataset.transport = this.view.transport;
      panel.dataset.status = this.view.status;

      const subtitle = el('div', 'vehicle-info-subtitle');
      const transport = el('span', 'vehicle-info-transport');
      transport.textContent = this.view.transportLabel;
      const type = el('span', 'vehicle-info-type');
      type.textContent = this.view.typeSummary;
      subtitle.append(transport, type);
      panel.append(subtitle);

      const rows = el('dl', 'vehicle-info-rows');
      const addRow = (labelText: string, valueText: string, key: string): void => {
        const row = el('div', `vehicle-info-row vehicle-info-row-${key}`);
        row.dataset.field = key;
        const label = el('dt', 'vehicle-info-row-label');
        label.textContent = labelText;
        const value = el('dd', 'vehicle-info-row-value');
        value.textContent = valueText;
        row.append(label, value);
        rows.append(row);
      };
      addRow('Type', this.view.typeSummary, 'type');
      addRow('Status', this.view.statusSummary, 'status');
      addRow('Cargo', this.view.cargoSummary, 'cargo');
      addRow('Route', this.view.routeSummary, 'route');
      addRow('Profit', this.view.profitSummary, 'profit');
      addRow('Units', this.view.unitSummary, 'units');
      addRow('Condition', this.view.conditionText, 'condition');
      addRow('Age', this.view.ageText, 'age');
      panel.append(rows);

      if (this.view.alert) {
        const alert = el('p', 'vehicle-info-alert');
        alert.textContent = this.view.alert;
        panel.append(alert);
      }

      if (this.view.units.length > 1) {
        const list = el('ul', 'vehicle-info-unit-list');
        for (const unit of this.view.units) {
          const item = el('li', 'vehicle-info-unit');
          item.dataset.unitId = String(unit.unitId);
          const parts = [unit.typeName, unit.cargoText, unit.conditionText];
          if (unit.role) parts.splice(1, 0, unit.role);
          item.textContent = parts.join(' · ');
          list.append(item);
        }
        panel.append(list);
      }
    } else if (!this.message) {
      const empty = el('p', 'vehicle-info-empty');
      empty.textContent = 'Select a vehicle to see its details.';
      panel.append(empty);
    }

    root.append(panel);
  }
}

export function createVehicleInfoPanel(): VehicleInfoPanel {
  return new VehicleInfoPanel();
}
