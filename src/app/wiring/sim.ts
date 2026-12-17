import { connectSimEvents } from '../../audio/eventHooks';
import {
  createRenderSeam,
  getRenderSeam,
  type RenderEventQueueOptions,
  type RenderSeam,
} from '../../render/seams';
import { createActions, type SimActions } from '../../sim/core/actions';
import type { EventBus } from '../../sim/core/events';
import type { FleetState } from '../../sim/fleet/types';
import type { Simulation } from '../../sim/simulation';
import { createUiSeam, getUiSeam, type UiSeam } from '../../ui/seams';

// FND-013 simulation wiring for the app entry point.
//
// Connects one live Simulation to the FND-004 action/event seam, the FND-010 UI
// seam and the FND-010 render seam. All three share one event bus and one action
// wrapper, so UI, render and audio (wireAudio) see the same events. The fleet
// view is the live state fleet from Simulation.fleet; nothing here mutates state
// directly.

export interface SimWiringOptions {
  // Use an existing action seam instead of the shared one for this simulation.
  actions?: SimActions;
  // Optional event filter or limit for the render event queue.
  renderQueue?: RenderEventQueueOptions;
  // Use the cached seams for this simulation (default true). Set false to get
  // fresh seams that do not disturb another caller's cached subscriptions.
  sharedSeams?: boolean;
}

export interface SimWiring {
  readonly sim: Simulation;
  // FND-004 action seam. UI actions and ticks go through this object.
  readonly actions: SimActions;
  // Shared event bus (the same bus that audio listens to).
  readonly events: EventBus;
  // FND-010 UI seam: frozen snapshots, action port and event port.
  readonly ui: UiSeam;
  // FND-010 render seam: narrow state view, event queue and layer registry.
  readonly render: RenderSeam;
  // Live fleet view of the game state (vehicles, routes, groups, unlocks).
  readonly fleet: FleetState;
  dispose(): void;
}

// The action wrapper every app layer shares for one simulation. wireAudio uses
// the same connection, so actions called here emit on the audio event feed.
export function resolveSimActions(sim: Simulation): SimActions {
  const connection = connectSimEvents(sim);
  return connection?.actions ?? createActions(sim);
}

export function wireSim(sim: Simulation, options: SimWiringOptions = {}): SimWiring {
  if (!sim || typeof sim !== 'object') {
    throw new TypeError('wireSim needs a Simulation.');
  }
  const actions = options.actions ?? resolveSimActions(sim);
  const shared = options.sharedSeams !== false;
  const ui = shared
    ? getUiSeam(sim, { actions })
    : createUiSeam(sim, { actions });
  const render = shared
    ? getRenderSeam(sim, { actions, queue: options.renderQueue })
    : createRenderSeam(sim, { actions, queue: options.renderQueue });

  let disposed = false;
  return {
    sim,
    actions,
    events: actions.events,
    ui,
    render,
    get fleet(): FleetState {
      return sim.fleet;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      ui.dispose();
      render.dispose();
    },
  };
}
