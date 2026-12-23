import { clamp, damp, invLerp } from '../core/math';
import { NEUTRAL_EYE } from '../core/projection';
import type { HeadState, ScreenInfo, Vec3 } from '../core/types';
import { Glide, OneEuro, OutlierGate, tune } from './filters';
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

export class HeadChannel {
  readonly state = createHeadState();
  private readonly geometry = new FaceGeometry();
  private readonly pose: HeadPose = { eye: { ...NEUTRAL_EYE }, yaw: 0, pitch: 0, roll: 0 };
  private readonly eyeXY = new OneEuro(2, 2, 1, 1, 1.5);
  private readonly eyeZ = new OneEuro(1, 1, 0.5, 0.4, 1.5);
  private readonly angles = new OneEuro(3, 3, 1.5, 2);
  private readonly gate = new OutlierGate(3, 1.2);
  private readonly glide = new Glide(6, 32);
  private readonly v = new Float64Array(6);
  private readonly raw = new Float64Array(3);
  private readonly expr = new Float64Array(3);
  /** Raw eye position that counts as neutral. Null: trust the measured position. */
  private origin: Vec3 | null = null;
  private settled = 0;
  private lastT = -1; private since = Infinity; private rejoin = 1;
  private blinkClosed = false; private blinkEdge = false; private seen = false;

  /** Until the user recentres, take the first steady second in front of the camera as straight-on. Otherwise everyone
   *  would start by looking into the room from above, because the camera sits on top of the screen. */
  autoCenter = false;

  constructor(private readonly direct: boolean) {}
  /** Another camera means another viewpoint: forget the neutral pose. */
  forgetOrigin() { this.origin = null; this.settled = 0; }
  configure(smoothing: number) {
    tune(this.eyeXY, smoothing, [2, 1.6], [0.6, 0.6]);
    tune(this.eyeZ, smoothing, [1, 0.7], [0.3, 0.25]);
  }
  reset() { this.lastT = -1; this.since = Infinity; this.seen = false; this.geometry.reset(); }

  pushFace(f: RawFace | null, width: number, height: number, fov: number, screen: ScreenInfo, t: number) {
    if (!f) return;
    this.geometry.solve(f, width, height, fov, screen, this.pose);
    this.push(this.pose, t);
    this.expr[0] = invLerp(0.03, 0.7, f.jawOpen); this.expr[1] = clamp(f.smile); this.expr[2] = clamp(f.browRaise);
    const closed = Math.min(f.blinkLeft, f.blinkRight);
    if (!this.blinkClosed && closed > 0.5) { this.blinkClosed = true; this.blinkEdge = true; }
    else if (this.blinkClosed && closed < 0.3) this.blinkClosed = false;
  }

  push(p: HeadPose, t: number) {
    const gap = this.lastT < 0 ? 9 : (t - this.lastT) / 1000;
    const { raw, v } = this;
    raw[0] = p.eye.x; raw[1] = p.eye.y; raw[2] = p.eye.z;
    this.lastT = t;
    if (this.direct) {
      this.toView(raw, v); v[3] = p.yaw; v[4] = p.pitch; v[5] = p.roll;
      this.glide.snap(v);
      this.since = 0; this.seen = true;
      return;
    }
    if (gap > 0.6) { this.eyeXY.reset(); this.eyeZ.reset(); this.angles.reset(); this.gate.reset(); this.rejoin = 0; }
    this.since = 0; this.seen = true;
    const dt = Math.max(0.001, Math.min(gap, 0.6));
    if (!this.gate.accept(raw, dt)) return;
    const xy = this.eyeXY.step(raw, dt), z = this.eyeZ.step(raw.subarray(2), dt);
    if (this.autoCenter && !this.origin) {
      const still = Math.hypot(raw[0] - xy[0], raw[1] - xy[1]) < 0.25 && Math.abs(p.yaw) < 0.5;
      this.settled = still ? this.settled + Math.min(dt, 0.1) : 0;
      // Stay at neutral while deciding, then continue from there without a jump.
      if (this.settled < 0.8) { raw[0] = NEUTRAL_EYE.x; raw[1] = NEUTRAL_EYE.y; raw[2] = NEUTRAL_EYE.z; v.set(raw); v[3] = p.yaw; v[4] = p.pitch; v[5] = p.roll; this.glide.push(v, dt); return; }
      this.origin = { x: xy[0], y: xy[1], z: z[0] };
    }
    v[0] = xy[0]; v[1] = xy[1]; v[2] = z[0];
    this.toView(v, v);
    v[3] = p.yaw; v[4] = p.pitch; v[5] = p.roll;
    const a = this.angles.step(v.subarray(3), dt);
    v[3] = a[0]; v[4] = a[1]; v[5] = a[2];
    this.glide.push(v, dt);
  }
  private toView(src: ArrayLike<number>, out: Float64Array) {
    const o = this.origin;
    out[0] = src[0] - (o ? o.x - NEUTRAL_EYE.x : 0);
    out[1] = src[1] - (o ? o.y - NEUTRAL_EYE.y : 0);
    out[2] = src[2] - (o ? o.z - NEUTRAL_EYE.z : 0);
  }

  /** Distance of the eyes from the camera in units of 10 cm, 0 when unknown. */
  get measuredDistance() { return this.seen ? this.pose.eye.z : 0; }

  /** The current measured position becomes the straight-on view; the picture glides there. */
  recenter() {
    if (!this.seen || this.since > HOLD_S) return;
    const src = this.direct ? this.raw : null;
    this.origin = src ? { x: src[0], y: src[1], z: src[2] } : { x: this.eyeXY.x[0], y: this.eyeXY.x[1], z: this.eyeZ.x[0] };
    if (this.direct) { this.toView(this.raw, this.v); this.glide.snap(this.v); }
    else this.rejoin = 0;
  }
  setExpression(mouthOpen: number, smile: number, browRaise: number) { this.expr[0] = mouthOpen; this.expr[1] = smile; this.expr[2] = browRaise; }
  triggerBlink() { this.blinkEdge = true; }

  update(dt: number) {
    const s = this.state;
    this.since += dt;
    s.present = this.seen && this.since <= HOLD_S;
    s.blink = s.present && this.blinkEdge;
    this.blinkEdge = false;
    const k = this.direct ? 1 : damp(22, dt);
    if (s.present) {
      const o = this.glide.step(dt, 0.025);
      // After a loss or a recentre, blend back in over about half a second instead of jumping.
      this.rejoin = Math.min(1, this.rejoin + dt * 1.8);
      const j = this.direct || this.rejoin >= 1 ? 1 : damp(4 + 30 * this.rejoin ** 2, dt);
      s.eye.x += (o[0] - s.eye.x) * j; s.eye.y += (o[1] - s.eye.y) * j; s.eye.z += (o[2] - s.eye.z) * j;
      s.yaw += (o[3] - s.yaw) * j; s.pitch += (o[4] - s.pitch) * j; s.roll += (o[5] - s.roll) * j;
      s.mouthOpen += (this.expr[0] - s.mouthOpen) * k;
      s.smile += (this.expr[1] - s.smile) * k;
      s.browRaise += (this.expr[2] - s.browRaise) * k;
      return;
    }
    const e = damp(1.8, dt);
    s.eye.x += (NEUTRAL_EYE.x - s.eye.x) * e; s.eye.y += (NEUTRAL_EYE.y - s.eye.y) * e; s.eye.z += (NEUTRAL_EYE.z - s.eye.z) * e;
    s.yaw -= s.yaw * e; s.pitch -= s.pitch * e; s.roll -= s.roll * e;
    s.mouthOpen -= s.mouthOpen * e; s.smile -= s.smile * e; s.browRaise -= s.browRaise * e;
  }
}
