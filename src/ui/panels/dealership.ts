import {
  DEALERSHIP_DEPOT_KINDS,
  DEALERSHIP_DEPOT_LABELS,
  DEALERSHIP_NEEDS_DEPOT,
  DealershipCardsPanel,
  type ConsistBuilderState,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
  type DealershipCallbacks,
  type DealershipMessage,
  type DealershipPanelInput,
  type DealershipView,
} from './dealershipCards';
import type { DepotKind, TransportKind } from '../../sim/fleet/types';

// UI-006 dealership UI.
//
// The dealership reuses the VEH-004 card builder and panel. This layer adds the
// player-facing buy path: every action error is shown in the panel and names the
// depot kind needed for that transport (road depot, rail depot, hangar or
// boatyard). It only calls the onBuy action callback and never changes game
// state itself. Transport tabs, available and locked cards, stats, unlock needs
// and the train consist builder come from DealershipCardsPanel.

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

export class DealershipPanel {
  readonly id = 'dealership';

  private readonly callbacks: DealershipCallbacks;
  private readonly cards: DealershipCardsPanel;

  constructor(callbacks: DealershipCallbacks = {}) {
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
    this.cards.mount(root);
  }

  unmount(): void {
    this.cards.unmount();
  }

  update(input: DealershipPanelInput): void {
    this.cards.update(input);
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
    this.cards.setTab(transport);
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
