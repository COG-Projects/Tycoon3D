import * as THREE from 'three';
import { getCargoType } from '../data/cargoTypes';
import { getIndustryType } from '../data/industries';
import type { Orientation } from '../data/orientation';
import { getTruckType } from '../data/truckTypes';
import { findTruckMirror } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';
import { generateTerrainFeatures } from '../sim/world/features';
import type { TileCoord } from '../sim/types';
import { AirportModelLayer } from './airports';
import { CameraRig } from './cameraRig';
import { FOG_FAR, FOG_NEAR, SKY_COLOR, WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ, tileTopY, worldToTileX, worldToTileY } from './coords';
import { readVehicleTilePose } from './core/cameraFollow';
import { InstancedFleetRenderer, type FleetInstance, type InstancedFleetStats } from './core/instancing';
import { attachRendererPerf, type RenderPerfReport, type RendererPerfProbe } from './core/perf';
import { evaluateSceneBudget, type BudgetEvaluation } from './core/rendererBudget';
import { DockRenderer } from './docks';
import { buildFlatMask } from './flatMask';
import {
  FleetVehicleRenderer,
  readFleetVehicleColors,
  readFleetVehiclePose,
} from './fleetVehicles';
import { createForestMesh } from './forest';
import { createHighlandMesh } from './highlands';
import { createIndustryMesh } from './industryModels';
import {
  createIndustryStateVisual,
  disposeIndustryStateVisual,
  updateIndustryStateVisual,
} from './models/industry/states';
import { AircraftLayer } from './models/aircraft';
import { BridgeTunnelMeshLayer, type BridgeTunnelRenderState } from './models/road/bridgeTunnelMeshes';
import { createOneWayRoadMarkers, disposeOneWayRoadMarkers } from './models/road/oneway';
import { ShipRenderer } from './models/ship';
import { DepotTerminalLayer } from './models/structures/depotTerminal';
import { TownStateLayer } from './models/town/states';
import { TrainLayer } from './models/train';
import { createParticlesMesh, disposeParticlesMesh, updateParticles } from './particles';
import { RailInfrastructureLayer } from './rail';
import { createRoadLayer, disposeRoadLayer } from './layers/roadLayer';
import { createRuralPropsMesh, disposeRuralPropsMesh } from './ruralProps';
import { createDepotMesh, createStationMesh } from './structures';
import {
  createGridMesh,
  createTerrainDetailsMesh,
  createTerrainSurface,
  createWaterMesh,
  surfaceHeightAt,
  type TerrainSurface,
} from './terrain';
import { createTerrainLayer, disposeTerrainLayer } from './layers/terrainLayer';
import { createTruckMesh, getLiveryKey, getTruckMeshColors, readCompanyLivery } from './truck';
import { createWaterEffectsMesh, disposeWaterEffectsMesh, updateWaterEffects } from './waterEffects';
import { createTerrainFeaturesLayer, disposeTerrainFeaturesLayer } from './layers/terrainFeatures';
import {
  NetworkOverlayLayer,
  OVERLAY_MODES,
  type FlowOverlayInput,
  type NetworkOverlayData,
  type OverlayMode,
} from './layers/overlays';

export type HoverColor = 'neutral' | 'good' | 'bad';
export type PlacementKind = 'depot' | 'station';

// VIS-011/027: at or above this many live trucks, the renderer draws trucks with the
// accepted LOD + instancing fleet renderer instead of full models per vehicle.
export const INSTANCED_TRUCK_THRESHOLD = 24;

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
  // VIS-027 accepted visual layers mounted in the live world and synced every frame.
  readonly bridgeTunnelLayer = new BridgeTunnelMeshLayer();
  readonly railInfrastructureLayer = new RailInfrastructureLayer();
  readonly airportModelLayer = new AirportModelLayer();
  readonly dockRenderer: DockRenderer;
  readonly depotTerminalLayer = new DepotTerminalLayer();
  readonly townStateLayer = new TownStateLayer();
  readonly trainLayer = new TrainLayer();
  readonly aircraftLayer = new AircraftLayer();
  readonly shipRenderer: ShipRenderer;
  // VIS-011/027 instanced low-detail truck fleet used for large truck fleets.
  readonly instancedTrucks = new InstancedFleetRenderer();
  // VIS-025 live fleet vehicle renderer: one mesh per fleet vehicle, plus selection marker.
  private readonly fleetVehicles: FleetVehicleRenderer;
  // VIS-006 industry state overlays, one per live industry model group.
  private readonly industryOverlays = new Map<number, THREE.Group>();
  private readonly industryOverlayKeys = new Map<number, string>();
  // VIS-014 performance probe: frame time and draw-call counts from the live renderer.
  readonly perfProbe: RendererPerfProbe;
  private lastSyncTimeSeconds: number | null = null;
  private lastVehicleCount = 0;
  private instancedTruckStats: InstancedFleetStats = {
    visible: 0,
    drawCalls: 0,
    naiveDrawCalls: 0,
    high: 0,
    medium: 0,
    low: 0,
    batches: 0,
  };
  private readonly effects = new WorldEffects(this.worldGroup);
  private pickTargets: THREE.Object3D[] = [];
  // VIS-030: grade-aware terrain and road layers (VIS-001) mounted in the live world.
  private terrainLayer: THREE.Group | null = null;
  private roadLayer: THREE.Group | null = null;
  // Base terrain mesh and road deck mesh inside the layers. Kept as the pick and dispose
  // references for the live renderer.
  private terrainMesh: THREE.Mesh | null = null;
  private terrainSurface: TerrainSurface | null = null;
  private terrainDetails: THREE.Group | null = null;
  private forestMesh: THREE.Group | null = null;
  private terrainFeaturesGroup: THREE.Group | null = null;
  private oneWayMarkers: THREE.Group | null = null;
  private oneWayKey = '';
  private highlandMesh: THREE.Group | null = null;
  private waterEffectsMesh: THREE.Mesh | null = null;
  private gridMesh: THREE.LineSegments | null = null;
  private gridVisible = false;
  private readonly waterMesh: THREE.Mesh;
  // Road deck mesh inside roadLayer; null when the layer has no road tiles yet.
  private roadsMesh: THREE.Mesh | null = null;
  private truckMesh: THREE.Group | null = null;
  private truckVisualKey: string | null = null;
  private truckCargoTypeId: string | null | undefined = undefined;
  private roadVersion = -1;
  private structureVersion = -1;
  private structureGraphVersion = -1;
  private size = 64;
  private disposed = false;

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

  // G toggles the tile grid lines. Handled here so main.ts stays free for the sound work.
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.code !== 'KeyG') return;
    this.gridVisible = !this.gridVisible;
    if (this.gridMesh) this.gridMesh.visible = this.gridVisible;
  };

  // Optional webgl lets tests inject a stub renderer without a WebGL context.
  constructor(canvas: HTMLCanvasElement, webgl?: THREE.WebGLRenderer) {
    this.canvas = canvas;
    this.webgl = webgl ?? new THREE.WebGLRenderer({ canvas, antialias: true });
    this.webgl.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.webgl.setSize(window.innerWidth, window.innerHeight, false);
    this.perfProbe = attachRendererPerf(this.webgl, { windowSize: 120, jankMs: 20 });

    this.scene.background = new THREE.Color(SKY_COLOR);
    this.scene.fog = new THREE.Fog(SKY_COLOR, FOG_NEAR, FOG_FAR);
    this.scene.add(this.worldGroup);
    this.scene.add(this.overlayGroup);
    this.scene.add(this.networkOverlays.group);
    this.worldGroup.add(this.structureGroup);
    this.dockRenderer = new DockRenderer(this.worldGroup);
    this.shipRenderer = new ShipRenderer(this.worldGroup);
    this.worldGroup.add(
      this.bridgeTunnelLayer.group,
      this.railInfrastructureLayer.group,
      this.airportModelLayer.group,
      this.depotTerminalLayer.group,
      this.townStateLayer.group,
      this.trainLayer.group,
      this.aircraftLayer.group,
      this.instancedTrucks.group,
    );
    // Non-truck vehicles are drawn by the accepted train, ship and aircraft layers above;
    // the fleet renderer keeps their position proxies for picking and selection.
    this.fleetVehicles = new FleetVehicleRenderer(this.worldGroup, { proxyNonTrucks: true });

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

    window.addEventListener('keydown', this.onKeyDown);
  }

  // Rebuild all world meshes from the simulation state. Called at start and after a load.
  rebuildWorld(sim: Simulation): void {
    this.size = sim.state.mapSize;

    this.disposeTerrainLayerGroup();
    this.disposeRoadLayerGroup();
    if (this.truckMesh) {
      this.worldGroup.remove(this.truckMesh);
      disposeGroup(this.truckMesh);
      this.truckMesh = null;
      this.truckVisualKey = null;
      this.truckCargoTypeId = undefined;
    }
    this.clearStructures();
    this.fleetVehicles.reset();
    this.resetAcceptedLayers();

    this.rebuildTerrain(sim);
    this.rebuildRoadLayer(sim);
    this.roadVersion = sim.roadVersion;
    this.structureVersion = -1;
    this.structureGraphVersion = -1;
    this.rig.setBounds(this.size / 2 + 2);
  }

  // The mounted VIS-001 terrain layer group (grade curbs, contours and base terrain).
  getTerrainLayer(): THREE.Group | null {
    return this.terrainLayer;
  }

  // The mounted VIS-001 road layer group (decks, markings, edges, skirts and piers).
  getRoadLayer(): THREE.Group | null {
    return this.roadLayer;
  }

  // The road deck mesh inside the road layer, or null when no road tile is drawn.
  getRoadDeckMesh(): THREE.Mesh | null {
    return this.roadsMesh;
  }

  private disposeTerrainLayerGroup(): void {
    if (this.terrainLayer) {
      this.worldGroup.remove(this.terrainLayer);
      disposeTerrainLayer(this.terrainLayer);
      this.terrainLayer = null;
    }
    this.terrainMesh = null;
  }

  private disposeRoadLayerGroup(): void {
    if (this.roadLayer) {
      this.worldGroup.remove(this.roadLayer);
      disposeRoadLayer(this.roadLayer);
      this.roadLayer = null;
    }
    this.roadsMesh = null;
  }

  // Rebuild the grade-aware road layer and keep the deck mesh reference for picking and
  // disposal. Roads are drawn as flat pads over the terrain layer.
  private rebuildRoadLayer(sim: Simulation): void {
    this.disposeRoadLayerGroup();
    const layer = createRoadLayer(sim.state.roads, sim.state.heights, sim.state.mapSize);
    this.roadLayer = layer;
    this.worldGroup.add(layer);
    const deck = layer.getObjectByName('road-layer-deck');
    this.roadsMesh = deck instanceof THREE.Mesh ? deck : null;
  }

  // Rebuild the terrain layer and the tile grid from the current heights and built tiles.
  private rebuildTerrain(sim: Simulation): void {
    this.disposeTerrainLayerGroup();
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
    if (this.terrainFeaturesGroup) {
      this.worldGroup.remove(this.terrainFeaturesGroup);
      disposeTerrainFeaturesLayer(this.terrainFeaturesGroup);
      this.terrainFeaturesGroup = null;
    }
    if (this.oneWayMarkers) {
      this.worldGroup.remove(this.oneWayMarkers);
      disposeOneWayRoadMarkers(this.oneWayMarkers);
      this.oneWayMarkers = null;
    }
    this.oneWayKey = '';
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
    this.terrainLayer = createTerrainLayer(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.terrainLayer);
    const base = this.terrainLayer.getObjectByName('terrain-layer-base');
    this.terrainMesh = base instanceof THREE.Mesh ? base : null;
    this.terrainDetails = createTerrainDetailsMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.terrainDetails);
    this.forestMesh = createForestMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.forestMesh);
    this.highlandMesh = createHighlandMesh(this.terrainSurface, sim.state.seed);
    this.worldGroup.add(this.highlandMesh);
    this.waterEffectsMesh = createWaterEffectsMesh(this.terrainSurface);
    this.worldGroup.add(this.waterEffectsMesh);
    // VIS-031: rivers and harvestable forests from the saved world state, plus one-way arrows.
    try {
      this.terrainFeaturesGroup = createTerrainFeaturesLayer(generateTerrainFeatures(sim.state));
      this.worldGroup.add(this.terrainFeaturesGroup);
    } catch {
      // A world that cannot grow features keeps the terrain drawn without them.
      this.terrainFeaturesGroup = null;
    }
    this.syncOneWayMarkers(sim, true);
    this.gridMesh = createGridMesh(this.terrainSurface);
    this.gridMesh.visible = this.gridVisible;
    this.worldGroup.add(this.gridMesh);
    this.effects.rebuild(sim, this.terrainSurface);
    // pickTile raycasts the terrain layer group recursively, so the base terrain mesh is picked.
    this.pickTargets = [this.terrainLayer ?? this.terrainMesh, this.waterMesh, ...this.structureGroup.children].filter(
      (target): target is THREE.Object3D => target !== null,
    );
  }

  // VIS-031: the one-way arrow group follows the live one-way marks and roads. A forced pass
  // rebuilds it after a terrain or road rebuild; otherwise it changes only when the marks change.
  private syncOneWayMarkers(sim: Simulation, force = false): void {
    let key = '';
    try {
      key = sim.state.oneWay ? JSON.stringify(sim.state.oneWay) : '';
    } catch {
      key = '';
    }
    if (!force && key === this.oneWayKey) return;
    if (this.oneWayMarkers) {
      this.worldGroup.remove(this.oneWayMarkers);
      disposeOneWayRoadMarkers(this.oneWayMarkers);
      this.oneWayMarkers = null;
    }
    this.oneWayKey = key;
    try {
      const markers = createOneWayRoadMarkers(sim.state);
      if (markers) {
        this.oneWayMarkers = markers;
        this.worldGroup.add(markers);
      }
    } catch {
      // Invalid one-way data draws no arrows instead of breaking the world render.
      this.oneWayMarkers = null;
    }
  }

  private clearStructures(): void {
    for (const overlay of this.industryOverlays.values()) {
      disposeIndustryStateVisual(overlay);
    }
    this.industryOverlays.clear();
    this.industryOverlayKeys.clear();
    while (this.structureGroup.children.length > 0) {
      const child = this.structureGroup.children[0];
      this.structureGroup.remove(child);
      disposeGroup(child);
    }
  }

  // Drop all accepted layer content for a new world while keeping the layer groups mounted.
  private resetAcceptedLayers(): void {
    this.bridgeTunnelLayer.dispose();
    this.worldGroup.add(this.bridgeTunnelLayer.group);
    this.railInfrastructureLayer.dispose();
    this.worldGroup.add(this.railInfrastructureLayer.group);
    this.airportModelLayer.dispose();
    this.worldGroup.add(this.airportModelLayer.group);
    this.dockRenderer.clear();
    this.depotTerminalLayer.dispose();
    this.worldGroup.add(this.depotTerminalLayer.group);
    this.townStateLayer.dispose();
    this.worldGroup.add(this.townStateLayer.group);
    this.trainLayer.dispose();
    this.worldGroup.add(this.trainLayer.group);
    this.aircraftLayer.dispose();
    this.worldGroup.add(this.aircraftLayer.group);
    this.shipRenderer.clear();
    this.instancedTrucks.reset();
    this.lastSyncTimeSeconds = null;
  }

  private rebuildStructures(sim: Simulation): void {
    this.clearStructures();
    const size = sim.state.mapSize;
    const heights = sim.state.heights;

    for (const ind of sim.state.industries) {
      const h = heights[ind.tile.y * size + ind.tile.x];
      if (h <= 0) continue;
      const group = createIndustryMesh(getIndustryType(ind.typeId), ind.rotation);
      group.position.set(tileCenterX(ind.tile.x, size), tileTopY(h), tileCenterZ(ind.tile.y, size));
      // VIS-006 industry state overlay: stock gauges and event marker, updated live in sync.
      const overlay = createIndustryStateVisual();
      group.add(overlay);
      this.industryOverlays.set(ind.id, overlay);
      this.industryOverlayKeys.set(ind.id, '');
      this.structureGroup.add(group);
    }
    // Depots, stations, stops and towns are drawn by DepotTerminalLayer and TownStateLayer.

    if (this.terrainLayer || this.terrainMesh) {
      this.pickTargets = [this.terrainLayer ?? this.terrainMesh, this.waterMesh, ...this.structureGroup.children].filter(
        (target): target is THREE.Object3D => target !== null,
      );
    }
    this.structureVersion = sim.structureVersion;
    this.structureGraphVersion = sim.graphVersion;
  }

  private syncIndustryOverlays(sim: Simulation): void {
    for (const ind of sim.state.industries) {
      const overlay = this.industryOverlays.get(ind.id);
      if (!overlay) continue;
      const key = `${ind.typeId}:${ind.stock}:${ind.inputStock}`;
      if (this.industryOverlayKeys.get(ind.id) === key) continue;
      try {
        updateIndustryStateVisual(overlay, getIndustryType(ind.typeId), ind);
        this.industryOverlayKeys.set(ind.id, key);
      } catch {
        // Unknown industry data keeps the last overlay state.
      }
    }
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
      this.rebuildRoadLayer(sim);
      this.roadVersion = sim.roadVersion;
    }
    // VIS-031: one-way marks can change without a road rebuild.
    this.syncOneWayMarkers(sim);

    const camera = this.rig.camera;
    const livery = readCompanyLivery(sim.state);

    // VIS-027: keep the accepted visual layers in step with the live simulation state.
    this.bridgeTunnelLayer.sync(sim.state as unknown as BridgeTunnelRenderState);
    this.railInfrastructureLayer.sync(sim.state);
    this.airportModelLayer.sync(sim.state);
    this.dockRenderer.sync(sim.state);
    this.depotTerminalLayer.sync(sim.state);
    this.townStateLayer.sync(sim.state);
    this.trainLayer.sync(sim.state, camera.position, livery);
    this.aircraftLayer.sync(sim.state, camera.position, livery);
    this.shipRenderer.sync(sim.state, {
      cameraX: camera.position.x,
      cameraZ: camera.position.z,
      timeSeconds,
    });
    if (this.lastSyncTimeSeconds !== null) {
      const dt = Math.max(0, Math.min(0.25, timeSeconds - this.lastSyncTimeSeconds));
      if (dt > 0) {
        this.trainLayer.advance(dt);
        this.aircraftLayer.advance(dt);
      }
    }
    this.lastSyncTimeSeconds = timeSeconds;
    this.syncIndustryOverlays(sim);

    // VIS-011/027: large truck fleets use the accepted LOD + instancing renderer.
    const vehicles = Array.isArray(sim.state.vehicles) ? sim.state.vehicles : [];
    const mirror = findTruckMirror(sim.state);
    const truckVehicles = vehicles.filter(
      (vehicle) => vehicle && vehicle.transport === 'truck' && (!mirror || vehicle.id !== mirror.id),
    );
    const useInstancedTrucks = truckVehicles.length >= INSTANCED_TRUCK_THRESHOLD;
    if (useInstancedTrucks) {
      const instances: FleetInstance[] = [];
      for (const vehicle of truckVehicles) {
        const pose = readFleetVehiclePose(vehicle, sim.state);
        if (!pose) continue;
        const colors = readFleetVehicleColors(vehicle, livery);
        instances.push({
          id: vehicle.id,
          kind: 'truck',
          typeId: vehicle.typeId,
          x: pose.worldX,
          y: pose.worldY,
          z: pose.worldZ,
          yaw: pose.yaw,
          colors: { primary: colors.cabColor, secondary: colors.boxColor },
        });
      }
      this.instancedTrucks.setCamera(camera.position.x, camera.position.z);
      this.instancedTruckStats = this.instancedTrucks.sync(instances);
      this.instancedTrucks.group.visible = true;
    } else {
      if (this.instancedTrucks.drawCalls > 0 || this.instancedTrucks.instanceCount > 0) {
        this.instancedTrucks.reset();
      }
      this.instancedTruckStats = this.instancedTrucks.stats;
    }
    this.lastVehicleCount = vehicles.length;

    const t = findTruckMirror(sim.state);
    const typeId = t ? t.typeId : null;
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
      const cargo = t.units[0]?.cargo ?? null;
      const cargoTypeId = cargo ? cargo.typeId : null;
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
      const pose = readVehicleTilePose(t);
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

    this.fleetVehicles.sync(sim, livery, timeSeconds, { skipTrucks: useInstancedTrucks });
    this.effects.update(sim, this.rig.camera, timeSeconds);
  }

  render(): void {
    if (this.waterEffectsMesh) updateWaterEffects(this.waterEffectsMesh, performance.now() / 1000);
    this.webgl.render(this.scene, this.rig.camera);
    // VIS-014: record frame time and draw-call counts from the live renderer.
    this.perfProbe.recordFrame(performance.now());
  }

  getInstancedTruckStats(): InstancedFleetStats {
    return this.instancedTruckStats;
  }

  getPerformanceReport(): RenderPerfReport {
    return this.perfProbe.report;
  }

  getFrameTimeMs(): number {
    return this.perfProbe.frameTimeMs;
  }

  getDrawCallCount(): number {
    return this.perfProbe.drawCalls;
  }

  getBudgetReport(): BudgetEvaluation {
    return evaluateSceneBudget({
      report: this.perfProbe.report,
      sceneGroups: [this.worldGroup],
      vehicles: this.lastVehicleCount,
      mapSize: this.size,
    });
  }

  // Free every mesh, layer and probe owned by the renderer and detach the scene groups.
  // Safe to call more than once.
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    this.fleetVehicles.dispose();
    this.clearStructures();
    this.bridgeTunnelLayer.dispose();
    this.railInfrastructureLayer.dispose();
    this.airportModelLayer.dispose();
    this.dockRenderer.clear();
    this.dockRenderer.group.removeFromParent();
    this.depotTerminalLayer.dispose();
    this.townStateLayer.dispose();
    this.trainLayer.dispose();
    this.aircraftLayer.dispose();
    this.shipRenderer.clear();
    this.shipRenderer.group.removeFromParent();
    this.instancedTrucks.reset();
    this.instancedTrucks.group.removeFromParent();
    this.effects.dispose();
    this.networkOverlays.dispose();
    this.networkOverlays.group.removeFromParent();
    this.perfProbe.reset();
    this.disposeTerrainLayerGroup();
    this.disposeRoadLayerGroup();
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
    if (this.terrainFeaturesGroup) {
      this.worldGroup.remove(this.terrainFeaturesGroup);
      disposeTerrainFeaturesLayer(this.terrainFeaturesGroup);
      this.terrainFeaturesGroup = null;
    }
    if (this.oneWayMarkers) {
      this.worldGroup.remove(this.oneWayMarkers);
      disposeOneWayRoadMarkers(this.oneWayMarkers);
      this.oneWayMarkers = null;
    }
    this.oneWayKey = '';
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
    if (this.truckMesh) {
      this.worldGroup.remove(this.truckMesh);
      disposeGroup(this.truckMesh);
      this.truckMesh = null;
      this.truckVisualKey = null;
      this.truckCargoTypeId = undefined;
    }
    this.worldGroup.remove(this.waterMesh);
    disposeMesh(this.waterMesh);
    this.overlayGroup.remove(this.hoverMesh);
    disposeMesh(this.hoverMesh);
    if (this.previewMesh) {
      this.overlayGroup.remove(this.previewMesh);
      this.previewMesh.geometry.dispose();
      this.previewMesh = null;
    }
    this.previewMat.dispose();
    if (this.ghostMesh) {
      this.overlayGroup.remove(this.ghostMesh);
      disposeGroup(this.ghostMesh);
      this.ghostMesh = null;
    }
    this.terrainSurface = null;
    this.pickTargets = [];
    this.worldGroup.removeFromParent();
    this.overlayGroup.removeFromParent();
  }
}
