import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { CameraRig } from '../../src/render/cameraRig';
import { LiveViewController, type LiveViewRenderer } from '../../src/render/liveView';
import type { OverlayMode } from '../../src/render/layers/overlays';
import { buyVehicle } from '../../src/sim/fleet/actions';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import { FleetWiringController } from '../../src/ui/panels/fleetWiring';
import { SelectionController } from '../../src/ui/panels/selection';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');

// Renderer stub that records every fleet selection marker call (VIS-025 / UI-032).
class MarkerRenderer implements LiveViewRenderer {
  readonly rig: CameraRig;
  readonly markers: Array<number | null> = [];
  mode: OverlayMode = 'none';

  constructor() {
    this.rig = new CameraRig(new THREE.PerspectiveCamera(45, 1.5, 0.1, 800));
    this.rig.setBounds(200);
  }

  setOverlayMode(mode: OverlayMode): OverlayMode {
    this.mode = mode;
    return this.mode;
  }

  getOverlayMode(): OverlayMode {
    return this.mode;
  }

  refreshOverlays(): null {
    return null;
  }

  setSelectedVehicle(vehicleId: number | null): void {
    this.markers.push(vehicleId);
  }

  get lastMarker(): number | null | undefined {
    return this.markers[this.markers.length - 1];
  }
}

// A renderer without the optional marker hook, like the VIS-026 test stub.
function plainRenderer(): LiveViewRenderer {
  const rig = new CameraRig(new THREE.PerspectiveCamera(45, 1.5, 0.1, 800));
  rig.setBounds(200);
  return {
    rig,
    setOverlayMode: (mode: OverlayMode) => mode,
    getOverlayMode: () => 'none' as OverlayMode,
    refreshOverlays: () => null,
  };
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(21);
  const size = sim.state.mapSize;
  sim.state.money = 1_000_000;
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  return sim;
}

function addFleetTruck(sim: Simulation): VehicleState {
  const size = sim.state.mapSize;
  sim.state.depots.push({ id: 1, tile: { x: 4, y: 4 }, orientation: 1 });
  sim.state.roads[4 * size + 5] = true;
  const bought = buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 });
  expect(bought.ok).toBe(true);
  const vehicle = sim.state.vehicles[sim.state.vehicles.length - 1];
  expect(vehicle).toBeDefined();
  return vehicle as VehicleState;
}

// Same host wiring as src/main.ts for the fleet panel callbacks.
function wireFleetPanel(
  sim: Simulation,
  liveView: LiveViewController,
  renderer: MarkerRenderer,
): FleetWiringController {
  return new FleetWiringController({
    sim,
    notify: () => {},
    focusVehicle: (vehicle) => {
      liveView.stopFollow();
      renderer.setSelectedVehicle(vehicle.id);
      renderer.rig.setTarget(vehicle.tile.x, vehicle.tile.y);
    },
    followVehicle: (vehicleId) => {
      if (liveView.following && liveView.followVehicleId === vehicleId) liveView.stopFollow();
      else liveView.selectVehicle(vehicleId);
      return { ok: true };
    },
  });
}

describe('UI-032 live view selection marker', () => {
  test('following a fleet vehicle shows its marker and stopping follow clears it', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const renderer = new MarkerRenderer();
    const controller = new LiveViewController({ sim, renderer });

    expect(controller.selectVehicle(vehicle.id)).toBeUndefined();
    expect(controller.following).toBe(true);
    expect(controller.followVehicleId).toBe(vehicle.id);
    expect(renderer.markers).toEqual([vehicle.id]);

    controller.stopFollow();
    expect(controller.following).toBe(false);
    expect(renderer.markers).toEqual([vehicle.id, null]);

    // Following the same vehicle again toggles follow off and clears the marker.
    controller.selectVehicle(vehicle.id);
    expect(renderer.lastMarker).toBe(vehicle.id);
    controller.selectVehicle(vehicle.id);
    expect(controller.following).toBe(false);
    expect(renderer.markers).toEqual([vehicle.id, null, vehicle.id, null]);
  });

  test('panning while following stops follow and clears the marker', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const renderer = new MarkerRenderer();
    const controller = new LiveViewController({ sim, renderer });
    controller.selectVehicle(vehicle.id);
    expect(renderer.lastMarker).toBe(vehicle.id);

    expect(controller.panByPixels(12, 0, 800)).toBe(true);
    expect(controller.following).toBe(false);
    expect(renderer.lastMarker).toBeNull();
  });

  test('world reset clears the marker and follow state', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const renderer = new MarkerRenderer();
    const controller = new LiveViewController({ sim, renderer });
    controller.selectVehicle(vehicle.id);
    expect(renderer.lastMarker).toBe(vehicle.id);

    controller.handleWorldReset();
    expect(controller.following).toBe(false);
    expect(controller.followVehicleId).toBeNull();
    expect(renderer.lastMarker).toBeNull();
  });

  test('a followed vehicle that leaves the fleet clears the marker on update', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const renderer = new MarkerRenderer();
    const controller = new LiveViewController({ sim, renderer });
    controller.selectVehicle(vehicle.id);
    controller.update(0.016, new Set());
    expect(controller.following).toBe(true);

    sim.state.vehicles = sim.state.vehicles.filter((entry) => entry.id !== vehicle.id);
    controller.update(0.016, new Set());
    expect(controller.following).toBe(false);
    expect(renderer.lastMarker).toBeNull();
  });

  test('renderers without a marker hook keep working', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const controller = new LiveViewController({ sim, renderer: plainRenderer() });
    expect(() => controller.selectVehicle(vehicle.id)).not.toThrow();
    expect(controller.following).toBe(true);
    expect(() => controller.stopFollow()).not.toThrow();
    expect(controller.following).toBe(false);
    expect(() => controller.handleWorldReset()).not.toThrow();
  });
});

describe('UI-032 fleet panel and selection wiring', () => {
  test('focusing or following from the fleet panel calls the marker with the vehicle id', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const renderer = new MarkerRenderer();
    const liveView = new LiveViewController({ sim, renderer });
    const fleetWiring = wireFleetPanel(sim, liveView, renderer);

    // Focus: stops any follow, then marks the focused vehicle.
    const focused = fleetWiring.focusVehicle(vehicle.id);
    expect(focused?.ok).toBe(true);
    expect(liveView.following).toBe(false);
    expect(renderer.lastMarker).toBe(vehicle.id);

    // Follow: marks the followed vehicle.
    const followed = fleetWiring.followVehicle(vehicle.id);
    expect(followed?.ok).toBe(true);
    expect(liveView.following).toBe(true);
    expect(liveView.followVehicleId).toBe(vehicle.id);
    expect(renderer.lastMarker).toBe(vehicle.id);

    // Focus while following stops follow and leaves the marker on the focused vehicle.
    renderer.markers.length = 0;
    fleetWiring.focusVehicle(vehicle.id);
    expect(liveView.following).toBe(false);
    expect(renderer.markers).toEqual([null, vehicle.id]);

    // Toggling follow off clears the marker.
    fleetWiring.followVehicle(vehicle.id);
    expect(renderer.lastMarker).toBe(vehicle.id);
    fleetWiring.followVehicle(vehicle.id);
    expect(liveView.following).toBe(false);
    expect(renderer.lastMarker).toBeNull();

    // Following again and loading or resetting the game clears the marker.
    fleetWiring.followVehicle(vehicle.id);
    expect(renderer.lastMarker).toBe(vehicle.id);
    liveView.handleWorldReset();
    expect(renderer.lastMarker).toBeNull();
  });

  test('closing or resetting map-click selection clears the vehicle marker', () => {
    const sim = makeSim();
    const vehicle = addFleetTruck(sim);
    const markers: Array<number | null> = [];
    const selection = new SelectionController({
      sim,
      pickVehicle: () => vehicle.id,
      onVehicleSelected: (vehicleId) => markers.push(vehicleId),
    });

    expect(selection.selectVehicle(vehicle.id)).toBe(true);
    expect(markers).toEqual([vehicle.id]);

    selection.close();
    expect(markers).toEqual([vehicle.id, null]);

    selection.selectVehicle(vehicle.id);
    selection.reset();
    expect(markers).toEqual([vehicle.id, null, vehicle.id, null]);
  });

  test('main wires focus, follow, map-click selection and resets to the renderer marker', () => {
    const main = readMainWithWiring();
    expect(main).toContain('onVehicleSelected: (vehicleId) => renderer.setSelectedVehicle(vehicleId)');
    expect(main).toContain('renderer.setSelectedVehicle(vehicle.id);');

    // Focus marks the vehicle after stopping follow and before moving the camera target.
    const focusAt = main.indexOf('focusVehicle: (vehicle) => {');
    const stopAt = main.indexOf('liveView?.stopFollow();', focusAt);
    const markAt = main.indexOf('renderer.setSelectedVehicle(vehicle.id);', focusAt);
    const targetAt = main.indexOf('renderer.rig.setTarget(', focusAt);
    expect(focusAt).toBeGreaterThan(-1);
    expect(stopAt).toBeGreaterThan(focusAt);
    expect(markAt).toBeGreaterThan(stopAt);
    expect(targetAt).toBeGreaterThan(markAt);

    // Follow goes through the live view, which sets and clears the marker.
    expect(main).toContain('if (liveView.following && liveView.followVehicleId === vehicleId) liveView.stopFollow();');
    expect(main).toContain('else liveView.selectVehicle(vehicleId);');

    // The legacy load, the shared world reset and quit-to-menu all clear the marker.
    const cleared = main.split('renderer.setSelectedVehicle(null);').length - 1;
    expect(cleared).toBeGreaterThanOrEqual(3);
    expect(main).toContain('liveView?.handleWorldReset();');
    expect(main).toContain('selection?.reset();');

    const liveView = read('../../src/render/liveView.ts');
    expect(liveView).toContain('setSelectedVehicle?(vehicleId: number | null): void;');
    expect(liveView).toContain('this.renderer.setSelectedVehicle?.(vehicleId);');
    expect(liveView).toContain('this.setSelectionMarker(vehicleId);');
    expect(liveView.split('this.setSelectionMarker(null);').length - 1).toBeGreaterThanOrEqual(3);
  });
});
