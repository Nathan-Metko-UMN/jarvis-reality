import * as THREE from 'three';
import type { ScreenInfo, Vec3 } from '../core/types';
import { ROOM_DEPTH } from '../core/projection';

/** Close enough that holograms up to z = +2 survive even for a user leaning in to z = 2.8. */
export const NEAR = 0.1;

/**
 * Head-coupled camera: sits at the eye, always looks straight down -z, and its asymmetric frustum passes
 * through the physical screen rectangle on z = 0. So z = 0 is pinned to the glass for every eye position.
 */
export class OffAxisCamera extends THREE.PerspectiveCamera {
  private readonly rect = { width: 3.32, height: 1.87 };

  constructor() {
    super(18, 16 / 9, NEAR, 40);
    this.position.set(0, 0, 6);
    this.updateProjectionMatrix();
  }

  setEye(eye: Vec3, screen: Pick<ScreenInfo, 'width' | 'height'>): void {
    this.position.set(eye.x, eye.y, eye.z);
    this.quaternion.identity();
    this.rect.width = screen.width;
    this.rect.height = screen.height;
    this.updateProjectionMatrix();
    this.updateMatrixWorld(true);
  }

  /** Overridden so that nobody (three, controls, resize code) can put a symmetric frustum back. */
  override updateProjectionMatrix(): void {
    if (!this.rect) return; // called once by the base constructor before fields exist
    const { x, y, z } = this.position;
    const k = this.near / z, hw = this.rect.width / 2, hh = this.rect.height / 2;
    this.far = z + ROOM_DEPTH + 12;
    this.projectionMatrix.makePerspective((-hw - x) * k, (hw - x) * k, (hh - y) * k, (-hh - y) * k,
      this.near, this.far, this.coordinateSystem, this.reversedDepth);
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
    // Informational only, for code that reads fov/aspect to size things.
    this.fov = THREE.MathUtils.radToDeg(2 * Math.atan(hh / z));
    this.aspect = hw / hh;
  }
}
