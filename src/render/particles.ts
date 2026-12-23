import * as THREE from 'three';
import { getIndustryType, rotateOffset, type IndustryModel } from '../data/industries';
import { findTruckMirror } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, TILE_SIZE } from './constants';
import { tileCenterX, tileCenterZ, tileTopY } from './coords';
import { hash01 } from './noise';

// Visual-only particle layer: factory smoke, train steam and truck dust. All puffs are drawn
// by one instanced mesh of camera-facing, low-poly hex sprites. Spawning uses fixed 20 Hz
// steps and the map seed, so the same seed, state and step sequence gives the same particles.
// Particles are not saved, not pick targets and draw below hover/preview/ghost overlays.
//
// Renderer hook (an integration card that owns src/render/renderer.ts should add it):
//   this.particles = createParticlesMesh(sim.state.seed);
//   this.worldGroup.add(this.particles);
//   in sync/render: updateParticles(this.particles, sim, { camera: this.rig.camera, timeSeconds: performance.now() / 1000 });
//   on rebuild/dispose: this.worldGroup.remove(this.particles); disposeParticlesMesh(this.particles);
// Trains are not in the sim state yet. Pass their chimney positions through trainEmitters.

export type ParticleKind = 'smoke' | 'steam' | 'dust';

export interface ParticleCounts {
  smoke: number;
  steam: number;
  dust: number;
  active: number;
}

export interface FactorySmokeStack {
  industryId: number;
  model: IndustryModel;
  // World position of the chimney or silo top where the smoke starts.
  x: number;
  y: number;
  z: number;
}

// World position of a locomotive chimney or stack top.
export interface TrainParticleEmitter {
  x: number;
  y: number;
  z: number;
}

export interface ParticleUpdateOptions {
  camera: THREE.Camera;
  // Monotonic clock in seconds, for example performance.now() / 1000. The first call sets
  // the clock origin and spawns nothing; later calls use the time difference.
  timeSeconds?: number;
  // Explicit step for tests or replays. When set, the clock difference is not used.
  deltaSeconds?: number;
  trainEmitters?: readonly TrainParticleEmitter[];
}

export const PARTICLE_CAPACITY = 256;
export const PARTICLE_STEP = 1 / 20;
export const PARTICLE_FADE_START = 55;
export const PARTICLE_FADE_END = 105;

// Local chimney and silo tops on the factory models, in tile units from the anchor tile
// center. These match the model tops built in src/render/industryModels.ts.
export const FACTORY_SMOKE_STACKS: Readonly<
  Partial<Record<IndustryModel, { readonly x: number; readonly y: number; readonly z: number }>>
> = {
  mill: { x: 1.05, y: 1.6, z: -0.02 },
  bakery: { x: 1.08, y: 1.46, z: -0.08 },
  furniture_workshop: { x: 2.02, y: 1.54, z: 1.0 },
};

const SMOKE_RATE = 3.2;
const STEAM_RATE = 7.5;
const DUST_RATE = 9;
const MAX_STEPS_PER_UPDATE = 6;

interface KindSpec {
  salt: number;
  colors: readonly number[];
  windX: number;
  windZ: number;
  drift: number;
  riseMin: number;
  riseMax: number;
  size0Min: number;
  size0Max: number;
  size1Min: number;
  size1Max: number;
  lifeMin: number;
  lifeMax: number;
  alpha: number;
  vyAccel: number;
  shadeMin: number;
  shadeMax: number;
}

const KIND_SPEC: Record<ParticleKind, KindSpec> = {
  smoke: {
    salt: 7101,
    colors: [0x8c9298, 0x9aa0a6, 0x7b8187, 0xa6abb0],
    windX: -0.24,
    windZ: 0.12,
    drift: 0.22,
    riseMin: 0.7,
    riseMax: 1.05,
    size0Min: 0.16,
    size0Max: 0.22,
    size1Min: 0.5,
    size1Max: 0.68,
    lifeMin: 2.4,
    lifeMax: 3.4,
    alpha: 0.62,
    vyAccel: -0.12,
    shadeMin: 0.88,
    shadeMax: 1.06,
  },
  steam: {
    salt: 7201,
    colors: [0xf4f8fb, 0xe6eef3, 0xffffff],
    windX: -0.08,
    windZ: 0.04,
    drift: 0.14,
    riseMin: 1.0,
    riseMax: 1.4,
    size0Min: 0.12,
    size0Max: 0.16,
    size1Min: 0.4,
    size1Max: 0.54,
    lifeMin: 0.9,
    lifeMax: 1.5,
    alpha: 0.7,
    vyAccel: -0.3,
    shadeMin: 0.92,
    shadeMax: 1.0,
  },
  dust: {
    salt: 7301,
    colors: [0xd6c19d, 0xcbb48e, 0xe0cdaa],
    windX: 0,
    windZ: 0,
    drift: 0.5,
    riseMin: 0.16,
    riseMax: 0.34,
    size0Min: 0.12,
    size0Max: 0.16,
    size1Min: 0.36,
    size1Max: 0.5,
    lifeMin: 0.55,
    lifeMax: 0.95,
    alpha: 0.56,
    vyAccel: -0.35,
    shadeMin: 0.92,
    shadeMax: 1.06,
  },
};

interface Emitter {
  kind: ParticleKind;
  key: number;
  x: number;
  y: number;
  z: number;
  rate: number;
  dirX: number;
  dirZ: number;
  spread: number;
}

interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size0: number;
  size1: number;
  alpha: number;
  color: THREE.Color;
}

interface ParticleState {
  seed: number;
  capacity: number;
  particles: Particle[];
  free: Particle[];
  alpha: THREE.InstancedBufferAttribute;
  lastTime: number | null;
  accumulator: number;
  stepIndex: number;
  cameraPos: THREE.Vector3;
  dummy: THREE.Object3D;
  counts: ParticleCounts;
}

const STATES = new WeakMap<THREE.InstancedMesh, ParticleState>();
const EMPTY_TRAINS: readonly TrainParticleEmitter[] = [];

const VERTEX_SHADER = `
attribute float aAlpha;
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vFogDepth;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(0.8);
  #endif
  // Billboard around the instance center in view space. Instance X scale is the puff size.
  vec4 centerView = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float size = length(instanceMatrix[0].xyz);
  vec4 mvPosition = centerView + vec4(position.xy * size, 0.0, 0.0);
  vFogDepth = -mvPosition.z;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const FRAGMENT_SHADER = `
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vFogDepth;

void main() {
  vec2 p = vUv - vec2(0.5);
  float r = length(p) * 2.0;
  float mask = 1.0 - smoothstep(0.62, 1.0, r);
  float alpha = vAlpha * mask;
  if (alpha < 0.012) discard;
  float shade = mix(0.84, 1.0, clamp(vUv.y, 0.0, 1.0));
  vec3 color = vColor * shade;
  float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
  color = mix(color, uFogColor, fogFactor);
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}
`;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothStep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function emptyCounts(): ParticleCounts {
  return { smoke: 0, steam: 0, dust: 0, active: 0 };
}

function makeParticle(): Particle {
  return {
    kind: 'smoke',
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    life: 1,
    size0: 0.1,
    size1: 0.4,
    alpha: 0,
    color: new THREE.Color(),
  };
}

// World positions of all factory chimneys and silos that make smoke for the current state.
export function getFactorySmokeStacks(sim: Simulation): FactorySmokeStack[] {
  const { industries, heights, mapSize: size } = sim.state;
  const stacks: FactorySmokeStack[] = [];
  for (const ind of industries) {
    const type = getIndustryType(ind.typeId);
    const local = FACTORY_SMOKE_STACKS[type.model];
    if (!local) continue;
    const h = heights[ind.tile.y * size + ind.tile.x];
    if (h <= 0) continue;
    const rotated = rotateOffset(local.x, local.z, ind.rotation);
    stacks.push({
      industryId: ind.id,
      model: type.model,
      x: tileCenterX(ind.tile.x, size) + rotated[0] * TILE_SIZE,
      y: tileTopY(h) + local.y,
      z: tileCenterZ(ind.tile.y, size) + rotated[1] * TILE_SIZE,
    });
  }
  return stacks;
}

// Build the single instanced particle mesh. It starts empty; call updateParticles each frame.
export function createParticlesMesh(seed: number, capacity = PARTICLE_CAPACITY): THREE.InstancedMesh {
  const safeCapacity = Math.max(1, Math.floor(capacity));
  const safeSeed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 0;

  const geometry = new THREE.CircleGeometry(0.5, 6);
  const alphaArray = new Float32Array(safeCapacity);
  const alpha = new THREE.InstancedBufferAttribute(alphaArray, 1);
  alpha.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aAlpha', alpha);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uFogColor: { value: new THREE.Color(SKY_COLOR) },
      uFogNear: { value: FOG_NEAR },
      uFogFar: { value: FOG_FAR },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.InstancedMesh(geometry, material, safeCapacity);
  mesh.count = 0;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const white = new THREE.Color(0xffffff);
  for (let i = 0; i < safeCapacity; i++) mesh.setColorAt(i, white);
  if (mesh.instanceColor) {
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.needsUpdate = true;
  }
  mesh.name = 'particles';
  mesh.frustumCulled = false;
  // Draw below hover, preview and ghost overlays, and never take part in tile picking.
  mesh.renderOrder = -1;
  mesh.raycast = () => {};

  const particles: Particle[] = [];
  const free: Particle[] = [];
  for (let i = 0; i < safeCapacity; i++) free.push(makeParticle());

  const state: ParticleState = {
    seed: safeSeed,
    capacity: safeCapacity,
    particles,
    free,
    alpha,
    lastTime: null,
    accumulator: 0,
    stepIndex: 0,
    cameraPos: new THREE.Vector3(),
    dummy: new THREE.Object3D(),
    counts: emptyCounts(),
  };
  STATES.set(mesh, state);
  mesh.userData = { ...state.counts, capacity: safeCapacity };
  return mesh;
}

export function getParticleCounts(mesh: THREE.InstancedMesh): ParticleCounts {
  const state = STATES.get(mesh);
  return state ? { ...state.counts } : emptyCounts();
}

function spawnParticle(state: ParticleState, emitter: Emitter): void {
  const p = state.free.pop();
  if (!p) return;
  const spec = KIND_SPEC[emitter.kind];
  const seed = state.seed;
  const step = state.stepIndex;
  const key = emitter.key;

  const angle = hash01(key * 5 + 1, step, seed + spec.salt + 11) * Math.PI * 2;
  const radius = Math.sqrt(hash01(key * 5 + 2, step, seed + spec.salt + 12)) * emitter.spread;
  const r3 = hash01(key * 5 + 3, step, seed + spec.salt + 13);
  const r4 = hash01(key * 5 + 4, step, seed + spec.salt + 14);
  const r5 = hash01(key * 5 + 5, step, seed + spec.salt + 15);
  const r6 = hash01(key * 5 + 6, step, seed + spec.salt + 16);
  const r7 = hash01(key * 5 + 7, step, seed + spec.salt + 17);
  const r8 = hash01(key * 5 + 8, step, seed + spec.salt + 18);
  const r9 = hash01(key * 5 + 9, step, seed + spec.salt + 19);
  const r10 = hash01(key * 5 + 10, step, seed + spec.salt + 20);

  p.kind = emitter.kind;
  p.x = emitter.x + Math.cos(angle) * radius;
  p.z = emitter.z + Math.sin(angle) * radius;
  p.y = emitter.y + (r3 - 0.5) * 0.04;
  p.age = 0;
  p.life = spec.lifeMin + r8 * (spec.lifeMax - spec.lifeMin);
  p.size0 = spec.size0Min + r9 * (spec.size0Max - spec.size0Min);
  p.size1 = spec.size1Min + r4 * (spec.size1Max - spec.size1Min);
  p.alpha = spec.alpha;

  const baseVx = emitter.kind === 'dust' ? -emitter.dirX * (0.28 + r4 * 0.16) : spec.windX;
  const baseVz = emitter.kind === 'dust' ? -emitter.dirZ * (0.28 + r4 * 0.16) : spec.windZ;
  p.vx = baseVx + (r5 - 0.5) * 2 * spec.drift;
  p.vz = baseVz + (r6 - 0.5) * 2 * spec.drift;
  p.vy = spec.riseMin + r7 * (spec.riseMax - spec.riseMin);

  const colorIndex = Math.floor(r10 * spec.colors.length) % spec.colors.length;
  const shade = spec.shadeMin + r7 * (spec.shadeMax - spec.shadeMin);
  p.color.setHex(spec.colors[colorIndex]).multiplyScalar(shade);
  state.particles.push(p);
}

function collectEmitters(sim: Simulation, stepIndex: number, trains: readonly TrainParticleEmitter[]): Emitter[] {
  const emitters: Emitter[] = [];
  for (const stack of getFactorySmokeStacks(sim)) {
    emitters.push({
      kind: 'smoke',
      key: stack.industryId * 17 + 101,
      x: stack.x,
      y: stack.y,
      z: stack.z,
      rate: SMOKE_RATE,
      dirX: 0,
      dirZ: 0,
      spread: 0.07,
    });
  }

  // Truck dust follows the live truck's fleet vehicle in state.vehicles.
  const truck = findTruckMirror(sim.state);
  if (truck && truck.status === 'driving') {
    const pose = sim.getTruckPose();
    if (pose && (pose.dirX !== 0 || pose.dirY !== 0)) {
      const size = sim.state.mapSize;
      const heights = sim.state.heights;
      const hA = heights[pose.from.y * size + pose.from.x];
      const hB = heights[pose.to.y * size + pose.to.x];
      if (hA > 0 && hB > 0) {
        const ground = tileTopY(hA) + (tileTopY(hB) - tileTopY(hA)) * pose.progress;
        const side = stepIndex % 2 === 0 ? 0.16 : -0.16;
        const wx = tileCenterX(pose.x, size) - pose.dirX * 0.5 - pose.dirY * side;
        const wz = tileCenterZ(pose.y, size) - pose.dirY * 0.5 + pose.dirX * side;
        emitters.push({
          kind: 'dust',
          key: 3001 + truck.id * 31,
          x: wx,
          y: ground + 0.08,
          z: wz,
          rate: DUST_RATE,
          dirX: pose.dirX,
          dirZ: pose.dirY,
          spread: 0.16,
        });
      }
    }
  }

  for (let i = 0; i < trains.length; i++) {
    const t = trains[i];
    if (!Number.isFinite(t.x) || !Number.isFinite(t.y) || !Number.isFinite(t.z)) continue;
    emitters.push({
      kind: 'steam',
      key: 5001 + i * 37,
      x: t.x,
      y: t.y,
      z: t.z,
      rate: STEAM_RATE,
      dirX: 0,
      dirZ: 0,
      spread: 0.05,
    });
  }
  return emitters;
}

function stepParticles(state: ParticleState, sim: Simulation, trains: readonly TrainParticleEmitter[]): void {
  const dt = PARTICLE_STEP;
  const particles = state.particles;

  // Move existing puffs first so new puffs start right at their stack or wheel.
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    p.age += dt;
    p.vy += KIND_SPEC[p.kind].vyAccel * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
  }

  const emitters = collectEmitters(sim, state.stepIndex, trains);
  for (const emitter of emitters) {
    const spec = KIND_SPEC[emitter.kind];
    const roll = hash01(emitter.key, state.stepIndex, state.seed + spec.salt);
    if (roll < emitter.rate * dt) spawnParticle(state, emitter);
  }
}

function refreshInstances(state: ParticleState, mesh: THREE.InstancedMesh, camera: THREE.Camera): void {
  camera.getWorldPosition(state.cameraPos);
  const cam = state.cameraPos;
  const particles = state.particles;

  // Remove expired puffs and puffs past the fade distance. Swap-pop keeps the pool dense.
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    const dx = p.x - cam.x;
    const dy = p.y - cam.y;
    const dz = p.z - cam.z;
    const dist = Math.hypot(dx, dy, dz);
    if (p.age >= p.life || dist > PARTICLE_FADE_END) {
      const last = particles.length - 1;
      const removed = particles[i];
      particles[i] = particles[last];
      particles.pop();
      state.free.push(removed);
    }
  }

  const counts = emptyCounts();
  for (let j = 0; j < particles.length; j++) {
    const p = particles[j];
    const t = clamp(p.age / p.life, 0, 1);
    const ease = 1 - (1 - t) * (1 - t);
    const size = p.size0 + (p.size1 - p.size0) * ease;
    const fadeIn = smoothStep(0, 0.08, t);
    const fadeOut = 1 - smoothStep(0.5, 1, t);
    const dx = p.x - cam.x;
    const dy = p.y - cam.y;
    const dz = p.z - cam.z;
    const dist = Math.hypot(dx, dy, dz);
    const distanceFade = 1 - smoothStep(PARTICLE_FADE_START, PARTICLE_FADE_END, dist);
    const alpha = p.alpha * fadeIn * fadeOut * distanceFade;

    state.dummy.position.set(p.x, p.y, p.z);
    state.dummy.rotation.set(0, 0, 0);
    state.dummy.scale.set(size, size, 1);
    state.dummy.updateMatrix();
    mesh.setMatrixAt(j, state.dummy.matrix);
    mesh.setColorAt(j, p.color);
    state.alpha.setX(j, alpha);
    counts[p.kind]++;
  }
  counts.active = particles.length;

  mesh.count = particles.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  state.alpha.needsUpdate = true;
  state.counts = counts;
  mesh.userData = { ...counts, capacity: state.capacity };
}

// Advance one frame. Pass timeSeconds from the frame clock, or deltaSeconds for fixed steps.
export function updateParticles(
  mesh: THREE.InstancedMesh,
  sim: Simulation,
  options: ParticleUpdateOptions,
): ParticleCounts {
  const state = STATES.get(mesh);
  if (!state) return emptyCounts();

  let dt = 0;
  const time = options.timeSeconds;
  if (options.deltaSeconds !== undefined && Number.isFinite(options.deltaSeconds)) {
    dt = clamp(options.deltaSeconds, 0, 0.3);
    if (time !== undefined && Number.isFinite(time)) state.lastTime = time;
  } else if (time !== undefined && Number.isFinite(time)) {
    if (state.lastTime !== null) dt = clamp(time - state.lastTime, 0, 0.3);
    state.lastTime = time;
  }

  state.accumulator += dt;
  const trains = options.trainEmitters ?? EMPTY_TRAINS;
  let steps = 0;
  while (state.accumulator + 1e-9 >= PARTICLE_STEP && steps < MAX_STEPS_PER_UPDATE) {
    state.accumulator = Math.max(0, state.accumulator - PARTICLE_STEP);
    state.stepIndex++;
    stepParticles(state, sim, trains);
    steps++;
  }
  if (steps === MAX_STEPS_PER_UPDATE) state.accumulator = 0;
  else if (state.accumulator >= PARTICLE_STEP) state.accumulator = state.accumulator % PARTICLE_STEP;

  refreshInstances(state, mesh, options.camera);
  return { ...state.counts };
}

export function disposeParticlesMesh(mesh: THREE.InstancedMesh): void {
  STATES.delete(mesh);
  mesh.geometry.dispose();
  const material = mesh.material;
  if (Array.isArray(material)) {
    for (const m of material) m.dispose();
  } else {
    material.dispose();
  }
  mesh.dispose();
}
