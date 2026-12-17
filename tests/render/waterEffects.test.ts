import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, TILE_SIZE, WATER_LEVEL } from '../../src/render/constants';
import { createTerrainSurface } from '../../src/render/terrain';
import {
  WATER_EDGE_FOAM_DEPTH,
  WATER_EDGE_LIFT,
  WATER_EDGE_SHALLOW_DEPTH,
  createWaterEdgeTexture,
  createWaterEffectsMesh,
  disposeWaterEffectsMesh,
  updateWaterEffects,
} from '../../src/render/waterEffects';
import { Simulation } from '../../src/sim/simulation';

const SEED = 12345;

function textureData(mesh: THREE.Mesh): Float32Array {
  const material = mesh.material as THREE.ShaderMaterial;
  const texture = material.uniforms.uHeights.value as THREE.DataTexture;
  return (texture.image as { data: Float32Array }).data;
}

describe('water edge effects', () => {
  test('water edge overlay sits just above the water and covers the map', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const mesh = createWaterEffectsMesh(surface);
    expect(mesh.name).toBe('water-edge');
    expect(mesh.position.y).toBeGreaterThan(WATER_LEVEL);
    expect(mesh.position.y).toBeLessThan(WATER_LEVEL + 0.02);
    expect(mesh.position.y).toBeCloseTo(WATER_LEVEL + WATER_EDGE_LIFT, 6);
    // Draw before hover, preview and ghost overlays so those stay visible over shallow water.
    expect(mesh.renderOrder).toBe(-1);

    const material = mesh.material as THREE.ShaderMaterial;
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.depthTest).toBe(true);
    expect(material.side).toBe(THREE.FrontSide);
    expect(material.uniforms.uSize.value).toBe(size);
    expect(material.uniforms.uTileSize.value).toBe(TILE_SIZE);
    expect(material.uniforms.uWaterLevel.value).toBe(WATER_LEVEL);
    expect(material.uniforms.uTime.value).toBe(0);
    // Exported thresholds and colors drive the shader through uniforms, not hardcoded copies.
    expect(material.uniforms.uShallowDepth.value).toBe(WATER_EDGE_SHALLOW_DEPTH);
    expect(material.uniforms.uFoamDepth.value).toBe(WATER_EDGE_FOAM_DEPTH);
    expect(material.uniforms.uShallowColor.value).toBeInstanceOf(THREE.Color);
    expect(material.uniforms.uFoamColor.value).toBeInstanceOf(THREE.Color);
    expect((material.uniforms.uShallowColor.value as THREE.Color).getHexString()).toBe('4da8c2');
    expect((material.uniforms.uFoamColor.value as THREE.Color).getHexString()).toBe('e6f5ff');
    expect(material.uniforms.uFogNear.value).toBe(FOG_NEAR);
    expect(material.uniforms.uFogFar.value).toBe(FOG_FAR);
    expect((material.uniforms.uFogColor.value as THREE.Color).getHexString()).toBe(
      new THREE.Color(SKY_COLOR).getHexString(),
    );
    expect(material.fragmentShader).toContain('discard');
    expect(material.fragmentShader).toContain('uWaterLevel');
    expect(material.fragmentShader).toContain('uShallowDepth');
    expect(material.fragmentShader).toContain('uFoamDepth');
    expect(material.fragmentShader).not.toContain('0.24');
    expect(material.fragmentShader).not.toContain('0.045');
    expect(material.fragmentShader).toContain('uFogColor');
    expect(material.fragmentShader).toContain('#include <colorspace_fragment>');
    expect(material.fragmentShader).toContain('smoothstep(0.0, 1.0, edge)');
    expect(material.vertexShader).toContain('vWorld');
    expect(material.vertexShader).toContain('vFogDepth');
    expect(mesh.userData).toEqual({
      shallowDepth: WATER_EDGE_SHALLOW_DEPTH,
      foamDepth: WATER_EDGE_FOAM_DEPTH,
      lift: WATER_EDGE_LIFT,
    });

    // The plane lies flat and spans exactly the map.
    const geo = mesh.geometry;
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    expect(box).not.toBeNull();
    if (!box) return;
    expect(box.max.x - box.min.x).toBeCloseTo(size * TILE_SIZE, 5);
    expect(box.max.z - box.min.z).toBeCloseTo(size * TILE_SIZE, 5);
    expect(box.max.y - box.min.y).toBeCloseTo(0, 5);
    const normal = geo.getAttribute('normal') as THREE.BufferAttribute;
    expect(normal.getY(0)).toBeCloseTo(1, 5);
  });

  test('water edge texture matches the drawn terrain corners', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const texture = createWaterEdgeTexture(surface);
    const stride = size + 1;
    const image = texture.image as { data: Float32Array; width: number; height: number };
    expect(image.width).toBe(stride);
    expect(image.height).toBe(stride);
    expect(texture.type).toBe(THREE.FloatType);
    expect(texture.format).toBe(THREE.RGBAFormat);
    expect(texture.minFilter).toBe(THREE.NearestFilter);
    expect(texture.magFilter).toBe(THREE.NearestFilter);
    expect(texture.generateMipmaps).toBe(false);
    expect(image.data.length).toBe(stride * stride * 4);

    let landCorners = 0;
    let waterCorners = 0;
    let shoreCorners = 0;
    for (let i = 0; i < stride * stride; i++) {
      expect(image.data[i * 4]).toBeCloseTo(surface.cornerY[i], 5);
      expect(image.data[i * 4 + 1]).toBe(0);
      expect(image.data[i * 4 + 2]).toBe(0);
      expect(image.data[i * 4 + 3]).toBe(1);
      const y = surface.cornerY[i];
      if (y > WATER_LEVEL) landCorners++;
      else if (y < WATER_LEVEL) waterCorners++;
      if (y > 0 && y < WATER_LEVEL) shoreCorners++;
    }
    expect(landCorners).toBeGreaterThan(100);
    expect(waterCorners).toBeGreaterThan(100);
    expect(shoreCorners).toBeGreaterThan(20);

    // The overlay plane sits above the water plane, so it cannot z-fight with it.
    const mesh = createWaterEffectsMesh(surface);
    expect(mesh.position.y).toBeGreaterThan(WATER_LEVEL);
    const material = mesh.material as THREE.ShaderMaterial;
    expect(material.uniforms.uHeights.value).toBeInstanceOf(THREE.DataTexture);
    expect(textureData(mesh)).toBeInstanceOf(Float32Array);
  });

  test('water edge animation time updates deterministically', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const mesh = createWaterEffectsMesh(surface);
    const material = mesh.material as THREE.ShaderMaterial;
    updateWaterEffects(mesh, 2.5);
    expect(material.uniforms.uTime.value).toBe(2.5);
    updateWaterEffects(mesh, Number.NaN);
    expect(material.uniforms.uTime.value).toBe(0);
    updateWaterEffects(mesh, 10);
    expect(material.uniforms.uTime.value).toBe(10);

    // Same surface gives the same geometry, texture data and uniforms.
    const again = createWaterEffectsMesh(surface);
    const againMaterial = again.material as THREE.ShaderMaterial;
    expect(againMaterial.uniforms.uSize.value).toBe(material.uniforms.uSize.value);
    expect(againMaterial.uniforms.uWaterLevel.value).toBe(material.uniforms.uWaterLevel.value);
    expect(again.position.y).toBe(mesh.position.y);
    const first = textureData(mesh);
    const second = textureData(again);
    expect(second.length).toBe(first.length);
    for (let i = 0; i < first.length; i++) expect(second[i]).toBe(first[i]);

    // Different terrain gives different texture data.
    const other = createTerrainSurface(heights, size, new Uint8Array(size * size).fill(1));
    const otherMesh = createWaterEffectsMesh(other);
    const otherData = textureData(otherMesh);
    let diff = 0;
    for (let i = 0; i < first.length; i += 4) {
      if (otherData[i] !== first[i]) diff++;
    }
    expect(diff).toBeGreaterThan(0);
  });

  test('water edge disposal releases geometry, material and texture', () => {
    const sim = Simulation.newGame(SEED);
    const { heights, mapSize: size } = sim.state;
    const surface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const mesh = createWaterEffectsMesh(surface);
    const material = mesh.material as THREE.ShaderMaterial;
    const texture = material.uniforms.uHeights.value as THREE.DataTexture;
    let geometryDisposed = false;
    let materialDisposed = false;
    let textureDisposed = false;
    mesh.geometry.addEventListener('dispose', () => {
      geometryDisposed = true;
    });
    material.addEventListener('dispose', () => {
      materialDisposed = true;
    });
    texture.addEventListener('dispose', () => {
      textureDisposed = true;
    });
    disposeWaterEffectsMesh(mesh);
    expect(geometryDisposed).toBe(true);
    expect(materialDisposed).toBe(true);
    expect(textureDisposed).toBe(true);
  });
});
