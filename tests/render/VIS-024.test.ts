import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import { getFactorySmokeStacks, getParticleCounts, type ParticleCounts } from '../../src/render/particles';
import { Renderer } from '../../src/render/renderer';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 12345;
const RURAL_LAYERS = ['rural-fields', 'rural-fences', 'rural-signposts', 'rural-hay-bales'];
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
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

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

interface RendererInternals {
  worldGroup: THREE.Group;
  structureGroup: THREE.Group;
  pickTargets: THREE.Object3D[];
}

function makeRenderer(): { renderer: Renderer; internals: RendererInternals; fakeWebgl: FakeWebgl } {
  const fakeWebgl = makeFakeWebgl();
  const renderer = new Renderer(
    {} as HTMLCanvasElement,
    fakeWebgl as unknown as THREE.WebGLRenderer,
  );
  const internals = renderer as unknown as RendererInternals;
  return { renderer, internals, fakeWebgl };
}

function sceneLayer<T extends THREE.Object3D>(renderer: Renderer, name: string): T {
  const layer = renderer.scene.getObjectByName(name) as T | undefined;
  expect(layer).toBeDefined();
  if (!layer) throw new Error(`Missing scene layer: ${name}`);
  return layer;
}

function expectRuralProps(group: THREE.Group): void {
  expect(group.name).toBe('rural-props');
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
  const expected: Record<string, number> = {
    'rural-fields': counts.fields,
    'rural-fences': counts.fences,
    'rural-signposts': counts.signposts,
    'rural-hay-bales': counts.hayBales,
  };
  const names = group.children.map((child) => child.name);
  expect(group.children.length).toBe(RURAL_LAYERS.length);
  for (const layer of RURAL_LAYERS) {
    expect(names).toContain(layer);
    const mesh = group.children.find((child) => child.name === layer) as THREE.InstancedMesh | undefined;
    expect(mesh).toBeDefined();
    expect(mesh?.isInstancedMesh).toBe(true);
    expect(mesh?.count).toBe(expected[layer]);
    expect(mesh?.count).toBeGreaterThan(0);
  }
}

interface DisposalProbe {
  geometry: boolean;
  materials: boolean[];
  mesh: boolean;
}

function trackDisposal(mesh: THREE.Mesh): DisposalProbe {
  const probe: DisposalProbe = { geometry: false, materials: [], mesh: false };
  mesh.geometry.addEventListener('dispose', () => {
    probe.geometry = true;
  });
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  probe.materials = materials.map(() => false);
  materials.forEach((material, index) => {
    material.addEventListener('dispose', () => {
      probe.materials[index] = true;
    });
  });
  mesh.addEventListener('dispose', () => {
    probe.mesh = true;
  });
  return probe;
}

function expectDisposed(mesh: THREE.Mesh, probe: DisposalProbe): void {
  expect(probe.geometry).toBe(true);
  expect(probe.materials.length).toBeGreaterThan(0);
  for (const disposed of probe.materials) expect(disposed).toBe(true);
  if ((mesh as THREE.InstancedMesh).isInstancedMesh) expect(probe.mesh).toBe(true);
}

function trackRuralDisposal(group: THREE.Group): Array<{ layer: THREE.InstancedMesh; probe: DisposalProbe }> {
  return RURAL_LAYERS.map((name) => {
    const layer = group.getObjectByName(name) as THREE.InstancedMesh | undefined;
    expect(layer).toBeDefined();
    if (!layer) throw new Error(`Missing rural layer: ${name}`);
    return { layer, probe: trackDisposal(layer) };
  });
}

function expectRuralDisposed(
  group: THREE.Group,
  tracked: Array<{ layer: THREE.InstancedMesh; probe: DisposalProbe }>,
): void {
  expect(group.children.length).toBe(0);
  for (const { layer, probe } of tracked) {
    expectDisposed(layer, probe);
    expect(layer.parent).toBeNull();
  }
}

function aimCameraAtFirstStack(sim: Simulation, camera: THREE.PerspectiveCamera): void {
  const stack = getFactorySmokeStacks(sim)[0];
  expect(stack).toBeDefined();
  if (!stack) return;
  camera.position.set(stack.x + 2.5, stack.y + 2.5, stack.z + 3.5);
  camera.lookAt(stack.x, stack.y, stack.z);
  camera.updateMatrixWorld();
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

function findFreePair(sim: Simulation): [TileCoord, TileCoord] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size - 1; x++) {
      if (isFreeLand(sim, x, y) && isFreeLand(sim, x + 1, y)) {
        return [
          { x, y },
          { x: x + 1, y },
        ];
      }
    }
  }
  throw new Error('No free adjacent land tiles found.');
}

function findFreeLand(sim: Simulation, avoid: TileCoord[] = []): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (avoid.some((tile) => tile.x === x && tile.y === y)) continue;
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free land tile found.');
}

describe('VIS-024 live wiring for particles and rural props', () => {
  test('main.ts creates one Renderer and drives rebuildWorld, sync and render from the frame loop', () => {
    const main = stripComments(readMainWithWiring());

    expect(main).toMatch(/import\s*\{\s*Renderer\s*\}\s*from\s*'\.\.\/\.\.\/render\/renderer';/);
    expect(main).toContain('export function createRenderer(canvas: HTMLCanvasElement): Renderer {');
    expect(main).toContain('export function startFrameLoop(next: FrameGlueDeps): void {');
    expect(main).toContain('startFrameLoop({');
    expect(main.match(/\bnew\s+Renderer\s*\(/g)?.length).toBe(1);
    expect(main).toContain('const renderer = new Renderer(canvas);');
    expect(main).not.toMatch(/createParticlesMesh|createRuralPropsMesh|disposeParticlesMesh|disposeRuralPropsMesh/);

    // Startup path: build the world once after the HUD is ready.
    const hudAt = main.indexOf('const hud = new Hud(');
    const startupAt = main.indexOf('renderer.rebuildWorld(sim);', hudAt);
    const frameAt = main.indexOf('function frame(now: number): void {');
    expect(hudAt).toBeGreaterThan(-1);
    expect(startupAt).toBeGreaterThan(hudAt);
    expect(startupAt).toBeLessThan(frameAt);

    // Load path: reload the world from the loaded save state.
    const loadStart = main.indexOf('function handleLoad(): void {');
    const loadEnd = main.indexOf('\n}\n', loadStart);
    expect(loadStart).toBeGreaterThan(-1);
    const loadBody = main.slice(loadStart, loadEnd);
    const loadStateAt = loadBody.indexOf('sim.loadState(res.state);');
    const loadRebuildAt = loadBody.indexOf('renderer.rebuildWorld(sim);');
    expect(loadStateAt).toBeGreaterThan(-1);
    expect(loadRebuildAt).toBeGreaterThan(loadStateAt);
    expect(main.match(/renderer\.rebuildWorld\(sim\);/g)?.length).toBe(2);

    // Frame loop: follow the sim, update layers, draw, then schedule the next frame.
    const frameEnd = main.indexOf('\n}\n', frameAt);
    expect(frameAt).toBeGreaterThan(-1);
    expect(frameEnd).toBeGreaterThan(frameAt);
    const frame = main.slice(frameAt, frameEnd + 2);
    expect(frame).toContain('renderer.rig.update(dt, keys);');
    expect(frame).toContain('renderer.sync(sim);');
    expect(frame).toContain('renderer.render();');
    expect(frame).toContain('hud.update(sim);');
    expect(frame).toContain('requestAnimationFrame(frame);');
    expect(frame.indexOf('renderer.rig.update(dt, keys);')).toBeLessThan(frame.indexOf('renderer.sync(sim);'));
    expect(frame.indexOf('renderer.sync(sim);')).toBeLessThan(frame.indexOf('renderer.render();'));
    expect(frame.indexOf('renderer.render();')).toBeLessThan(frame.indexOf('hud.update(sim);'));
    expect(frame.indexOf('hud.update(sim);')).toBeLessThan(frame.indexOf('requestAnimationFrame(frame);'));
    expect(main.match(/renderer\.sync\(sim\);/g)?.length).toBe(1);
    expect(main.match(/renderer\.render\(\);/g)?.length).toBe(1);

    const afterFrame = main.slice(frameEnd + 2);
    expect(afterFrame).toContain('requestAnimationFrame(frame);');
  });

  test('Renderer builds both layers on rebuildWorld, updates factory smoke in sync and renders', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = Simulation.newGame(SEED);
      const { renderer, internals, fakeWebgl } = makeRenderer();

      renderer.rebuildWorld(sim);
      // The first sync also settles terrain/structure versions and refreshes the layers.
      renderer.sync(sim, 10);

      const particles = sceneLayer<THREE.InstancedMesh>(renderer, 'particles');
      const ruralProps = sceneLayer<THREE.Group>(renderer, 'rural-props');
      expect(particles.isInstancedMesh).toBe(true);
      expect(particles.count).toBe(0);
      expectRuralProps(ruralProps);
      expect(internals.worldGroup.children).toContain(particles);
      expect(internals.worldGroup.children).toContain(ruralProps);
      expect(internals.structureGroup.children).not.toContain(particles);
      expect(internals.structureGroup.children).not.toContain(ruralProps);
      expect(internals.pickTargets).not.toContain(particles);
      expect(internals.pickTargets).not.toContain(ruralProps);

      aimCameraAtFirstStack(sim, renderer.rig.camera);
      expect(getParticleCounts(particles)).toEqual({ smoke: 0, steam: 0, dust: 0, active: 0 });
      for (let i = 1; i <= 25; i++) renderer.sync(sim, 10 + i * 0.1);
      const counts: ParticleCounts = getParticleCounts(particles);
      expect(counts.smoke).toBeGreaterThan(0);
      expect(counts.steam).toBe(0);
      expect(counts.dust).toBe(0);
      expect(counts.active).toBe(counts.smoke);
      expect(particles.count).toBe(counts.active);
      expect(particles.userData.smoke).toBe(counts.smoke);

      expect(fakeWebgl.renders).toBe(0);
      renderer.render();
      expect(fakeWebgl.renders).toBe(1);

      // Loading a save calls rebuildWorld again: old layers must be disposed and replaced.
      const particlesProbe = trackDisposal(particles);
      const ruralTracked = trackRuralDisposal(ruralProps);

      renderer.rebuildWorld(sim);
      expectDisposed(particles, particlesProbe);
      expect(particles.parent).toBeNull();
      expect(ruralProps.parent).toBeNull();
      expectRuralDisposed(ruralProps, ruralTracked);

      const nextParticles = sceneLayer<THREE.InstancedMesh>(renderer, 'particles');
      const nextRural = sceneLayer<THREE.Group>(renderer, 'rural-props');
      expect(nextParticles).not.toBe(particles);
      expect(nextRural).not.toBe(ruralProps);
      expect(nextParticles.count).toBe(0);
      expectRuralProps(nextRural);
      expect(internals.pickTargets).not.toContain(nextParticles);
      expect(internals.pickTargets).not.toContain(nextRural);
    } finally {
      restoreWindow();
    }
  });

  test('Renderer shows truck dust from live sync and disposes both layers when a road rebuilds terrain', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = Simulation.newGame(SEED);
      sim.state.industries = [];
      const [a, b] = findFreePair(sim);
      expect(sim.buildRoad(a.x, a.y).ok).toBe(true);
      expect(sim.buildRoad(b.x, b.y).ok).toBe(true);
      expect(sim.buyTruck(a.x, a.y).ok).toBe(true);
      const truck = sim.state.truck;
      expect(truck).not.toBeNull();
      if (!truck) return;
      truck.status = 'driving';
      truck.path = [a, b];
      truck.pathIndex = 0;
      truck.progress = 0.5;
      const pose = sim.getTruckPose();
      expect(pose).not.toBeNull();
      if (!pose) return;

      const { renderer, internals, fakeWebgl } = makeRenderer();
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);

      const particles = sceneLayer<THREE.InstancedMesh>(renderer, 'particles');
      const ruralProps = sceneLayer<THREE.Group>(renderer, 'rural-props');
      expectRuralProps(ruralProps);
      expect(internals.pickTargets).not.toContain(particles);
      expect(internals.pickTargets).not.toContain(ruralProps);

      const size = sim.state.mapSize;
      const { heights } = sim.state;
      const hA = heights[pose.from.y * size + pose.from.x];
      const hB = heights[pose.to.y * size + pose.to.x];
      const ground = tileTopY(hA) + (tileTopY(hB) - tileTopY(hA)) * pose.progress;
      const wx = tileCenterX(pose.x, size);
      const wz = tileCenterZ(pose.y, size);
      renderer.rig.camera.position.set(wx + 2.5, ground + 2.5, wz + 3.5);
      renderer.rig.camera.lookAt(wx, ground, wz);
      renderer.rig.camera.updateMatrixWorld();

      expect(getParticleCounts(particles)).toEqual({ smoke: 0, steam: 0, dust: 0, active: 0 });
      for (let i = 1; i <= 25; i++) renderer.sync(sim, 10 + i * 0.1);
      const counts = getParticleCounts(particles);
      expect(counts.dust).toBeGreaterThan(0);
      expect(counts.smoke).toBe(0);
      expect(counts.steam).toBe(0);
      expect(counts.active).toBe(counts.dust);
      expect(particles.count).toBe(counts.active);
      expect(particles.userData.dust).toBe(counts.dust);

      renderer.render();
      expect(fakeWebgl.renders).toBe(1);

      // A new road tile changes the terrain, so the old layers are disposed and rebuilt.
      const particlesProbe = trackDisposal(particles);
      const ruralTracked = trackRuralDisposal(ruralProps);
      const tile = findFreeLand(sim, [a, b]);
      expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
      renderer.sync(sim, 20);

      expectDisposed(particles, particlesProbe);
      expect(particles.parent).toBeNull();
      expect(ruralProps.parent).toBeNull();
      expectRuralDisposed(ruralProps, ruralTracked);

      const nextParticles = sceneLayer<THREE.InstancedMesh>(renderer, 'particles');
      const nextRural = sceneLayer<THREE.Group>(renderer, 'rural-props');
      expect(nextParticles).not.toBe(particles);
      expect(nextRural).not.toBe(ruralProps);
      expect(nextParticles.count).toBe(0);
      expectRuralProps(nextRural);
      expect(internals.worldGroup.children).toContain(nextParticles);
      expect(internals.worldGroup.children).toContain(nextRural);
      expect(internals.pickTargets).not.toContain(nextParticles);
      expect(internals.pickTargets).not.toContain(nextRural);
    } finally {
      restoreWindow();
    }
  });
});
