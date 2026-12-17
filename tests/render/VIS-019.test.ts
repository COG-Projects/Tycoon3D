import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { buildFlatMask } from '../../src/render/flatMask';
import { getFactorySmokeStacks, getParticleCounts } from '../../src/render/particles';
import { Renderer, WorldEffects } from '../../src/render/renderer';
import { createTerrainSurface } from '../../src/render/terrain';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 12345;
const RURAL_LAYERS = ['rural-fields', 'rural-fences', 'rural-signposts', 'rural-hay-bales'];

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
}

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    (globalThis as { window?: unknown }).window = previous;
  };
}

interface FakeWebgl {
  renders: number;
  setPixelRatio: (ratio: number) => void;
  setSize: (width: number, height: number, updateStyle?: boolean) => void;
  render: (scene: THREE.Scene, camera: THREE.Camera) => void;
}

function makeFakeWebgl(): FakeWebgl {
  const fake: FakeWebgl = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders++;
    },
  };
  return fake;
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeLand(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free land tile found.');
}

function aimCameraAtFirstStack(sim: Simulation, camera: THREE.PerspectiveCamera): void {
  const stack = getFactorySmokeStacks(sim)[0];
  expect(stack).toBeDefined();
  camera.position.set(stack.x + 2.5, stack.y + 2.5, stack.z + 3.5);
  camera.lookAt(stack.x, stack.y, stack.z);
  camera.updateMatrixWorld();
}

function expectRuralProps(group: THREE.Group): void {
  expect(group.name).toBe('rural-props');
  const names = group.children.map((child) => child.name);
  for (const layer of RURAL_LAYERS) expect(names).toContain(layer);
  const counts = group.userData as {
    fields: number;
    fences: number;
    signposts: number;
    hayBales: number;
    total: number;
  };
  expect(counts.fields).toBeGreaterThan(0);
  expect(counts.fences).toBeGreaterThan(0);
  expect(counts.signposts).toBeGreaterThan(0);
  expect(counts.hayBales).toBeGreaterThan(0);
  expect(counts.total).toBe(counts.fields + counts.fences + counts.signposts + counts.hayBales);
}

describe('VIS-019 renderer particles and rural props wiring', () => {
  test('WorldEffects creates, updates and disposes both layers in the world group', () => {
    const sim = Simulation.newGame(SEED);
    const surface = createTerrainSurface(
      sim.state.heights,
      sim.state.mapSize,
      buildFlatMask(sim.state),
    );
    const worldGroup = new THREE.Group();
    const effects = new WorldEffects(worldGroup);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 800);

    // Before the first rebuild the update is a safe no-op.
    effects.update(sim, camera, 1);
    expect(effects.particles).toBeNull();
    expect(effects.ruralProps).toBeNull();

    effects.rebuild(sim, surface);
    const particles = effects.particles as THREE.InstancedMesh;
    const ruralProps = effects.ruralProps as THREE.Group;
    expect(particles).not.toBeNull();
    expect(ruralProps).not.toBeNull();
    expect(worldGroup.children).toContain(particles);
    expect(worldGroup.children).toContain(ruralProps);
    expect(particles.name).toBe('particles');
    expect(particles.isInstancedMesh).toBe(true);
    expect(particles.count).toBe(0);
    expect(particles.renderOrder).toBeLessThan(0);
    expectRuralProps(ruralProps);

    // Updating with the frame clock spawns factory smoke near the camera.
    aimCameraAtFirstStack(sim, camera);
    effects.update(sim, camera, 10);
    for (let i = 1; i <= 25; i++) effects.update(sim, camera, 10 + i * 0.1);
    const counts = getParticleCounts(particles);
    expect(counts.smoke).toBeGreaterThan(0);
    expect(counts.active).toBe(particles.count);
    expect(particles.userData.smoke).toBe(counts.smoke);

    // A terrain rebuild disposes the old layers and creates fresh ones.
    let geometryDisposed = false;
    let materialDisposed = false;
    let meshDisposed = false;
    particles.geometry.addEventListener('dispose', () => {
      geometryDisposed = true;
    });
    (particles.material as THREE.Material).addEventListener('dispose', () => {
      materialDisposed = true;
    });
    particles.addEventListener('dispose', () => {
      meshDisposed = true;
    });

    effects.rebuild(sim, surface);
    expect(geometryDisposed).toBe(true);
    expect(materialDisposed).toBe(true);
    expect(meshDisposed).toBe(true);
    expect(particles.parent).toBeNull();
    expect(ruralProps.children.length).toBe(0);
    expect(worldGroup.children).not.toContain(particles);
    expect(worldGroup.children).not.toContain(ruralProps);
    expect(effects.particles).not.toBe(particles);
    expect(effects.ruralProps).not.toBe(ruralProps);
    expect(worldGroup.children).toContain(effects.particles as THREE.Object3D);
    expect(worldGroup.children).toContain(effects.ruralProps as THREE.Object3D);

    effects.dispose();
    expect(effects.particles).toBeNull();
    expect(effects.ruralProps).toBeNull();
    expect(worldGroup.children.length).toBe(0);
    effects.dispose(); // Disposing twice is safe.
  });

  test('Renderer rebuilds both layers, updates particles every sync and disposes them on terrain rebuild', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = Simulation.newGame(SEED);
      const fakeWebgl = makeFakeWebgl();
      const renderer = new Renderer(
        {} as HTMLCanvasElement,
        fakeWebgl as unknown as THREE.WebGLRenderer,
      );
      const internal = renderer as unknown as {
        worldGroup: THREE.Group;
        structureGroup: THREE.Group;
        pickTargets: THREE.Object3D[];
      };

      renderer.rebuildWorld(sim);
      const rebuiltParticles = renderer.scene.getObjectByName('particles') as
        | THREE.InstancedMesh
        | undefined;
      const rebuiltRural = renderer.scene.getObjectByName('rural-props') as
        | THREE.Group
        | undefined;
      expect(rebuiltParticles).toBeDefined();
      expect(rebuiltRural).toBeDefined();
      if (!rebuiltParticles || !rebuiltRural) return;
      expect(rebuiltParticles.isInstancedMesh).toBe(true);
      expect(rebuiltParticles.count).toBe(0);
      expectRuralProps(rebuiltRural);
      expect(internal.worldGroup.children).toContain(rebuiltParticles);
      expect(internal.worldGroup.children).toContain(rebuiltRural);
      expect(internal.structureGroup.children).not.toContain(rebuiltParticles);
      expect(internal.structureGroup.children).not.toContain(rebuiltRural);
      // Hover picking only tests terrain, water and structure meshes.
      expect(internal.pickTargets).not.toContain(rebuiltParticles);
      expect(internal.pickTargets).not.toContain(rebuiltRural);

      // First sync settles structures and terrain, then later syncs update particles.
      renderer.sync(sim, 10);
      const particles = renderer.scene.getObjectByName('particles') as
        | THREE.InstancedMesh
        | undefined;
      const ruralProps = renderer.scene.getObjectByName('rural-props') as
        | THREE.Group
        | undefined;
      expect(particles).toBeDefined();
      expect(ruralProps).toBeDefined();
      if (!particles || !ruralProps) return;
      expect(internal.pickTargets).not.toContain(particles);
      expect(internal.pickTargets).not.toContain(ruralProps);

      aimCameraAtFirstStack(sim, renderer.rig.camera);
      expect(getParticleCounts(particles).active).toBe(0);
      for (let i = 1; i <= 25; i++) renderer.sync(sim, 10 + i * 0.1);
      const counts = getParticleCounts(particles);
      expect(counts.smoke).toBeGreaterThan(0);
      expect(counts.active).toBe(particles.count);
      expect(particles.userData.smoke).toBe(counts.smoke);

      // Render still goes through the WebGL renderer.
      renderer.render();
      expect(fakeWebgl.renders).toBe(1);

      // A road change rebuilds the terrain and disposes the old particle and prop layers.
      let geometryDisposed = false;
      let materialDisposed = false;
      let meshDisposed = false;
      particles.geometry.addEventListener('dispose', () => {
        geometryDisposed = true;
      });
      (particles.material as THREE.Material).addEventListener('dispose', () => {
        materialDisposed = true;
      });
      particles.addEventListener('dispose', () => {
        meshDisposed = true;
      });
      const tile = findFreeLand(sim);
      expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
      renderer.sync(sim, 20);

      expect(geometryDisposed).toBe(true);
      expect(materialDisposed).toBe(true);
      expect(meshDisposed).toBe(true);
      expect(particles.parent).toBeNull();
      expect(ruralProps.children.length).toBe(0);
      const nextParticles = renderer.scene.getObjectByName('particles') as
        | THREE.InstancedMesh
        | undefined;
      const nextRural = renderer.scene.getObjectByName('rural-props') as
        | THREE.Group
        | undefined;
      expect(nextParticles).toBeDefined();
      expect(nextRural).toBeDefined();
      if (!nextParticles || !nextRural) return;
      expect(nextParticles).not.toBe(particles);
      expect(nextRural).not.toBe(ruralProps);
      expect(nextParticles.count).toBe(0);
      expectRuralProps(nextRural);
      expect(internal.worldGroup.children).toContain(nextParticles);
      expect(internal.worldGroup.children).toContain(nextRural);
      expect(internal.pickTargets).not.toContain(nextParticles);
      expect(internal.pickTargets).not.toContain(nextRural);
    } finally {
      restoreWindow();
    }
  });
});
