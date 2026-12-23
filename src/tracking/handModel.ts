/** Kinematic hand used by the simulator and the tests: joint angles in, 21 plausible landmarks out. */
import type { Quat, Side, Vec3 } from '../core/types';
import { PALM_POINTS, PALM_SIZE } from './handGeometry';

export interface HandPose {
  /** Palm centre, world space. */
  palm: Vec3;
  /** thumb..pinky, 0 straight .. 1 curled. Default all 0. */
  curl?: [number, number, number, number, number] | number[];
  /** 0..1, default 0.4 */
  spread?: number;
  /** Radians, right-handed about +z (counter-clockwise on screen), +y and +x, applied as Rz * Ry * Rx. */
  roll?: number; yaw?: number; pitch?: number;
  /** 0 none, 1 index .. 4 pinky. Bends that finger and the thumb until the tips touch. */
  pinch?: 0 | 1 | 2 | 3 | 4;
}

// Right hand, palm toward -z, fingers +y, thumb toward -x, wrist at the origin.
const MCP = [[-0.24, 0.82, 0], [-0.02, 0.86, 0], [0.17, 0.8, 0], [0.34, 0.7, 0]];
const BONES = [[0.4, 0.24, 0.2], [0.44, 0.28, 0.21], [0.41, 0.26, 0.21], [0.32, 0.19, 0.18]];
const FLEX = [1.4, 1.83, 1.13];
const FAN = [-1.5, -0.5, 0.5, 1.5];
const CMC = [-0.24, 0.2, -0.1];
const THUMB = [0.38, 0.32, 0.27];
const THUMB_OPEN = [-0.8, 0.98, -0.19], THUMB_CURLED = [0.02, 0.6, -0.44];
const RAW_PALM = (Math.hypot(0.24, 0.82) + Math.hypot(0.02, 0.86) + Math.hypot(0.34, 0.7)) / 3;
const SCALE = PALM_SIZE / RAW_PALM;
const TOUCH = 0.12, THUMB_REACH = 0.93;

const p = new Float64Array(63);
const set = (i: number, x: number, y: number, z: number) => { p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z; };

function finger(f: number, curl: number, spread: number) {
  const base = 5 + f * 4, m = MCP[f];
  let x = m[0], y = m[1], z = m[2], a = 0;
  const side = FAN[f] * (0.05 + 0.27 * spread) * (1 - curl * 0.8);
  set(base, x, y, z);
  for (let j = 0; j < 3; j++) {
    a += FLEX[j] * curl;
    const l = BONES[f][j], c = Math.cos(a) * l;
    x += Math.sin(side) * c; y += Math.cos(side) * c; z -= Math.sin(a) * l;
    set(base + 1 + j, x, y, z);
  }
}

/** Solve the thumb chain so its tip reaches t (FABRIK from a naturally bent start). */
function thumb(tx: number, ty: number, tz: number) {
  const c = CMC;
  set(1, c[0], c[1], c[2]);
  // Start on the line to the target, bowed outward by the slack in the chain, so both joints share the bend.
  const dx = tx - c[0], dy = ty - c[1], dz = tz - c[2], d = Math.hypot(dx, dy, dz) || 1e-9;
  const bow = 0.55 * Math.sqrt(Math.max(0, 0.97 ** 2 - d * d));
  const along = (-0.9 * dx + 0.3 * dy - 0.3 * dz) / d;
  let bx = -0.9 - (dx / d) * along, by = 0.3 - (dy / d) * along, bz = -0.3 - (dz / d) * along;
  const bl = bow / (Math.hypot(bx, by, bz) || 1e-9);
  bx *= bl; by *= bl; bz *= bl;
  set(2, c[0] + dx * 0.36 + bx, c[1] + dy * 0.36 + by, c[2] + dz * 0.36 + bz);
  set(3, c[0] + dx * 0.72 + bx * 0.8, c[1] + dy * 0.72 + by * 0.8, c[2] + dz * 0.72 + bz * 0.8);
  const pull = (from: number, to: number, l: number) => {
    const x = p[to * 3] - p[from * 3], y = p[to * 3 + 1] - p[from * 3 + 1], z = p[to * 3 + 2] - p[from * 3 + 2];
    const k = l / (Math.hypot(x, y, z) || 1e-9);
    set(to, p[from * 3] + x * k, p[from * 3 + 1] + y * k, p[from * 3 + 2] + z * k);
  };
  for (let it = 0; it < 12; it++) {
    set(4, tx, ty, tz);
    pull(4, 3, THUMB[2]); pull(3, 2, THUMB[1]);
    set(1, c[0], c[1], c[2]);
    pull(1, 2, THUMB[0]); pull(2, 3, THUMB[1]); pull(3, 4, THUMB[2]);
  }
}

/** Writes 63 world-space values to `out`. pinchAmount 0..1 closes the pinch gradually. */
export function synthesizeHand(side: Side, pose: HandPose, out: Float64Array, pinchAmount = 1): Float64Array {
  const curl = pose.curl ?? [0, 0, 0, 0, 0], spread = pose.spread ?? 0.4, k = pose.pinch ?? 0;
  set(0, 0, 0, 0);
  for (let f = 0; f < 4; f++) finger(f, curl[f + 1] ?? 0, spread);
  const tc = curl[0] ?? 0;
  let tx = THUMB_OPEN[0] + (THUMB_CURLED[0] - THUMB_OPEN[0]) * tc;
  let ty = THUMB_OPEN[1] + (THUMB_CURLED[1] - THUMB_OPEN[1]) * tc;
  // Swing the tip in front of the palm instead of through it.
  let tz = THUMB_OPEN[2] + (THUMB_CURLED[2] - THUMB_OPEN[2]) * tc - 0.25 * Math.sin(Math.PI * tc);
  if (k > 0 && pinchAmount > 0) {
    const f = k - 1, tip = (8 + f * 4) * 3, start = curl[k] ?? 0;
    let c = 0.4;
    for (; c < 0.8; c += 0.02) {
      finger(f, c, spread * 0.3);
      if (Math.hypot(p[tip] - CMC[0], p[tip + 1] - CMC[1], p[tip + 2] - CMC[2]) < THUMB_REACH) break;
    }
    finger(f, start + (c - start) * pinchAmount, spread * (1 - 0.7 * pinchAmount));
    let dx = CMC[0] - p[tip], dy = CMC[1] - p[tip + 1], dz = CMC[2] - p[tip + 2];
    const l = TOUCH / Math.hypot(dx, dy, dz);
    dx = p[tip] + dx * l; dy = p[tip + 1] + dy * l; dz = p[tip + 2] + dz * l;
    tx += (dx - tx) * pinchAmount; ty += (dy - ty) * pinchAmount; tz += (dz - tz) * pinchAmount;
  }
  thumb(tx, ty, tz);

  let cx = 0, cy = 0, cz = 0;
  for (const i of PALM_POINTS) { cx += p[i * 3] / 5; cy += p[i * 3 + 1] / 5; cz += p[i * 3 + 2] / 5; }
  const mirror = side === 'right' ? 1 : -1;
  const q = eulerQuat(pose.pitch ?? 0, pose.yaw ?? 0, pose.roll ?? 0);
  for (let i = 0; i < 21; i++) {
    const x = (p[i * 3] - cx) * SCALE * mirror, y = (p[i * 3 + 1] - cy) * SCALE, z = (p[i * 3 + 2] - cz) * SCALE;
    const ux = q.y * z - q.z * y + q.w * x, uy = q.z * x - q.x * z + q.w * y, uz = q.x * y - q.y * x + q.w * z;
    out[i * 3] = pose.palm.x + x + 2 * (q.y * uz - q.z * uy);
    out[i * 3 + 1] = pose.palm.y + y + 2 * (q.z * ux - q.x * uz);
    out[i * 3 + 2] = pose.palm.z + z + 2 * (q.x * uy - q.y * ux);
  }
  return out;
}

/** Where thumb and index of such a hand meet, from its palm. */
export function meetingPoint(side: Side, pose: Partial<HandPose> = {}): Vec3 {
  const p = synthesizeHand(side, { ...pose, palm: { x: 0, y: 0, z: 0 }, pinch: 1 }, new Float64Array(63));
  return { x: (p[12] + p[24]) / 2, y: (p[13] + p[25]) / 2, z: (p[14] + p[26]) / 2 };
}

/** Rz * Ry * Rx */
export function eulerQuat(x: number, y: number, z: number): Quat {
  const cx = Math.cos(x / 2), sx = Math.sin(x / 2), cy = Math.cos(y / 2), sy = Math.sin(y / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2);
  return {
    x: sx * cy * cz - cx * sy * sz, y: cx * sy * cz + sx * cy * sz,
    z: cx * cy * sz - sx * sy * cz, w: cx * cy * cz + sx * sy * sz,
  };
}
