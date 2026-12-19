// HUD facade. Panel modules live under src/ui/panels/ and share the update
// contract in src/ui/core/panels.ts. Existing imports from src/ui/hud stay valid.
import type { Depot } from '../sim/fleet/types';
import type { GameState } from '../sim/types';
import {
  createAircraftDealerActions,
  createAircraftDealerPanel,
  type AircraftDealerPanel,
} from './panels/aircraftDealer';
import {
  createShipDealerActions,
  createShipDealerPanel,
  type ShipDealerPanel,
} from './panels/shipDealer';
import {
  createTrainDepotActions,
  createTrainDepotPanel,
  type TrainDepotPanel,
} from './panels/trainDepot';
import { dealerPanelKindForDepot, type DealerPanelKind } from './core/panels';

export { Hud, type HudCallbacks } from './core/hud';
export { formatMoney } from './core/widgets';
export { TOOL_IDS, dealerPanelKindForDepot } from './core/panels';
export type { DealerPanelKind, RoadMode, Tool } from './core/panels';
export {
  buildFleetHudView,
  createFleetHudHook,
  formatFleetHudLines,
  liveFleetHudView,
  type LiveFleetHudOptions,
  type LiveFleetHudView,
} from '../sim/fleet/liveFleet';

// UI-029 live dealer panels. Each panel is built for one matching depot and talks to the
// simulation through the owning module's action host. No DOM state lives in this facade.
export type LiveDealerPanel = TrainDepotPanel | ShipDealerPanel | AircraftDealerPanel;

export interface LiveDealerPanelBundle {
  readonly kind: DealerPanelKind;
  readonly title: string;
  readonly panel: LiveDealerPanel;
}

export function createLiveDealerPanelForDepot(
  state: GameState,
  depot: Depot,
): LiveDealerPanelBundle | null {
  const kind = dealerPanelKindForDepot(depot.kind);
  if (!kind) return null;
  if (kind === 'train') {
    return {
      kind,
      title: 'Train depot',
      panel: createTrainDepotPanel({
        actions: createTrainDepotActions(state),
        depotId: depot.id,
      }),
    };
  }
  if (kind === 'ship') {
    const vehicles = (Array.isArray(state.vehicles) ? state.vehicles : [])
      .filter((vehicle) => vehicle && vehicle.transport === 'boat')
      .map((vehicle) => ({
        id: vehicle.id,
        name: vehicle.name,
        typeId: vehicle.typeId,
        condition: vehicle.units?.[0]?.condition ?? 1,
      }));
    return {
      kind,
      title: 'Boatyard',
      panel: createShipDealerPanel({
        actions: createShipDealerActions(state),
        depotId: depot.id,
        vehicles,
      }),
    };
  }
  return {
    kind,
    title: 'Aircraft dealer',
    panel: createAircraftDealerPanel({
      actions: createAircraftDealerActions(state),
      state,
      hangarId: depot.id,
    }),
  };
}
