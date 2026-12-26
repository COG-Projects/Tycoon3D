import type { TransportKind } from '../../../data/vehicles/types';
import { formatMoney } from '../../core/widgets';
import { computeUnlockProgress, type VehicleRegistry } from '../../../sim/unlocks/registry';
import {
  DEALERSHIP_NEEDS_DEPOT,
  DEALERSHIP_TAB_LABELS,
  DEALERSHIP_VEHICLE_REGISTRY,
  addConsistWagon,
  buildConsistView,
  buildDealershipView,
  classLabel,
  clearConsistWagons,
  cloneBuilder,
  createConsistBuilder,
  isDealershipTab,
  isRecord,
  removeConsistWagon,
  sanitizeConsistBuilder,
  setConsistLoco,
  type ConsistBuilderState,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
  type DealershipCallbacks,
  type DealershipMessage,
  type DealershipPanelInput,
  type DealershipVehicleCard,
  type DealershipView,
} from './model';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// True when node is a direct child of root. Works for a real HTMLCollection and for the array
// children of test DOMs.
function isAttachedTo(root: HTMLElement, node: HTMLElement | null): node is HTMLElement {
  if (!node) return false;
  const children = root.children;
  return !!children && Array.prototype.indexOf.call(children, node) >= 0;
}

// Dealership cards panel: transport tabs, available and locked cards with stats and unlock
// needs, and a consist builder on the train tab. It reads a view built from the unlock state
// and calls the buy/tab/consist callbacks. It never changes the game state or unlock state.
export class DealershipCardsPanel {
  readonly id = 'dealershipCards';

  private readonly callbacks: DealershipCallbacks;
  private root: HTMLElement | null = null;
  private input: DealershipPanelInput | null = null;
  private view: DealershipView | null = null;
  private tab: TransportKind = 'truck';
  private consist: ConsistBuilderState = createConsistBuilder(null);
  private message: DealershipMessage | null = null;
  // The stable rendered node while mounted. Rebuilding only its content keeps nodes that a
  // parent panel appends next to it (for example the dealership comparison block) in place.
  private panelEl: HTMLElement | null = null;
  // Full live registry for the train consist when a filter narrows the cards registry.
  private consistRegistryOverride: VehicleRegistry | null = null;

  constructor(callbacks: DealershipCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Dealership panel needs a root element.');
    }
    // Mounting again keeps one click listener: the same root just re-renders, a new root
    // takes over after the old root is cleared and detached.
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
      }
      this.root.replaceChildren();
    }
    this.panelEl = null;
    this.root = root;
    root.addEventListener('click', this.onClick);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
      }
      this.root.replaceChildren();
    }
    this.root = null;
    this.panelEl = null;
  }

  // New unlock state or year from the game. The panel copies nothing from it and never changes it.
  update(input: DealershipPanelInput): void {
    if (
      !isRecord(input) ||
      !isRecord(input.unlockState) ||
      typeof input.year !== 'number' ||
      !Number.isFinite(input.year)
    ) {
      throw new TypeError('Dealership panel needs an unlock state and a finite year.');
    }
    this.input = input;
    // Drop picks that are no longer unlocked, for example after a new game starts. The
    // consist validates against the full live registry, not a registry narrowed by a filter.
    this.consist = sanitizeConsistBuilder(
      this.consist,
      input.unlockState,
      input.year,
      this.consistRegistry(),
    );
    this.message = null;
    this.render();
  }

  getTab(): TransportKind {
    return this.tab;
  }

  getConsist(): ConsistBuilderState {
    return cloneBuilder(this.consist);
  }

  getView(): DealershipView | null {
    return this.view;
  }

  getMessage(): DealershipMessage | null {
    return this.message ? { ...this.message } : null;
  }

  setTab(transport: TransportKind): void {
    if (!isDealershipTab(transport)) {
      this.fail(`Unknown dealership tab: ${String(transport)}.`);
      return;
    }
    if (this.tab === transport) return;
    this.tab = transport;
    this.message = null;
    this.callbacks.onTabChange?.(transport);
    this.render();
  }

  selectLoco(typeId: string): void {
    if (!this.availableForConsist(typeId)) return;
    const result = setConsistLoco(this.consist, typeId, this.consistRegistry());
    if (!result.ok) {
      this.fail(result.error);
      return;
    }
    this.consist = result.builder;
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  addWagon(typeId: string): void {
    if (!this.availableForConsist(typeId)) return;
    const result = addConsistWagon(this.consist, typeId, this.consistRegistry());
    if (!result.ok) {
      this.fail(result.error);
      return;
    }
    this.consist = result.builder;
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  // Consist picks need game data, a known type and an unlocked type. Locked cards stay locked.
  private availableForConsist(typeId: string): boolean {
    if (!this.input) {
      this.fail('Dealership has no game data.');
      return false;
    }
    const type = this.consistRegistry().byId.get(typeId);
    if (!type) {
      this.fail(`Unknown vehicle type: ${String(typeId)}.`);
      return false;
    }
    const progress = computeUnlockProgress(type, this.input.unlockState, this.input.year);
    if (!progress.unlocked) {
      this.fail(`Vehicle type ${type.id} is locked.`);
      return false;
    }
    return true;
  }

  removeWagon(index: number): void {
    const result = removeConsistWagon(this.consist, index);
    if (!result.ok) {
      this.fail(result.error);
      return;
    }
    this.consist = result.builder;
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  clearWagons(): void {
    this.consist = clearConsistWagons(this.consist);
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  // Buy the chosen vehicle on non-train tabs, or the built consist on the train tab.
  buy(typeId?: string): void {
    if (!this.input) {
      this.fail('Dealership has no game data.');
      return;
    }
    if (this.tab === 'train') {
      const consistRegistry = this.consistRegistry();
      const recipe = sanitizeConsistBuilder(
        this.consist,
        this.input.unlockState,
        this.input.year,
        consistRegistry,
      );
      const consist = buildConsistView(recipe, consistRegistry);
      if (!consist) {
        this.fail('Choose a locomotive before buying a train.');
        return;
      }
      this.dispatchBuy({
        transport: 'train',
        typeId: consist.locoTypeId,
        wagonTypeIds: [...consist.buyRequest.wagonTypeIds],
      });
      return;
    }
    const id = typeId ?? '';
    const type = id.trim() === '' ? undefined : this.registry().byId.get(id);
    if (!type) {
      this.fail(`Unknown vehicle type: ${String(typeId ?? '')}.`);
      return;
    }
    if (type.transport !== this.tab) {
      this.fail(`Vehicle type ${type.id} is not on the ${DEALERSHIP_TAB_LABELS[this.tab]} tab.`);
      return;
    }
    const progress = computeUnlockProgress(type, this.input.unlockState, this.input.year);
    if (!progress.unlocked) {
      this.fail(`Vehicle type ${type.id} is locked.`);
      return;
    }
    this.dispatchBuy({ transport: type.transport, typeId: type.id });
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button =
      target && typeof target.closest === 'function'
        ? target.closest<HTMLButtonElement>('button[data-action]')
        : null;
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    const typeId = button.dataset.typeId;
    if (action === 'tab') {
      const transport = button.dataset.transport;
      if (isDealershipTab(transport)) this.setTab(transport);
      return;
    }
    if (action === 'select-loco') {
      if (typeId !== undefined) this.selectLoco(typeId);
      return;
    }
    if (action === 'add-wagon') {
      if (typeId !== undefined) this.addWagon(typeId);
      return;
    }
    if (action === 'remove-wagon') {
      this.removeWagon(Number(button.dataset.index));
      return;
    }
    if (action === 'clear-wagons') {
      this.clearWagons();
      return;
    }
    if (action === 'buy') {
      if (this.tab === 'train') this.buy();
      else if (typeId !== undefined) this.buy(typeId);
    }
  };

  private registry(): VehicleRegistry {
    return this.input?.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  }

  // Registry for the train consist builder: the full live registry when a filter narrows the
  // registry used for the rendered cards, so filters never drop or refuse a valid pick.
  private consistRegistry(): VehicleRegistry {
    return this.consistRegistryOverride ?? this.registry();
  }

  // The dealership panel passes the full live registry here when a filter narrows the
  // registry used for the cards, so the consist builder validates, shows and buys picks
  // against the live registry. Null falls back to the cards registry.
  setConsistRegistry(registry: VehicleRegistry | null): void {
    this.consistRegistryOverride = registry ?? null;
  }

  private fail(text: string): void {
    this.message = { kind: 'error', text };
    this.render();
  }

  private dispatchBuy(request: DealershipBuyRequest): void {
    const callback = this.callbacks.onBuy;
    if (!callback) {
      this.fail('No buy action is connected.');
      return;
    }
    let outcome: DealershipBuyOutcome | void;
    try {
      outcome = callback(request);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
      return;
    }
    if (outcome && outcome.ok === false) {
      this.fail(outcome.error && outcome.error.trim() !== '' ? outcome.error : 'Purchase failed.');
      return;
    }
    this.message = null;
    this.render();
  }

  // Cards, tab counts and unlock needs follow the cards registry (narrowed when a filter is
  // active). The consist builder stays on the full live registry, so a filter that hides the
  // chosen locomotive or wagons keeps every pick and its live stats.
  private withLiveConsist(view: DealershipView): DealershipView {
    const input = this.input;
    const registry = this.consistRegistry();
    if (!input || registry === this.registry()) return view;
    const consistBuilder = sanitizeConsistBuilder(
      this.consist,
      input.unlockState,
      input.year,
      registry,
    );
    const consist = view.transport === 'train' ? buildConsistView(consistBuilder, registry) : null;
    return { ...view, consistBuilder, consist };
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    if (!this.input) {
      const previous = this.panelEl;
      if (previous !== null && isAttachedTo(root, previous)) root.removeChild(previous);
      this.panelEl = null;
      this.view = null;
      return;
    }
    const built = buildDealershipView({
      unlockState: this.input.unlockState,
      year: this.input.year,
      registry: this.input.registry,
      contractNames: this.input.contractNames,
      transport: this.tab,
      consist: this.consist,
    });
    const view = this.withLiveConsist(built);
    this.view = view;

    // Rebuild only this panel's own node so nodes a parent appends next to it stay in place.
    // A node detached by an external clear of the root is replaced with a fresh one.
    const previous = this.panelEl;
    let panel = previous !== null && isAttachedTo(root, previous) ? previous : null;
    if (panel) {
      panel.replaceChildren();
    } else {
      panel = el('div', 'dealership-panel');
      this.panelEl = panel;
      root.append(panel);
    }
    panel.append(this.renderTabs(view));
    panel.append(this.renderTabSummary(view));
    if (this.message) {
      const message = el('p', `dealership-message ${this.message.kind}`);
      message.textContent = this.message.text;
      panel.append(message);
    }
    panel.append(this.renderCards(view));
    if (view.transport === 'train') panel.append(this.renderConsist(view));
  }

  private renderTabs(view: DealershipView): HTMLElement {
    const nav = el('div', 'dealership-tabs');
    for (const tab of view.tabs) {
      const button = el(
        'button',
        `dealership-tab${tab.transport === view.transport ? ' active' : ''}`,
      );
      button.type = 'button';
      button.dataset.action = 'tab';
      button.dataset.transport = tab.transport;
      button.textContent = `${tab.label} (${tab.availableCount}/${tab.totalCount})`;
      button.title = tab.firstLocked
        ? `First locked: ${tab.firstLocked.name} — ${tab.firstLocked.remainingNeeds.join('; ')}`
        : 'All types available';
      nav.append(button);
    }
    return nav;
  }

  // Visible mode line: transport, its classes and the first locked card with exact needs.
  private renderTabSummary(view: DealershipView): HTMLElement {
    const summary = el('p', 'dealership-tab-summary');
    const tab = view.tabs.find((entry) => entry.transport === view.transport);
    if (!tab) {
      summary.textContent = '';
      return summary;
    }
    const parts: string[] = [DEALERSHIP_TAB_LABELS[tab.transport]];
    parts.push(tab.classes.length > 0 ? `Classes: ${tab.classes.map(classLabel).join(', ')}` : 'Classes: none');
    if (tab.firstLocked) {
      const needs = tab.firstLocked.remainingNeeds.join('; ');
      parts.push(needs === '' ? `Next unlock: ${tab.firstLocked.name}` : `Next unlock: ${tab.firstLocked.name} — ${needs}`);
    } else if (tab.totalCount > 0) {
      parts.push('All types available');
    } else {
      parts.push('No types yet');
    }
    summary.textContent = parts.join(' · ');
    return summary;
  }

  private renderCards(view: DealershipView): HTMLElement {
    const list = el('div', 'dealership-cards');
    if (view.cards.length === 0) {
      const empty = el('p', 'dealership-empty');
      empty.textContent = `No ${DEALERSHIP_TAB_LABELS[view.transport].toLowerCase()} types yet.`;
      list.append(empty);
      return list;
    }
    for (const card of view.cards) list.append(this.renderCard(card));
    return list;
  }

  private renderCard(card: DealershipVehicleCard): HTMLElement {
    const section = el('section', `dealership-card ${card.unlocked ? 'available' : 'locked'}`);
    section.dataset.typeId = card.typeId;

    const head = el('div', 'dealership-card-head');
    const name = el('h3', 'dealership-card-name');
    name.textContent = card.name;
    const summary = el('p', 'dealership-card-summary');
    summary.textContent = card.summary.join(' · ');
    head.append(name, summary);

    const description = el('p', 'dealership-card-desc');
    description.textContent = card.description;

    const stats = el('ul', 'dealership-stats');
    for (const stat of card.stats) {
      const item = el('li', 'dealership-stat');
      item.dataset.label = stat.label;
      item.textContent = `${stat.label}: ${stat.value}`;
      stats.append(item);
    }
    section.append(head, description, stats);

    if (card.locked) section.append(this.renderUnlock(card));

    const actions = el('div', 'dealership-actions');
    if (card.unlocked && card.transport === 'train' && card.role !== null) {
      if (card.role === 'loco') {
        const selected = this.consist.locoTypeId === card.typeId;
        const button = el(
          'button',
          `dealership-action dealership-select-loco${selected ? ' active' : ''}`,
        );
        button.type = 'button';
        button.dataset.action = 'select-loco';
        button.dataset.typeId = card.typeId;
        button.textContent = selected ? 'Selected locomotive' : 'Use as locomotive';
        actions.append(button);
      } else {
        const button = el('button', 'dealership-action dealership-add-wagon');
        button.type = 'button';
        button.dataset.action = 'add-wagon';
        button.dataset.typeId = card.typeId;
        button.textContent = 'Add wagon to consist';
        actions.append(button);
      }
    } else {
      const button = el(
        'button',
        `dealership-action dealership-buy${card.locked ? ' locked' : ''}`,
      );
      button.type = 'button';
      button.dataset.action = 'buy';
      button.dataset.typeId = card.typeId;
      button.textContent = card.locked ? 'Locked' : 'Buy';
      button.disabled = card.locked;
      button.title = card.locked
        ? card.unlock.remainingNeeds.join('; ')
        : card.buyHint;
      actions.append(button);
    }
    const hint = el('p', 'dealership-depot-hint');
    hint.textContent = card.buyHint;
    actions.append(hint);
    section.append(actions);
    return section;
  }

  private renderUnlock(card: DealershipVehicleCard): HTMLElement {
    const block = el('div', 'dealership-unlock');
    const title = el('p', 'dealership-unlock-title');
    title.textContent = 'Locked';
    block.append(title);

    const year = el('p', 'dealership-unlock-year');
    year.textContent = card.unlock.year.text;
    year.dataset.met = String(card.unlock.year.met);
    block.append(year);

    if (card.unlock.contract.id !== null && card.unlock.contract.name !== null) {
      const contract = el('p', 'dealership-unlock-contract');
      contract.textContent = card.unlock.contract.text;
      contract.dataset.contractId = card.unlock.contract.id;
      contract.dataset.contractName = card.unlock.contract.name;
      contract.dataset.completed = String(card.unlock.contract.completed);
      block.append(contract);
    }

    if (card.unlock.milestones.length > 0) {
      const milestones = el('ul', 'dealership-milestones');
      for (const milestone of card.unlock.milestones) {
        const item = el('li', `dealership-milestone${milestone.met ? ' met' : ''}`);
        item.dataset.stat = milestone.stat;
        item.dataset.current = String(milestone.current);
        item.dataset.atLeast = String(milestone.atLeast);
        item.textContent = milestone.text;
        milestones.append(item);
      }
      block.append(milestones);
    }

    const needs = el('ul', 'dealership-needs');
    for (const need of card.unlock.remainingNeeds) {
      const item = el('li', 'dealership-need');
      item.textContent = need;
      needs.append(item);
    }
    block.append(needs);
    return block;
  }

  private renderConsist(view: DealershipView): HTMLElement {
    const section = el('section', 'dealership-consist');
    const title = el('h3', 'dealership-consist-title');
    title.textContent = 'Consist builder';
    section.append(title);
    const builder = view.consist;
    if (!builder) {
      const hint = el('p', 'dealership-consist-hint');
      hint.textContent = 'Choose an available locomotive to build a train.';
      section.append(hint);
      return section;
    }

    const summary = el('p', 'dealership-consist-summary');
    summary.textContent = `${builder.locoName} + ${builder.wagonCount} of ${builder.maxWagons} wagons`;
    section.append(summary);

    const wagons = el('ul', 'dealership-consist-wagons');
    if (builder.wagons.length === 0) {
      const empty = el('li', 'dealership-consist-empty');
      empty.textContent = 'No wagons yet.';
      wagons.append(empty);
    }
    builder.wagons.forEach((wagon, index) => {
      const item = el('li', 'dealership-consist-wagon');
      item.dataset.typeId = wagon.typeId;
      item.dataset.index = String(index);
      const text = el('span', 'dealership-consist-wagon-name');
      text.textContent = `${wagon.name} (${wagon.capacity}, ${wagon.cargoClasses.join(', ')})`;
      const remove = el('button', 'dealership-remove-wagon');
      remove.type = 'button';
      remove.dataset.action = 'remove-wagon';
      remove.dataset.index = String(index);
      remove.textContent = 'Remove';
      item.append(text, remove);
      wagons.append(item);
    });
    section.append(wagons);

    const stats = el('ul', 'dealership-consist-stats');
    for (const stat of builder.stats) {
      const item = el('li', 'dealership-consist-stat');
      item.dataset.label = stat.label;
      item.textContent = `${stat.label}: ${stat.value}`;
      stats.append(item);
    }
    section.append(stats);

    const actions = el('div', 'dealership-actions');
    const clear = el('button', 'dealership-clear-wagons');
    clear.type = 'button';
    clear.dataset.action = 'clear-wagons';
    clear.textContent = 'Clear wagons';
    clear.disabled = builder.wagons.length === 0;
    actions.append(clear);
    const buy = el('button', 'dealership-buy-consist');
    buy.type = 'button';
    buy.dataset.action = 'buy';
    buy.textContent = `Buy train (${formatMoney(builder.purchaseCost)})`;
    actions.append(buy);
    const hint = el('p', 'dealership-depot-hint');
    hint.textContent = DEALERSHIP_NEEDS_DEPOT.train;
    actions.append(hint);
    section.append(actions);
    return section;
  }
}
