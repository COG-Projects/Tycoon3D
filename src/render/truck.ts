import * as THREE from 'three';
import type { TruckType } from '../data/truckTypes';
import {
  createCompanyLivery,
  getTruckLiveryColors,
  validateCompanyLivery,
  type CompanyLivery,
  type LiveryPattern,
} from '../data/vehicles/liveries';
import { STAGE1_VEHICLE_TYPES } from '../data/vehicles/stage1';
import type { GameState } from '../sim/types';

export interface TruckMeshColors {
  cabColor: number;
  boxColor: number;
  pattern: LiveryPattern;
}

// Colors for a live truck come from the company livery, not from the type colors.
// The type is matched to the accepted Stage 1 registry so the truck mesh and the
// vehicle registry use the same accepted livery helper.
export function getTruckMeshColors(
  type: TruckType,
  livery: CompanyLivery = createCompanyLivery(),
): TruckMeshColors {
  const registryType = STAGE1_VEHICLE_TYPES.find((t) => t.id === type.id);
  if (registryType) return getTruckLiveryColors(livery, registryType);
  return {
    cabColor: livery.primaryColor,
    boxColor: livery.secondaryColor,
    pattern: livery.pattern,
  };
}

// Changes whenever the livery colors or pattern change, so the renderer can rebuild the mesh.
export function getLiveryKey(livery: CompanyLivery): string {
  return [
    livery.liveryId,
    livery.primaryColor,
    livery.secondaryColor,
    livery.pattern,
    livery.colorBlindSafe ? 'safe' : 'standard',
  ].join(':');
}

// Saved company livery from the v8 GameState. A save can carry company.livery;
// when it is missing or invalid the default company_red livery is used.
export function readCompanyLivery(state: GameState): CompanyLivery {
  const company: unknown = state.company;
  const raw = typeof company === 'object' && company !== null ? (company as { livery?: unknown }).livery : undefined;
  return validateCompanyLivery(raw) ?? createCompanyLivery();
}

// A simple low-poly truck made in code. The front of the truck points along +Z.
// The cab uses the company primary color and the box uses the company secondary color.
export function createTruckMesh(
  type: TruckType,
  livery: CompanyLivery = createCompanyLivery(),
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'truck';
  const colors = getTruckMeshColors(type, livery);

  const cabMat = new THREE.MeshLambertMaterial({ color: colors.cabColor });
  const boxMat = new THREE.MeshLambertMaterial({ color: colors.boxColor });
  const darkMat = new THREE.MeshLambertMaterial({ color: 0x2a2d31 });
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x9fd4e8 });

  const wheelGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.11, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheelPositions: ReadonlyArray<readonly [number, number, number]> = [
    [-0.24, 0.095, 0.25],
    [0.24, 0.095, 0.25],
    [-0.24, 0.095, -0.22],
    [0.24, 0.095, -0.22],
  ];
  for (const [x, y, z] of wheelPositions) {
    const wheel = new THREE.Mesh(wheelGeo, darkMat);
    wheel.position.set(x, y, z);
    group.add(wheel);
  }

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.8), darkMat);
  chassis.position.set(0, 0.17, 0);
  group.add(chassis);

  const cargo = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.4, 0.46), boxMat);
  cargo.name = 'cargo';
  cargo.position.set(0, 0.42, -0.15);
  group.add(cargo);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.34, 0.28), cabMat);
  cab.name = 'cab';
  cab.position.set(0, 0.38, 0.25);
  group.add(cab);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.15, 0.02), glassMat);
  glass.position.set(0, 0.44, 0.395);
  group.add(glass);

  // Red marker above the truck while it needs help (for example when waiting for a route).
  const alert = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.12),
    new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
  );
  alert.name = 'alert';
  alert.position.set(0, 1.05, 0);
  alert.visible = false;
  group.add(alert);

  return group;
}
