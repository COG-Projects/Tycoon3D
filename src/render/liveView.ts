import type { CameraRig } from './cameraRig';
import { createCameraFollowController, readFollowTarget, type CameraFollowController, type CameraViewMode } from './core/cameraFollow';
import {
  type FlowOverlayInput,
  type NetworkOverlayData,
  type OverlayMode,
} from './layers/overlays';
import { findTruckMirror } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';

// VIS-026 live wiring helpers: overlay modes and camera follow / top-down controls.
// The controller owns no renderer internals. It drives the renderer overlay layer and a
// CameraFollowController over the existing CameraRig, so orbit, zoom and isometric controls
// keep working next to follow and top-down modes.

export const LIVE_OVERLAY_ORDER = Object.freeze([
  'none',
  'routes',
  'flow',
  'catchment',
  'all',
] as const satisfies readonly OverlayMode[]);

export const LIVE_OVERLAY_LABELS: Readonly<Record<OverlayMode, string>> = Object.freeze({
  none: 'None',
  routes: 'Routes',
  flow: 'Flow',
  catchment: 'Catchment',
  all: 'All',
});

export const LIVE_VIEW_HOTKEYS = Object.freeze({
  overlay: 'KeyU',
  topDown: 'KeyC',
  follow: 'KeyH',
});

export function isOverlayMode(value: unknown): value is OverlayMode {
  return typeof value === 'string' && (LIVE_OVERLAY_ORDER as readonly string[]).includes(value);
}

export function nextOverlayMode(current: OverlayMode): OverlayMode {
  const index = LIVE_OVERLAY_ORDER.indexOf(current);
  return LIVE_OVERLAY_ORDER[(index + 1) % LIVE_OVERLAY_ORDER.length];
}

export interface LiveViewRenderer {
  readonly rig: CameraRig;
  setOverlayMode(mode: OverlayMode): OverlayMode;
  getOverlayMode(): OverlayMode;
  refreshOverlays(sim: Simulation, flow?: FlowOverlayInput): NetworkOverlayData | null;
  // VIS-025 selection marker. Optional so lightweight test renderers keep working.
  setSelectedVehicle?(vehicleId: number | null): void;
}

export interface LiveViewOptions {
  readonly sim: Simulation;
  readonly renderer: LiveViewRenderer;
  readonly onNotify?: (text: string, kind?: 'info' | 'error') => void;
}

type VehicleKey = 'truck' | number;

export class LiveViewController {
  private readonly sim: Simulation;
  private readonly renderer: LiveViewRenderer;
  private readonly onNotify: ((text: string, kind?: 'info' | 'error') => void) | null;
  private readonly followController: CameraFollowController;
  private overlayMode: OverlayMode = 'none';
  private selectedKey: VehicleKey | null = null;
  private panelRoot: HTMLElement | null = null;

  constructor(options: LiveViewOptions) {
    this.sim = options.sim;
    this.renderer = options.renderer;
    this.onNotify = options.onNotify ?? null;
    this.followController = createCameraFollowController(options.renderer.rig);
  }

  get mode(): OverlayMode {
    return this.overlayMode;
  }

  get view(): CameraViewMode {
    return this.followController.view;
  }

  get isTopDown(): boolean {
    return this.followController.isTopDown;
  }

  get following(): boolean {
    return this.followController.following;
  }

  get followVehicleId(): number | null {
    return this.followController.followVehicleId;
  }

  get followTargetName(): string | null {
    return this.followController.followTarget?.name ?? null;
  }

  // --- Overlays ---

  setOverlayMode(mode: OverlayMode): OverlayMode {
    if (!isOverlayMode(mode)) return this.overlayMode;
    this.overlayMode = this.renderer.setOverlayMode(mode);
    this.renderer.refreshOverlays(this.sim);
    this.notify(`Overlay: ${LIVE_OVERLAY_LABELS[this.overlayMode]}.`);
    this.renderPanel();
    return this.overlayMode;
  }

  cycleOverlay(): OverlayMode {
    return this.setOverlayMode(nextOverlayMode(this.overlayMode));
  }

  // --- Camera ---

  toggleTopDown(): CameraViewMode {
    const view = this.followController.toggleTopDown();
    this.notify(
      view === 'topDown'
        ? 'Top-down camera. Orbit drag is off; press C to return to orbit.'
        : 'Orbit camera restored.',
    );
    this.renderPanel();
    return view;
  }

  enterOrbit(): CameraViewMode {
    const view = this.followController.enterOrbit();
    this.renderPanel();
    return view;
  }

  toggleIsometric(): void {
    if (this.followController.isTopDown) this.followController.enterOrbit();
    this.renderer.rig.toggleIsometric();
    this.renderPanel();
  }

  orbitBy(dx: number, dy: number): boolean {
    return this.followController.orbitBy(dx, dy);
  }

  panByPixels(dx: number, dy: number, viewportHeight: number): boolean {
    if (this.followController.following) this.stopFollow();
    return this.followController.panByPixels(dx, dy, viewportHeight);
  }

  zoomBy(deltaY: number): boolean {
    return this.followController.zoomBy(deltaY);
  }

  // --- Follow selected vehicle ---

  private resolveSelectedKey(): VehicleKey | null {
    const state = this.sim.state;
    // Truck data comes from the live truck's fleet vehicle in state.vehicles.
    const truck = findTruckMirror(state);
    if (this.selectedKey === 'truck' && truck) return 'truck';
    if (
      typeof this.selectedKey === 'number' &&
      state.vehicles.some((vehicle) => vehicle.id === this.selectedKey)
    ) {
      return this.selectedKey;
    }
    if (truck) return 'truck';
    const first = state.vehicles[0];
    return first ? first.id : null;
  }

  selectVehicle(key: VehicleKey): void {
    const state = this.sim.state;
    if (key === 'truck') {
      if (!findTruckMirror(state)) {
        this.notify('No truck to follow. Buy a truck first.', 'error');
        return;
      }
    } else if (!state.vehicles.some((vehicle) => vehicle.id === key)) {
      this.notify('That vehicle is not in the fleet any more.', 'error');
      return;
    }
    this.selectedKey = key;
    this.toggleFollowVehicle(key === 'truck' ? null : key);
  }

  toggleFollowVehicle(vehicleId: number | null): boolean {
    if (
      this.followController.following &&
      this.followController.followVehicleId === vehicleId
    ) {
      this.stopFollow();
      return false;
    }
    const target = readFollowTarget(this.sim, vehicleId);
    if (!target) {
      this.notify('No vehicle to follow. Buy a vehicle first.', 'error');
      return false;
    }
    this.followController.followVehicle(vehicleId);
    // UI-032: follow shows the map selection marker on the followed fleet vehicle.
    this.setSelectionMarker(vehicleId);
    this.notify(`Following ${target.name}. Right-drag orbits around it; H stops follow.`);
    this.renderPanel();
    return true;
  }

  toggleFollowSelected(): boolean {
    const key = this.resolveSelectedKey();
    if (key === null) {
      this.notify('No vehicle to follow. Buy a vehicle first.', 'error');
      return false;
    }
    this.selectedKey = key;
    return this.toggleFollowVehicle(key === 'truck' ? null : key);
  }

  stopFollow(): void {
    const wasFollowing = this.followController.following;
    this.followController.stopFollow();
    this.setSelectionMarker(null);
    if (wasFollowing) this.notify('Follow stopped.');
    this.renderPanel();
  }

  // UI-032: one place that drives the renderer selection marker.
  private setSelectionMarker(vehicleId: number | null): void {
    this.renderer.setSelectedVehicle?.(vehicleId);
  }

  // Stop following and leave top-down when a new game starts or a save loads.
  handleWorldReset(): void {
    this.followController.stopFollow();
    this.setSelectionMarker(null);
    if (this.followController.isTopDown) this.followController.enterOrbit();
    this.selectedKey = null;
    this.renderPanel();
  }

  // Advance follow and camera input for one frame, then refresh visible overlays.
  update(dt: number, keys?: ReadonlySet<string>): void {
    const wasFollowing = this.followController.following;
    this.followController.update(this.sim, dt, keys);
    if (wasFollowing && !this.followController.following) {
      // The followed vehicle is gone (sold or unloaded): clear its map marker too.
      this.setSelectionMarker(null);
      this.renderPanel();
    }
    this.renderer.refreshOverlays(this.sim);
  }

  // --- Live HUD controls in the overview panel ---

  mountPanel(root: HTMLElement): void {
    this.panelRoot = root;
    root.classList.add('live-view-controls');
    if (root.dataset.liveViewBound !== '1') {
      root.dataset.liveViewBound = '1';
      root.addEventListener('click', this.onPanelClick);
    }
    this.renderPanel();
  }

  private readonly onPanelClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button =
      target && typeof target.closest === 'function'
        ? (target.closest('[data-live-action]') as HTMLElement | null)
        : null;
    if (!button) return;
    const action = button.dataset.liveAction ?? '';
    if (action.startsWith('overlay:')) {
      const mode = action.slice('overlay:'.length);
      if (isOverlayMode(mode)) this.setOverlayMode(mode);
      return;
    }
    if (action === 'camera:topdown') {
      this.toggleTopDown();
      return;
    }
    if (action === 'camera:orbit') {
      this.enterOrbit();
      this.notify('Orbit camera.');
      return;
    }
    if (action === 'follow:stop') {
      this.stopFollow();
      return;
    }
    if (action.startsWith('follow:')) {
      const key = action.slice('follow:'.length);
      if (key === 'truck') this.selectVehicle('truck');
      else {
        const id = Number(key);
        if (Number.isInteger(id) && id > 0) this.selectVehicle(id);
      }
    }
  };

  private notify(text: string, kind: 'info' | 'error' = 'info'): void {
    this.onNotify?.(text, kind);
  }

  private renderPanel(): void {
    const root = this.panelRoot;
    if (!root) return;
    const doc = root.ownerDocument ?? document;
    const make = (tag: string, className: string, text: string): HTMLElement => {
      const el = doc.createElement(tag);
      el.className = className;
      el.textContent = text;
      return el;
    };
    const addButton = (
      parent: HTMLElement,
      action: string,
      text: string,
      active: boolean,
    ): void => {
      const button = make('button', `live-view-button${active ? ' active' : ''}`, text);
      button.setAttribute('type', 'button');
      button.dataset.liveAction = action;
      parent.append(button);
    };

    root.replaceChildren();

    const overlaySection = make('div', 'live-view-section', '');
    overlaySection.append(make('p', 'live-view-heading', 'Overlays (U cycles)'));
    const overlayRow = make('div', 'live-view-row', '');
    for (const mode of LIVE_OVERLAY_ORDER) {
      addButton(
        overlayRow,
        `overlay:${mode}`,
        `${LIVE_OVERLAY_LABELS[mode]}${this.overlayMode === mode ? ' ✓' : ''}`,
        this.overlayMode === mode,
      );
    }
    overlaySection.append(overlayRow);
    root.append(overlaySection);

    const cameraSection = make('div', 'live-view-section', '');
    cameraSection.append(make('p', 'live-view-heading', 'Camera (C top-down, H follow)'));
    const cameraRow = make('div', 'live-view-row', '');
    addButton(
      cameraRow,
      'camera:topdown',
      `Top-down${this.isTopDown ? ' ✓' : ''}`,
      this.isTopDown,
    );
    addButton(cameraRow, 'camera:orbit', `Orbit${this.isTopDown ? '' : ' ✓'}`, !this.isTopDown);
    addButton(
      cameraRow,
      'follow:stop',
      `Stop follow${this.following ? '' : ' (off)'}`,
      false,
    );
    cameraSection.append(cameraRow);
    const cameraStatus = this.following
      ? `Following ${this.followTargetName ?? 'vehicle'}.`
      : this.isTopDown
        ? 'Top-down camera: orbit drag is off, pan with W/A/S/D.'
        : 'Free orbit camera: right-drag orbits, middle-drag pans, wheel zooms.';
    cameraSection.append(make('p', 'live-view-status', cameraStatus));
    root.append(cameraSection);

    const fleetSection = make('div', 'live-view-section', '');
    fleetSection.append(make('p', 'live-view-heading', 'Follow a vehicle'));
    const fleetRow = make('div', 'live-view-row', '');
    let anyTarget = false;
    const truck = findTruckMirror(this.sim.state);
    if (truck) {
      anyTarget = true;
      addButton(
        fleetRow,
        'follow:truck',
        `Follow ${truck.name}`,
        this.following && this.followVehicleId === null,
      );
    }
    for (const vehicle of this.sim.state.vehicles) {
      if (truck && vehicle.id === truck.id) continue;
      anyTarget = true;
      addButton(
        fleetRow,
        `follow:${vehicle.id}`,
        `Follow ${vehicle.name}`,
        this.following && this.followVehicleId === vehicle.id,
      );
    }
    if (!anyTarget) {
      fleetSection.append(make('p', 'live-view-status', 'No vehicles yet. Buy one to follow it.'));
    } else {
      fleetSection.append(fleetRow);
    }
    root.append(fleetSection);
  }
}
