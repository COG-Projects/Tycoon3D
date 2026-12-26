import {
  DEALERSHIP_DEPOT_KINDS,
  DEALERSHIP_DEPOT_LABELS,
  DEALERSHIP_NEEDS_DEPOT,
  DEALERSHIP_VEHICLE_REGISTRY,
  DealershipCardsPanel,
  type ConsistBuilderState,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
  type DealershipCallbacks,
  type DealershipMessage,
  type DealershipPanelInput,
  type DealershipView,
} from './dealershipCards';
import {
  cloneDealershipComparison,
  compareDealershipVehicles,
  dealershipFilterOptions,
  filterDealershipVehicles,
  findDealershipType,
  hasActiveDealershipFilter,
  normalizeDealershipFilterCriteria,
  type DealershipComparison,
  type DealershipFilterCriteria,
  type DealershipFilterOption,
} from './dealershipFilters';
import type { VehicleType } from '../../data/vehicles/types';
import type { DepotKind, TransportKind } from '../../sim/fleet/types';
import { createVehicleRegistry, type VehicleRegistry } from '../../sim/unlocks/registry';

// UI-006 dealership UI.
//
// The dealership reuses the VEH-004 card builder and panel. This layer adds the
// player-facing buy path: every action error is shown in the panel and names the
// depot kind needed for that transport (road depot, rail depot, hangar or
// boatyard). It only calls the onBuy action callback and never changes game
// state itself. Transport tabs, available and locked cards, stats, unlock needs
// and the train consist builder come from DealershipCardsPanel.
//
// UI-074 mounts the VEH-012 dealership filters and comparison in the panel:
// - setFilters narrows the registry the cards panel renders, using
//   filterDealershipVehicles with the live unlock state and the current game year, so cards,
//   tab counts and availability all follow the filter and unlock progress; the train consist
//   builder validates, shows and buys picks against the full live registry, so a filter
//   never drops a chosen locomotive or wagon;
// - getFilteredTypes lists the matching vehicle types for the current unlock state and year;
// - compareVehicles compares two types with compareDealershipVehicles and renders the real
//   stat rows under the mounted cards until the next update, tab change, filter change or
//   clear. The block sits next to the cards panel's stable node, so cards-panel consist and
//   buy clicks keep it mounted and in step with getComparison();

export * from './dealershipCards';

const DEPOT_UNDERSCORE_LABELS: readonly [DepotKind, string][] = [
  ['road_depot', 'road depot'],
  ['rail_depot', 'rail depot'],
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// Friendly depot names for raw action errors such as "needs a road_depot".
export function humanizeDepotKinds(text: string): string {
  let out = text;
  for (const [kind, label] of DEPOT_UNDERSCORE_LABELS) {
    out = out.replace(new RegExp(`\\b${kind}\\b`, 'gi'), label);
  }
  return out;
}

export function depotHintFor(transport: TransportKind): string {
  return DEALERSHIP_NEEDS_DEPOT[transport];
}

export function errorNamesDepotKind(transport: TransportKind, text: string): boolean {
  const label = DEALERSHIP_DEPOT_LABELS[DEALERSHIP_DEPOT_KINDS[transport]];
  return humanizeDepotKinds(text).toLowerCase().includes(label.toLowerCase());
}

// Ensure a buy error names the depot kind needed to buy this transport. Action errors
// with underscore kinds are cleaned up; errors that do not mention the needed kind get
// the exact "Needs a ..." hint appended.
export function normalizeDealershipBuyError(
  transport: TransportKind,
  error?: string | null,
): string {
  const hint = depotHintFor(transport);
  const raw = typeof error === 'string' ? error.trim() : '';
  let base = raw === '' ? 'Purchase failed.' : humanizeDepotKinds(raw);
  if (base.toLowerCase().includes(hint.toLowerCase()) || errorNamesDepotKind(transport, base)) {
    return base;
  }
  if (!/[.!?]$/.test(base)) base = `${base}.`;
  return `${base} ${hint}`;
}

export class DealershipPanel {
  readonly id = 'dealership';

  private readonly callbacks: DealershipCallbacks;
  private readonly cards: DealershipCardsPanel;
  private root: HTMLElement | null = null;
  private input: DealershipPanelInput | null = null;
  private filters: DealershipFilterCriteria = {};
  private comparison: DealershipComparison | null = null;

  constructor(callbacks: DealershipCallbacks = {}) {
    this.callbacks = { ...callbacks };
    this.cards = new DealershipCardsPanel({
      onBuy: (request) => this.dispatchBuy(request),
      onTabChange: (transport) => {
        // Tab changes from cards clicks or direct calls clear the comparison, so the state
        // and the mounted block stay in step.
        this.clearComparison();
        this.callbacks.onTabChange?.(transport);
      },
      onConsistChange: (builder) => {
        this.callbacks.onConsistChange?.(builder);
      },
    });
  }

  mount(root: HTMLElement): void {
    this.root = root;
    this.cards.mount(root);
    this.renderComparison();
  }

  unmount(): void {
    this.root = null;
    this.comparison = null;
    this.cards.unmount();
  }

  update(input: DealershipPanelInput): void {
    this.comparison = null;
    this.clearComparisonDom();
    this.refreshCards(input);
    this.input = input;
  }

  getTab(): TransportKind {
    return this.cards.getTab();
  }

  getConsist(): ConsistBuilderState {
    return this.cards.getConsist();
  }

  getView(): DealershipView | null {
    return this.cards.getView();
  }

  getMessage(): DealershipMessage | null {
    return this.cards.getMessage();
  }

  setTab(transport: TransportKind): void {
    this.comparison = null;
    this.cards.setTab(transport);
    this.clearComparisonDom();
  }

  selectLoco(typeId: string): void {
    this.cards.selectLoco(typeId);
  }

  addWagon(typeId: string): void {
    this.cards.addWagon(typeId);
  }

  removeWagon(index: number): void {
    this.cards.removeWagon(index);
  }

  clearWagons(): void {
    this.cards.clearWagons();
  }

  buy(typeId?: string): void {
    this.cards.buy(typeId);
  }

  // --- Dealership filters and comparison (VEH-012 mounted in the panel) ---

  private baseRegistry(input: DealershipPanelInput | null = this.input): VehicleRegistry {
    return input?.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  }

  // Input for the cards panel. When a filter is active the cards panel gets a registry with
  // only the matching types for the current unlock state and game year, so its cards, tab
  // counts and unlock needs all follow the filter. Without a filter the input passes through.
  private cardsInput(input: DealershipPanelInput): DealershipPanelInput {
    if (!hasActiveDealershipFilter(this.filters)) return input;
    const registry = this.baseRegistry(input);
    const types = filterDealershipVehicles(registry.types, input.unlockState, input.year, this.filters);
    return { ...input, registry: createVehicleRegistry(types) };
  }

  // Refresh the cards panel. The cards may render a registry narrowed by the active filter,
  // while the consist builder keeps validating and showing picks against the full live
  // registry passed alongside it.
  private refreshCards(input: DealershipPanelInput): void {
    this.cards.setConsistRegistry(this.baseRegistry(input));
    this.cards.update(this.cardsInput(input));
  }

  getFilters(): DealershipFilterCriteria {
    return { ...this.filters };
  }

  // Set the dealership filter criteria. Invalid criteria throw. The mounted cards re-render
  // with only the matching types for the current unlock state and game year.
  setFilters(criteria: unknown): DealershipFilterCriteria {
    const normalized = normalizeDealershipFilterCriteria(criteria);
    this.filters = normalized;
    this.comparison = null;
    if (this.input) {
      this.refreshCards(this.input);
    }
    this.clearComparisonDom();
    return this.getFilters();
  }

  clearFilters(): void {
    this.setFilters({});
  }

  // Vehicle types of the live registry that match the current filters, in registry order,
  // with availability computed from the live unlock state and game year.
  getFilteredTypes(): VehicleType[] {
    const input = this.input;
    if (!input) return [];
    return filterDealershipVehicles(
      this.baseRegistry(input).types,
      input.unlockState,
      input.year,
      this.filters,
    );
  }

  // Filter options for one dimension with counts for the current unlock state and game year.
  getFilterOptions(
    dimension: 'transport' | 'vehicleClass' | 'era' | 'cargoClass' | 'availability' | 'airport' | 'draft',
  ): DealershipFilterOption[] {
    const input = this.input;
    if (!input) return [];
    return dealershipFilterOptions(
      this.baseRegistry(input).types,
      input.unlockState,
      input.year,
      dimension,
    );
  }

  // Compare two vehicle types of the live registry by id. Rows use the real stats and better
  // flags from dealershipFilters. Unknown ids throw. The comparison is rendered in a block
  // next to the mounted cards until the next update, tab change, filter change or clear;
  // cards-panel consist and buy clicks keep the block mounted and getComparison() set.
  compareVehicles(leftId: unknown, rightId: unknown): DealershipComparison {
    const types = this.baseRegistry().types;
    const left = findDealershipType(types, leftId);
    if (!left) throw new Error(`Unknown vehicle type: ${String(leftId)}.`);
    const right = findDealershipType(types, rightId);
    if (!right) throw new Error(`Unknown vehicle type: ${String(rightId)}.`);
    this.comparison = compareDealershipVehicles(left, right);
    this.renderComparison();
    return cloneDealershipComparison(this.comparison);
  }

  getComparison(): DealershipComparison | null {
    return this.comparison ? cloneDealershipComparison(this.comparison) : null;
  }

  clearComparison(): void {
    this.comparison = null;
    this.clearComparisonDom();
  }

  private clearComparisonDom(): void {
    const root = this.root;
    if (!root || !root.children) return;
    for (const child of Array.from(root.children)) {
      const node = child as HTMLElement;
      if (node.dataset && node.dataset.role === 'comparison') root.removeChild(child);
    }
  }

  private renderComparison(): void {
    const root = this.root;
    if (!root) return;
    this.clearComparisonDom();
    const comparison = this.comparison;
    if (!comparison) return;
    const box = el('div', 'dealership-compare');
    box.dataset.role = 'comparison';
    box.dataset.leftId = comparison.leftId;
    box.dataset.rightId = comparison.rightId;
    const title = el('h4', 'dealership-compare-title');
    title.textContent = `Compare: ${comparison.leftName} vs ${comparison.rightName}`;
    box.append(title);
    const list = el('ul', 'dealership-compare-rows');
    let leftWins = 0;
    let rightWins = 0;
    for (const row of comparison.rows) {
      const item = el('li', 'dealership-compare-row');
      item.dataset.field = row.field;
      item.dataset.better = row.better;
      item.textContent = `${row.label}: ${row.left} vs ${row.right}`;
      if (row.better === 'left') leftWins++;
      else if (row.better === 'right') rightWins++;
      list.append(item);
    }
    box.append(list);
    const summary = el('p', 'dealership-compare-summary');
    summary.textContent = `${comparison.leftName} better on ${leftWins}, ${comparison.rightName} better on ${rightWins}.`;
    box.append(summary);
    root.append(box);
  }

  private dispatchBuy(request: DealershipBuyRequest): DealershipBuyOutcome {
    const callback = this.callbacks.onBuy;
    if (!callback) {
      return {
        ok: false,
        error: normalizeDealershipBuyError(request.transport, 'No buy action is connected.'),
      };
    }
    const requestCopy: DealershipBuyRequest =
      request.wagonTypeIds !== undefined
        ? {
            transport: request.transport,
            typeId: request.typeId,
            wagonTypeIds: [...request.wagonTypeIds],
          }
        : { transport: request.transport, typeId: request.typeId };

    let outcome: DealershipBuyOutcome | void;
    try {
      outcome = callback(requestCopy);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        error: normalizeDealershipBuyError(request.transport, message),
      };
    }
    if (outcome && outcome.ok === false) {
      return {
        ok: false,
        error: normalizeDealershipBuyError(request.transport, outcome.error),
      };
    }
    return outcome && outcome.ok === true ? outcome : { ok: true };
  }
}

export function createDealershipPanel(callbacks: DealershipCallbacks = {}): DealershipPanel {
  return new DealershipPanel(callbacks);
}
