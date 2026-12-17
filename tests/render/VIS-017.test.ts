import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, TILE_SIZE, WATER_LEVEL } from '../../src/render/constants';
import { createTerrainSurface } from '../../src/render/terrain';
import {
  WATER_EDGE_FOAM_DEPTH,
  WATER_EDGE_SHALLOW_DEPTH,
  WATER_OVERLAY_ALPHA_CAP,
  WATER_REFLECTION_ALPHA,
  WATER_REFLECTION_COLOR,
  WATER_REFLECTION_DEPTH,
  WATER_RIPPLE_ALPHA,
  WATER_RIPPLE_COLOR,
  WATER_SKY_ALPHA,
  WATER_SKY_COLOR,
  createWaterEffectsMesh,
  disposeWaterEffectsMesh,
  waterBorderFade,
  waterFogFactor,
  waterOverlayAt,
  waterRippleSample,
} from '../../src/render/waterEffects';
import { Simulation } from '../../src/sim/simulation';

const SEED = 12345;

function cornerHeight(surface: ReturnType<typeof createTerrainSurface>, gx: number, gy: number): number {
  // Same bilinear blend as terrainHeight() in the water shader.
  const { size, cornerY } = surface;
  const stride = size + 1;
  const cx = Math.max(0, Math.min(size, gx));
  const cy = Math.max(0, Math.min(size, gy));
  const bx = Math.min(Math.floor(cx), size - 1);
  const by = Math.min(Math.floor(cy), size - 1);
  const fx = cx - bx;
  const fy = cy - by;
  const h00 = cornerY[by * stride + bx];
  const h10 = cornerY[by * stride + bx + 1];
  const h01 = cornerY[(by + 1) * stride + bx];
  const h11 = cornerY[(by + 1) * stride + bx + 1];
  const top = h00 + (h10 - h00) * fx;
  const bottom = h01 + (h11 - h01) * fx;
  return top + (bottom - top) * fy;
}

function findHighRipple(): { t: number; x: number; z: number; wave: number; ripple: number } {
  for (let t = 0; t < 12; t += 0.2) {
    for (let z = -4; z <= 4; z += 0.25) {
      for (let x = -4; x <= 4; x += 0.25) {
        const sample = waterRippleSample(t, x, z);
        if (sample.wave > 0.8 && sample.ripple > 0.8) return { t, x, z, ...sample };
      }
    }
  }
  throw new Error('No high-ripple sample found.');
}

describe('VIS-017 water ripples and reflections', () => {
  test('water overlay exposes ripple, reflection and sky uniforms with scene fog and color output', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const mesh = createWaterEffectsMesh(surface);
    const material = mesh.material as THREE.ShaderMaterial;
    const u = material.uniforms;

    expect(u.uReflectionDepth.value).toBe(WATER_REFLECTION_DEPTH);
    expect(u.uReflectionAlpha.value).toBe(WATER_REFLECTION_ALPHA);
    expect(u.uSkyAlpha.value).toBe(WATER_SKY_ALPHA);
    expect(u.uRippleAlpha.value).toBe(WATER_RIPPLE_ALPHA);
    expect(u.uAlphaCap.value).toBe(WATER_OVERLAY_ALPHA_CAP);
    expect(u.uReflectionColor.value).toBeInstanceOf(THREE.Color);
    expect(u.uSkyColor.value).toBeInstanceOf(THREE.Color);
    expect(u.uRippleColor.value).toBeInstanceOf(THREE.Color);
    const reflection = (u.uReflectionColor.value as THREE.Color).getHexString();
    const sky = (u.uSkyColor.value as THREE.Color).getHexString();
    const rippleColor = (u.uRippleColor.value as THREE.Color).getHexString();
    expect(reflection).toBe(new THREE.Color(WATER_REFLECTION_COLOR).getHexString());
    expect(sky).toBe(new THREE.Color(WATER_SKY_COLOR).getHexString());
    expect(rippleColor).toBe(new THREE.Color(WATER_RIPPLE_COLOR).getHexString());
    // Shore reflection is leafy green, the sky sheen is pale blue, glints are near white.
    const rColor = u.uReflectionColor.value as THREE.Color;
    const sColor = u.uSkyColor.value as THREE.Color;
    const gColor = u.uRippleColor.value as THREE.Color;
    expect(rColor.g).toBeGreaterThan(rColor.r);
    expect(rColor.g).toBeGreaterThan(rColor.b);
    expect(sColor.b).toBeGreaterThan(sColor.r);
    expect(Math.min(gColor.r, gColor.g, gColor.b)).toBeGreaterThan(0.85);

    // Fog matches the scene fog and the shader writes linear colors to the scene output space.
    expect(u.uFogNear.value).toBe(FOG_NEAR);
    expect(u.uFogFar.value).toBe(FOG_FAR);
    expect((u.uFogColor.value as THREE.Color).getHexString()).toBe(new THREE.Color(SKY_COLOR).getHexString());

    const fs = material.fragmentShader;
    expect(fs).toContain('uReflectionDepth');
    expect(fs).toContain('uReflectionColor');
    expect(fs).toContain('uSkyColor');
    expect(fs).toContain('uRippleColor');
    expect(fs).toContain('uRippleAlpha');
    expect(fs).toContain('cameraPosition');
    expect(fs).toContain('fresnel');
    expect(fs).toContain('uTime');
    expect(fs).toContain('uAlphaCap');
    expect(fs).toContain('uFogColor');
    expect(fs).toContain('smoothstep(uFogNear, uFogFar, vFogDepth)');
    expect(fs).toContain('smoothstep(0.0, 1.0, edge)');
    expect(fs).toContain('#include <colorspace_fragment>');
    expect(fs).toContain('discard');
    expect(fs).not.toContain('0.24');
    expect(fs).not.toContain('0.045');

    // Still one overlay just above the water, below hover, preview and ghost overlays.
    expect(mesh.name).toBe('water-edge');
    expect(mesh.position.y).toBeGreaterThan(WATER_LEVEL);
    expect(mesh.position.y).toBeLessThan(WATER_LEVEL + 0.02);
    expect(mesh.renderOrder).toBe(-1);
    expect(material.depthTest).toBe(true);
    expect(material.depthWrite).toBe(false);
    disposeWaterEffectsMesh(mesh);
  });

  test('ripples are gentle, bounded, deterministic and animate over time', () => {
    for (const t of [0, 0.4, 1.7, 9.3]) {
      for (const [x, z] of [
        [0, 0],
        [3.2, -1.4],
        [-7.5, 2.25],
      ] as const) {
        const s = waterRippleSample(t, x, z);
        expect(Number.isFinite(s.wave)).toBe(true);
        expect(Number.isFinite(s.ripple)).toBe(true);
        expect(Math.abs(s.wave)).toBeLessThanOrEqual(1);
        expect(Math.abs(s.ripple)).toBeLessThanOrEqual(1);
        expect(waterRippleSample(t, x, z)).toEqual(s);
      }
    }
    // Time animates the ripples, but they change gently between nearby times and places.
    const base = waterRippleSample(1, 2, -1);
    const later = waterRippleSample(1.4, 2.4, -0.6);
    expect(later.ripple).not.toBe(base.ripple);
    for (let i = 0; i < 20; i++) {
      const x = -3 + i * 0.3;
      const a = waterRippleSample(2, x, 1.5);
      const dt = waterRippleSample(2 + 0.05, x, 1.5);
      const dx = waterRippleSample(2, x + 0.05, 1.5);
      expect(Math.abs(dt.ripple - a.ripple)).toBeLessThan(0.15);
      expect(Math.abs(dx.ripple - a.ripple)).toBeLessThan(0.25);
    }
    // Invalid time falls back to zero instead of producing NaN.
    expect(waterRippleSample(Number.NaN, 2, -1)).toEqual(waterRippleSample(0, 2, -1));

    // Ripple weights are bounded, deterministic and steady at low ripple.
    const low = waterOverlayAt(0, 0, 0, 0.5, 0.8, 1);
    expect(low).not.toBeNull();
    if (!low) return;
    expect(low.ripple).toBeCloseTo(0, 10);
    expect(low.glint).toBe(0);
    expect(low.alpha).toBeGreaterThan(0);
    expect(low.alpha).toBeLessThanOrEqual(WATER_OVERLAY_ALPHA_CAP);
    expect(waterOverlayAt(0, 0, 0, 0.5, 0.8, 1)).toEqual(low);

    const high = findHighRipple();
    const crest = waterOverlayAt(high.t, high.x, high.z, 0.5, 0.8, 1);
    expect(crest).not.toBeNull();
    if (!crest) return;
    expect(crest.glint).toBeGreaterThan(0);
    expect(crest.alpha).toBeLessThanOrEqual(WATER_OVERLAY_ALPHA_CAP);
  });

  test('depth rules: land discards, foam and shore reflection hug the coast, deep water keeps sheen only', () => {
    const high = findHighRipple();
    const t = high.t;
    const x = high.x;
    const z = high.z;

    // Land and dry ground discard everywhere.
    expect(waterOverlayAt(t, x, z, 0, 0.8, 1)).toBeNull();
    expect(waterOverlayAt(t, x, z, -0.5, 0.8, 1)).toBeNull();
    expect(waterOverlayAt(t, x, z, Number.NaN, 0.8, 1)).toBeNull();

    // Right at the waterline: foam, shallow tint and shore reflection, but no sky or glints yet.
    const surf = waterOverlayAt(t, x, z, 0.02, 0.8, 1);
    expect(surf).not.toBeNull();
    if (!surf) return;
    expect(surf.foam).toBeGreaterThan(0);
    expect(surf.shallow).toBeGreaterThan(0.8);
    expect(surf.reflection).toBeGreaterThan(0);
    expect(surf.sky).toBe(0);
    expect(surf.glint).toBe(0);
    expect(surf.alpha).toBeGreaterThan(0);

    // Mid-depth: no foam or shallow tint, still a soft shore reflection and a sky sheen.
    const mid = waterOverlayAt(t, x, z, 0.28, 0.8, 1);
    expect(mid).not.toBeNull();
    if (!mid) return;
    expect(mid.shallow).toBe(0);
    expect(mid.foam).toBe(0);
    expect(mid.reflection).toBeGreaterThan(0);
    expect(mid.sky).toBeGreaterThan(0);
    expect(mid.glint).toBeGreaterThan(0);

    // Deep water: no foam, shallow tint or shore reflection; only ripple sheen and glints.
    const deep = waterOverlayAt(t, x, z, 2.0, 0.8, 1);
    expect(deep).not.toBeNull();
    if (!deep) return;
    expect(deep.shallow).toBe(0);
    expect(deep.foam).toBe(0);
    expect(deep.reflection).toBe(0);
    expect(deep.sky).toBeGreaterThan(0);
    expect(deep.alpha).toBeGreaterThan(0);
    expect(deep.alpha).toBeLessThanOrEqual(WATER_OVERLAY_ALPHA_CAP);

    // Shore reflection fades out with depth at calm water and vanishes past the reflection depth.
    const r15 = waterOverlayAt(0, 0, 0, 0.15, 0.8, 1)?.reflection ?? -1;
    const r30 = waterOverlayAt(0, 0, 0, 0.3, 0.8, 1)?.reflection ?? -1;
    const past = waterOverlayAt(0, 0, 0, WATER_REFLECTION_DEPTH + 0.2, 0.8, 1)?.reflection ?? -1;
    expect(r15).toBeGreaterThan(r30);
    expect(r30).toBeGreaterThan(0);
    expect(past).toBe(0);
    expect(waterOverlayAt(0, 0, 0, WATER_REFLECTION_DEPTH + 0.5, 0.8, 1)?.reflection).toBe(0);

    // Sky sheen is stronger at grazing angles than when looking straight down.
    const topDown = waterOverlayAt(t, x, z, 2.0, 0.95, 1);
    const grazing = waterOverlayAt(t, x, z, 2.0, 0.2, 1);
    expect(topDown).not.toBeNull();
    expect(grazing).not.toBeNull();
    if (!topDown || !grazing) return;
    expect(grazing.sky).toBeGreaterThan(topDown.sky * 1.5);
    expect(topDown.sky).toBeGreaterThan(0);

    // Glints need a little depth: on the very shallow shelf they are suppressed.
    const flatCrest = waterOverlayAt(t, x, z, 0.01, 0.8, 1);
    expect(flatCrest).not.toBeNull();
    if (!flatCrest) return;
    expect(flatCrest.glint).toBe(0);
  });

  test('fade rules: ripples and reflections fade at the map border and fog matches the scene', () => {
    expect(waterBorderFade(-2)).toBe(0);
    expect(waterBorderFade(0)).toBe(0);
    expect(waterBorderFade(0.25)).toBeCloseTo(0.15625, 10);
    expect(waterBorderFade(0.5)).toBeCloseTo(0.5, 10);
    expect(waterBorderFade(0.75)).toBeCloseTo(0.84375, 10);
    expect(waterBorderFade(1)).toBe(1);
    expect(waterBorderFade(5)).toBe(1);

    // Same water depth: the border multiplier only scales opacity by smoothstep(0, 1, edge).
    const full = waterOverlayAt(1.2, 2.5, -1.5, 0.5, 0.8, 1);
    expect(full).not.toBeNull();
    if (!full) return;
    expect(full.alpha).toBeGreaterThan(0.01);
    expect(waterOverlayAt(1.2, 2.5, -1.5, 0.5, 0.8, 0)?.alpha).toBe(0);
    expect(waterOverlayAt(1.2, 2.5, -1.5, 0.5, 0.8, -1)?.alpha).toBe(0);
    const half = waterOverlayAt(1.2, 2.5, -1.5, 0.5, 0.8, 0.5);
    expect(half).not.toBeNull();
    if (!half) return;
    expect(half.alpha).toBeCloseTo(full.alpha * 0.5, 10);
    expect(half.border).toBeCloseTo(0.5, 10);
    const quarter = waterOverlayAt(1.2, 2.5, -1.5, 0.5, 0.8, 0.25);
    expect(quarter).not.toBeNull();
    if (!quarter) return;
    expect(quarter.alpha).toBeGreaterThan(0);
    expect(quarter.alpha).toBeLessThan(half.alpha);
    expect(waterOverlayAt(1.2, 2.5, -1.5, 0.5, 0.8, 4)?.alpha).toBeCloseTo(full.alpha, 10);

    // Fog starts at the scene near plane, reaches half at the midpoint and is full at the far plane.
    expect(waterFogFactor(0)).toBe(0);
    expect(waterFogFactor(FOG_NEAR - 1)).toBe(0);
    expect(waterFogFactor(FOG_NEAR)).toBe(0);
    expect(waterFogFactor((FOG_NEAR + FOG_FAR) / 2)).toBeCloseTo(0.5, 10);
    expect(waterFogFactor(FOG_FAR)).toBe(1);
    expect(waterFogFactor(FOG_FAR + 50)).toBe(1);
    let last = 0;
    for (let d = 0; d <= FOG_FAR + 20; d += 20) {
      const f = waterFogFactor(d);
      expect(f).toBeGreaterThanOrEqual(last);
      expect(f).toBeLessThanOrEqual(1);
      last = f;
    }
  });

  test('overlay discards sampled land, adds sheen on deep water and reflections near real shores', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const mesh = createWaterEffectsMesh(surface);
    const geo = mesh.geometry;
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    expect(box).not.toBeNull();
    if (box) {
      expect(box.max.x - box.min.x).toBeCloseTo(size * TILE_SIZE, 5);
      expect(box.max.z - box.min.z).toBeCloseTo(size * TILE_SIZE, 5);
      expect(box.max.y - box.min.y).toBeCloseTo(0, 5);
    }

    let land = 0;
    let water = 0;
    let shallowShelf = 0;
    let shoreBand = 0;
    let shoreReflectSum = 0;
    let openWater = 0;
    let openReflectSum = 0;
    let borderWaterCut = 0;
    let inlandSheen = 0;

    // Tile centers sit between the four drawn corners, so shoreline depths interpolate.
    for (let ty = 0; ty < size; ty++) {
      for (let tx = 0; tx < size; tx++) {
        const gx = tx + 0.5;
        const gy = ty + 0.5;
        const height = cornerHeight(surface, gx, gy);
        const depth = WATER_LEVEL - height;
        const edge = Math.min(gx, size - gx, gy, size - gy);
        const worldX = (gx - size / 2) * TILE_SIZE;
        const worldZ = (gy - size / 2) * TILE_SIZE;
        const w = waterOverlayAt(1.25, worldX, worldZ, depth, 0.8, edge);

        if (depth <= 0) {
          land++;
          expect(w).toBeNull();
          continue;
        }
        water++;
        expect(w).not.toBeNull();
        if (!w) continue;
        expect(Number.isFinite(w.alpha)).toBe(true);
        expect(w.alpha).toBeGreaterThanOrEqual(0);
        expect(w.alpha).toBeLessThanOrEqual(WATER_OVERLAY_ALPHA_CAP);
        if (w.alpha > 0) expect(w.alpha).toBeGreaterThanOrEqual(0.01);

        if (edge >= 1) {
          expect(w.alpha).toBeGreaterThan(0.01);
          if (w.sky > 0) inlandSheen++;
        }

        if (depth < WATER_EDGE_SHALLOW_DEPTH) shallowShelf++;
        // Near-shore water just outside the foam reflects the shore.
        if (depth > 0.06 && depth < 0.22) {
          shoreBand++;
          shoreReflectSum += w.reflection;
          expect(w.reflection).toBeGreaterThan(0);
        }
        // Open water (the seabed tops out around 0.37 deep) keeps sheen and ripples only.
        if (depth > 0.3) {
          openWater++;
          openReflectSum += w.reflection;
          expect(w.shallow).toBe(0);
          expect(w.foam).toBe(0);
          expect(w.sky).toBeGreaterThan(0);
          if (edge >= 1) expect(w.alpha).toBeGreaterThan(0);
          expect(w.reflection).toBeLessThan(0.25);
        }
        if (depth <= WATER_EDGE_FOAM_DEPTH && w.foam > 0) {
          expect(w.shallow).toBeGreaterThan(0.8);
        }
      }
    }

    // Explicit border line: ocean right at the map edge is fully faded; one tile in it shows.
    for (let gy = 1; gy < size; gy += 4) {
      const height = cornerHeight(surface, 0, gy);
      const depth = WATER_LEVEL - height;
      if (depth <= 0) continue;
      borderWaterCut++;
      const atBorder = waterOverlayAt(1.25, -size * 0.5 * TILE_SIZE, (gy - size / 2) * TILE_SIZE, depth, 0.8, 0);
      expect(atBorder).not.toBeNull();
      if (atBorder) expect(atBorder.alpha).toBe(0);
      const innerHeight = cornerHeight(surface, 1, gy);
      const innerDepth = WATER_LEVEL - innerHeight;
      if (innerDepth > 0) {
        const inner = waterOverlayAt(1.25, (1 - size / 2) * TILE_SIZE, (gy - size / 2) * TILE_SIZE, innerDepth, 0.8, 1);
        expect(inner).not.toBeNull();
        if (inner) expect(inner.alpha).toBeGreaterThan(0.01);
      }
    }

    expect(land).toBeGreaterThan(1000);
    expect(water).toBeGreaterThan(1000);
    expect(shallowShelf).toBeGreaterThan(50);
    expect(shoreBand).toBeGreaterThan(20);
    expect(openWater).toBeGreaterThan(500);
    // Reflection is stronger near the shore than out on open water.
    expect(shoreReflectSum / shoreBand).toBeGreaterThan(openReflectSum / openWater);
    expect(borderWaterCut).toBeGreaterThan(0);
    expect(inlandSheen).toBeGreaterThan(500);
    disposeWaterEffectsMesh(mesh);
  });
});
