import {
  DEALERSHIP_DEPOT_KINDS,
  DEALERSHIP_DEPOT_LABELS,
  DEALERSHIP_NEEDS_DEPOT,
  DEALERSHIP_VEHICLE_REGISTRY,
  DealershipCardsPanel,
  classLabel,
  type ConsistBuilderState,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
  type DealershipCallbacks,
  type DealershipMessage,
  type DealershipPanelInput,
  type DealershipView,
} from './dealershipCards';
import {
  compareDealershipVehicles,
  dealershipFilterAria,
  dealershipFilterOptions,
  filterDealershipVehicles,
  normalizeDealershipFilterCriteria,
  type DealershipAvailability,
  type DealershipComparison,
  type DealershipFilterCriteria,
  type DealershipFilterDimension,
  type DealershipFilterOption,
} from './dealershipFilters';
import type { VehicleType } from '../../data/vehicles/types';
import type { DepotKind, TransportKind } from '../../sim/fleet/types';
import type { VehicleRegistry } from '../../sim/unlocks/registry';

// UI-006 dealership UI.
//
// The dealership reuses the VEH-004 card builder and panel. This layer adds the
// player-facing buy path: every action error is shown in the panel and names the
// depot kind needed for that transport (road depot, rail depot, hangar or
// boatyard). It only calls the onBuy action callback and never changes game
// state itself. Transport tabs, available and locked cards, stats, unlock needs
// and the train consist builder come from DealershipCardsPanel.
//
// UI-062 mounts VEH-012 dealership filters and comparison on top of the cards:
// filter changes run through dealershipFilters with the active unlock state and
// game year, the filtered view hides non-matching cards, and two vehicles can be
// compared side by side.

export * from './dealershipCards';

const DEPOT_UNDERSCORE_LABELS: readonly [DepotKind, string][] = [
  ['road_depot', 'road depot'],
  ['rail_depot', 'rail depot'],
];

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

export interface DealershipPanelCallbacks extends DealershipCallbacks {
  onFilterChange?: (criteria: DealershipFilterCriteria) => void;
  onCompareChange?: (comparison: DealershipComparison | null) => void;
}

function criteriaIsActive(criteria: DealershipFilterCriteria): boolean {
  if (criteria.availability !== undefined && criteria.availability !== null && criteria.availability !== 'all') {
    return true;
  }
  if (criteria.transport !== undefined && criteria.transport !== null) return true;
  if (criteria.vehicleClass !== undefined && criteria.vehicleClass !== null) return true;
  if (criteria.era !== undefined && criteria.era !== null) return true;
  if (criteria.cargoClass !== undefined && criteria.cargoClass !== null) return true;
  if (criteria.minRange !== undefined && criteria.minRange !== null) return true;
  if (criteria.maxRange !== undefined && criteria.maxRange !== null) return true;
  if (criteria.draft !== undefined && criteria.draft !== null) return true;
  if (criteria.airport !== undefined && criteria.airport !== null) return true;
  if (typeof criteria.query === 'string' && criteria.query.trim() !== '') return true;
  return false;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function setAria(node: HTMLElement, attrs: Record<string, string | number | boolean>): void {
  if (typeof node.setAttribute !== 'function') return;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
}

export class DealershipPanel {
  readonly id = 'dealership';

  private readonly callbacks: DealershipPanelCallbacks;
  private readonly cards: DealershipCardsPanel;
  private root: HTMLElement | null = null;
  private input: DealershipPanelInput | null = null;
  private criteria: DealershipFilterCriteria = {};
  private compareLeftId: string | null = null;
  private compareRightId: string | null = null;

  constructor(callbacks: DealershipPanelCallbacks = {}) {
    this.callbacks = { ...callbacks };
    this.cards = new DealershipCardsPanel({
      onBuy: (request) => this.dispatchBuy(request),
      onTabChange: (transport) => {
        this.callbacks.onTabChange?.(transport);
      },
      onConsistChange: (builder) => {
        this.callbacks.onConsistChange?.(builder);
      },
    });
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Dealership panel needs a root element.');
    }
    if (this.root === root) {
      this.cards.mount(root);
      this.renderFilterControls();
      return;
    }
    this.detachRoot();
    this.cards.mount(root);
    this.root = root;
    // Attach after the cards panel so card clicks re-render first and our filter bar follows.
    root.addEventListener('click', this.onRootClick);
    root.addEventListener('change', this.onRootChange);
    root.addEventListener('input', this.onRootInput);
    this.renderFilterControls();
  }

  unmount(): void {
    this.detachRoot();
    this.cards.unmount();
  }

  update(input: DealershipPanelInput): void {
    this.cards.update(input);
    this.input = input;
    this.renderFilterControls();
  }

  getTab(): TransportKind {
    return this.cards.getTab();
  }

  getConsist(): ConsistBuilderState {
    return this.cards.getConsist();
  }

  // Filtered view: cards are filtered with dealershipFilters for the current unlock state and year.
  getView(): DealershipView | null {
    const view = this.cards.getView();
    if (!view) return null;
    if (!criteriaIsActive(this.criteria)) return view;
    const allowed = new Set(this.getFilteredTypes().map((type) => type.id));
    const cards = view.cards.filter((card) => allowed.has(card.typeId));
    return {
      ...view,
      cards,
      available: cards.filter((card) => card.unlocked),
      locked: cards.filter((card) => card.locked),
    };
  }

  getMessage(): DealershipMessage | null {
    return this.cards.getMessage();
  }

  setTab(transport: TransportKind): void {
    this.cards.setTab(transport);
    this.renderFilterControls();
  }

  selectLoco(typeId: string): void {
    this.cards.selectLoco(typeId);
    this.renderFilterControls();
  }

  addWagon(typeId: string): void {
    this.cards.addWagon(typeId);
    this.renderFilterControls();
  }

  removeWagon(index: number): void {
    this.cards.removeWagon(index);
    this.renderFilterControls();
  }

  clearWagons(): void {
    this.cards.clearWagons();
    this.renderFilterControls();
  }

  buy(typeId?: string): void {
    this.cards.buy(typeId);
    this.renderFilterControls();
  }

  // --- VEH-012 filters ---

  getFilter(): DealershipFilterCriteria {
    return { ...this.criteria };
  }

  setFilter(criteria: unknown): DealershipFilterCriteria {
    this.updateCriteria(normalizeDealershipFilterCriteria(criteria ?? {}));
    this.renderFilterControls();
    return { ...this.criteria };
  }

  clearFilter(): void {
    this.setFilter({});
  }

  // Registry types of the active tab that match the active filter for the current year.
  getFilteredTypes(): VehicleType[] {
    if (!this.input) return [];
    const registry = this.input.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
    const transport = this.cards.getTab();
    const types = registry.types.filter((type) => type.transport === transport);
    return filterDealershipVehicles(types, this.input.unlockState, this.input.year, this.criteria);
  }

  getFilterOptions(dimension: DealershipFilterDimension): DealershipFilterOption[] {
    if (!this.input) return [];
    const registry = this.input.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
    const transport = this.cards.getTab();
    const types = registry.types.filter((type) => type.transport === transport);
    return dealershipFilterOptions(types, this.input.unlockState, this.input.year, dimension);
  }

  // --- VEH-012 side-by-side comparison ---

  setCompare(leftId: string | null, rightId: string | null = null): boolean {
    const left = this.resolveType(leftId);
    const right = this.resolveType(rightId);
    if (left === null && right === null && (leftId === null || leftId === '') && (rightId === null || rightId === '')) {
      this.compareLeftId = null;
      this.compareRightId = null;
      this.callbacks.onCompareChange?.(null);
      this.renderFilterControls();
      return true;
    }
    if (left === null || right === null) return false;
    this.compareLeftId = left.id;
    this.compareRightId = right.id;
    this.callbacks.onCompareChange?.(this.getComparison());
    this.renderFilterControls();
    return true;
  }

  clearComparison(): void {
    this.setCompare(null, null);
  }

  getComparison(): DealershipComparison | null {
    const left = this.resolveType(this.compareLeftId);
    const right = this.resolveType(this.compareRightId);
    if (left === null || right === null) return null;
    return compareDealershipVehicles(left, right);
  }

  // --- Internal helpers ---

  private detachRoot(): void {
    const root = this.root;
    if (!root) return;
    if (typeof root.removeEventListener === 'function') {
      root.removeEventListener('click', this.onRootClick);
      root.removeEventListener('change', this.onRootChange);
      root.removeEventListener('input', this.onRootInput);
    }
    this.root = null;
  }

  private registry(): VehicleRegistry {
    return this.input?.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  }

  private resolveType(typeId: unknown): VehicleType | null {
    if (typeof typeId !== 'string' || typeId.trim() === '') return null;
    return this.registry().byId.get(typeId) ?? null;
  }

  private updateCriteria(criteria: DealershipFilterCriteria): void {
    this.criteria = normalizeDealershipFilterCriteria(criteria);
    this.callbacks.onFilterChange?.({ ...this.criteria });
  }

  private supportsDomControls(): boolean {
    const root = this.root as unknown as { querySelector?: unknown } | null;
    return root !== null && typeof root.querySelector === 'function' && typeof document !== 'undefined';
  }

  private readonly onRootClick = (event: Event): void => {
    const target = event.target as (HTMLElement & { closest?: (selector: string) => HTMLElement | null }) | null;
    if (target && typeof target.closest === 'function') {
      const button = target.closest<HTMLElement>('button[data-action]');
      const action = button?.dataset.action ?? '';
      const value = button?.dataset.value ?? '';
      if (action === 'dealership-filter-availability') {
        this.updateCriteria({
          ...this.criteria,
          availability: value === 'all' ? undefined : (value as DealershipAvailability),
        });
      } else if (action === 'dealership-filter-class') {
        this.updateCriteria({
          ...this.criteria,
          vehicleClass: value === 'all' ? undefined : (value as DealershipFilterCriteria['vehicleClass']),
        });
      } else if (action === 'dealership-filter-era') {
        this.updateCriteria({
          ...this.criteria,
          era: value === 'all' ? undefined : (Number(value) as DealershipFilterCriteria['era']),
        });
      } else if (action === 'dealership-filter-clear') {
        this.updateCriteria({});
        this.callbacks.onFilterChange?.({});
      }
    }
    // Card clicks render first; re-append the filter bar and re-apply the active filter.
    this.renderFilterControls();
  };

  private readonly onRootChange = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    const value = typeof target.value === 'string' ? target.value : '';
    const role = target.dataset.role;
    if (role === 'dealership-filter-query') {
      this.applyQuery(value);
      this.renderFilterControls();
      return;
    }
    if (role === 'dealership-compare-left' || role === 'dealership-compare-right') {
      const type = this.resolveType(value);
      if (role === 'dealership-compare-left') this.compareLeftId = type ? type.id : null;
      else this.compareRightId = type ? type.id : null;
      this.callbacks.onCompareChange?.(this.getComparison());
    }
    this.renderFilterControls();
  };

  private readonly onRootInput = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    if (target.dataset.role === 'dealership-filter-query') {
      this.applyQuery(typeof target.value === 'string' ? target.value : '');
    }
  };

  private applyQuery(value: string): void {
    const trimmed = value.trim();
    this.updateCriteria({ ...this.criteria, query: trimmed === '' ? undefined : value });
    this.pruneCards();
  }

  private renderFilterControls(): void {
    const root = this.root;
    if (!root || !this.supportsDomControls()) return;
    const panel = root.querySelector('.dealership-panel');
    if (!panel) return;
    const existing = panel.querySelector('.dealership-filters');
    if (existing && typeof existing.remove === 'function') existing.remove();
    if (this.input) panel.append(this.buildFilterBar());
    this.pruneCards();
  }

  private pruneCards(): void {
    const root = this.root;
    if (!root || !this.input || !this.supportsDomControls()) return;
    const panel = root.querySelector('.dealership-panel');
    if (!panel || typeof panel.querySelectorAll !== 'function') return;
    const view = this.getView();
    if (!view) return;
    const allowed = new Set(view.cards.map((card) => card.typeId));
    for (const card of Array.from(panel.querySelectorAll('.dealership-card'))) {
      const element = card as HTMLElement;
      const typeId = element.dataset?.typeId;
      if (!typeId) continue;
      const hidden = !allowed.has(typeId);
      // Toggle visibility so clearing a filter brings the same card nodes back.
      element.hidden = hidden;
      if (element.style) element.style.display = hidden ? 'none' : '';
    }
  }

  private buildFilterBar(): HTMLElement {
    const bar = makeEl('div', 'dealership-filters');
    if (!this.input) return bar;
    const registry = this.registry();
    const transport = this.cards.getTab();
    const tabTypes = registry.types.filter((type) => type.transport === transport);
    const totalTypes = tabTypes.length;

    const optionButton = (
      dimension: DealershipFilterDimension,
      action: string,
      value: string,
      text: string,
      count: number,
      selected: boolean,
    ): HTMLButtonElement => {
      const button = makeEl('button', `dealership-filter-option${selected ? ' active' : ''}`);
      button.type = 'button';
      button.dataset.action = action;
      button.dataset.value = value;
      button.dataset.dimension = dimension;
      button.textContent = `${text} (${count})`;
      setAria(button, dealershipFilterAria(dimension, value, selected, count));
      return button;
    };

    // Availability: all, available or locked for the active year and unlock progress.
    const availabilityGroup = makeEl('div', 'dealership-filter-group');
    availabilityGroup.dataset.dimension = 'availability';
    const availabilityLabel = makeEl('span', 'dealership-filter-label');
    availabilityLabel.textContent = 'Availability';
    availabilityGroup.append(availabilityLabel);
    const availabilityCounts = new Map(
      this.getFilterOptions('availability').map((option) => [option.value, option.count]),
    );
    const availabilityNow = this.criteria.availability ?? 'all';
    for (const [value, label] of [
      ['all', 'All'],
      ['available', 'Available'],
      ['locked', 'Locked'],
    ] as const) {
      const count =
        value === 'all'
          ? totalTypes
          : value === 'available'
            ? (availabilityCounts.get('available') ?? 0)
            : (availabilityCounts.get('locked') ?? 0);
      availabilityGroup.append(
        optionButton(
          'availability',
          'dealership-filter-availability',
          value,
          label,
          count,
          availabilityNow === value,
        ),
      );
    }
    bar.append(availabilityGroup);

    // Vehicle class.
    const classGroup = makeEl('div', 'dealership-filter-group');
    classGroup.dataset.dimension = 'vehicleClass';
    const classLabelNode = makeEl('span', 'dealership-filter-label');
    classLabelNode.textContent = 'Class';
    classGroup.append(classLabelNode);
    const classNow = this.criteria.vehicleClass ?? 'all';
    classGroup.append(
      optionButton('vehicleClass', 'dealership-filter-class', 'all', 'All', totalTypes, classNow === 'all'),
    );
    for (const option of this.getFilterOptions('vehicleClass')) {
      classGroup.append(
        optionButton(
          'vehicleClass',
          'dealership-filter-class',
          option.value,
          classLabel(option.value),
          option.count,
          classNow === option.value,
        ),
      );
    }
    bar.append(classGroup);

    // Era.
    const eraGroup = makeEl('div', 'dealership-filter-group');
    eraGroup.dataset.dimension = 'era';
    const eraLabelNode = makeEl('span', 'dealership-filter-label');
    eraLabelNode.textContent = 'Era';
    eraGroup.append(eraLabelNode);
    const eraNow = this.criteria.era !== undefined && this.criteria.era !== null ? String(this.criteria.era) : 'all';
    eraGroup.append(
      optionButton('era', 'dealership-filter-era', 'all', 'All', totalTypes, eraNow === 'all'),
    );
    for (const option of this.getFilterOptions('era')) {
      eraGroup.append(
        optionButton(
          'era',
          'dealership-filter-era',
          option.value,
          `Era ${option.value}`,
          option.count,
          eraNow === option.value,
        ),
      );
    }
    bar.append(eraGroup);

    if (criteriaIsActive(this.criteria)) {
      const clear = makeEl('button', 'dealership-filter-clear');
      clear.type = 'button';
      clear.dataset.action = 'dealership-filter-clear';
      clear.textContent = 'Clear filters';
      bar.append(clear);
    }

    const query = makeEl('input', 'dealership-filter-query');
    query.type = 'search';
    query.dataset.role = 'dealership-filter-query';
    query.value = this.criteria.query ?? '';
    query.title = 'Search vehicles by id, name or description';
    setAria(query, { 'aria-label': 'Search dealership vehicles' });
    bar.append(query);

    // Side-by-side comparison selects and table.
    const compare = makeEl('div', 'dealership-compare');
    const makeSelect = (role: string, title: string, selectedId: string | null): HTMLSelectElement => {
      const select = makeEl('select', 'dealership-compare-select');
      select.dataset.role = role;
      select.title = title;
      const placeholder = makeEl('option', '');
      placeholder.value = '';
      placeholder.textContent = 'Choose vehicle to compare';
      select.append(placeholder);
      for (const type of tabTypes) {
        const option = makeEl('option', '');
        option.value = type.id;
        option.textContent = `${type.name} (${type.id})`;
        select.append(option);
      }
      select.value = selectedId !== null && tabTypes.some((type) => type.id === selectedId) ? selectedId : '';
      return select;
    };
    compare.append(
      makeSelect('dealership-compare-left', 'Compare this vehicle', this.compareLeftId),
      makeSelect('dealership-compare-right', 'With this vehicle', this.compareRightId),
    );
    bar.append(compare);

    const comparison = this.getComparison();
    if (comparison) {
      const section = makeEl('div', 'dealership-comparison');
      section.dataset.left = comparison.leftId;
      section.dataset.right = comparison.rightId;
      const heading = makeEl('h4', 'dealership-comparison-title');
      heading.textContent = `${comparison.leftName} vs ${comparison.rightName}`;
      section.append(heading);
      const rows = makeEl('div', 'dealership-comparison-rows');
      for (const row of comparison.rows) {
        const item = makeEl('div', 'dealership-comparison-row');
        item.dataset.field = row.field;
        item.dataset.better = row.better;
        const labelNode = makeEl('span', 'dealership-comparison-label');
        labelNode.textContent = row.label;
        const leftNode = makeEl('span', 'dealership-comparison-left');
        leftNode.textContent = row.left;
        const rightNode = makeEl('span', 'dealership-comparison-right');
        rightNode.textContent = row.right;
        item.append(labelNode, leftNode, rightNode);
        rows.append(item);
      }
      section.append(rows);
      bar.append(section);
    }

    if (criteriaIsActive(this.criteria) && this.getFilteredTypes().length === 0) {
      const empty = makeEl('p', 'dealership-filter-empty');
      empty.textContent = 'No vehicles match the active filters.';
      bar.append(empty);
    }
    return bar;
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

export function createDealershipPanel(callbacks: DealershipPanelCallbacks = {}): DealershipPanel {
  return new DealershipPanel(callbacks);
}
