import * as THREE from 'three';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, TILE_SIZE, WATER_LEVEL } from './constants';
import type { TerrainSurface } from './terrain';

// Water-edge treatment: a transparent overlay just above the water plane. It reads the drawn
// terrain corner heights and adds a shallow-water tint, animated shoreline foam, gentle
// ripples, a soft reflection of the shore and a light sky sheen. Land, beaches, pads and
// structures stay clear because the shader discards any point where the ground is at or above
// the water line, and depth testing hides it under land. Colors are linear uniforms and the
// shader ends with colorspace_fragment, so the overlay matches the rest of the scene's color
// output. Fog matches the scene fog.

export const WATER_EDGE_LIFT = 0.006;
export const WATER_EDGE_SHALLOW_DEPTH = 0.24;
export const WATER_EDGE_FOAM_DEPTH = 0.045;

export const WATER_SHALLOW_ALPHA = 0.42;
export const WATER_FOAM_ALPHA = 0.65;
// Open water in generated maps is about 0.37 deep (seabed -0.25, water line 0.12), so the
// shore reflection band ends just past that and hugs the coastline.
export const WATER_REFLECTION_DEPTH = 0.46;
export const WATER_REFLECTION_ALPHA = 0.34;
export const WATER_SKY_ALPHA = 0.2;
export const WATER_RIPPLE_ALPHA = 0.22;
export const WATER_OVERLAY_ALPHA_CAP = 0.9;

export const WATER_REFLECTION_COLOR = 0x417d5e;
export const WATER_SKY_COLOR = 0xd8eef8;
export const WATER_RIPPLE_COLOR = 0xf0fbff;

const VERTEX_SHADER = `
varying vec3 vWorld;
varying float vFogDepth;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vec4 view = viewMatrix * world;
  vFogDepth = -view.z;
  gl_Position = projectionMatrix * view;
}
`;

const FRAGMENT_SHADER = `
uniform sampler2D uHeights;
uniform float uSize;
uniform float uTileSize;
uniform float uWaterLevel;
uniform float uTime;
uniform float uShallowDepth;
uniform float uFoamDepth;
uniform float uShallowAlpha;
uniform float uFoamAlpha;
uniform float uReflectionDepth;
uniform float uReflectionAlpha;
uniform float uSkyAlpha;
uniform float uRippleAlpha;
uniform float uAlphaCap;
uniform vec3 uShallowColor;
uniform vec3 uFoamColor;
uniform vec3 uReflectionColor;
uniform vec3 uSkyColor;
uniform vec3 uRippleColor;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
varying vec3 vWorld;
varying float vFogDepth;

float terrainHeight(vec2 g) {
  float stride = uSize + 1.0;
  vec2 gc = clamp(g, vec2(0.0), vec2(uSize));
  vec2 base = min(floor(gc), vec2(uSize - 1.0));
  vec2 f = gc - base;
  vec2 uv00 = (base + 0.5) / stride;
  vec2 uv10 = (base + vec2(1.0, 0.0) + 0.5) / stride;
  vec2 uv01 = (base + vec2(0.0, 1.0) + 0.5) / stride;
  vec2 uv11 = (base + vec2(1.0, 1.0) + 0.5) / stride;
  float h00 = texture2D(uHeights, uv00).r;
  float h10 = texture2D(uHeights, uv10).r;
  float h01 = texture2D(uHeights, uv01).r;
  float h11 = texture2D(uHeights, uv11).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

void main() {
  vec2 g = vWorld.xz / uTileSize + vec2(uSize * 0.5);
  if (g.x < 0.0 || g.y < 0.0 || g.x > uSize || g.y > uSize) discard;

  float height = terrainHeight(g);
  float depth = uWaterLevel - height;
  if (depth <= 0.0) discard;

  float shallow = 1.0 - smoothstep(0.0, uShallowDepth, depth);
  float band = 1.0 - smoothstep(0.0, uFoamDepth, depth);

  // Gentle cross-swell ripples: a soft checker swell plus a diagonal wave.
  float waveA = sin(vWorld.x * 3.1 + uTime * 1.25) * sin(vWorld.z * 2.7 - uTime * 0.95);
  float swell = sin((vWorld.x + vWorld.z) * 4.3 - uTime * 1.6);
  float ripple = waveA * 0.6 + swell * 0.4;
  float foam = smoothstep(0.45, 0.95, band + waveA * 0.15);

  vec3 color = mix(uShallowColor, uFoamColor, foam);
  float alpha = clamp(shallow * uShallowAlpha + foam * uFoamAlpha, 0.0, uAlphaCap);

  // Soft reflection of the shore in the water just outside the foam, blurred by the ripples.
  float reflectDepth = depth + ripple * 0.12;
  float reflectBand = smoothstep(0.0, 0.07, depth) * (1.0 - smoothstep(0.1, uReflectionDepth, reflectDepth));
  float reflectAlpha = uReflectionAlpha * reflectBand * (1.0 - foam * 0.85);
  color = mix(color, uReflectionColor, reflectAlpha);
  alpha = clamp(alpha + reflectAlpha * (1.0 - alpha), 0.0, uAlphaCap);

  // Soft sky sheen on open water: stronger at grazing angles and shimmering with the ripples.
  vec3 viewDir = normalize(cameraPosition - vWorld);
  float facing = clamp(dot(viewDir, vec3(0.0, 1.0, 0.0)), 0.0, 1.0);
  float fresnel = (1.0 - facing) * (1.0 - facing);
  float skyMask = smoothstep(0.05, 0.5, depth);
  float skyAlpha = uSkyAlpha * skyMask * (0.35 + 0.65 * fresnel) * (0.75 + 0.25 * ripple);
  color = mix(color, uSkyColor, skyAlpha);
  alpha = clamp(alpha + skyAlpha * (1.0 - alpha), 0.0, uAlphaCap);

  // Light glints on the ripple crests.
  float glint = smoothstep(0.55, 0.95, ripple);
  float glintAlpha = uRippleAlpha * glint * smoothstep(0.03, 0.35, depth);
  color = mix(color, uRippleColor, glintAlpha);
  alpha = clamp(alpha + glintAlpha * (1.0 - alpha), 0.0, uAlphaCap);

  // Fade out near the map border so a shallow edge can never show a hard straight cut.
  float edge = min(min(g.x, uSize - g.x), min(g.y, uSize - g.y));
  alpha *= smoothstep(0.0, 1.0, edge);
  if (alpha < 0.01) discard;

  float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
  color = mix(color, uFogColor, fogFactor);
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}
`;

// --- Pure reference model of the shader's ripple, depth and border rules. ---------------
// Keep these functions in line with FRAGMENT_SHADER above. The tests use them to check
// edge, depth and fade rules on real terrain without a WebGL context.

export interface WaterRippleSample {
  wave: number;
  ripple: number;
}

export interface WaterOverlayWeights extends WaterRippleSample {
  shallow: number;
  foam: number;
  reflection: number;
  sky: number;
  glint: number;
  border: number;
  alpha: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothStep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function waterBorderFade(edge: number): number {
  return smoothStep(0, 1, edge);
}

export function waterFogFactor(fogDepth: number): number {
  return smoothStep(FOG_NEAR, FOG_FAR, fogDepth);
}

export function waterRippleSample(timeSeconds: number, worldX: number, worldZ: number): WaterRippleSample {
  const t = Number.isFinite(timeSeconds) ? timeSeconds : 0;
  const wave = Math.sin(worldX * 3.1 + t * 1.25) * Math.sin(worldZ * 2.7 - t * 0.95);
  const swell = Math.sin((worldX + worldZ) * 4.3 - t * 1.6);
  return { wave, ripple: wave * 0.6 + swell * 0.4 };
}

// Returns null where the shader discards the point (land, dry ground or zero depth).
export function waterOverlayAt(
  timeSeconds: number,
  worldX: number,
  worldZ: number,
  depth: number,
  facing: number,
  edge: number,
): WaterOverlayWeights | null {
  if (!(depth > 0)) return null;
  const { wave, ripple } = waterRippleSample(timeSeconds, worldX, worldZ);
  const shallow = 1 - smoothStep(0, WATER_EDGE_SHALLOW_DEPTH, depth);
  const band = 1 - smoothStep(0, WATER_EDGE_FOAM_DEPTH, depth);
  const foam = smoothStep(0.45, 0.95, band + wave * 0.15);

  let alpha = clamp01(shallow * WATER_SHALLOW_ALPHA + foam * WATER_FOAM_ALPHA);
  alpha = Math.min(alpha, WATER_OVERLAY_ALPHA_CAP);

  const reflectDepth = depth + ripple * 0.12;
  const reflectBand =
    smoothStep(0, 0.07, depth) * (1 - smoothStep(0.1, WATER_REFLECTION_DEPTH, reflectDepth));
  const reflection = WATER_REFLECTION_ALPHA * reflectBand * (1 - foam * 0.85);
  alpha = Math.min(WATER_OVERLAY_ALPHA_CAP, alpha + reflection * (1 - alpha));

  const f = clamp01(facing);
  const fresnel = (1 - f) * (1 - f);
  const skyMask = smoothStep(0.05, 0.5, depth);
  const sky = WATER_SKY_ALPHA * skyMask * (0.35 + 0.65 * fresnel) * (0.75 + 0.25 * ripple);
  alpha = Math.min(WATER_OVERLAY_ALPHA_CAP, alpha + sky * (1 - alpha));

  const glintRaw = smoothStep(0.55, 0.95, ripple);
  const glint = WATER_RIPPLE_ALPHA * glintRaw * smoothStep(0.03, 0.35, depth);
  alpha = Math.min(WATER_OVERLAY_ALPHA_CAP, alpha + glint * (1 - alpha));

  const border = waterBorderFade(edge);
  alpha *= border;
  return { wave, ripple, shallow, foam, reflection, sky, glint, border, alpha };
}

// One float texel per terrain corner, row by row in y. Nearest filtering keeps the data exact;
// the shader does its own bilinear blend so it needs no float-linear extension.
export function createWaterEdgeTexture(surface: TerrainSurface): THREE.DataTexture {
  const stride = surface.size + 1;
  const data = new Float32Array(stride * stride * 4);
  for (let i = 0; i < stride * stride; i++) {
    data[i * 4] = surface.cornerY[i];
    data[i * 4 + 1] = 0;
    data[i * 4 + 2] = 0;
    data[i * 4 + 3] = 1;
  }
  const texture = new THREE.DataTexture(data, stride, stride, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export function createWaterEffectsMesh(surface: TerrainSurface): THREE.Mesh {
  const span = surface.size * TILE_SIZE;
  const geometry = new THREE.PlaneGeometry(span, span);
  geometry.rotateX(-Math.PI / 2);
  const texture = createWaterEdgeTexture(surface);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uHeights: { value: texture },
      uSize: { value: surface.size },
      uTileSize: { value: TILE_SIZE },
      uWaterLevel: { value: WATER_LEVEL },
      uTime: { value: 0 },
      uShallowDepth: { value: WATER_EDGE_SHALLOW_DEPTH },
      uFoamDepth: { value: WATER_EDGE_FOAM_DEPTH },
      uShallowAlpha: { value: WATER_SHALLOW_ALPHA },
      uFoamAlpha: { value: WATER_FOAM_ALPHA },
      uReflectionDepth: { value: WATER_REFLECTION_DEPTH },
      uReflectionAlpha: { value: WATER_REFLECTION_ALPHA },
      uSkyAlpha: { value: WATER_SKY_ALPHA },
      uRippleAlpha: { value: WATER_RIPPLE_ALPHA },
      uAlphaCap: { value: WATER_OVERLAY_ALPHA_CAP },
      uShallowColor: { value: new THREE.Color(0x4da8c2) },
      uFoamColor: { value: new THREE.Color(0xe6f5ff) },
      uReflectionColor: { value: new THREE.Color(WATER_REFLECTION_COLOR) },
      uSkyColor: { value: new THREE.Color(WATER_SKY_COLOR) },
      uRippleColor: { value: new THREE.Color(WATER_RIPPLE_COLOR) },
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
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = WATER_LEVEL + WATER_EDGE_LIFT;
  mesh.name = 'water-edge';
  // Draw before hover, preview and ghost overlays so those stay visible over shallow water.
  mesh.renderOrder = -1;
  mesh.userData = {
    shallowDepth: WATER_EDGE_SHALLOW_DEPTH,
    foamDepth: WATER_EDGE_FOAM_DEPTH,
    lift: WATER_EDGE_LIFT,
  };
  return mesh;
}

export function updateWaterEffects(mesh: THREE.Mesh, timeSeconds: number): void {
  const material = mesh.material as THREE.ShaderMaterial;
  const uTime = material.uniforms.uTime;
  if (uTime) uTime.value = Number.isFinite(timeSeconds) ? timeSeconds : 0;
}

export function disposeWaterEffectsMesh(mesh: THREE.Mesh): void {
  const material = mesh.material as THREE.ShaderMaterial;
  const texture = material.uniforms.uHeights?.value as THREE.Texture | undefined;
  if (texture) texture.dispose();
  mesh.geometry.dispose();
  material.dispose();
}
