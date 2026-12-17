import * as THREE from 'three';

const MIN_PITCH = 0.25;
const MAX_PITCH = 1.45;
const MIN_DISTANCE = 6;
const MAX_DISTANCE = 150;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

// A small orbit camera: it looks at target on the ground from a given yaw, pitch and distance.
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly target = new THREE.Vector3(0, 0, 0);
  yaw = Math.PI / 4;
  pitch = 0.9;
  distance = 30;
  private bounds = 36;
  private isoActive = false;
  private savedYaw = this.yaw;
  private savedPitch = this.pitch;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.apply();
  }

  setBounds(halfExtent: number): void {
    this.bounds = halfExtent;
    this.clampTarget();
    this.apply();
  }

  setTarget(x: number, z: number): void {
    this.target.x = x;
    this.target.z = z;
    this.clampTarget();
    this.apply();
  }

  update(dt: number, keys: Set<string>): void {
    let changed = false;

    const right =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const forward =
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    if (right !== 0 || forward !== 0) {
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);
      let mx = fx * forward + rx * right;
      let mz = fz * forward + rz * right;
      const len = Math.hypot(mx, mz) || 1;
      mx /= len;
      mz /= len;
      const speed = this.distance * 0.6 * dt;
      this.target.x += mx * speed;
      this.target.z += mz * speed;
      this.clampTarget();
      changed = true;
    }

    const rotate = (keys.has('KeyQ') ? 1 : 0) - (keys.has('KeyE') ? 1 : 0);
    if (rotate !== 0) {
      this.yaw += rotate * 1.6 * dt;
      this.isoActive = false;
      changed = true;
    }

    const tilt = (keys.has('KeyZ') ? 1 : 0) - (keys.has('KeyX') ? 1 : 0);
    if (tilt !== 0) {
      this.pitch = clamp(this.pitch + tilt * 1.2 * dt, MIN_PITCH, MAX_PITCH);
      this.isoActive = false;
      changed = true;
    }

    if (changed) this.apply();
  }

  orbitBy(dx: number, dy: number): void {
    this.yaw -= dx * 0.006;
    this.pitch = clamp(this.pitch + dy * 0.004, MIN_PITCH, MAX_PITCH);
    this.isoActive = false;
    this.apply();
  }

  panByPixels(dx: number, dy: number, viewportHeight: number): void {
    const fovRad = (this.camera.fov * Math.PI) / 180;
    const worldPerPixel = (2 * this.distance * Math.tan(fovRad / 2)) / Math.max(1, viewportHeight);
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    this.target.x += (-rx * dx + fx * dy) * worldPerPixel;
    this.target.z += (-rz * dx + fz * dy) * worldPerPixel;
    this.clampTarget();
    this.apply();
  }

  zoomBy(deltaY: number): void {
    const factor = Math.exp(clamp(deltaY, -600, 600) * 0.0012);
    this.distance = clamp(this.distance * factor, MIN_DISTANCE, MAX_DISTANCE);
    this.apply();
  }

  toggleIsometric(): void {
    if (!this.isoActive) {
      this.savedYaw = this.yaw;
      this.savedPitch = this.pitch;
      this.yaw = Math.PI / 4;
      this.pitch = Math.atan(1 / Math.SQRT2);
      this.isoActive = true;
    } else {
      this.yaw = this.savedYaw;
      this.pitch = this.savedPitch;
      this.isoActive = false;
    }
    this.apply();
  }

  private clampTarget(): void {
    this.target.x = clamp(this.target.x, -this.bounds, this.bounds);
    this.target.z = clamp(this.target.z, -this.bounds, this.bounds);
  }

  private apply(): void {
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * cp * this.distance,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * cp * this.distance,
    );
    this.camera.lookAt(this.target);
  }
}
