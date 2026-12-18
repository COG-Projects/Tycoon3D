import * as THREE from 'three';
import { getCargoType } from '../data/cargoTypes';
import { getIndustryType } from '../data/industries';
import type { Orientation } from '../data/orientation';
import { getTruckType } from '../data/truckTypes';
import type { Simulation } from '../sim/simulation';
import type { TileCoord } from '../sim/types';
import { CameraRig } from './cameraRig';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ, tileTopY, worldToTileX, worldToTileY } from './coords';
import { buildFlatMask } from './flatMask';
import { FleetVehicleRenderer } from './fleetVehicles';
import { createForestMesh } from './forest';
import { createHighlandMesh } from './highlands';
import { createIndustryMesh } from './industryModels';
import { createParticlesMesh, disposeParticlesMesh, updateParticles } from './particles';
import { createRoadsMesh } from './roads';
import { createRuralPropsMesh, disposeRuralPropsMesh } from './ruralProps';
import { createDepotMesh, createStationMesh } from './structures';
import { createTownMesh } from './towns';
import {
  createGridMesh,
  createTerrainDetailsMesh,
  createTerrainMesh,
  createTerrainSurface,
  createWaterMesh,
  surfaceHeightAt,
  type TerrainSurface,
} from './terrain';
import { createTruckMesh, getLiveryKey, getTruckMeshColors, readCompanyLivery } from './truck';
import { createWaterEffectsMesh, disposeWaterEffectsMesh, updateWaterEffects } from './waterEffects';
import {
  NetworkOverlayLayer,
  OVERLAY_MODES,
  type FlowOverlayInput,
  type NetworkOverlayData,
  type OverlayMode,
} from './layers/overlays';

export type HoverColor = 'neutral' | 'good' | 'bad';
export type PlacementKind = 'depot' | 'station';

function disposeMaterial(material: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(material)) {
    for (const m of material) m.dispose();
  } else {
    material.dispose();
  }
}

function disposeMesh(mesh: THREE.Mesh | THREE.LineSegments): void {
  mesh.geometry.dispose();
  disposeMaterial(mesh.material);
}

function disposeGroup(group: THREE.Object3D): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const instanced = obj as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) instanced.dispose();
    mesh.geometry.dispose();
    disposeMaterial(mesh.material);
  });
}

// Owns the visual-only particle mesh and rural props group inside the world group.
// The renderer rebuilds both with the terrain and updates particles every frame.
export class WorldEffects {
  particles: THREE.InstancedMesh | null = null;
  ruralProps: THREE.Group | null = null;

  constructor(private readonly worldGroup: THREE.Group) {}

  rebuild(sim: Simulation, surface: TerrainSurface): void {
    this.dispose();
    this.particles = createParticlesMesh(sim.state.seed);
    this.worldGroup.add(this.particles);
    this.ruralProps = createRuralPropsMesh(surface, sim.state.seed);
    this.worldGroup.add(this.ruralProps);
  }

  update(sim: Simulation, camera: THREE.Camera, timeSeconds: number): void {
    if (!this.particles) return;
    updateParticles(this.particles, sim, { camera, timeSeconds });
  }

  dispose(): void {
    if (this.particles) {
      this.worldGroup.remove(this.particles);
      disposeParticlesMesh(this.particles);
      this.particles = null;
    }
    if (this.ruralProps) {
      this.worldGroup.remove(this.ruralProps);
      disposeRuralPropsMesh(this.ruralProps);
      this.ruralProps = null;
    }
  }
}

// The view. It reads the simulation state and draws it with Three.js.
export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly webgl: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;

  private readonly worldGroup = new THREE.Group();
  private readonly overlayGroup = new THREE.Group();
  // VIS-026 network overlays: route, flow and catchment lines over the live world.
  readonly networkOverlays = new NetworkOverlayLayer({ visible: false });
  private overlayMode: OverlayMode = 'none';
  private readonly structureGroup = new THREE.Group();
  // VIS-025 live fleet vehicle renderer: one mesh per fleet vehicle, plus selection marker.
  private readonly fleetVehicles: FleetVehicleRenderer;
  private readonly effects = new WorldEffects(this.worldGroup);
  private pickTargets: THREE.Object3D[] = [];
  private terrainMesh: THREE.Mesh | null = null;
  private terrainSurface: TerrainSurface | null = null;
  private terrainDetails: THREE.Group | null = null;
  private forestMesh: THREE.Group | null = null;
  private highlandMesh: THREE.Group | null = null;
  private waterEffectsMesh: THREE.Mesh | null = null;
  private gridMesh: THREE.LineSegments | null = null;
  private gridVisible = false;
  private readonly waterMesh: THREE.Mesh;
  private roadsMesh: THREE.Mesh | null = null;
  private truckMesh: THREE.Group | null = null;
  private truckVisualKey: string | null = null;
  private truckCargoTypeId: string | null | undefined = undefined;
  private roadVersion = -1;
  private structureVersion = -1;
  private structureGraphVersion = -1;
  private size = 64;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private readonly hoverMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  private readonly hoverMesh: THREE.Mesh;

  // Flat overlay for the autoroad preview (green = valid, red = blocked).
  private readonly previewMat = new THREE.MeshBasicMaterial({
    color: 0x34d399,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  private previewMesh: THREE.Mesh | null = null;

  // Semi-transparent building shown at the cursor while placing a depot or truck stop.
  private ghostMesh: THREE.Group | null = null;
  private ghostKey = '';

  // Optional webgl lets tests inject a stub renderer without a WebGL context.
  constructor(canvas: HTMLCanvasElement, webgl?: THREE.WebGLRenderer) {
    this.canvas = canvas;
    this.webgl = webgl ?? new THREE.WebGLRenderer({ canvas, antialias: true });
    this.webgl.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.webgl.setSize(window.innerWidth, window.innerHeight, false);

    this.scene.background = new THREE.Color(SKY_COLOR);
    this.scene.fog = new THREE.Fog(SKY_COLOR, FOG_NEAR, FOG_FAR);
    this.scene.add(this.worldGroup);
    this.scene.add(this.overlayGroup);
    this.scene.add(this.networkOverlays.group);
    this.worldGroup.add(this.structureGroup);
    this.fleetVehicles = new FleetVehicleRenderer(this.worldGroup);

    const camera = new THREE.PerspectiveCamera(45, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 800);
    this.rig = new CameraRig(camera);

    const hemi = new THREE.HemisphereLight(0xeaf6ff, 0x5a6b3a, 1.1);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff2d6, 1.4);
    sun.position.set(30, 50, 18);
    this.scene.add(sun);

    this.waterMesh = createWaterMesh(64);
    this.worldGroup.add(this.waterMesh);

    // The hover square is rebuilt in world space so it follows the drawn ground under it.
    const hoverGeo = new THREE.BufferGeometry();
    hoverGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(18), 3));
    this.hoverMesh = new THREE.Mesh(hoverGeo, this.hoverMat);
    this.hoverMesh.visible = false;
    this.overlayGroup.add(this.hoverMesh);

    // G toggles the tile grid lines. Handled here so main.ts stays free for the sound work.
    window.addEventListener('keydown', (event) => {
      if (event.repeat || event.code !== 'KeyG') return;
      this.gridVisible = !this.gridVisible;
      if (this.gridMesh) this.gridMesh.visible = this.gridVisible;
    });
  }

  // Rebuild all world meshes from the simulation state. Called at start and after a load.
  rebuildWorld(sim: Simulation): void {
    this.size = sim.state.mapSize;

    if (this.terrainMesh) {
      this.worldGroup.remove(this.terrainMesh);
      disposeMesh(this.terrainMesh);
      this.terrainMesh = null;
    }
    if (this.roadsMesh) {
      this.worldGroup.remove(this.roadsMesh);
      disposeMesh(this.roadsMesh);
      this.roadsMesh = null;
    }
    if (this.truckMesh) {
      this.worldGroup.remove(this.truckMesh);
      disposeGroup(this.truckMesh);
      this.truckMesh = null;
      this.truckVisualKey = null;
      this.truckCargoTypeId = undefined;
    }
    this.clearStructures();
    this.fleetVehicles.reset();

    this.rebuildTerrain(sim);
    this.roadVersion = -1;
    this.structureVersion = -1;
    this.structureGraphVersion = -1;
    this.rig.setBounds(this.size / 2 + 2);
  }

  // Rebuild the terrain mesh and the tile grid from the current heights and built tiles.
  private rebuildTerrain(sim: Simulation): void {
    if (this.terrainMesh) {
      this.worldGroup.remove(this.terrainMesh);
      disposeMesh(this.terrainMesh);
      this.terrainMesh = null;
    }
    if (this.gridMesh) {
      this.worldGroup.remove(this.gridMesh);
      disposeMesh(this.gridMesh);
      this.gridMesh = null;
    }
    if (this.terrainDetails) {
      this.worldGroup.remove(this.terrainDetails);
      disposeGroup(this.terrainDetails);
      this.terrainDetails = null;
    }
    if (this.forestMesh) {
      this.worldGroup.remove(this.forestMesh);
      disposeGroup(this.forestMesh);
      this.forestMesh = null;
    }
    if (this.highlandMesh) {
      this.worldGroup.remove(this.highlandMesh);
      disposeGroup(this.highlandMesh);
      this.highlandMesh = null;
    }
    if (this.waterEffectsMesh) {
      this.worldGroup.remove(this.waterEffectsMesh);
      disposeWaterEffectsMesh(this.waterEffectsMesh);
      this.waterEffectsMesh = null;
    }
    this.terrainSurface = createTerrainSurface(sim.state.heights, this.size, buildFlatMask(sim.state));
    this.terrainMesh = createTerrainMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.terrainMesh);
    this.terrainDetails = createTerrainDetailsMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.terrainDetails);
    this.forestMesh = createForestMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.forestMesh);
    this.highlandMesh = createHighlandMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.highlandMesh);
    this.waterEffectsMesh = createWaterEffectsMesh(this.terrainSurface);
    this.worldGroup.add(this.waterEffectsMesh);
    this.gridMesh = createGridMesh(this.terrainSurface);
    this.gridMesh.visible = this.gridVisible;
    this.worldGroup.add(this.gridMesh);
    this.effects.rebuild(sim, this.terrainSurface);
    this.pickTargets = [this.terrainMesh, this.waterMesh, ...this.structureGroup.children];
  }

  private clearStructures(): void {
    while (this.structureGroup.children.length > 0) {
      const child = this.structureGroup.children[0];
      this.structureGroup.remove(child);
      disposeGroup(child);
    }
  }

  private rebuildStructures(sim: Simulation): void {
    this.clearStructures();
    const size = sim.state.mapSize;
    const heights = sim.state.heights;
    const add = (group: THREE.Group, tile: TileCoord): void => {
      const h = heights[tile.y * size + tile.x];
      if (h <= 0) return;
      group.position.set(tileCenterX(tile.x, size), tileTopY(h), tileCenterZ(tile.y, size));
      this.structureGroup.add(group);
    };

    for (const ind of sim.state.industries) {
      const h = heights[ind.tile.y * size + ind.tile.x];
      if (h <= 0) continue;
      const group = createIndustryMesh(getIndustryType(ind.typeId), ind.rotation);
      group.position.set(tileCenterX(ind.tile.x, size), tileTopY(h), tileCenterZ(ind.tile.y, size));
      this.structureGroup.add(group);
    }
    for (const depot of sim.state.depots) {
      add(createDepotMesh(depot.orientation, !sim.isDepotActive(depot)), depot.tile);
    }
    for (const station of sim.state.stations) {
      const ind = station.industryId !== null ? sim.state.industries.find((i) => i.id === station.industryId) : null;
      const color = ind ? getIndustryType(ind.typeId).accentColor : 0x4f8fbf;
      add(createStationMesh(color, station.orientation, !sim.isStationActive(station)), station.tile);
    }
    for (const town of sim.state.towns) {
      this.structureGroup.add(createTownMesh(town, heights, size));
    }

    if (this.terrainMesh) {
      this.pickTargets = [this.terrainMesh, this.waterMesh, ...this.structureGroup.children];
    }
    this.structureVersion = sim.structureVersion;
    this.structureGraphVersion = sim.graphVersion;
  }

  resize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.webgl.setSize(w, h, false);
    this.rig.camera.aspect = w / h;
    this.rig.camera.updateProjectionMatrix();
  }

  pickTile(clientX: number, clientY: number): TileCoord | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.rig.camera);
    const hits = this.raycaster.intersectObjects(this.pickTargets, true);
    if (hits.length === 0) return null;
    const point = hits[0].point;
    const tx = worldToTileX(point.x, this.size);
    const ty = worldToTileY(point.z, this.size);
    if (tx < 0 || ty < 0 || tx >= this.size || ty >= this.size) return null;
    return { x: tx, y: ty };
  }

  setHover(tile: TileCoord | null, kind: HoverColor, sim: Simulation): void {
    if (!tile) {
      this.hoverMesh.visible = false;
      return;
    }
    const size = sim.state.mapSize;
    const h = sim.state.heights[tile.y * size + tile.x];
    const hasStructure = sim.hasStructureAt(tile.x, tile.y);
    const townBuilding = sim.townBuildingAt(tile.x, tile.y);
    const lift = hasStructure ? 1.15 : townBuilding ? 0.8 : 0.04;
    const cx = tileCenterX(tile.x, size);
    const cz = tileCenterZ(tile.y, size);
    const r = 0.47;
    const x0 = cx - r;
    const x1 = cx + r;
    const z0 = cz - r;
    const z1 = cz + r;
    const surface = this.terrainSurface;
    const yAt = (x: number, z: number): number => {
      if (h <= 0) return WATER_LEVEL + 0.04;
      const ground = surface ? surfaceHeightAt(surface, x, z) : tileTopY(h);
      return ground + lift;
    };
    const yNW = yAt(x0, z0);
    const yNE = yAt(x1, z0);
    const ySW = yAt(x0, z1);
    const ySE = yAt(x1, z1);
    const pos = this.hoverMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, x0, ySW, z1);
    pos.setXYZ(1, x1, ySE, z1);
    pos.setXYZ(2, x1, yNE, z0);
    pos.setXYZ(3, x0, ySW, z1);
    pos.setXYZ(4, x1, yNE, z0);
    pos.setXYZ(5, x0, yNW, z0);
    pos.needsUpdate = true;
    this.hoverMesh.geometry.computeBoundingSphere();
    this.hoverMesh.visible = true;
    this.hoverMat.color.setHex(kind === 'good' ? 0x7dd3fc : kind === 'bad' ? 0xf87171 : 0xffffff);
    this.hoverMat.opacity = kind === 'neutral' ? 0.3 : 0.42;
  }

  // Flat coloured tiles for the road line preview. Empty list clears the preview.
  setBuildPreview(tiles: TileCoord[], valid: boolean, sim: Simulation): void {
    if (this.previewMesh) {
      this.overlayGroup.remove(this.previewMesh);
      this.previewMesh.geometry.dispose();
      this.previewMesh = null;
    }
    if (tiles.length === 0) return;
    const heights = sim.state.heights;
    const size = sim.state.mapSize;
    const surface = this.terrainSurface;
    const positions: number[] = [];
    for (const c of tiles) {
      if (c.x < 0 || c.y < 0 || c.x >= size || c.y >= size) continue;
      const h = heights[c.y * size + c.x];
      if (h <= 0) continue;
      const cx = tileCenterX(c.x, size);
      const cz = tileCenterZ(c.y, size);
      const r = 0.44;
      const x0 = cx - r;
      const x1 = cx + r;
      const z0 = cz - r;
      const z1 = cz + r;
      const yAt = (x: number, z: number): number => (surface ? surfaceHeightAt(surface, x, z) : tileTopY(h)) + 0.07;
      const yNW = yAt(x0, z0);
      const yNE = yAt(x1, z0);
      const ySW = yAt(x0, z1);
      const ySE = yAt(x1, z1);
      positions.push(x0, ySW, z1, x1, ySE, z1, x1, yNE, z0, x0, ySW, z1, x1, yNE, z0, x0, yNW, z0);
    }
    if (positions.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeBoundingSphere();
    this.previewMat.color.setHex(valid ? 0x34d399 : 0xf87171);
    this.previewMesh = new THREE.Mesh(geo, this.previewMat);
    this.overlayGroup.add(this.previewMesh);
  }

  // Show the oriented depot or stop at the hovered tile before the player places it.
  setPlacementGhost(kind: PlacementKind | null, tile: TileCoord | null, orientation: Orientation, sim: Simulation): void {
    const key =
      kind && tile ? `${kind}:${tile.x},${tile.y}:${orientation}:${sim.structureVersion}:${sim.graphVersion}` : '';
    if (key === this.ghostKey) return;
    this.ghostKey = key;
    if (this.ghostMesh) {
      this.overlayGroup.remove(this.ghostMesh);
      disposeGroup(this.ghostMesh);
      this.ghostMesh = null;
    }
    if (!kind || !tile) return;
    const size = sim.state.mapSize;
    if (!sim.inBounds(tile.x, tile.y)) return;
    const h = sim.state.heights[tile.y * size + tile.x];
    if (h <= 0) return;
    let group: THREE.Group;
    if (kind === 'depot') {
      group = createDepotMesh(orientation, false);
    } else {
      const ind = sim.adjacentIndustry(tile.x, tile.y);
      const color = ind ? getIndustryType(ind.typeId).accentColor : 0x4f8fbf;
      group = createStationMesh(color, orientation, false);
    }
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshLambertMaterial;
      mat.transparent = true;
      mat.opacity = 0.62;
      mat.depthWrite = false;
    });
    group.position.set(tileCenterX(tile.x, size), tileTopY(h), tileCenterZ(tile.y, size));
    this.ghostMesh = group;
    this.overlayGroup.add(group);
  }

  // Copy the simulation state into the scene. Cheap when nothing changed.
  // Switch the network overlay mode: none, routes, flow, catchment or all.
  setOverlayMode(mode: OverlayMode): OverlayMode {
    const next = (OVERLAY_MODES as readonly string[]).includes(mode) ? mode : 'none';
    this.overlayMode = next;
    this.networkOverlays.setMode(next);
    this.networkOverlays.setVisible(next !== 'none');
    return this.overlayMode;
  }

  getOverlayMode(): OverlayMode {
    return this.overlayMode;
  }

  // VIS-025 mark one fleet vehicle as selected. Pass null to clear the marker.
  setSelectedVehicle(vehicleId: number | null): void {
    this.fleetVehicles.setSelectedVehicle(vehicleId);
  }

  getSelectedVehicleId(): number | null {
    return this.fleetVehicles.selectedId;
  }

  getFleetVehicleRenderer(): FleetVehicleRenderer {
    return this.fleetVehicles;
  }

  // Rebuild overlay meshes only when the visible overlay data or terrain changed.
  refreshOverlays(sim: Simulation, flow?: FlowOverlayInput): NetworkOverlayData | null {
    if (this.overlayMode === 'none') return null;
    return this.networkOverlays.update(sim, flow);
  }

  sync(sim: Simulation, timeSeconds: number = performance.now() / 1000): void {
    const structuresChanged =
      sim.structureVersion !== this.structureVersion || sim.graphVersion !== this.structureGraphVersion;
    const roadsChanged = sim.roadVersion !== this.roadVersion;
    if (structuresChanged) {
      this.rebuildStructures(sim);
    }
    // Flat pads under roads and buildings change with them.
    if (structuresChanged || roadsChanged) {
      this.rebuildTerrain(sim);
    }

    if (roadsChanged) {
      if (this.roadsMesh) {
        this.worldGroup.remove(this.roadsMesh);
        disposeMesh(this.roadsMesh);
        this.roadsMesh = null;
      }
      const mesh = createRoadsMesh(sim.state.roads, sim.state.heights, sim.state.mapSize);
      if (mesh) {
        this.roadsMesh = mesh;
        this.worldGroup.add(mesh);
      }
      this.roadVersion = sim.roadVersion;
    }

    const t = sim.state.truck;
    const typeId = t ? t.typeId : null;
    const livery = readCompanyLivery(sim.state);
    // Rebuild the truck mesh when the truck type or the saved company livery changes.
    const visualKey = typeId ? `${typeId}|${getLiveryKey(livery)}` : null;
    if (visualKey !== this.truckVisualKey) {
      if (this.truckMesh) {
        this.worldGroup.remove(this.truckMesh);
        disposeGroup(this.truckMesh);
        this.truckMesh = null;
      }
      if (typeId) {
        this.truckMesh = createTruckMesh(getTruckType(typeId), livery);
        this.worldGroup.add(this.truckMesh);
      }
      this.truckVisualKey = visualKey;
      this.truckCargoTypeId = undefined;
    }

    if (t && this.truckMesh) {
      const cargoTypeId = t.cargo ? t.cargo.typeId : null;
      if (cargoTypeId !== this.truckCargoTypeId) {
        const cargoBox = this.truckMesh.getObjectByName('cargo');
        if (cargoBox instanceof THREE.Mesh) {
          const mat = cargoBox.material as THREE.MeshLambertMaterial;
          const boxColor = cargoTypeId
            ? getCargoType(cargoTypeId).color
            : getTruckMeshColors(getTruckType(t.typeId), livery).boxColor;
          mat.color.setHex(boxColor);
        }
        this.truckCargoTypeId = cargoTypeId;
      }
      const pose = sim.getTruckPose();
      if (pose) {
        const size = sim.state.mapSize;
        const px = tileCenterX(pose.x, size);
        const pz = tileCenterZ(pose.y, size);
        // Roads are flat pads, so glide between the two road tile heights.
        const heights = sim.state.heights;
        const hA = heights[pose.from.y * size + pose.from.x];
        const hB = heights[pose.to.y * size + pose.to.x];
        const ground = tileTopY(hA) + (tileTopY(hB) - tileTopY(hA)) * pose.progress;
        this.truckMesh.position.set(px, ground + 0.03, pz);
        if (pose.dirX !== 0 || pose.dirY !== 0) {
          this.truckMesh.rotation.y = Math.atan2(pose.dirX, pose.dirY);
        }
      }
      const alert = this.truckMesh.getObjectByName('alert');
      if (alert) alert.visible = !!t.alert;
    }

    this.fleetVehicles.sync(sim, livery);
    this.effects.update(sim, this.rig.camera, timeSeconds);
  }

  render(): void {
    if (this.waterEffectsMesh) updateWaterEffects(this.waterEffectsMesh, performance.now() / 1000);
    this.webgl.render(this.scene, this.rig.camera);
  }
}
