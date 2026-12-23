import type { Simulation } from '../../sim/simulation';
import { townNewsFeed, type TownNewsFeed } from '../../sim/towns/news';
import type { TileCoord } from '../../sim/types';
import { IndustryInfoPanel } from './industryInfo';
import { TownNewsPanel } from './news';
import {
  TownInfoPanel,
  type TownInfoActionResult,
  type TownInfoPanelActions,
} from './townInfo';
import { VehicleInfoPanel } from './vehicleInfo';

// UI-026 click selection for the live HUD.
//
// A click on the map resolves to a town, an industry or a fleet vehicle. The matching info
// panel (UI-023, UI-024, UI-025) opens in one shared host element. A click on empty space or
// Escape closes the open panel. The read-only panels only read simulation state through
// their view builders. The town panel's TWN-015 buttons call the injected action seam
// callbacks; this controller never writes game state itself.

export type SelectionKind = 'town' | 'industry' | 'vehicle';

export interface SelectionTarget {
  readonly kind: SelectionKind;
  readonly id: number;
}

export interface TownSelectionActionSeam {
  plantTrees?(townId: number): TownInfoActionResult;
  fundTownBuildings?(townId: number): TownInfoActionResult;
}

export interface SelectionHost {
  readonly sim: Simulation;
  // A vehicle at the clicked screen point, or null. The live renderer projects vehicle meshes.
  readonly pickVehicle?: (tile: TileCoord | null, clientX: number, clientY: number) => number | null;
  // Called when the selected vehicle changes, so the map can show its selection marker.
  readonly onVehicleSelected?: (vehicleId: number | null) => void;
  // TWN-015: callbacks for the Plant trees and Fund buildings buttons in the town panel.
  readonly townPanelActions?: TownInfoPanelActions;
  readonly townActions?: TownInfoPanelActions;
  // Optional action seam form; plantTrees and fundTownBuildings are used when present.
  readonly actions?: TownSelectionActionSeam;
}

function isTile(tile: TileCoord | null | undefined): tile is TileCoord {
  return !!tile && Number.isInteger(tile.x) && Number.isInteger(tile.y);
}

function normalizeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

// Resolve a clicked tile and picked vehicle to one selection target. A vehicle wins over the
// tile, then an industry on the tile, then a town building on the tile. Empty space gives null.
export function resolveSelectionAt(
  sim: Simulation,
  tile: TileCoord | null,
  vehicleId: number | null = null,
): SelectionTarget | null {
  const id = normalizeId(vehicleId);
  if (id !== null) {
    const vehicles = Array.isArray(sim.state.vehicles) ? sim.state.vehicles : [];
    if (vehicles.some((vehicle) => vehicle.id === id)) return { kind: 'vehicle', id };
  }
  if (!isTile(tile)) return null;
  if (sim.inBounds(tile.x, tile.y)) {
    const industry = sim.industryAt(tile.x, tile.y);
    if (industry) return { kind: 'industry', id: industry.id };
    const townHit = sim.townBuildingAt(tile.x, tile.y);
    if (townHit) return { kind: 'town', id: townHit.town.id };
  }
  return null;
}

function emptyTownNewsFeed(): TownNewsFeed {
  return { items: [], total: 0, counts: { growth: 0, shortage: 0, rating: 0 }, latestId: null };
}

export class SelectionController {
  readonly townPanel: TownInfoPanel;
  readonly townNewsPanel: TownNewsPanel;
  readonly industryPanel: IndustryInfoPanel;
  readonly vehiclePanel: VehicleInfoPanel;

  private readonly host: SelectionHost;
  private readonly sim: Simulation;
  private root: HTMLElement | null = null;
  private townHost: HTMLElement | null = null;
  private townNewsHost: HTMLElement | null = null;
  private industryHost: HTMLElement | null = null;
  private vehicleHost: HTMLElement | null = null;
  private current: SelectionTarget | null = null;
  private lastRefreshKey = '';

  constructor(host: SelectionHost) {
    if (!host || !host.sim) throw new TypeError('Selection needs a simulation.');
    this.host = host;
    this.sim = host.sim;
    let townPanelActions = host.townPanelActions ?? host.townActions;
    if (!townPanelActions && host.actions) {
      const seam = host.actions;
      const onPlantTrees = seam.plantTrees
        ? (townId: number): TownInfoActionResult => seam.plantTrees!(townId)
        : undefined;
      const onFundBuildings = seam.fundTownBuildings
        ? (townId: number): TownInfoActionResult => seam.fundTownBuildings!(townId)
        : undefined;
      townPanelActions = {
        ...(onPlantTrees ? { onPlantTrees } : {}),
        ...(onFundBuildings ? { onFundBuildings } : {}),
      };
    }
    this.townPanel = new TownInfoPanel(townPanelActions);
    this.townNewsPanel = new TownNewsPanel({
      onSelectTown: (townId) => {
        this.selectTown(townId);
      },
    });
    this.industryPanel = new IndustryInfoPanel();
    this.vehiclePanel = new VehicleInfoPanel();
  }

  // --- Host ---

  attach(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Selection info needs a root element.');
    }
    this.attachPanels(root);
    this.render();
  }

  detach(): void {
    this.townPanel.unmount();
    this.townNewsPanel.unmount();
    this.industryPanel.unmount();
    this.vehiclePanel.unmount();
    this.root = null;
    this.townHost = null;
    this.townNewsHost = null;
    this.industryHost = null;
    this.vehicleHost = null;
  }

  private attachPanels(root: HTMLElement): void {
    if (this.root === root && this.townHost && this.industryHost && this.vehicleHost) {
      return;
    }
    const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') {
      throw new TypeError('Selection info needs a document.');
    }
    root.style.position = 'absolute';
    root.style.right = '16px';
    root.style.top = '64px';
    root.style.width = 'min(280px, calc(100vw - 32px))';
    root.style.maxHeight = 'calc(100vh - 100px)';
    root.style.overflowY = 'auto';
    root.style.zIndex = '5';
    root.replaceChildren();
    const townHost = doc.createElement('div');
    townHost.className = 'selection-info-town';
    const townNewsHost = doc.createElement('div');
    townNewsHost.className = 'selection-info-town-news';
    const industryHost = doc.createElement('div');
    industryHost.className = 'selection-info-industry';
    const vehicleHost = doc.createElement('div');
    vehicleHost.className = 'selection-info-vehicle';
    root.append(townHost, townNewsHost, industryHost, vehicleHost);
    this.root = root;
    this.townHost = townHost;
    this.townNewsHost = townNewsHost;
    this.industryHost = industryHost;
    this.vehicleHost = vehicleHost;
    this.townPanel.mount(townHost);
    this.townNewsPanel.mount(townNewsHost);
    this.industryPanel.mount(industryHost);
    this.vehiclePanel.mount(vehicleHost);
  }

  // --- Selection queries ---

  getCurrent(): SelectionTarget | null {
    return this.current ? { ...this.current } : null;
  }

  isOpen(): boolean {
    return this.current !== null;
  }

  // --- Click selection ---

  // Handle a map click. A town, industry or vehicle opens its info panel; empty space closes it.
  handleClick(tile: TileCoord | null, clientX?: number, clientY?: number): SelectionTarget | null {
    const picked = this.host.pickVehicle
      ? this.host.pickVehicle(tile, clientX ?? 0, clientY ?? 0)
      : this.vehicleOnTile(tile);
    const target = resolveSelectionAt(this.sim, tile, normalizeId(picked));
    if (!target) {
      this.close();
      return null;
    }
    this.select(target);
    return { ...target };
  }

  // Open the info panel for one target. Returns false for a target that is not in the game.
  select(target: SelectionTarget): boolean {
    if (!target || !this.exists(target)) return false;
    const previous = this.current;
    this.current = { kind: target.kind, id: target.id };
    const nextVehicle = this.current.kind === 'vehicle' ? this.current.id : null;
    const previousVehicle = previous && previous.kind === 'vehicle' ? previous.id : null;
    if (previousVehicle !== nextVehicle) this.host.onVehicleSelected?.(nextVehicle);
    this.render();
    return true;
  }

  selectTown(townId: number): boolean {
    return this.select({ kind: 'town', id: townId });
  }

  selectIndustry(industryId: number): boolean {
    return this.select({ kind: 'industry', id: industryId });
  }

  selectVehicle(vehicleId: number): boolean {
    return this.select({ kind: 'vehicle', id: vehicleId });
  }

  close(): void {
    if (this.current === null) {
      this.render();
      return;
    }
    const wasVehicle = this.current.kind === 'vehicle';
    this.current = null;
    if (wasVehicle) this.host.onVehicleSelected?.(null);
    this.render();
  }

  // Escape: close the open info panel. Returns true when a panel was open.
  dismiss(): boolean {
    if (this.current === null) return false;
    this.close();
    return true;
  }

  // New game or loaded save: the old selection no longer exists.
  reset(): void {
    const wasVehicle = this.current?.kind === 'vehicle';
    this.current = null;
    if (wasVehicle) this.host.onVehicleSelected?.(null);
    this.render();
  }

  // --- Live refresh ---

  // Called each frame from the live HUD loop. The open panel refreshes once per simulation tick,
  // so moving vehicles and changing town or industry figures stay current without rebuilding
  // the panel on every frame.
  refreshIfChanged(): void {
    if (this.current === null) return;
    const state = this.sim.state;
    const key = `${state.day}:${state.tickInDay}`;
    if (key === this.lastRefreshKey) return;
    this.lastRefreshKey = key;
    this.updatePanels();
  }

  // Refresh the open panel from the live simulation state at once.
  refresh(): void {
    this.updatePanels();
  }

  // --- Rendering ---

  private render(): void {
    this.updatePanels();
  }

  private updatePanels(): void {
    const root = this.root;
    if (!root) return;
    const state = this.sim.state;
    this.lastRefreshKey = `${state.day}:${state.tickInDay}`;
    const current = this.current;
    const townId = current?.kind === 'town' ? current.id : null;
    this.townPanel.update({ state, townId });
    if (townId !== null) {
      try {
        // Read the feed from a shallow state copy: townNewsFeed creates the default news state
        // when missing, and selection must never write to simulation state.
        this.townNewsPanel.update(townNewsFeed({ ...state }, { townId }));
      } catch {
        this.townNewsPanel.update(emptyTownNewsFeed());
      }
    } else {
      this.townNewsPanel.update(emptyTownNewsFeed());
    }
    this.industryPanel.update({ state, industryId: current?.kind === 'industry' ? current.id : null });
    this.vehiclePanel.update({ state, vehicleId: current?.kind === 'vehicle' ? current.id : null });
    this.setHidden(this.townHost, current?.kind !== 'town');
    this.setHidden(this.townNewsHost, current?.kind !== 'town');
    this.setHidden(this.industryHost, current?.kind !== 'industry');
    this.setHidden(this.vehicleHost, current?.kind !== 'vehicle');
    this.setHidden(root, current === null);
  }

  private setHidden(element: HTMLElement | null, hidden: boolean): void {
    if (!element || !element.classList) return;
    if (hidden) {
      if (typeof element.classList.add === 'function') element.classList.add('hidden');
    } else if (typeof element.classList.remove === 'function') {
      element.classList.remove('hidden');
    }
  }

  // --- Lookups ---

  private exists(target: SelectionTarget): boolean {
    const state = this.sim.state;
    if (target.kind === 'town') {
      return Array.isArray(state.towns) && state.towns.some((town) => town.id === target.id);
    }
    if (target.kind === 'industry') {
      return (
        Array.isArray(state.industries) && state.industries.some((industry) => industry.id === target.id)
      );
    }
    return (
      Array.isArray(state.vehicles) && state.vehicles.some((vehicle) => vehicle.id === target.id)
    );
  }

  // Fallback pick without a renderer: a vehicle parked or driving on the clicked tile.
  private vehicleOnTile(tile: TileCoord | null): number | null {
    if (!isTile(tile)) return null;
    const vehicles = Array.isArray(this.sim.state.vehicles) ? this.sim.state.vehicles : [];
    for (const vehicle of vehicles) {
      if (vehicle.tile && vehicle.tile.x === tile.x && vehicle.tile.y === tile.y) return vehicle.id;
    }
    return null;
  }
}
