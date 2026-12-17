import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getIndustryType, rotateOffset } from '../../src/data/industries';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, TILE_SIZE } from '../../src/render/constants';
import { tileCenterX, tileCenterZ, tileTopY } from '../../src/render/coords';
import {
  FACTORY_SMOKE_STACKS,
  PARTICLE_CAPACITY,
  PARTICLE_FADE_END,
  PARTICLE_FADE_START,
  PARTICLE_STEP,
  createParticlesMesh,
  disposeParticlesMesh,
  getFactorySmokeStacks,
  getParticleCounts,
  updateParticles,
  type ParticleCounts,
  type TrainParticleEmitter,
} from '../../src/render/particles';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord, TruckState } from '../../src/sim/types';

const SEED = 12345;
const ZERO: ParticleCounts = { smoke: 0, steam: 0, dust: 0, active: 0 };

function makeCamera(): THREE.PerspectiveCamera {
  return new THREE.PerspectiveCamera(45, 1, 0.1, 800);
}

function advance(
  mesh: THREE.InstancedMesh,
  sim: Simulation,
  camera: THREE.Camera,
  steps: number,
  trainEmitters?: readonly TrainParticleEmitter[],
): ParticleCounts {
  let last = getParticleCounts(mesh);
  for (let i = 0; i < steps; i++) {
    last = updateParticles(mesh, sim, { camera, deltaSeconds: PARTICLE_STEP, trainEmitters });
  }
  return last;
}

function refresh(mesh: THREE.InstancedMesh, sim: Simulation, camera: THREE.Camera): ParticleCounts {
  return updateParticles(mesh, sim, { camera, deltaSeconds: 0 });
}

function alphaAttribute(mesh: THREE.InstancedMesh): THREE.InstancedBufferAttribute {
  return mesh.geometry.getAttribute('aAlpha') as THREE.InstancedBufferAttribute;
}

function instancePositions(mesh: THREE.InstancedMesh): THREE.Vector3[] {
  const matrix = new THREE.Matrix4();
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    out.push(new THREE.Vector3().setFromMatrixPosition(matrix));
  }
  return out;
}

function instanceScales(mesh: THREE.InstancedMesh): number[] {
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const out: number[] = [];
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    matrix.decompose(position, quaternion, scale);
    out.push(scale.x);
  }
  return out;
}

function snapshot(mesh: THREE.InstancedMesh) {
  const count = mesh.count;
  const alpha = alphaAttribute(mesh).array as Float32Array;
  const colors = mesh.instanceColor ? (mesh.instanceColor.array as Float32Array) : new Float32Array(0);
  return {
    counts: getParticleCounts(mesh),
    count,
    matrices: Array.from(mesh.instanceMatrix.array as Float32Array).slice(0, count * 16),
    alphas: Array.from(alpha).slice(0, count),
    colors: Array.from(colors).slice(0, count * 3),
  };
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

function setupTruck(sim: Simulation): { a: TileCoord; b: TileCoord; truck: TruckState } {
  const [a, b] = findFreePair(sim);
  expect(sim.buildRoad(a.x, a.y).ok).toBe(true);
  expect(sim.buildRoad(b.x, b.y).ok).toBe(true);
  expect(sim.buyTruck(a.x, a.y).ok).toBe(true);
  const truck = sim.state.truck;
  if (!truck) throw new Error('Truck was not bought.');
  return { a, b, truck };
}

function driveTruck(sim: Simulation, a: TileCoord, b: TileCoord, truck: TruckState, progress = 0.5): void {
  truck.status = 'driving';
  truck.path = [a, b];
  truck.pathIndex = 0;
  truck.progress = progress;
  expect(sim.getTruckPose()).not.toBeNull();
}

describe('VIS-016 smoke, steam and dust particles', () => {
  test('particle layer is one instanced sprite mesh with fog, color output and no overlay or pick interference', () => {
    const sim = Simulation.newGame(SEED);
    const mesh = createParticlesMesh(sim.state.seed);
    expect(mesh.name).toBe('particles');
    expect(mesh.isInstancedMesh).toBe(true);
    expect(mesh.count).toBe(0);
    expect(mesh.instanceMatrix.count).toBe(PARTICLE_CAPACITY);
    expect(mesh.instanceColor).not.toBeNull();
    expect(mesh.frustumCulled).toBe(false);
    // Negative order keeps puffs under hover, preview and ghost overlays (order 0).
    expect(mesh.renderOrder).toBeLessThan(0);
    expect(mesh.userData).toEqual({ ...ZERO, capacity: PARTICLE_CAPACITY });
    expect(getParticleCounts(mesh)).toEqual(ZERO);

    const alpha = alphaAttribute(mesh);
    expect(alpha).toBeInstanceOf(THREE.InstancedBufferAttribute);
    expect(alpha.count).toBe(PARTICLE_CAPACITY);
    const pos = mesh.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    expect(pos.count).toBeLessThan(100);

    const material = mesh.material as THREE.ShaderMaterial;
    expect(material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(material.transparent).toBe(true);
    expect(material.depthTest).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.uniforms.uFogNear.value).toBe(FOG_NEAR);
    expect(material.uniforms.uFogFar.value).toBe(FOG_FAR);
    expect((material.uniforms.uFogColor.value as THREE.Color).getHexString()).toBe(
      new THREE.Color(SKY_COLOR).getHexString(),
    );
    expect(material.vertexShader).toContain('instanceMatrix');
    expect(material.vertexShader).toContain('aAlpha');
    expect(material.vertexShader).toContain('vFogDepth');
    expect(material.fragmentShader).toContain('uFogColor');
    expect(material.fragmentShader).toContain('discard');
    expect(material.fragmentShader).toContain('#include <colorspace_fragment>');

    // Ray picking must never hit particles.
    const camera = makeCamera();
    camera.position.set(0, 2, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
    expect(raycaster.intersectObject(mesh, true).length).toBe(0);
    expect(alpha.getX(0)).toBe(0);
    disposeParticlesMesh(mesh);
  });

  test('factory smoke comes from chimney tops, rotated with the building, and rises', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const stacks = getFactorySmokeStacks(sim);
    // One stack for every placed industry whose live model builder has a chimney or silo.
    const expectedStacks = sim.state.industries.filter(
      (ind) => FACTORY_SMOKE_STACKS[getIndustryType(ind.typeId).model] !== undefined,
    );
    expect(stacks.length).toBe(expectedStacks.length);
    expect(stacks.length).toBeGreaterThanOrEqual(3);

    for (const stack of stacks) {
      const ind = sim.state.industries.find((i) => i.id === stack.industryId);
      expect(ind).toBeDefined();
      if (!ind) continue;
      const type = getIndustryType(ind.typeId);
      const local = FACTORY_SMOKE_STACKS[type.model];
      expect(local).toBeDefined();
      if (!local) continue;
      const h = heights[ind.tile.y * size + ind.tile.x];
      expect(h).toBeGreaterThan(0);
      const rotated = rotateOffset(local.x, local.z, ind.rotation);
      expect(stack.model).toBe(type.model);
      expect(stack.x).toBeCloseTo(tileCenterX(ind.tile.x, size) + rotated[0] * TILE_SIZE, 6);
      expect(stack.z).toBeCloseTo(tileCenterZ(ind.tile.y, size) + rotated[1] * TILE_SIZE, 6);
      expect(stack.y).toBeCloseTo(tileTopY(h) + local.y, 6);
      // Above the factory roof, not inside the building.
      expect(stack.y).toBeGreaterThan(tileTopY(h) + 1.2);
    }

    const first = stacks[0];
    // Keep one factory so every smoke puff comes from the same stack.
    sim.state.industries = sim.state.industries.filter((i) => i.id === first.industryId);
    const camera = makeCamera();
    camera.position.set(first.x + 2.5, first.y + 2.5, first.z + 3.5);
    const mesh = createParticlesMesh(sim.state.seed);
    const counts = advance(mesh, sim, camera, 40);
    expect(counts.smoke).toBeGreaterThan(0);
    expect(counts.steam).toBe(0);
    expect(counts.dust).toBe(0);
    expect(counts.active).toBe(counts.smoke);
    expect(mesh.count).toBe(counts.active);
    expect(mesh.userData.smoke).toBe(counts.smoke);

    const positions = instancePositions(mesh);
    const scales = instanceScales(mesh);
    let maxY = -Infinity;
    for (const p of positions) {
      const horizontal = Math.hypot(p.x - first.x, p.z - first.z);
      expect(horizontal).toBeLessThan(1.5);
      expect(p.y).toBeGreaterThan(first.y - 0.06);
      expect(p.y).toBeLessThan(first.y + 3.3);
      if (p.y > maxY) maxY = p.y;
    }
    expect(maxY).toBeGreaterThan(first.y + 0.35);
    expect(Math.max(...scales)).toBeGreaterThan(0.3);

    // At least one visible puff has non-zero alpha.
    const alpha = alphaAttribute(mesh);
    let maxAlpha = 0;
    for (let i = 0; i < mesh.count; i++) if (alpha.getX(i) > maxAlpha) maxAlpha = alpha.getX(i);
    expect(maxAlpha).toBeGreaterThan(0.1);
    disposeParticlesMesh(mesh);
  });

  test('dust comes from the truck on roads only, stays near the road and expires when the truck stops', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    sim.state.industries = [];
    const { a, b, truck } = setupTruck(sim);
    const camera = makeCamera();
    const mesh = createParticlesMesh(sim.state.seed);

    const idlePose = sim.getTruckPose();
    expect(idlePose).not.toBeNull();
    if (!idlePose) return;
    camera.position.set(tileCenterX(idlePose.x, size) + 2.5, 3, tileCenterZ(idlePose.y, size) + 3.5);
    let counts = advance(mesh, sim, camera, 20);
    expect(counts).toEqual(ZERO);
    expect(mesh.count).toBe(0);

    driveTruck(sim, a, b, truck, 0.5);
    const pose = sim.getTruckPose();
    expect(pose).not.toBeNull();
    if (!pose) return;
    const hA = heights[pose.from.y * size + pose.from.x];
    const hB = heights[pose.to.y * size + pose.to.x];
    const ground = tileTopY(hA) + (tileTopY(hB) - tileTopY(hA)) * pose.progress;
    const wx = tileCenterX(pose.x, size);
    const wz = tileCenterZ(pose.y, size);
    camera.position.set(wx + 2.5, ground + 2.5, wz + 3.5);

    counts = advance(mesh, sim, camera, 20);
    expect(counts.dust).toBeGreaterThan(0);
    expect(counts.smoke).toBe(0);
    expect(counts.steam).toBe(0);
    expect(counts.active).toBe(counts.dust);
    expect(mesh.count).toBe(counts.dust);

    for (const p of instancePositions(mesh)) {
      // Spawn is behind the truck at wheel level; dust stays low and drifts back.
      expect(Math.hypot(p.x - wx, p.z - wz)).toBeLessThan(1.35);
      expect(p.y).toBeGreaterThan(ground - 0.06);
      expect(p.y).toBeLessThan(ground + 0.6);
      expect(p.x).toBeLessThan(wx + 0.1);
    }

    // Stop the truck: no new dust, and all old dust expires.
    truck.status = 'idle';
    counts = advance(mesh, sim, camera, 25);
    expect(counts.dust).toBe(0);
    expect(counts.active).toBe(0);
    expect(mesh.count).toBe(0);
    disposeParticlesMesh(mesh);
  });

  test('train steam spawns from locomotive emitters and rises, and all three kinds show together', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.industries = [];
    sim.state.truck = null;
    const emitter: TrainParticleEmitter = { x: 4, y: 2.2, z: -3 };
    const camera = makeCamera();
    camera.position.set(emitter.x + 2.5, emitter.y + 2.5, emitter.z + 3.5);
    const mesh = createParticlesMesh(sim.state.seed);
    let counts = advance(mesh, sim, camera, 20, [emitter]);
    expect(counts.steam).toBeGreaterThan(0);
    expect(counts.smoke).toBe(0);
    expect(counts.dust).toBe(0);
    expect(counts.active).toBe(counts.steam);

    let maxY = -Infinity;
    for (const p of instancePositions(mesh)) {
      expect(Math.hypot(p.x - emitter.x, p.z - emitter.z)).toBeLessThan(0.8);
      expect(p.y).toBeGreaterThan(emitter.y - 0.06);
      if (p.y > maxY) maxY = p.y;
    }
    expect(maxY).toBeGreaterThan(emitter.y + 0.25);
    disposeParticlesMesh(mesh);

    // Combined scene: factories, a driving truck and a train emitter all at once.
    const combined = Simulation.newGame(SEED);
    const { a, b, truck } = setupTruck(combined);
    driveTruck(combined, a, b, truck, 0.4);
    const combinedCamera = makeCamera();
    combinedCamera.position.set(0, 45, 0);
    const combinedMesh = createParticlesMesh(combined.state.seed);
    counts = advance(combinedMesh, combined, combinedCamera, 25, [{ x: 0, y: 5, z: 0 }]);
    expect(counts.smoke).toBeGreaterThan(0);
    expect(counts.steam).toBeGreaterThan(0);
    expect(counts.dust).toBeGreaterThan(0);
    expect(counts.active).toBe(counts.smoke + counts.steam + counts.dust);
    expect(combinedMesh.count).toBe(counts.active);
    expect(counts.active).toBeLessThanOrEqual(PARTICLE_CAPACITY);
    expect(combinedMesh.userData).toEqual({ ...counts, capacity: PARTICLE_CAPACITY });
    disposeParticlesMesh(combinedMesh);
  });

  test('puffs live through their lifetime, free their slots and respect the capacity', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.industries = [];
    sim.state.truck = null;
    const emitter: TrainParticleEmitter = { x: 0, y: 2, z: 0 };
    const camera = makeCamera();
    camera.position.set(3, 5, 4);
    const mesh = createParticlesMesh(sim.state.seed, 12);

    let counts = advance(mesh, sim, camera, 20, [emitter]);
    expect(counts.steam).toBeGreaterThan(0);
    expect(counts.active).toBeLessThanOrEqual(12);

    // No emitter: no new puffs, some remain at first, all are gone after the longest lifetime.
    counts = advance(mesh, sim, camera, 5, []);
    expect(counts.steam).toBeLessThanOrEqual(12);
    counts = advance(mesh, sim, camera, 40, []);
    expect(counts).toEqual(ZERO);
    expect(mesh.count).toBe(0);

    // The same mesh can fill again after the pool is empty.
    counts = advance(mesh, sim, camera, 20, [emitter]);
    expect(counts.steam).toBeGreaterThan(0);
    expect(counts.active).toBeLessThanOrEqual(12);

    // Many emitters never exceed the instance buffer capacity.
    const many: TrainParticleEmitter[] = [];
    for (let i = 0; i < 24; i++) {
      many.push({ x: Math.cos(i) * 2, y: 2, z: Math.sin(i) * 2 });
    }
    counts = advance(mesh, sim, camera, 40, many);
    expect(counts.active).toBeLessThanOrEqual(12);
    expect(mesh.count).toBe(counts.active);
    expect(counts.smoke + counts.steam + counts.dust).toBe(counts.active);
    disposeParticlesMesh(mesh);
  });

  test('particles fade with camera distance and are culled beyond the fade range', () => {
    const sim = Simulation.newGame(SEED);
    const stack = getFactorySmokeStacks(sim)[0];
    sim.state.industries = sim.state.industries.filter((i) => i.id === stack.industryId);
    const camera = makeCamera();
    camera.position.set(stack.x + 2.5, stack.y + 2.5, stack.z + 3.5);
    const mesh = createParticlesMesh(sim.state.seed);
    const counts = advance(mesh, sim, camera, 30);
    expect(counts.smoke).toBeGreaterThan(0);

    const first = instancePositions(mesh)[0];
    const alpha = alphaAttribute(mesh);

    // Within the fade start distance the alpha does not change.
    camera.position.set(first.x, first.y, first.z + 10);
    refresh(mesh, sim, camera);
    const nearAlpha = alpha.getX(0);
    expect(nearAlpha).toBeGreaterThan(0);
    camera.position.set(first.x, first.y, first.z + 40);
    refresh(mesh, sim, camera);
    const stillNearAlpha = alpha.getX(0);
    expect(stillNearAlpha).toBeCloseTo(nearAlpha, 5);

    // Halfway through the fade band the sprite is dimmer but still visible.
    camera.position.set(first.x, first.y, first.z + (PARTICLE_FADE_START + PARTICLE_FADE_END) / 2);
    refresh(mesh, sim, camera);
    const midAlpha = alpha.getX(0);
    expect(midAlpha).toBeGreaterThan(0);
    expect(midAlpha).toBeLessThan(nearAlpha);

    // Past the fade end every sprite is culled.
    camera.position.set(first.x, first.y, first.z + PARTICLE_FADE_END + 20);
    const culled = refresh(mesh, sim, camera);
    expect(culled).toEqual(ZERO);
    expect(mesh.count).toBe(0);
    disposeParticlesMesh(mesh);
  });

  test('seeded particles are deterministic, accept a frame clock and release resources on dispose', () => {
    const simA = Simulation.newGame(SEED);
    const simB = Simulation.newGame(SEED);
    const stack = getFactorySmokeStacks(simA)[0];
    const camera = makeCamera();
    camera.position.set(stack.x + 3, stack.y + 3, stack.z + 4);
    const train: TrainParticleEmitter[] = [{ x: stack.x + 1.5, y: stack.y - 0.2, z: stack.z + 1.5 }];
    const meshA = createParticlesMesh(SEED);
    const meshB = createParticlesMesh(SEED);
    advance(meshA, simA, camera, 40, train);
    advance(meshB, simB, camera, 40, train);
    const snapA = snapshot(meshA);
    const snapB = snapshot(meshB);
    expect(snapA.counts.active).toBeGreaterThan(0);
    expect(snapA.counts.smoke).toBeGreaterThan(0);
    expect(snapA.counts.steam).toBeGreaterThan(0);
    expect(snapB).toEqual(snapA);

    // A different seed changes the spawned puffs.
    const simC = Simulation.newGame(SEED);
    const meshC = createParticlesMesh(SEED + 1);
    advance(meshC, simC, camera, 40, train);
    const snapC = snapshot(meshC);
    expect(snapC.counts.active).toBeGreaterThan(0);
    expect(snapC.matrices).not.toEqual(snapA.matrices);

    // Clock mode: first call sets the origin, later calls step from the time difference.
    const clockMesh = createParticlesMesh(SEED);
    const origin = updateParticles(clockMesh, simA, { camera, timeSeconds: 5 });
    expect(origin).toEqual(ZERO);
    let clockCounts = origin;
    for (let i = 1; i <= 30; i++) {
      clockCounts = updateParticles(clockMesh, simA, { camera, timeSeconds: 5 + i * 0.1 });
    }
    expect(clockCounts.smoke).toBeGreaterThan(0);
    const beforeBack = getParticleCounts(clockMesh);
    const backward = updateParticles(clockMesh, simA, { camera, timeSeconds: 1 });
    expect(backward).toEqual(beforeBack);

    // Dispose frees geometry, material and instance buffers; later updates are safe no-ops.
    let geometryDisposed = false;
    let materialDisposed = false;
    let meshDisposed = false;
    meshA.geometry.addEventListener('dispose', () => {
      geometryDisposed = true;
    });
    (meshA.material as THREE.Material).addEventListener('dispose', () => {
      materialDisposed = true;
    });
    meshA.addEventListener('dispose', () => {
      meshDisposed = true;
    });
    disposeParticlesMesh(meshA);
    expect(geometryDisposed).toBe(true);
    expect(materialDisposed).toBe(true);
    expect(meshDisposed).toBe(true);
    expect(getParticleCounts(meshA)).toEqual(ZERO);
    expect(updateParticles(meshA, simA, { camera, deltaSeconds: PARTICLE_STEP })).toEqual(ZERO);

    disposeParticlesMesh(meshB);
    disposeParticlesMesh(meshC);
    disposeParticlesMesh(clockMesh);
  });
});
