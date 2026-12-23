import { clamp, invLerp } from '../core/math';
import type { Quat, Side, Vec3 } from '../core/types';

/** Average length of the wrist-to-knuckle bones (index, middle, pinky) of the displayed hand, in units.
 *  A hand is about 2.16 x this from wrist to middle fingertip. */
export const PALM_SIZE = 0.75;
export const PALM_POINTS = [0, 5, 9, 13, 17] as const;

/** Everything recognition needs, measured from joint angles and distances only, so it does not depend on how the hand is turned. */
export interface HandFeatures {
  curl: Float64Array;       // 5
  /** Finger flexion in radians, knuckle-weighted: the signal taps are read from. */
  flex: Float64Array;       // 5
  /** thumb tip to fingertip / palm size; index..pinky */
  pinch: Float64Array;      // 4
  /** knuckle to fingertip / straight finger length; index..pinky. Small when the tip is tucked into the palm. */
  reach: Float64Array;      // 4
  spread: number;
  openness: number;
  /** Direction of the thumb, y component (1 = up in the world). */
  thumbUp: number;
  rotation: Quat;
  roll: number;
}
export const createFeatures = (): HandFeatures => ({
  curl: new Float64Array(5), flex: new Float64Array(5), pinch: new Float64Array(4), reach: new Float64Array(4),
  spread: 0, openness: 1, thumbUp: 0, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0,
});

const v3 = (): Vec3 => ({ x: 0, y: 0, z: 0 });
const diff = (p: ArrayLike<number>, a: number, b: number, o: Vec3) => {
  o.x = p[b * 3] - p[a * 3]; o.y = p[b * 3 + 1] - p[a * 3 + 1]; o.z = p[b * 3 + 2] - p[a * 3 + 2]; return o;
};
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const unit = (a: Vec3) => { const l = len(a) || 1e-9; a.x /= l; a.y /= l; a.z /= l; return a; };
const cross = (a: Vec3, b: Vec3, o: Vec3) => {
  const x = a.y * b.z - a.z * b.y, y = a.z * b.x - a.x * b.z, z = a.x * b.y - a.y * b.x;
  o.x = x; o.y = y; o.z = z; return o;
};
const angle = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(a, b) / ((len(a) * len(b)) || 1e-9), -1, 1));
export const dist = (p: ArrayLike<number>, a: number, b: number) =>
  Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
export const palmSize = (p: ArrayLike<number>) => (dist(p, 0, 5) + dist(p, 0, 9) + dist(p, 0, 17)) / 3;

/** Depth is the noisiest axis of a single-camera hand model, so it counts less in fingertip distances. */
const PINCH_Z = 0.7;
const tipDistance = (p: ArrayLike<number>, a: number, b: number) =>
  Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], (p[a * 3 + 2] - p[b * 3 + 2]) * PINCH_Z);

const s0 = v3(), s1 = v3(), s2 = v3(), s3 = v3();
const ax = v3(), ay = v3(), az = v3();
const UP_KNUCKLES = [5, 9, 9, 13, 13] as const;
const fan = [v3(), v3(), v3(), v3()];

export function quatFromAxes(x: Vec3, y: Vec3, z: Vec3, q: Quat): Quat {
  const t = x.x + y.y + z.z;
  if (t > 0) {
    const s = 0.5 / Math.sqrt(t + 1);
    q.w = 0.25 / s; q.x = (y.z - z.y) * s; q.y = (z.x - x.z) * s; q.z = (x.y - y.x) * s;
  } else if (x.x > y.y && x.x > z.z) {
    const s = 2 * Math.sqrt(1 + x.x - y.y - z.z);
    q.w = (y.z - z.y) / s; q.x = 0.25 * s; q.y = (y.x + x.y) / s; q.z = (z.x + x.z) / s;
  } else if (y.y > z.z) {
    const s = 2 * Math.sqrt(1 + y.y - x.x - z.z);
    q.w = (z.x - x.z) / s; q.x = (y.x + x.y) / s; q.y = 0.25 * s; q.z = (z.y + y.z) / s;
  } else {
    const s = 2 * Math.sqrt(1 + z.z - x.x - y.y);
    q.w = (x.y - y.x) / s; q.x = (z.x + x.z) / s; q.y = (z.y + y.z) / s; q.z = 0.25 * s;
  }
  return q;
}

/** p: 21 points in world space (any origin and scale). `out.roll` is read as the previous value. */
export function measure(p: ArrayLike<number>, side: Side, out: HandFeatures): HandFeatures {
  const size = palmSize(p) || 1e-6;

  // Palm frame: y along the fingers, x toward the user's right, z out of the back of the hand.
  ay.x = ay.y = ay.z = 0;
  // Weighted so that a straight upright hand has zero roll: the wrist landmark sits off-centre.
  for (const k of UP_KNUCKLES) { diff(p, 0, k, s0); ay.x += s0.x; ay.y += s0.y; ay.z += s0.z; }
  unit(ay);
  if (side === 'right') diff(p, 5, 17, ax); else diff(p, 17, 5, ax);
  unit(cross(ax, ay, az));
  unit(cross(ay, az, ax));
  quatFromAxes(ax, ay, az, out.rotation);
  out.roll = rollOf(ax, ay, out.roll);

  let curlSum = 0;
  for (let f = 1; f < 5; f++) {
    const base = f * 4 + 1;
    diff(p, 0, base, s0); diff(p, base, base + 1, s1); diff(p, base + 1, base + 2, s2); diff(p, base + 2, base + 3, s3);
    unit(s0);
    // Bend at the knuckle in the palm's plane of flexion only, so fanning the fingers does not read as curling.
    const knuckle = Math.abs(Math.atan2(dot(s1, az), dot(s1, s0)));
    const mid = angle(s1, s2), end = angle(s2, s3);
    const flex = 0.6 * knuckle + mid + 0.6 * end;
    out.curl[f] = invLerp(0.35, 2.85, flex);
    out.flex[f] = knuckle + 0.7 * mid;
    curlSum += out.curl[f];
    out.pinch[f - 1] = tipDistance(p, 4, base + 3) / size;
    out.reach[f - 1] = dist(p, base, base + 3) / ((len(s1) + len(s2) + len(s3)) || 1e-6);
    unit(s1);
    // Finger direction inside the palm plane, for spread.
    const k = dot(s1, az), o = fan[f - 1];
    o.x = s1.x - az.x * k; o.y = s1.y - az.y * k; o.z = s1.z - az.z * k;
  }

  diff(p, 1, 2, s0); diff(p, 2, 3, s1); diff(p, 3, 4, s2);
  const bend = angle(s0, s1) + angle(s1, s2);
  const tuck = dist(p, 4, 17) / (dist(p, 5, 17) || 1e-6);
  out.curl[0] = clamp(0.75 * invLerp(1.75, 0.95, tuck) + 0.45 * invLerp(0.55, 1.6, bend));
  out.flex[0] = bend + 1.1 * invLerp(2.1, 0.9, tuck);
  diff(p, 2, 4, s0);
  out.thumbUp = unit(s0).y;
  out.openness = clamp(1 - (curlSum + out.curl[0] * 0.5) / 4.5);

  let spread = 0, weight = 0;
  for (let i = 0; i < 3; i++) {
    const w = clamp(1.6 - 2 * Math.max(out.curl[i + 1], out.curl[i + 2]));
    if (w > 0) { spread += w * invLerp(0.07, 0.3, angle(fan[i], fan[i + 1])); weight += w; }
  }
  out.spread = weight > 0 ? (spread / weight) * Math.min(1, weight) : 0;
  return out;
}

/** Roll about the view axis. Fingers pointing at the screen have no roll of their own, so the knuckle line takes over there. */
function rollOf(x: Vec3, y: Vec3, prev: number): number {
  const m = Math.hypot(y.x, y.y);
  const wY = clamp((m - 0.25) / 0.35), byFingers = Math.atan2(-y.x, y.y);
  if (wY >= 1) return byFingers;
  let byKnuckles = Math.atan2(x.y, x.x);
  const ref = wY > 0.5 ? byFingers : prev;
  if (Math.cos(byKnuckles - ref) < 0) byKnuckles += Math.PI;
  const s = wY * Math.sin(byFingers) + (1 - wY) * Math.sin(byKnuckles), c = wY * Math.cos(byFingers) + (1 - wY) * Math.cos(byKnuckles);
  return Math.atan2(s, c);
}
