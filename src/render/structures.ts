import * as THREE from 'three';
import { yawForOrientation, type Orientation } from '../data/orientation';

function box(width: number, height: number, depth: number, color: number): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(width, height, depth);
  const material = new THREE.MeshLambertMaterial({ color });
  return new THREE.Mesh(geometry, material);
}

// A flat arrow on the ground in front of the building (+Z in local space).
// After the group turns, it points at the entry tile.
function addEntryArrow(group: THREE.Group): void {
  const arrow = box(0.26, 0.03, 0.2, 0xfacc15);
  arrow.position.set(0, 0.025, 0.45);
  arrow.name = 'entry-arrow';
  group.add(arrow);
}

// A red marker above the building when it is not connected to the road network.
function addNotConnectedMarker(group: THREE.Group, y: number): void {
  const marker = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.13),
    new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
  );
  marker.position.set(0, y, 0);
  marker.name = 'not-connected';
  group.add(marker);
}

// Road depot: a garage with a big door on its entry side. Base stays inside one tile.
export function createDepotMesh(orientation: Orientation = 0, disconnected = false): THREE.Group {
  const group = new THREE.Group();
  group.rotation.y = yawForOrientation(orientation);

  const walls = box(0.78, 0.42, 0.66, 0xc9b38c);
  walls.position.set(0, 0.21, 0);
  group.add(walls);

  const roof = box(0.84, 0.11, 0.72, 0xa33b32);
  roof.position.set(0, 0.475, 0);
  group.add(roof);

  const door = box(0.5, 0.3, 0.03, 0x2f353c);
  door.position.set(0, 0.15, 0.335);
  group.add(door);

  const stripe = box(0.5, 0.04, 0.035, 0xd7d2c4);
  stripe.position.set(0, 0.31, 0.337);
  group.add(stripe);

  addEntryArrow(group);
  if (disconnected) addNotConnectedMarker(group, 1.05);
  return group;
}

// Truck stop: a small platform with posts and a coloured canopy. The sign side faces the entry tile.
export function createStationMesh(canopyColor: number, orientation: Orientation = 0, disconnected = false): THREE.Group {
  const group = new THREE.Group();
  group.rotation.y = yawForOrientation(orientation);

  const pad = box(0.8, 0.05, 0.7, 0x7b8491);
  pad.position.set(0, 0.025, 0);
  group.add(pad);

  const poleMat = new THREE.MeshLambertMaterial({ color: 0x3f4650 });
  const poleGeo = new THREE.BoxGeometry(0.05, 0.42, 0.05);
  const corners: ReadonlyArray<readonly [number, number]> = [
    [-0.32, -0.26],
    [0.32, -0.26],
    [-0.32, 0.26],
    [0.32, 0.26],
  ];
  for (const [x, z] of corners) {
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(x, 0.26, z);
    group.add(pole);
  }

  const canopy = box(0.82, 0.06, 0.66, canopyColor);
  canopy.position.set(0, 0.5, 0);
  group.add(canopy);

  const sign = box(0.3, 0.1, 0.04, 0xf4f1e8);
  sign.position.set(0, 0.565, 0.3);
  group.add(sign);

  addEntryArrow(group);
  if (disconnected) addNotConnectedMarker(group, 1.0);
  return group;
}
