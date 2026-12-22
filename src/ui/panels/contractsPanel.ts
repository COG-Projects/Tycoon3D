import {
  CONTRACT_DEFINITIONS,
  type ContractDefinition,
  type ContractGoal,
} from '../../data/economy/contracts';
import { SETTINGS } from '../../data/settings';
import {
  acceptGameContract,
  contractGoalLabel,
  normalizeContractState,
  type ContractState,
  type ContractStateCarrier,
} from '../../sim/economy/contracts';
import { formatMoney } from '../core/widgets';

// ECO-014 Contracts panel. Shows open offers, active contract progress and deadlines, and
// completed contracts in the live HUD. Plain TypeScript and DOM APIs only, no Three.js.
// The panel only reads contract state and calls the optional onAccept callback; it never
// changes simulation state.

export const SECONDS_PER_GAME_DAY = SETTINGS.ticksPerDay / SETTINGS.ticksPerSecond;

export interface ContractsPanelCallbacks {
  onAccept?: (contractId: string) => void;
}

export interface ContractsPanelUpdate {
  contracts?: ContractState;
  day?: number;
  definitions?: readonly ContractDefinition[];
}

export interface ContractOfferView {
  id: string;
  name: string;
  description: string;
  goalLabel: string;
  unitLabel: string;
  amount: number;
  deadlineDays: number;
  deadlineSeconds: number;
  reward: number;
  unlock: string | null;
  /** True when the contract failed earlier and can be accepted again. */
  failed: boolean;
}

export interface ActiveContractView {
  id: string;
  name: string;
  description: string;
  goalLabel: string;
  unitLabel: string;
  delivered: number;
  amount: number;
  acceptedDay: number;
  deadlineDay: number;
  daysLeft: number;
  secondsLeft: number;
  reward: number;
  unlock: string | null;
}

export interface ContractsPanelView {
  day: number;
  offers: ContractOfferView[];
  active: ActiveContractView[];
  completed: string[];
  failed: string[];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function withCommas(text: string): string {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Format a whole number with comma thousands separators. */
export function formatCount(value: number): string {
  return withCommas(String(Math.trunc(value)));
}

/** Unit word for a contract goal: cargo and rail goals count units, sea goals count deliveries. */
export function contractUnitLabel(goal: ContractGoal): string {
  return goal === 'sea_deliveries' ? 'deliveries' : 'units';
}

/** Real seconds a deadline lasts at 1x speed (one game day is 2 seconds). */
export function contractDeadlineSeconds(deadlineDays: number): number {
  return deadlineDays * SECONDS_PER_GAME_DAY;
}

/** Deadline text with both game days and the 2-second-day real time at 1x. */
export function formatContractDeadline(deadlineDays: number): string {
  const days = Math.max(0, Math.trunc(deadlineDays));
  return `${formatCount(days)} day${days === 1 ? '' : 's'} (${formatCount(contractDeadlineSeconds(days))} s at 1x)`;
}

/** Readable vehicle unlock name, for example "fuel_tanker" -> "Fuel Tanker". */
export function formatUnlockName(unlock: string | null): string {
  if (unlock === null) return '';
  return unlock
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatReward(reward: number): string {
  return formatMoney(reward);
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** Build the offers, active progress and completed lists the panel renders. */
export function buildContractsPanelView(
  rawContracts: unknown,
  day: number,
  definitions: readonly ContractDefinition[] = CONTRACT_DEFINITIONS,
): ContractsPanelView {
  if (typeof day !== 'number' || !Number.isFinite(day)) {
    throw new TypeError('Contracts panel day must be a finite number.');
  }
  if (!Array.isArray(definitions)) {
    throw new TypeError('Contracts panel definitions must be a list.');
  }
  const contracts = normalizeContractState(rawContracts);
  const today = Math.max(0, Math.floor(day));
  const completed = [...contracts.completed];
  const failed = [...contracts.failed];
  const completedSet = new Set(completed);
  const failedSet = new Set(failed);
  const activeIds = new Set(contracts.active.map((contract) => contract.id));

  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const active: ActiveContractView[] = [];
  for (const contract of contracts.active) {
    const definition = byId.get(contract.id);
    if (!definition) continue;
    const daysLeft = Math.max(0, contract.deadlineDay - today);
    active.push({
      id: contract.id,
      name: definition.name,
      description: definition.description,
      goalLabel: contractGoalLabel(definition.goal),
      unitLabel: contractUnitLabel(definition.goal),
      delivered: contract.delivered,
      amount: definition.amount,
      acceptedDay: contract.acceptedDay,
      deadlineDay: contract.deadlineDay,
      daysLeft,
      secondsLeft: daysLeft * SECONDS_PER_GAME_DAY,
      reward: definition.reward,
      unlock: definition.unlock,
    });
  }

  const offers: ContractOfferView[] = [];
  for (const definition of definitions) {
    if (completedSet.has(definition.id) || activeIds.has(definition.id)) continue;
    offers.push({
      id: definition.id,
      name: definition.name,
      description: definition.description,
      goalLabel: contractGoalLabel(definition.goal),
      unitLabel: contractUnitLabel(definition.goal),
      amount: definition.amount,
      deadlineDays: definition.deadlineDays,
      deadlineSeconds: contractDeadlineSeconds(definition.deadlineDays),
      reward: definition.reward,
      unlock: definition.unlock,
      failed: failedSet.has(definition.id),
    });
  }

  return { day: today, offers, active, completed, failed };
}

function panelSignature(view: ContractsPanelView): string {
  return JSON.stringify({
    day: view.day,
    offers: view.offers.map((offer) => [offer.id, offer.failed, offer.amount, offer.deadlineDays]),
    active: view.active.map((contract) => [
      contract.id,
      contract.delivered,
      contract.amount,
      contract.deadlineDay,
      contract.daysLeft,
    ]),
    completed: view.completed,
    failed: view.failed,
  });
}

function offerDetail(offer: ContractOfferView): string {
  const unlock = offer.unlock === null ? '' : ` · Unlocks: ${formatUnlockName(offer.unlock)}`;
  return `${offer.description} · Deadline: ${formatContractDeadline(offer.deadlineDays)} · Reward: ${formatReward(offer.reward)}${unlock}`;
}

function activeDetail(contract: ActiveContractView): string {
  const unlock = contract.unlock === null ? '' : ` · Unlocks: ${formatUnlockName(contract.unlock)}`;
  return (
    `${contract.goalLabel}: ${formatCount(contract.delivered)}/${formatCount(contract.amount)} ${contract.unitLabel}` +
    ` · Deadline: day ${formatCount(contract.deadlineDay)}` +
    ` (${formatCount(contract.daysLeft)} ${plural(contract.daysLeft, 'day', 'days')} left,` +
    ` ${formatCount(contract.secondsLeft)} s at 1x)` +
    ` · Reward: ${formatReward(contract.reward)}${unlock}`
  );
}

export class ContractsPanel {
  readonly id = 'contracts';

  private readonly callbacks: ContractsPanelCallbacks;
  private root: HTMLElement | null = null;
  private contracts: ContractState = normalizeContractState(undefined);
  private day = 0;
  private definitions: readonly ContractDefinition[] = CONTRACT_DEFINITIONS;
  private lastSignature = '';
  private renderCount = 0;

  constructor(callbacks: ContractsPanelCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Contracts panel needs a root element.');
    }
    if (this.root === root) {
      this.render(true);
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    this.lastSignature = '';
    this.render(true);
  }

  unmount(): void {
    if (this.root) this.detach();
    this.root = null;
  }

  private detach(): void {
    if (!this.root) return;
    this.root.replaceChildren();
  }

  update(update: ContractsPanelUpdate): void {
    if (!isRecord(update)) throw new TypeError('Contracts panel needs an update object.');
    if (update.contracts !== undefined) {
      if (!isRecord(update.contracts)) {
        throw new TypeError('Contracts panel contracts must be a contract state object.');
      }
      this.contracts = normalizeContractState(update.contracts);
    }
    if (update.day !== undefined) {
      if (typeof update.day !== 'number' || !Number.isFinite(update.day)) {
        throw new TypeError('Contracts panel day must be a finite number.');
      }
      this.day = Math.max(0, Math.floor(update.day));
    }
    if (update.definitions !== undefined) {
      if (!Array.isArray(update.definitions)) {
        throw new TypeError('Contracts panel definitions must be a list.');
      }
      this.definitions = [...update.definitions];
    }
    this.render(false);
  }

  getView(): ContractsPanelView {
    return buildContractsPanelView(this.contracts, this.day, this.definitions);
  }

  getDay(): number {
    return this.day;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  private render(force: boolean): void {
    this.renderCount += 1;
    const root = this.root;
    if (!root) return;
    const view = this.getView();
    const signature = panelSignature(view);
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;

    root.replaceChildren();

    const header = el('div', 'contracts-heading');
    header.textContent = `Contracts · Day ${view.day}`;

    const summary = el('div', 'contracts-summary');
    summary.textContent =
      `${view.active.length} active · ${view.offers.length} ${plural(view.offers.length, 'offer', 'offers')}` +
      ` · ${view.completed.length} completed`;

    const activeSection = el('section', 'contracts-section contracts-active');
    const activeHeading = el('div', 'contracts-section-heading');
    activeHeading.textContent = 'Active contracts';
    activeSection.append(activeHeading);
    if (view.active.length === 0) {
      const empty = el('div', 'contracts-empty');
      empty.textContent = 'No active contracts. Accept an offer below.';
      activeSection.append(empty);
    }
    for (const contract of view.active) {
      const row = el('div', 'contract-row contract-active');
      row.dataset.contractId = contract.id;
      row.dataset.status = 'active';
      row.dataset.delivered = String(contract.delivered);
      row.dataset.amount = String(contract.amount);
      row.dataset.deadlineDay = String(contract.deadlineDay);
      row.dataset.daysLeft = String(contract.daysLeft);
      row.dataset.secondsLeft = String(contract.secondsLeft);
      const title = el('div', 'contract-row-title');
      title.textContent =
        `${contract.name} — ${formatCount(contract.delivered)}/${formatCount(contract.amount)} ${contract.unitLabel}`;
      const detail = el('div', 'contract-row-detail');
      detail.textContent = activeDetail(contract);
      row.append(title, detail);
      activeSection.append(row);
    }

    const offersSection = el('section', 'contracts-section contracts-offers');
    const offersHeading = el('div', 'contracts-section-heading');
    offersHeading.textContent = 'Contract offers';
    offersSection.append(offersHeading);
    if (view.offers.length === 0) {
      const empty = el('div', 'contracts-empty');
      empty.textContent = 'No offers available right now.';
      offersSection.append(empty);
    }
    for (const offer of view.offers) {
      const row = el('div', `contract-row contract-offer${offer.failed ? ' is-failed' : ''}`);
      row.dataset.contractId = offer.id;
      row.dataset.status = offer.failed ? 'failed' : 'offer';
      row.dataset.amount = String(offer.amount);
      row.dataset.deadlineDays = String(offer.deadlineDays);
      row.dataset.deadlineSeconds = String(offer.deadlineSeconds);
      if (offer.unlock !== null) row.dataset.unlock = offer.unlock;

      const title = el('div', 'contract-row-title');
      title.textContent =
        `${offer.name} — ${offer.goalLabel}: ${formatCount(offer.amount)} ${offer.unitLabel}`;
      const detail = el('div', 'contract-row-detail');
      detail.textContent = offerDetail(offer);

      const button = el('button', 'contract-accept-btn');
      button.type = 'button';
      button.dataset.contractId = offer.id;
      button.dataset.action = offer.failed ? 'retry' : 'accept';
      button.textContent = offer.failed ? 'Retry' : 'Accept';
      button.title = `${button.textContent} ${offer.name}`;
      if (typeof button.setAttribute === 'function') {
        button.setAttribute('aria-label', `${button.textContent} contract: ${offer.name}`);
      }
      button.addEventListener('click', () => this.callbacks.onAccept?.(offer.id));

      row.append(title, detail, button);
      offersSection.append(row);
    }

    root.append(header, summary, activeSection, offersSection);

    if (view.completed.length > 0) {
      const completedSection = el('section', 'contracts-section contracts-completed');
      const completedHeading = el('div', 'contracts-section-heading');
      completedHeading.textContent = 'Completed contracts';
      completedSection.append(completedHeading);
      const definitionsById = new Map(this.definitions.map((definition) => [definition.id, definition]));
      for (const id of view.completed) {
        const row = el('div', 'contract-row contract-done');
        row.dataset.contractId = id;
        row.dataset.status = 'completed';
        row.textContent = definitionsById.get(id)?.name ?? id;
        completedSection.append(row);
      }
      root.append(completedSection);
    }
  }
}

// --- Live HUD wiring (ECO-014) ---

/** Update the open panel from the live game state: contract state plus the current day. */
export function buildContractsPanelUpdate(state: ContractStateCarrier): ContractsPanelUpdate {
  return { contracts: normalizeContractState(state.contracts), day: Math.floor(state.day) };
}

/** Frame-loop refresh interval for the open Contracts panel (twice per second). */
export const CONTRACTS_PANEL_REFRESH_MS = 500;

/** HUD shell surface the Contracts wiring calls; HudShell satisfies it. */
export interface ContractsPanelShell {
  registerPanel(
    panelId: 'contracts',
    renderer: (body: HTMLElement) => void | (() => void),
  ): unknown;
  getActivePanel(): string | null;
  open(panelId: string): boolean;
  toggle(panelId: string): boolean;
}

export interface ContractsPanelWiringOptions {
  shell: ContractsPanelShell;
  /**
   * Resolve the live game state at use time. A load or new game replaces the state object
   * (`Simulation.loadState` assigns `ctx.state = state`), so the wiring must never capture it.
   */
  getState: () => ContractStateCarrier;
  /** Guarded runner for frame and click errors (main.ts passes errorBoundary.run). */
  run?: (label: string, fn: () => void) => void;
  /** Minimum time between frame refreshes while the panel is open; default 500 ms. */
  refreshMs?: number;
}

export interface ContractsPanelWiring {
  /** Show or hide the panel from the hotkey. Blocked overlays (save, onboarding) ignore it. */
  handleHotkey(blocked: boolean): boolean;
  /** Re-render the panel after a save load when it is the active panel. */
  refreshAfterLoad(): void;
  /** Frame-loop refresh: update the open panel at most every refreshMs. Returns true when it updated. */
  refreshFrame(now: number): boolean;
  /** The mounted panel instance, or null before the panel first opens. */
  getPanel(): ContractsPanel | null;
}

/**
 * Register the Contracts panel in the HUD shell and return the hooks main.ts calls.
 * The live state is resolved through getState on every use, so a load or new game that replaces
 * the state object stays live. Accepting an offer mutates the live game state through
 * acceptGameContract and refreshes the panel at once; the frame hook keeps progress and
 * deadlines live while the panel is open.
 */
export function wireContractsPanel(options: ContractsPanelWiringOptions): ContractsPanelWiring {
  if (!isRecord(options)) throw new TypeError('Contracts panel wiring needs an options object.');
  const shell = options.shell as ContractsPanelShell | undefined;
  if (!shell || typeof shell.registerPanel !== 'function') {
    throw new TypeError('Contracts panel wiring needs a HUD shell.');
  }
  const getState = options.getState as (() => ContractStateCarrier) | undefined;
  if (typeof getState !== 'function') {
    throw new TypeError('Contracts panel wiring needs a state getter.');
  }
  const resolveState = (): ContractStateCarrier => {
    const current = getState();
    if (!current || typeof current !== 'object') {
      throw new TypeError('Contracts panel state getter must return a game state.');
    }
    return current;
  };
  const run = typeof options.run === 'function' ? options.run : (_label: string, fn: () => void): void => fn();
  const refreshMs = options.refreshMs ?? CONTRACTS_PANEL_REFRESH_MS;
  if (typeof refreshMs !== 'number' || !Number.isFinite(refreshMs) || refreshMs < 0) {
    throw new TypeError('Contracts panel refresh interval must be a non-negative number.');
  }

  let panel: ContractsPanel | null = null;
  let lastRefresh = Number.NEGATIVE_INFINITY;

  const accept = (contractId: string): void => {
    run('contracts.accept', () => {
      // Resolve at click time: a load or new game replaces the live state object.
      const state = resolveState();
      acceptGameContract(state, contractId);
      panel?.update(buildContractsPanelUpdate(state));
    });
  };

  shell.registerPanel('contracts', (body) => {
    panel ??= new ContractsPanel({ onAccept: accept });
    panel.update(buildContractsPanelUpdate(resolveState()));
    panel.mount(body);
    return () => {
      panel?.unmount();
    };
  });

  return {
    handleHotkey(blocked: boolean): boolean {
      if (blocked) return false;
      return shell.toggle('contracts');
    },
    refreshAfterLoad(): void {
      if (shell.getActivePanel() === 'contracts') shell.open('contracts');
    },
    refreshFrame(now: number): boolean {
      if (shell.getActivePanel() !== 'contracts' || !panel) return false;
      if (now - lastRefresh < refreshMs) return false;
      lastRefresh = now;
      let updated = false;
      run('frame.contracts', () => {
        panel?.update(buildContractsPanelUpdate(resolveState()));
        updated = true;
      });
      return updated;
    },
    getPanel(): ContractsPanel | null {
      return panel;
    },
  };
}
