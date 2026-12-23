import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { coverSize, effectiveEye, imageToScreen, NEUTRAL_EYE, projectToScreen, unprojectNeutral } from '../src/core/projection';
import { coverFit } from '../src/world/backdrop';
import { OffAxisCamera } from '../src/world/offaxis';
import { ResolutionGovernor } from '../src/world/index';

const screen = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 };
const eyes = [
  { x: 0, y: 0, z: 6 }, { x: 3, y: 1.5, z: 5 }, { x: -4, y: -2, z: 8 }, { x: 8, y: 6, z: 2.8 }, { x: -8, y: -6, z: 14 }, { x: 0.3, y: -0.2, z: 2.8 },
];
const toScreen = (cam: THREE.Camera, x: number, y: number, z: number) => {
  const v = new THREE.Vector3(x, y, z).project(cam);
  return { x: v.x * 0.5 + 0.5, y: 0.5 - v.y * 0.5, depth: v.z };
};

describe('off-axis camera', () => {
  it('matches projectToScreen for points all over the room and in front of the glass', () => {
    const cam = new OffAxisCamera();
    let n = 0;
    for (const e of eyes) {
      cam.setEye(e, screen);
      for (let x = -4; x <= 4; x += 1) for (let y = -2; y <= 2; y += 0.8) for (const z of [-12, -7.3, -2.5, -0.4, 0, 0.9, 2]) {
        const a = toScreen(cam, x, y, z), b = projectToScreen({ x, y, z }, e, screen);
        expect(a.x).toBeCloseTo(b.x, 5); expect(a.y).toBeCloseTo(b.y, 5);
        expect(Math.abs(a.depth)).toBeLessThan(1); // neither clipped by the near nor by the far plane
        n++;
      }
    }
    expect(n).toBeGreaterThan(1500);
  });

  it('keeps every point of z = 0 fixed on screen for every eye position', () => {
    const cam = new OffAxisCamera();
    for (const [x, y] of [[-1.66, -0.935], [1.66, 0.935], [-1.66, 0.935], [0, 0], [0.7, -0.31]]) for (const e of eyes) {
      cam.setEye(e, screen);
      const p = toScreen(cam, x, y, 0);
      expect(p.x).toBeCloseTo(x / screen.width + 0.5, 6);
      expect(p.y).toBeCloseTo(0.5 - y / screen.height, 6);
    }
  });

  it('survives updateProjectionMatrix() calls and property changes by others', () => {
    const cam = new OffAxisCamera();
    cam.setEye(eyes[1], screen);
    const before = cam.projectionMatrix.clone();
    cam.fov = 75; cam.aspect = 1; cam.updateProjectionMatrix();
    cam.projectionMatrix.elements.forEach((v, i) => expect(v).toBeCloseTo(before.elements[i], 12));
  });

  it('has a correct inverse, so raycasting works off-axis', () => {
    const cam = new OffAxisCamera();
    const target = new THREE.Vector3(0.8, -0.4, -3);
    for (const e of eyes) {
      cam.setEye(e, screen);
      const s = toScreen(cam, target.x, target.y, target.z), ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(s.x * 2 - 1, 1 - s.y * 2), cam);
      expect(ray.ray.distanceToPoint(target)).toBeLessThan(1e-4);
    }
  });

  it('uses the same eye as the tracker cursor when parallax is scaled', () => {
    const cam = new OffAxisCamera(), e = effectiveEye({ x: 3, y: -1, z: 4 }, 0.5);
    cam.setEye(e, screen);
    const p = { x: 1, y: 0.4, z: -2 }, a = toScreen(cam, p.x, p.y, p.z), b = projectToScreen(p, e, screen);
    expect(a.x).toBeCloseTo(b.x, 6); expect(a.y).toBeCloseTo(b.y, 6);
  });
});

describe('camera view', () => {
  it('samples the picture exactly where the tracker puts a landmark, at any depth and aspect ratio', () => {
    const cam = new OffAxisCamera(), fit = new THREE.Vector2();
    for (const s of [screen, { ...screen, width: 1.4 }, { ...screen, width: 5 }]) for (const [w, h] of [[1280, 720], [640, 480], [480, 640]]) {
      coverFit(w, h, s, fit); cam.setEye(NEUTRAL_EYE, s);
      expect(Math.max(fit.x, fit.y)).toBeCloseTo(0.5, 9); // covers the screen, no larger than needed
      for (const [u, v] of [[0.5, 0.5], [0.42, 0.61], [0.55, 0.45]]) for (const z of [-8, -2.5, 1.5]) {
        const q = imageToScreen(u, v, coverSize(w, h, s)), p = unprojectNeutral(q.x, q.y, z), at = toScreen(cam, p.x, p.y, z);
        // the shader's lookup: image position = 0.5 - ndc * fit, with v pointing down
        expect(0.5 - (at.x * 2 - 1) * fit.x).toBeCloseTo(u, 6);
        expect(0.5 - (1 - at.y * 2) * fit.y).toBeCloseTo(v, 6);
      }
    }
  });
});

describe('resolution governor', () => {
  /** frameTime(scale) simulates a GPU */
  const run = (frameTime: (s: number) => number, seconds: number) => {
    const g = new ResolutionGovernor(); let t = 0;
    while (t < seconds) { const dt = frameTime(g.scale); g.sample(dt); t += dt; }
    return g;
  };
  it('leaves a fast machine alone', () => expect(run(() => 1 / 60, 40).scale).toBe(1));
  it('goes down until a fill-limited GPU is fast enough', () => {
    const s = run((k) => 0.028 * k * k, 60).scale;
    expect(s).toBeLessThan(0.9); expect(s).toBeGreaterThan(0.5);
  });
  it('restores full resolution when lowering it does not help', () => expect(run(() => 1 / 30, 60).scale).toBeCloseTo(1, 6));
  it('ignores hitches', () => {
    const g = new ResolutionGovernor();
    for (let i = 0; i < 3000; i++) g.sample(i % 50 ? 1 / 60 : 0.5);
    expect(g.scale).toBe(1);
  });
});
