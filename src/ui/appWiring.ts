import type { GameEvent } from '../sim/core/events';
import type { Simulation } from '../sim/simulation';
import { formatMoney } from './hud';
import type { UiEventPort } from './seams';

// FND-013 UI wiring for the app entry point.
//
// The HUD still polls one frozen snapshot per frame, but it now also reacts to
// simulation events from the FND-010 UI event port. Every event refreshes the
// HUD at once, and a paid delivery shows a short info toast. This module only
// reads the simulation through the HUD update and the event payload; it never
// writes to simulation state.

export interface HudLike {
  update(sim: Simulation): void;
  toast(text: string, kind?: 'info' | 'error'): void;
}

export interface HudEventWiringOptions {
  hud: HudLike;
  sim: Simulation;
  // UI event port (or any object with subscribe / dispose), usually simWiring.ui.events.
  events: Pick<UiEventPort, 'subscribe'> & { dispose?(): void };
  // Show an info toast when cargo is delivered. Default: true.
  deliveryToasts?: boolean;
  // Optional observer called after the HUD refresh for each event.
  onEvent?: (event: GameEvent, handled: number) => void;
}

export interface HudEventWiring {
  readonly handled: number;
  readonly lastEvent: GameEvent | null;
  dispose(): void;
}

// Short plain-language toast for one paid delivery event.
export function deliveryToastText(event: GameEvent): string | null {
  if (event.type !== 'deliveryPaid') return null;
  const { amount, payment } = event.payload;
  const units = Math.max(0, Math.floor(amount));
  return `Delivered ${units} unit${units === 1 ? '' : 's'} for ${formatMoney(payment)}.`;
}

export function wireHudEvents(options: HudEventWiringOptions): HudEventWiring {
  const { hud, sim, events } = options;
  if (!hud || typeof hud.update !== 'function' || typeof hud.toast !== 'function') {
    throw new TypeError('wireHudEvents needs a HUD with update and toast.');
  }
  const showDeliveryToasts = options.deliveryToasts !== false;
  let handled = 0;
  let lastEvent: GameEvent | null = null;
  let disposed = false;

  const off = events.subscribe((event) => {
    if (disposed) return;
    handled += 1;
    lastEvent = event;
    hud.update(sim);
    if (showDeliveryToasts) {
      const text = deliveryToastText(event);
      if (text) hud.toast(text, 'info');
    }
    options.onEvent?.(event, handled);
  });

  return {
    get handled(): number {
      return handled;
    },
    get lastEvent(): GameEvent | null {
      return lastEvent;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      off();
    },
  };
}
