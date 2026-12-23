import { clamp, damp, invLerp, lerp } from '../core/math';
import { NEUTRAL_EYE } from '../core/projection';
import type { HeadState, ScreenInfo, Vec3 } from '../core/types';
import { Glide, Lead, OneEuro, OutlierGate } from './filters';
import type { RawFace } from './protocol';

const HOLD_S = 0.5;
/** MediaPipe fits its canonical face with a fixed virtual camera of this vertical field of view. */
const MATRIX_FOV = (63 * Math.PI) / 180;
const IRIS_MM = 11.7;

export interface HeadPose { eye: Vec3; yaw: number; pitch: number; roll: number }

/** Eye midpoint relative to the screen centre in units of 10 cm, plus head angles, from one face result. */
export class FaceGeometry {
  /** iris-based distance / model distance, learned slowly: corrects for faces larger or smaller than average */
  private scale = 1;
  private samples = 0;
  reset() { this.scale = 1; this.samples = 0; }

  solve(f: RawFace, width: number, height: number, fovDeg: number, screen: ScreenInfo, out: HeadPose): HeadPose {
    const focal = width / 2 / Math.tan((fovDeg * Math.PI) / 360);
    const m = f.matrix, im = f.image;
    // The matrix describes the head centre; the eyes sit a few cm nearer. Canonical eye midpoint, in cm.
    const ex = 0, ey = 2.6, ez = 3.3;
    const tz = -(m[2] * ex + m[6] * ey + m[10] * ez + m[14]);
    const byFace = (tz * focal) / (height / 2 / Math.tan(MATRIX_FOV / 2)) / 10;

    const fwdX = m[8], fwdY = m[9], fwdZ = m[10], n = Math.hypot(fwdX, fwdY, fwdZ) || 1;
    out.yaw = Math.atan2(-fwdX, fwdZ);
    out.pitch = Math.asin(clamp(fwdY / n, -1, 1));
    out.roll = Math.atan2(m[4], m[5]);

    const eyesOpen = f.blinkLeft < 0.35 && f.blinkRight < 0.35;
    if (eyesOpen && Math.abs(out.yaw) < 0.35 && Math.abs(out.pitch) < 0.35) {
      const px = (irisWidth(im, 4, width, height) + irisWidth(im, 9, width, height)) / 2;
      // Below ~9 px across, the iris is too coarse to teach us anything.
      if (px > 9) {
        const ratio = clamp((IRIS_MM / 100) * focal / px / byFace, 0.8, 1.25);
        this.samples = Math.min(this.samples + 1, 240);
        this.scale += (ratio - this.scale) / (this.samples + 8);
      }
    }
    const z = clamp(byFace * this.scale, 2, 18);
    // Eye corners rather than irises, which wander with the gaze.
    const u = (im[0] + im[2] + im[4] + im[6]) / 4, v = (im[1] + im[3] + im[5] + im[7]) / 4;
    out.eye.x = (-(u - 0.5) * width * z) / focal;
    out.eye.y = (-(v - 0.5) * height * z) / focal + screen.height / 2;
    out.eye.z = z;
    return out;
  }
}
/** Horizontal iris diameter in px; the vertical one is cut by the eyelids. */
function irisWidth(im: Float32Array, centre: number, w: number, h: number) {
  const a = (centre + 1) * 2, b = (centre + 3) * 2;
  return Math.hypot((im[a] - im[b]) * w, (im[a + 1] - im[b + 1]) * h);
}

export const createHeadState = (): HeadState => ({
  present: false, eye: { ...NEUTRAL_EYE }, yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, smile: 0, browRaise: 0, blink: false,
});

/** What the 3D calibration needs: the head as measured, not the smoothed, predicted, flipped and faded one in HeadState. */
export interface HeadReading {
  /** a face was seen within the last half second */
  seen: boolean;
  /** goes up with every face result */
  count: number;
  /** Latest measured eye position in units of 10 cm. x: the user's right, y: up, z: distance from the screen; (0, 0, 6) is
   *  straight on (see Tracker.recenter). Settings.headFlip does not change it. */
  eye: Vec3;
  /** The same from the camera's place, before anybody chose what counts as straight on. */
  absolute: Vec3;
  /** ms from the head's movement to the picture that follows it, prediction included; the screen's own delay is not */
  lagMs: number;
  /** face results per second */
  fps: number;
  /** 0..1: how much of the effect is shown. Goes to 0 while the picture would come so late that it seems to move against the head. */
  strength: number;
}
/** The effect fades out above the first lag and comes back below the second (ms), so that it does not flicker in between. */
const TOO_LATE = 180, IN_TIME = 160;
/** Seconds for which the speed of a head predicts anything. */
const TRUST = 0.14;
/** Corrections are blended in over this share of the time between two results, or this many seconds: slower ones would add to the delay. */
const BLEND = 0.8, BLEND_MAX = 0.045;

export class HeadChannel {
  readonly state = createHeadState();
  readonly reading: HeadReading = { seen: false, count: 0, eye: { ...NEUTRAL_EYE }, absolute: { ...NEUTRAL_EYE }, lagMs: 0, fps: 0, strength: 1 };
  private readonly geometry = new FaceGeometry();
  private readonly pose: HeadPose = { eye: { ...NEUTRAL_EYE }, yaw: 0, pitch: 0, roll: 0 };
  private readonly xy = new Lead(2, 0.3, 0.025, 0.25, 0.5);
  private readonly z = new Lead(1, 0.5, 0.12, 0.8, 4);
  private readonly angles = new OneEuro(3, 3, 1.5, 2);
  private readonly gate = new OutlierGate(3, 1.2);
  private readonly glide = new Glide(3);
  private readonly raw = new Float64Array(3);
  private readonly ang = new Float64Array(3);
  private readonly goal = new Float64Array(3);
  /** what is left of the difference to the expected course: place and speed */
  private readonly err = new Float64Array(3);
  private readonly slip = new Float64Array(3);
  private readonly speed = new Float64Array(3);
  private readonly was = new Float64Array(3);
  private readonly next = new Float64Array(3);
  private readonly expr = new Float64Array(3);
  /** Raw eye position that counts as neutral. Null: trust the measured position. */
  private origin: Vec3 | null = null;
  private settled = 0; private deciding = false;
  private lastT = -1; private since = Infinity; private rejoin = 1;
  /** seconds between two results, and mean age of what is known about the head while it is drawn */
  private every = 0; private age = 0; private fresh = false; private late = false;
  private flip = 1;
  /** Real scale: the drawn eye is as far from the screen as the measured one, not 60 cm with the changes added. */
  private locked = false; private focal = 0;
  private blinkClosed = false; private blinkEdge = false; private seen = false;

  /** Until the user recentres, take the first steady second in front of the camera as straight-on. Otherwise everyone
   *  would start by looking into the room from above, because the camera sits on top of the screen. */
  autoCenter = false;

  constructor(private readonly direct: boolean) {}
  /** Another camera means another viewpoint: forget the neutral pose. */
  forgetOrigin() { this.origin = null; this.settled = 0; }
  configure(smoothing: number, flip = false, locked = false, fovDeg = 70) {
    const focal = 1 / Math.tan((fovDeg * Math.PI) / 360), k = this.focal ? focal / this.focal : 1;
    this.focal = focal;
    // Another view angle scales every distance, those already measured as well.
    if (!this.direct && Math.abs(k - 1) > 1e-6) { if (this.origin) this.origin.z *= k; this.raw[2] *= k; this.reading.absolute.z *= k; this.z.x[0] *= k; this.z.v[0] *= k; this.gate.reset(); this.rejoin = 0; }
    if (locked !== this.locked) { this.locked = locked; if (!this.direct) this.rejoin = 0; }
    this.xy.calm = lerp(0.18, 0.42, smoothing); this.z.calm = lerp(0.35, 0.7, smoothing);
    const f = flip ? -1 : 1;
    if (f !== this.flip) { this.flip = f; if (!this.direct) this.rejoin = 0; }
  }
  /** The same head in other coordinates: `up` higher, and with left and right swapped when `turned`. */
  reframe(up: number, turned: boolean) {
    if (this.direct) return;
    const k = turned ? -1 : 1, { origin: o, raw, xy } = this, a = this.reading.absolute;
    if (o) { o.x *= k; o.y += up; }
    raw[0] *= k; raw[1] += up; a.x *= k; a.y += up; xy.x[0] *= k; xy.x[1] += up; xy.v[0] *= k;
    this.gate.reset(); this.rejoin = 0;
  }
  reset() { this.lastT = -1; this.since = Infinity; this.seen = false; this.every = this.age = 0; this.late = false; this.geometry.reset(); }

  pushFace(f: RawFace | null, width: number, height: number, fov: number, screen: ScreenInfo, t: number) {
    if (!f) return;
    this.geometry.solve(f, width, height, fov, screen, this.pose);
    this.push(this.pose, t);
    this.expr[0] = invLerp(0.03, 0.7, f.jawOpen); this.expr[1] = clamp(f.smile); this.expr[2] = clamp(f.browRaise);
    const closed = Math.min(f.blinkLeft, f.blinkRight);
    if (!this.blinkClosed && closed > 0.5) { this.blinkClosed = true; this.blinkEdge = true; }
    else if (this.blinkClosed && closed < 0.3) this.blinkClosed = false;
  }

  /** t: capture time on the clock that update() is given */
  push(p: HeadPose, t: number) {
    const gap = this.lastT < 0 ? 9 : (t - this.lastT) / 1000, { raw, ang, reading: r } = this;
    raw[0] = p.eye.x; raw[1] = p.eye.y; raw[2] = p.eye.z; ang[0] = p.yaw; ang[1] = p.pitch; ang[2] = p.roll;
    this.lastT = t; this.since = 0; this.seen = true;
    r.count++; r.absolute.x = raw[0]; r.absolute.y = raw[1]; r.absolute.z = raw[2];
    if (this.direct) { this.glide.snap(ang); return; }
    this.every = gap > 0.6 ? this.every : this.every ? this.every + (gap - this.every) * 0.15 : gap;
    if (gap > 0.6) { this.xy.reset(); this.z.reset(); this.angles.reset(); this.gate.reset(); this.rejoin = 0; }
    const dt = Math.max(0.001, Math.min(gap, 0.6));
    if (!this.gate.accept(raw, dt)) return;
    this.xy.push(raw, dt); this.z.push(raw.subarray(2), dt);
    this.glide.push(this.angles.step(ang, dt), dt);
    this.fresh = true;
    if (!this.autoCenter || this.origin) return;
    const { x } = this.xy, still = Math.hypot(raw[0] - x[0], raw[1] - x[1]) < 0.25 && Math.abs(p.yaw) < 0.5;
    this.settled = still ? this.settled + Math.min(dt, 0.1) : 0;
    // Stay at neutral while deciding, then continue from there without a jump.
    this.deciding = this.settled < 0.8;
    if (!this.deciding) { this.origin = { x: x[0], y: x[1], z: this.z.x[0] }; if (this.locked) this.rejoin = 0; }
  }

  /** Where the eye is drawn when the head is straight on, or nobody is there. */
  private get home() { return this.locked && !this.direct && this.origin ? this.origin.z : NEUTRAL_EYE.z; }
  /** Distance of the eyes from the camera in units of 10 cm, 0 when unknown. */
  get measuredDistance() { return this.seen ? this.pose.eye.z : 0; }

  /** The current measured position becomes the straight-on view; the picture glides there. */
  recenter() {
    if (!this.seen || this.since > HOLD_S) return;
    const { raw, xy, z } = this;
    this.origin = this.direct ? { x: raw[0], y: raw[1], z: raw[2] } : { x: xy.x[0], y: xy.x[1], z: z.x[0] };
    this.deciding = false;
    if (!this.direct) this.rejoin = 0;
  }
  setExpression(mouthOpen: number, smile: number, browRaise: number) { this.expr[0] = mouthOpen; this.expr[1] = smile; this.expr[2] = browRaise; }
  triggerBlink() { this.blinkEdge = true; }

  /** The expected place `h` seconds after the last result, relative to straight on. Nobody can say how a head moves on for longer than half a second. */
  private course(h: number, out: Float64Array) {
    h = clamp(h, 0, 0.5);
    const o = this.origin ?? NEUTRAL_EYE, p = this.xy.at(h, TRUST);
    out[0] = p[0] - o.x; out[1] = p[1] - o.y; out[2] = this.z.at(h, TRUST / 2)[0] - o.z;
  }
  /** The head by now, relative to straight on. What a new result changes is blended in, place and speed without a jump. */
  private predict(dt: number, now: number): Float64Array {
    const { goal, err, slip, speed, was, raw, origin: o } = this;
    if (this.deciding) { speed.fill(0); return goal.fill(0); }
    if (this.direct) { goal[0] = raw[0] - (o?.x ?? 0); goal[1] = raw[1] - (o?.y ?? 0); goal[2] = raw[2] - (o ?? NEUTRAL_EYE).z; return goal; }
    if (!(dt > 0)) return goal;
    const h = (now - this.lastT) / 1000, w = 2 / clamp(this.every * BLEND, 0.012, BLEND_MAX), k = Math.exp(-w * dt);
    this.course(h - dt, was);
    if (this.fresh) for (let i = 0; i < 3; i++) err[i] = goal[i] - was[i];
    const { next } = this;
    this.course(h, next);
    for (let i = 0; i < 3; i++) {
      if (this.fresh) slip[i] = speed[i] - (next[i] - was[i]) / dt;
      const c = slip[i] + w * err[i];
      err[i] = (err[i] + c * dt) * k; slip[i] = (slip[i] - w * c * dt) * k;
      speed[i] = (next[i] + err[i] - goal[i]) / dt; goal[i] = next[i] + err[i];
    }
    this.fresh = false;
    return goal;
  }
  /** How late the picture is, and whether it is better not to show the effect at all. */
  private judge(dt: number, now: number) {
    const r = this.reading, o = this.origin;
    r.seen = this.state.present; r.fps = r.seen && this.every > 0 ? 1 / this.every : 0;
    r.eye.x = r.absolute.x - (o ? o.x - NEUTRAL_EYE.x : 0); r.eye.y = r.absolute.y - (o ? o.y - NEUTRAL_EYE.y : 0); r.eye.z = r.absolute.z - (o ? o.z - NEUTRAL_EYE.z : 0);
    if (this.direct || !r.seen) return;
    const age = clamp((now - this.lastT) / 1000, 0, 1);
    this.age = this.age ? this.age + (age - this.age) * damp(2, dt) : age;
    r.lagMs = 1000 * (this.age - TRUST * (1 - Math.exp(-this.age / TRUST)) + 0.5 * this.every);
    if (r.lagMs > TOO_LATE) this.late = true; else if (r.lagMs < IN_TIME) this.late = false;
    // About a second, so that nothing is seen but a picture that comes to rest.
    r.strength = clamp(r.strength + (this.late ? -dt : dt) / 1.2);
  }

  update(dt: number, now: number) {
    const s = this.state;
    this.since += dt;
    s.present = this.seen && this.since <= HOLD_S;
    s.blink = s.present && this.blinkEdge;
    this.blinkEdge = false;
    this.judge(dt, now);
    const k = this.direct ? 1 : damp(22, dt);
    if (s.present) {
      const p = this.predict(dt, now), o = this.glide.step(dt), show = smooth(this.reading.strength), side = show * this.flip;
      // After a loss or a recentre, blend back in over about half a second instead of jumping.
      this.rejoin = Math.min(1, this.rejoin + dt * 1.8);
      const j = this.direct || this.rejoin >= 1 ? 1 : damp(4 + 30 * this.rejoin ** 2, dt);
      s.eye.x += (NEUTRAL_EYE.x + p[0] * side - s.eye.x) * j; s.eye.y += (NEUTRAL_EYE.y + p[1] * side - s.eye.y) * j; s.eye.z += (this.home + p[2] * show - s.eye.z) * j;
      s.yaw += (o[0] - s.yaw) * j; s.pitch += (o[1] - s.pitch) * j; s.roll += (o[2] - s.roll) * j;
      s.mouthOpen += (this.expr[0] - s.mouthOpen) * k;
      s.smile += (this.expr[1] - s.smile) * k;
      s.browRaise += (this.expr[2] - s.browRaise) * k;
      return;
    }
    const e = damp(1.8, dt);
    s.eye.x += (NEUTRAL_EYE.x - s.eye.x) * e; s.eye.y += (NEUTRAL_EYE.y - s.eye.y) * e; s.eye.z += (this.home - s.eye.z) * e;
    s.yaw -= s.yaw * e; s.pitch -= s.pitch * e; s.roll -= s.roll * e;
    s.mouthOpen -= s.mouthOpen * e; s.smile -= s.smile * e; s.browRaise -= s.browRaise * e;
  }
}
const smooth = (x: number) => x * x * (3 - 2 * x);
