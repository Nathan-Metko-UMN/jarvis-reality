import { clamp, damp, invLerp } from '../core/math';
import type { ArmState, Side, Vec3 } from '../core/types';
import type { RawPose } from './protocol';

const GRACE_S = 0.4;
/** Average upper arm and forearm (elbow to wrist), metres. */
const UPPER = 0.29, FORE = 0.26, SHOULDERS = 0.36;

export const createArmState = (side: Side): ArmState => {
  const x = side === 'right' ? 1 : -1;
  return {
    present: false, extension: 0.5, raise: -0.5, elbow: Math.PI / 2,
    joints: [{ x: 0.5 + x * 0.15, y: 0.7, z: 0 }, { x: 0.5 + x * 0.22, y: 0.95, z: 0 }, { x: 0.5 + x * 0.2, y: 0.6, z: 0 }],
  };
};

/** Where the hand tracker sees this wrist: normalised raw image position and distance from the camera (m). */
export interface WristHint { x: number; y: number; distance: number; t: number }

const S: Vec3 = { x: 0, y: 0, z: 0 }, E: Vec3 = { x: 0, y: 0, z: 0 }, W: Vec3 = { x: 0, y: 0, z: 0 };
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export class ArmChannel {
  readonly state: ArmState;
  private readonly target: ArmState;
  private since = Infinity;
  private seen = false;
  constructor(readonly side: Side, private readonly direct: boolean) {
    this.state = createArmState(side);
    this.target = createArmState(side);
  }
  reset() { this.since = Infinity; this.seen = false; }

  /** headDistance: metres from the camera, used to place the shoulders in depth. */
  pushPose(p: RawPose | null, width: number, height: number, hint: WristHint | null, headDistance: number) {
    if (!p) return;
    const o = this.side === 'left' ? 0 : 1, sh = o, el = 2 + o, wr = 4 + o;
    const vis = (i: number) => p.image[i * 3 + 2];
    const inFrame = (i: number) => {
      const x = p.image[i * 3], y = p.image[i * 3 + 1];
      return x > -0.02 && x < 1.02 && y > -0.02 && y < 1.02;
    };
    const wristOk = vis(wr) > 0.6 && inFrame(wr), elbowOk = vis(el) > 0.5;
    if (vis(sh) < 0.6 || !(hint || (wristOk && elbowOk))) return;

    const read = (i: number, out: Vec3) => { out.x = p.world[i * 3]; out.y = p.world[i * 3 + 1]; out.z = p.world[i * 3 + 2]; };
    read(sh, S); read(el, E); read(wr, W);
    const joints = this.target.joints;
    const place = (i: number, j: Vec3) => { j.x = 1 - p.image[i * 3]; j.y = p.image[i * 3 + 1]; };
    place(sh, joints[0]); place(el, joints[1]); place(wr, joints[2]);

    if (hint) {
      // The hand model sees the wrist better than the pose model does: rebuild it relative to the shoulder.
      const dx = (p.image[0] - p.image[3]) * width, dy = (p.image[1] - p.image[4]) * height;
      const shoulderPx = Math.max(Math.hypot(dx, dy), 0.12 * width), metrePerPx = SHOULDERS / shoulderPx;
      // Rays through the image at the wrist's own depth, seen from a shoulder about 10 cm behind the face.
      const near = clamp(hint.distance / (headDistance + 0.1), 0.25, 1.3);
      const hx = ((hint.x - 0.5) * near - (p.image[sh * 3] - 0.5)) * width * metrePerPx;
      const hy = ((hint.y - 0.5) * near - (p.image[sh * 3 + 1] - 0.5)) * height * metrePerPx;
      const hz = hint.distance - (headDistance + 0.1);
      const trust = wristOk ? 0.5 : 1;
      W.x += (S.x + hx - W.x) * trust; W.y += (S.y + hy - W.y) * trust; W.z += (S.z + hz - W.z) * trust;
      joints[2].x = 1 - hint.x; joints[2].y = hint.y;
    }
    if (!elbowOk) {
      solveElbow();
      // Draw a plausible elbow below the line from shoulder to wrist rather than the model's guess off-screen.
      joints[1].x = (joints[0].x + joints[2].x) / 2 + (this.side === 'right' ? 0.04 : -0.04);
      joints[1].y = Math.max(joints[0].y, joints[2].y) + 0.12;
    }

    const upper = dist3(S, E), fore = dist3(E, W), reach = dist3(S, W);
    const t = this.target;
    t.extension = invLerp(0.2, 0.97, reach / (upper + fore || 1));
    t.elbow = Math.acos(clamp((upper * upper + fore * fore - reach * reach) / (2 * upper * fore || 1), -1, 1));
    // Mostly where the wrist is, steadied by the upper arm when the wrist is close to the shoulder. Image y is down.
    const x = 0.7 * (W.x - S.x) + 0.3 * (E.x - S.x), y = 0.7 * (W.y - S.y) + 0.3 * (E.y - S.y), z = 0.7 * (W.z - S.z) + 0.3 * (E.z - S.z);
    t.raise = Math.asin(clamp(-y / (Math.hypot(x, y, z) || 1), -1, 1)) / (Math.PI / 2);
    this.since = 0; this.seen = true;
  }

  pushDirect(arm: Partial<ArmState> | null) {
    if (!arm) { this.reset(); return; }
    const { joints, present, ...rest } = arm;
    Object.assign(this.target, rest);
    joints?.forEach((j, i) => Object.assign(this.target.joints[i], j));
    this.since = present === false ? Infinity : 0;
    this.seen = present !== false;
  }

  update(dt: number) {
    const s = this.state, t = this.target;
    const was = s.present;
    if (!this.direct) this.since += dt;
    s.present = this.seen && this.since <= GRACE_S;
    if (!s.present) return;
    const k = this.direct || !was ? 1 : damp(12, dt);
    s.extension += (t.extension - s.extension) * k;
    s.raise += (t.raise - s.raise) * k;
    s.elbow += (t.elbow - s.elbow) * k;
    for (let i = 0; i < 3; i++) {
      s.joints[i].x += (t.joints[i].x - s.joints[i].x) * k;
      s.joints[i].y += (t.joints[i].y - s.joints[i].y) * k;
    }
  }
}

/** Two-bone solve with the elbow hanging down, for webcams that cut the elbow off. Uses S and W, writes E. */
function solveElbow() {
  let dx = W.x - S.x, dy = W.y - S.y, dz = W.z - S.z;
  let d = Math.hypot(dx, dy, dz) || 1e-3;
  const max = (UPPER + FORE) * 0.995;
  if (d > max) { const k = max / d; dx *= k; dy *= k; dz *= k; W.x = S.x + dx; W.y = S.y + dy; W.z = S.z + dz; d = max; }
  const a = clamp((UPPER * UPPER - FORE * FORE + d * d) / (2 * d), -UPPER, UPPER), h = Math.sqrt(Math.max(0, UPPER * UPPER - a * a));
  dx /= d; dy /= d; dz /= d;
  // "Down" with the part along the arm removed. An arm hanging straight has no bend to place.
  let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
  const l = Math.hypot(ux, uy, uz) || 1;
  ux /= l; uy /= l; uz /= l;
  E.x = S.x + dx * a + ux * h; E.y = S.y + dy * a + uy * h; E.z = S.z + dz * a + uz * h;
}
