/**
 * An articulated hand in metres. It is deliberately not src/tracking/handModel.ts: the rig must not change when the app does.
 *
 * USER FRAME, used everywhere in the rig: x = the user's right, y = up, z = toward the user (away from the camera).
 * A raised hand has its palm toward the camera (-z) and the fingers up.
 */
import type { Side } from '../../src/core/types';

export type V3 = [number, number, number];
export type Quat = [number, number, number, number]; // x y z w
export interface Shape {
  /** thumb..pinky, 0 straight .. 1 rolled in. Real hands never quite reach either end. */
  curl: number[];
  spread: number;
  /** how far index..pinky have closed onto the thumb, 0..1 */
  touch: number[];
}
export const PALM = [0, 5, 9, 13, 17] as const;
/** mean of the wrist-knuckle bones (index, middle, pinky) of an average adult */
export const PALM_M = 0.09;

// Right hand, palm toward -z, thumb toward -x, wrist at the origin, in palm lengths before scaling.
const MCP = [[-0.24, 0.82, 0], [-0.02, 0.86, 0], [0.17, 0.8, 0], [0.34, 0.7, 0]];
const BONES = [[0.4, 0.24, 0.2], [0.44, 0.28, 0.21], [0.41, 0.26, 0.21], [0.32, 0.19, 0.18]];
const FLEX = [1.4, 1.83, 1.13], FAN = [-1.5, -0.5, 0.5, 1.5];
const CMC = [-0.24, 0.2, -0.1], THUMB = [0.38, 0.32, 0.27];
const T_OPEN = [-0.8, 0.98, -0.19], T_IN = [0.02, 0.6, -0.44];
const RAW = (Math.hypot(0.24, 0.82) + Math.hypot(0.02, 0.86) + Math.hypot(0.34, 0.7)) / 3;
/** centres of two touching fingertips are this far apart (13 mm on an average hand) */
const TOUCH = 0.12;

const p = new Float64Array(63);
const set = (i: number, x: number, y: number, z: number) => { p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z; };
function finger(f: number, curl: number, spread: number, len: number) {
  const m = MCP[f], side = FAN[f] * (0.05 + 0.27 * spread) * (1 - curl * 0.8);
  let x = m[0], y = m[1], z = m[2], a = 0;
  set(5 + f * 4, x, y, z);
  for (let j = 0; j < 3; j++) {
    a += FLEX[j] * curl;
    const l = BONES[f][j] * len, c = Math.cos(a) * l;
    x += Math.sin(side) * c; y += Math.cos(side) * c; z -= Math.sin(a) * l;
    set(6 + f * 4 + j, x, y, z);
  }
}
function thumb(tx: number, ty: number, tz: number, len: number) {
  const L = THUMB.map((l) => l * len), all = L[0] + L[1] + L[2];
  const dx = tx - CMC[0], dy = ty - CMC[1], dz = tz - CMC[2], d = Math.hypot(dx, dy, dz) || 1e-9;
  const bow = 0.55 * Math.sqrt(Math.max(0, all ** 2 - d * d)), along = (-0.9 * dx + 0.3 * dy - 0.3 * dz) / d;
  let bx = -0.9 - (dx / d) * along, by = 0.3 - (dy / d) * along, bz = -0.3 - (dz / d) * along;
  const bl = bow / (Math.hypot(bx, by, bz) || 1e-9); bx *= bl; by *= bl; bz *= bl;
  set(1, CMC[0], CMC[1], CMC[2]);
  set(2, CMC[0] + dx * 0.36 + bx, CMC[1] + dy * 0.36 + by, CMC[2] + dz * 0.36 + bz);
  set(3, CMC[0] + dx * 0.72 + bx * 0.8, CMC[1] + dy * 0.72 + by * 0.8, CMC[2] + dz * 0.72 + bz * 0.8);
  const pull = (from: number, to: number, l: number) => {
    const x = p[to * 3] - p[from * 3], y = p[to * 3 + 1] - p[from * 3 + 1], z = p[to * 3 + 2] - p[from * 3 + 2], k = l / (Math.hypot(x, y, z) || 1e-9);
    set(to, p[from * 3] + x * k, p[from * 3 + 1] + y * k, p[from * 3 + 2] + z * k);
  };
  for (let it = 0; it < 8; it++) {
    set(4, tx, ty, tz); pull(4, 3, L[2]); pull(3, 2, L[1]);
    set(1, CMC[0], CMC[1], CMC[2]); pull(1, 2, L[0]); pull(2, 3, L[1]); pull(3, 4, L[2]);
  }
}
/** finger bend at which its tip comes within reach of the thumb; found once per finger and length */
const meets = new Map<number, number>();
function meetAt(f: number, len: number, thumbLen: number): number {
  const key = f + 10 * Math.round(len * 100) + 10000 * Math.round(thumbLen * 100);
  let c = meets.get(key);
  if (c === undefined) {
    const reach = (THUMB[0] + THUMB[1] + THUMB[2]) * thumbLen * 0.96, tip = (8 + f * 4) * 3;
    for (c = 0.3; c < 0.85; c += 0.02) { finger(f, c, 0.12, len); if (Math.hypot(p[tip] - CMC[0], p[tip + 1] - CMC[1], p[tip + 2] - CMC[2]) < reach) break; }
    meets.set(key, c);
  }
  return c;
}

/** 63 values: the joints relative to the palm centre, not yet turned, in metres. */
export function articulate(side: Side, s: Shape, size: number, fingerLen: number, out: Float64Array): Float64Array {
  set(0, 0, 0, 0);
  let k = 0;
  for (let f = 1; f < 4; f++) if (s.touch[f] > s.touch[k]) k = f;
  const t = Math.max(0, s.touch[k]);
  const spread = s.spread * (1 - 0.6 * t);
  for (let f = 0; f < 4; f++) finger(f, s.curl[f + 1], spread, fingerLen);
  const tc = s.curl[0];
  let tx = T_OPEN[0] + (T_IN[0] - T_OPEN[0]) * tc, ty = T_OPEN[1] + (T_IN[1] - T_OPEN[1]) * tc, tz = T_OPEN[2] + (T_IN[2] - T_OPEN[2]) * tc - 0.25 * Math.sin(Math.PI * tc);
  if (t > 0) {
    const c = meetAt(k, fingerLen, fingerLen), tip = (8 + k * 4) * 3;
    finger(k, c, spread * 0.3, fingerLen);
    let dx = CMC[0] - p[tip], dy = CMC[1] - p[tip + 1], dz = CMC[2] - p[tip + 2];
    const l = TOUCH / Math.hypot(dx, dy, dz); dx = p[tip] + dx * l; dy = p[tip + 1] + dy * l; dz = p[tip + 2] + dz * l;
    finger(k, s.curl[k + 1] + (c - s.curl[k + 1]) * t, spread, fingerLen);
    tx += (dx - tx) * t; ty += (dy - ty) * t; tz += (dz - tz) * t;
  }
  thumb(tx, ty, tz, fingerLen);
  let cx = 0, cy = 0, cz = 0;
  for (const i of PALM) { cx += p[i * 3] / 5; cy += p[i * 3 + 1] / 5; cz += p[i * 3 + 2] / 5; }
  const m = (PALM_M * size) / RAW, mx = side === 'right' ? m : -m;
  for (let i = 0; i < 21; i++) { out[i * 3] = (p[i * 3] - cx) * mx; out[i * 3 + 1] = (p[i * 3 + 1] - cy) * m; out[i * 3 + 2] = (p[i * 3 + 2] - cz) * m; }
  return out;
}

/** Turns about the user's own axes. pitch: + leans the fingertips toward the user; yaw: + turns the hand
 *  counter-clockwise seen from above; roll: + counter-clockwise as the user sees it. Applied pitch, yaw, roll. */
export function euler(pitch: number, yaw: number, roll: number): Quat {
  const cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cz = Math.cos(roll / 2), sz = Math.sin(roll / 2);
  return [sx * cy * cz - cx * sy * sz, cx * sy * cz + sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz];
}
export function turn(q: Quat, x: number, y: number, z: number, o: V3): V3 {
  const ux = q[1] * z - q[2] * y + q[3] * x, uy = q[2] * x - q[0] * z + q[3] * y, uz = q[0] * y - q[1] * x + q[3] * z;
  o[0] = x + 2 * (q[1] * uz - q[2] * uy); o[1] = y + 2 * (q[2] * ux - q[0] * uz); o[2] = z + 2 * (q[0] * uy - q[1] * ux);
  return o;
}
