import { getLiveTruckView } from '../../sim/fleet/state';
import type { DepotKind } from '../../sim/fleet/types';
import type { Simulation } from '../../sim/simulation';
import type { DwellReason } from '../../sim/types';
import { readUiState, type UiStateSnapshot } from '../seams';

export const TOOL_IDS = [
  'view',
  'road',
  'bulldoze',
  'depot',
  'station',
  'buytruck',
  'orders',
  'rail',
  'dock',
  'airport',
] as const;
export type Tool = (typeof TOOL_IDS)[number];
export type RoadMode = 'build' | 'remove';

// Dedicated dealer panels for rail depots, boatyards and hangars.
export type DealerPanelKind = 'train' | 'ship' | 'aircraft';

export function dealerPanelKindForDepot(kind: DepotKind | null | undefined): DealerPanelKind | null {
  if (kind === 'rail_depot') return 'train';
  if (kind === 'boatyard') return 'ship';
  if (kind === 'hangar') return 'aircraft';
  return null;
}

// HUD panels read one frozen snapshot per frame. The extra dwell reason keeps the
// truck status text exact without reaching into simulation state from a panel.
export interface HudSnapshot extends UiStateSnapshot {
  readonly truckDwellReason: DwellReason;
}

export function readHudSnapshot(sim: Simulation): HudSnapshot {
  const snapshot = readUiState(sim);
  return Object.freeze({
    ...snapshot,
    truckDwellReason: snapshot.truck ? (getLiveTruckView(sim.state)?.dwellReason ?? null) : null,
  });
}

export interface HudPanel {
  readonly id: string;
  update?(snapshot: HudSnapshot): void;
}

export class HudPanelGroup {
  private readonly panels: HudPanel[] = [];
  private readonly panelIds = new Set<string>();

  constructor(panels: readonly HudPanel[] = []) {
    for (const panel of panels) this.add(panel);
  }

  add(panel: HudPanel): this {
    if (!panel || typeof panel.id !== 'string' || panel.id.length === 0) {
      throw new TypeError('A HUD panel needs a non-empty id.');
    }
    if (this.panelIds.has(panel.id)) {
      throw new Error(`HUD panel already registered: ${panel.id}.`);
    }
    this.panels.push(panel);
    this.panelIds.add(panel.id);
    return this;
  }

  ids(): string[] {
    return this.panels.map((panel) => panel.id);
  }

  update(snapshot: HudSnapshot): void {
    for (const panel of this.panels) panel.update?.(snapshot);
  }
}
