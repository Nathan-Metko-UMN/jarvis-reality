/**
 * How the palm is turned, from the picture. The metric landmarks of the hand model often flatten a hand that is turned
 * sideways or tilted: on rendered hands of known pose they missed all of a 40 degree yaw and even reversed the pitch. The picture knows better:
 * the five palm joints hardly move against each other, so there is one pose of a rigid palm whose perspective image fits
 * them. Seen from the front two poses fit equally well; the coarse depth of the image landmarks picks the right one.
 */
import type { Quat, Side } from '../core/types';
import { createFeatures, measure, PALM_POINTS } from './handGeometry';
import type { RawHand } from './protocol';

/** Average adult palm of the right hand in metres: wrist, then index to little knuckle. x to the user's right, y along the fingers. */
const PALM = [0, 0, -0.0252, 0.0861, -0.0021, 0.0903, 0.0179, 0.084, 0.0357, 0.0735];
/** Trust, in metres: a joint in the picture, and its depth, which also reads the wrist this much too far away. */
const S_XY = 0.004, S_Z = 0.03, WRIST_BACK = 0.02;
const N = 5, ROUNDS = 6;

/** The palm's own axes, as measure() finds them on the flat template: y leans a little toward the longer side. */
const own: Record<Side, Quat> = { left: frameOf('left'), right: frameOf('right') };
function frameOf(side: Side): Quat {
  const p = new Float64Array(63), m = side === 'right' ? 1 : -1;
  PALM_POINTS.forEach((i, k) => { p[i * 3] = PALM[k * 2] * m; p[i * 3 + 1] = PALM[k * 2 + 1]; });
  return { ...measure(p, side, createFeatures()).rotation };
}
export const mulQuat = (a: Quat, b: Quat, o: Quat): Quat => {
  const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
  const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
  o.x = x; o.y = y; o.z = z; o.w = w; return o;
};

const u = new Float64Array(N), v = new Float64Array(N), c = new Float64Array(N);
const base = new Float64Array(N * 3), res = new Float64Array(N * 3), jac = new Float64Array(6 * N * 3);
const A = new Float64Array(36), b = new Float64Array(6), d = new Float64Array(6);
const q: Quat = { x: 0, y: 0, z: 0, w: 1 }, step: Quat = { x: 0, y: 0, z: 0, w: 1 }, trial: Quat = { x: 0, y: 0, z: 0, w: 1 };
const coarse = createFeatures(), points = new Float64Array(63);

/** Residuals of a palm turned by r at (x, y, z), in units of trust. World axes with z = distance from the camera. */
function misfit(r: Quat, m: number, x: number, y: number, z: number, out: Float64Array, at = 0) {
  let mean = 0;
  for (let k = 0; k < N; k++) {
    const px = PALM[k * 2] * m, py = PALM[k * 2 + 1];
    // r * (px, py, 0)
    const tx = -2 * r.z * py, ty = 2 * r.z * px, tz = 2 * (r.x * py - r.y * px);
    const X = px + r.w * tx + r.y * tz - r.z * ty + x, Y = py + r.w * ty + r.z * tx - r.x * tz + y, Z = r.w * tz + r.x * ty - r.y * tx + z;
    out[at + k * 3] = (X - u[k] * Z) / S_XY; out[at + k * 3 + 1] = (Y - v[k] * Z) / S_XY; out[at + k * 3 + 2] = Z;
    mean += Z / N;
  }
  for (let k = 0; k < N; k++) out[at + k * 3 + 2] = (out[at + k * 3 + 2] - mean - c[k] * mean - WRIST_BACK * (k ? 0.2 : -0.8)) / S_Z;
}

/** Turn of the palm in real space (see handMapping.ts), with the axes of HandFeatures.rotation. */
export function fitPalm(h: RawHand, side: Side, width: number, height: number, fovDeg: number, out: Quat): Quat {
  const f = width / 2 / Math.tan((fovDeg * Math.PI) / 360), im = h.image, m = side === 'right' ? 1 : -1;
  let mean = 0, size = 0;
  PALM_POINTS.forEach((i, k) => {
    u[k] = (-(im[i * 3] - 0.5) * width) / f; v[k] = (-(im[i * 3 + 1] - 0.5) * height) / f; c[k] = (im[i * 3 + 2] * width) / f;
    mean += c[k] / N;
    if (k) size += Math.hypot(u[k] - u[0], v[k] - v[0], c[k] - c[0]) / 4;
    points[i * 3] = u[k]; points[i * 3 + 1] = v[k]; points[i * 3 + 2] = c[k];
  });
  for (let k = 0; k < N; k++) c[k] -= mean;
  // Start from the image landmarks taken as they are.
  measure(points, side, coarse);
  const o = own[side];
  mulQuat(coarse.rotation, { x: -o.x, y: -o.y, z: -o.z, w: o.w }, q);
  let z = 0.083 / Math.max(1e-4, size), x = u[0] * z, y = v[0] * z;

  const E = 1e-4, M = N * 3;
  for (let round = 0; round < ROUNDS; round++) {
    misfit(q, m, x, y, z, base);
    for (let j = 0; j < 6; j++) {
      if (j < 3) { step.x = step.y = step.z = 0; step.w = 1; step[j === 0 ? 'x' : j === 1 ? 'y' : 'z'] = E / 2; misfit(mulQuat(step, q, trial), m, x, y, z, res); }
      else misfit(q, m, x + (j === 3 ? E : 0), y + (j === 4 ? E : 0), z + (j === 5 ? E : 0), res);
      for (let i = 0; i < M; i++) jac[j * M + i] = (res[i] - base[i]) / E;
    }
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 6; j++) { let s = i === j ? 1e-3 : 0; for (let k = 0; k < M; k++) s += jac[i * M + k] * jac[j * M + k]; A[i * 6 + j] = s; }
      let s = 0; for (let k = 0; k < M; k++) s -= jac[i * M + k] * base[k]; b[i] = s;
    }
    if (!solve6()) break;
    const turn = Math.hypot(d[0], d[1], d[2]), k = turn > 0.6 ? 0.6 / turn : 1;
    step.x = (d[0] * k) / 2; step.y = (d[1] * k) / 2; step.z = (d[2] * k) / 2; step.w = 1;
    mulQuat(step, q, q);
    const l = Math.hypot(q.x, q.y, q.z, q.w); q.x /= l; q.y /= l; q.z /= l; q.w /= l;
    x += d[3] * k; y += d[4] * k; z = Math.max(0.1, z + d[5] * k);
    if (turn < 2e-3) break;
  }
  return mulQuat(q, o, out);
}

/** A d = b by Cholesky; A is symmetric and positive. */
function solve6(): boolean {
  for (let i = 0; i < 6; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * 6 + j];
    for (let k = 0; k < j; k++) s -= A[i * 6 + k] * A[j * 6 + k];
    if (i === j) { if (!(s > 0)) return false; A[i * 7] = Math.sqrt(s); } else A[i * 6 + j] = s / A[j * 7];
  }
  for (let i = 0; i < 6; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i * 6 + k] * d[k]; d[i] = s / A[i * 7]; }
  for (let i = 5; i >= 0; i--) { let s = d[i]; for (let k = i + 1; k < 6; k++) s -= A[k * 6 + i] * d[k]; d[i] = s / A[i * 7]; }
  return true;
}
