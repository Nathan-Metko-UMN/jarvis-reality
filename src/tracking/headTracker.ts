import { clamp, damp, invLerp } from '../core/math';
import { NEUTRAL_EYE } from '../core/projection';
import { LENS } from '../core/settings';
import type { HeadState, ScreenInfo, Settings, Vec3, Recentred } from '../core/types';
import { Glide, Lead, OneEuro, OutlierGate } from './filters';
import type { RawFace } from './protocol';

const HOLD_S = 0.5;
/** seconds for which the room stays as it is when the face is lost: a hand in front of it, or a head turned away, has not moved the eyes */
const STAY_S = 4;
/** seconds without a face after which somebody may sit elsewhere */
const AWAY_S = 10;
/** MediaPipe fits its canonical face with a fixed virtual camera of this vertical field of view. */
const MATRIX_FOV = (63 * Math.PI) / 180;
const IRIS_MM = 11.7;


export interface HeadPose { eye: Vec3; yaw: number; pitch: number; roll: number }

/** Where the eyes are for the camera, in units of 10 cm (x: the user's right, y: up from the middle of its picture, z: along its
 *  line of sight), plus head angles, from one face result. */
export class FaceGeometry {
  /** iris-based distance / model distance, learned slowly: corrects for faces larger or smaller than average */
  private scale = 1;
  private samples = 0;
  eyes: Settings['eyes'] = 'both';
  reset() { this.scale = 1; this.samples = 0; }

  solve(f: RawFace, width: number, height: number, fovDeg: number, out: HeadPose): HeadPose {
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
    // The first two belong to the user's right eye.
    const a = this.eyes === 'left' ? 4 : 0, b = this.eyes === 'right' ? 4 : 8; let u = 0, v = 0;
    for (let i = a; i < b; i += 2) { u += im[i] / ((b - a) / 2); v += im[i + 1] / ((b - a) / 2); }
    out.eye.x = (-(u - 0.5) * width * z) / focal; out.eye.y = (-(v - 0.5) * height * z) / focal; out.eye.z = z;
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

/** For the settings and the log: the head as measured, not the smoothed, predicted, flipped and faded one in HeadState. */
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
  /** degrees by which the camera is thought to look down on the screen's normal */
  tilt: number;
  /** the camera is thought to stand beside this screen, not on it */
  aside: boolean;
}
/** The effect fades out above the first lag and comes back below the second (ms), so that it does not flicker in between. */
const TOO_LATE = 180, IN_TIME = 160;
/** Seconds between the light and the time stamp of a picture, and between drawing and the light from the screen. Nobody tells
 *  how long that is. Published measurements say 0.05 to 0.1; less than that cannot run ahead of the head. */
const HIDDEN_S = 0.035;
/** Seconds for which the speed of a head predicts anything. */
const TRUST = 0.14;
/** Corrections are blended in over this share of the time between two results, or this many seconds: slower ones would add to the delay. */
const BLEND = 0.8, BLEND_MAX = 0.045;

export class HeadChannel {
  readonly state = createHeadState();
  readonly reading: HeadReading = { seen: false, count: 0, eye: { ...NEUTRAL_EYE }, absolute: { ...NEUTRAL_EYE }, lagMs: 0, fps: 0, strength: 1, tilt: 0, aside: false };
  private readonly geometry = new FaceGeometry();
  private readonly pose: HeadPose = { eye: { ...NEUTRAL_EYE }, yaw: 0, pitch: 0, roll: 0 };
  // Little smoothing: the face model has steadied its points already, and whatever is late here makes the room swim.
  // Only a noisy picture, as in a dim room, gets more, or the room would shiver.
  private readonly xy = new Lead(2, 0.08, 0.025, 0.04, 0.15, { noise: 0.007, calm: 0.6, still: 0.55, brisk: 1.1 });
  private readonly z = new Lead(1, 0.15, 0.06, 0.15, 0.8, { noise: 0.04, calm: 0.8, still: 2, brisk: 6 });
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
  /** Where the user sits: the eye position that movements are counted from. Null: not known yet. It is kept as the camera sees
   *  it, like everything measured here, so that nothing goes stale when the window, the screen size or the settings change. */
  private origin: Vec3 | null = null;
  private deciding = false; private settled = 0; private waited = 0;
  /** where the head came to rest, seconds since the seat was taken, and whether the user has confirmed it */
  private readonly rest = new Float64Array(3); private seated = 0; private sure = false;
  private lastT = -1; private since = Infinity; private rejoin = 1;
  /** seconds between two results, and mean age of what is known about the head while it is drawn */
  private every = 0; private age = 0; private fresh = false; private late = false;
  /** Settings: strength of the effect, reversed, and "the camera is not on this screen". */
  private strength = 1; private flip = 1; private centred = false; private focal = 0; private mirrored = false;
  /** They sit so far beside the camera that it cannot be on this screen: a laptop next to the monitor. */
  private aside = false; private half = Infinity; private auto = true; private elsewhere = false;
  /** The camera, from the middle of the picture; how far below it eyes usually are; and radians by which it looks down on the screen's normal. */
  private camX = 0; private camY = 1; private below = -0.6; private lid = false; private tilt = 0;
  private blinkClosed = false; private blinkEdge = false; private seen = false;

  /** Take the first steady second in front of the camera as the seat. */
  autoCenter = false;

  constructor(private readonly direct: boolean) {}
  /** Another camera means another viewpoint: forget where the user sits. */
  forgetOrigin() { this.origin = null; this.settled = this.waited = 0; this.sure = false; }
  configure(s: Readonly<Settings>, screen: ScreenInfo) {
    const { geometry: g, origin: o, raw, xy, z } = this, was = `${this.camX} ${this.camY} ${this.tilt} ${this.flip} ${this.centred} ${this.aside} ${this.strength} ${g.eyes} ${this.focal} ${this.mirrored}`;
    this.camX = screen.cameraX ?? 0; this.camY = screen.cameraY ?? screen.height / 2;
    this.below = -(0.3 * (screen.display ?? screen.height) + LENS); const lid = screen.lid === true; if (lid !== this.lid) this.reseat(); this.lid = lid;
    this.auto = s.auto3d; this.elsewhere = screen.elsewhere === true; this.half = (screen.displayWidth ?? Infinity) / 2;
    g.eyes = s.eyes; this.centred = s.centred; this.flip = s.headFlip ? -1 : 1; this.strength = Math.max(1, s.parallax);
    // A wider view angle puts everything nearer, but as many centimetres beside the camera as before.
    const focal = 1 / Math.tan((s.cameraFov * Math.PI) / 360), k = this.focal ? focal / this.focal : 1;
    this.focal = focal;
    const turned = s.cameraMirrored !== this.mirrored; this.mirrored = s.cameraMirrored;
    if (!this.direct && (Math.abs(k - 1) > 1e-6 || turned)) {
      const m = turned ? -1 : 1;
      if (o) { o.x *= m; o.z *= k; }
      raw[0] *= m; raw[2] *= k; xy.x[0] *= m; xy.v[0] *= m; z.x[0] *= k; z.v[0] *= k; this.rest[0] *= m; this.rest[2] *= k; this.goal.fill(0); this.gate.reset();
    }
    this.level(); this.tell();
    if (!this.direct && was !== `${this.camX} ${this.camY} ${this.tilt} ${this.flip} ${this.centred} ${this.aside} ${this.strength} ${g.eyes} ${this.focal} ${this.mirrored}`) this.rejoin = 0;
  }
  /** Somebody who sits here cannot have the camera on this screen. */
  private beside(x: number) { return this.auto && !this.lid && (this.elsewhere || Math.abs(x) > this.half * (this.aside ? 0.9 : 1.1)); }
  /** Look for the seat again; the old one holds until then. */
  private reseat() { this.seated = this.settled = 0; this.sure = false; }
  /** The camera in the lid of a laptop looks straight out of its screen. One on top of a monitor points anywhere, but people look
   *  at a screen from about level with its upper part, so the seat tells how it is turned. */
  private level() {
    const o = this.origin;
    this.tilt = this.direct || this.lid || !o ? 0 : Math.atan2(o.y, o.z) - Math.asin(clamp(this.below / Math.hypot(o.y, o.z), -1, 1));
    this.aside = !this.direct && !!o && this.beside(o.x);
    this.reading.tilt = Math.round((this.tilt * 180) / Math.PI); this.reading.aside = this.aside;
  }
  /** From the camera's axes to the screen's: origin in the middle of the picture. */
  private toScreen(x: number, y: number, z: number, out: Vec3): Vec3 {
    if (this.direct) { out.x = x; out.y = y; out.z = z; return out; }
    const c = Math.cos(this.tilt), s = Math.sin(this.tilt);
    out.x = x + this.camX; out.y = y * c - z * s + this.camY; out.z = clamp(z * c + y * s, 2, 18);
    return out;
  }
  private tell() { if (this.seen) this.toScreen(this.raw[0], this.raw[1], this.raw[2], this.reading.absolute); }
  /** Another view: what was judged slow there may be fast enough here. */
  anew() { this.every = this.age = 0; this.late = false; this.reading.strength = 1; }
  reset() { this.lastT = -1; this.since = Infinity; this.seen = false; this.every = this.age = 0; this.late = false; this.geometry.reset(); }

  pushFace(f: RawFace | null, width: number, height: number, fov: number, t: number) {
    if (!f) return;
    this.geometry.solve(f, width, height, fov, this.pose);
    this.push(this.pose, t);
    this.expr[0] = invLerp(0.03, 0.7, f.jawOpen); this.expr[1] = clamp(f.smile); this.expr[2] = clamp(f.browRaise);
    const closed = Math.min(f.blinkLeft, f.blinkRight);
    if (!this.blinkClosed && closed > 0.5) { this.blinkClosed = true; this.blinkEdge = true; }
    else if (this.blinkClosed && closed < 0.3) this.blinkClosed = false;
  }

  /** p.eye: as the camera sees it; from the middle of the picture when there is no camera (direct).
   *  t: capture time on the clock that update() is given */
  push(p: HeadPose, t: number) {
    const gap = this.lastT < 0 ? 9 : (t - this.lastT) / 1000, { raw, ang, reading: r } = this;
    raw[0] = p.eye.x; raw[1] = p.eye.y; raw[2] = p.eye.z; ang[0] = p.yaw; ang[1] = p.pitch; ang[2] = p.roll;
    this.lastT = t; this.since = 0; this.seen = true;
    r.count++; this.tell();
    if (this.direct) { this.glide.snap(ang); return; }
    this.every = gap > 0.6 ? this.every : this.every ? this.every + (gap - this.every) * 0.15 : gap;
    if (gap > AWAY_S && !this.sure) this.reseat(); // they may come back to another chair
    if (gap > 0.6) { this.xy.reset(); this.z.reset(); this.angles.reset(); this.gate.reset(); this.rejoin = 0; }
    const dt = Math.max(0.001, Math.min(gap, 0.6));
    if (!this.gate.accept(raw, dt)) return;
    this.xy.push(raw, dt); this.z.push(raw.subarray(2), dt);
    this.glide.push(this.angles.step(ang, dt), dt);
    this.fresh = true;
    if (this.autoCenter && !this.sure) this.settle(dt, Math.abs(p.yaw) < 0.5);
  }
  /** Takes the first steady second as the seat, and corrects it while the user is still sitting down. */
  private settle(dt: number, ahead: boolean) {
    const { raw, rest, xy, z, origin: o } = this, step = Math.min(dt, 0.1);
    // Travel, not speed: a head that sinks onto a chair at a steady pace is not at rest.
    if (!ahead || Math.hypot(raw[0] - rest[0], raw[1] - rest[1]) > 0.3 || Math.abs(raw[2] - rest[2]) > 0.5) { rest.set(raw); this.settled = 0; }
    this.settled += step;
    if (!o) {
      this.waited += step;
      // The room waits meanwhile, then turns to where the user really is.
      this.deciding = this.settled < 0.8 && this.waited < 3;
      if (this.deciding) return;
      this.seated = 0;
    } else {
      this.seated += step;
      if (this.settled < 4 || Math.hypot(rest[0] - o.x, rest[1] - o.y, rest[2] - o.z) < 0.8) return;
      // Later only for somebody who has moved in front of another screen, or back: the room would be drawn from a wrong side for good.
      const beside = this.beside(rest[0]);
      if (this.seated > 20 && (beside === this.aside || (beside && this.settled < 10))) return;
    }
    this.sit(xy.x[0], xy.x[1], z.x[0]);
  }
  private sit(x: number, y: number, z: number) {
    this.origin = { x, y, z }; this.deciding = false; this.level(); this.tell();
    if (this.direct) return;
    // What is counted from the seat starts anew; the drawn eye glides over.
    this.goal.fill(0); this.speed.fill(0); this.err.fill(0); this.slip.fill(0); this.jump = true; this.rejoin = 0;
  }
  /** The next prediction starts where it belongs instead of blending in. */
  private jump = false;

  /** Where the eye is drawn when the user is in the seat, or nobody is there: where it really is. */
  private home(): Readonly<Vec3> {
    const o = this.origin, h = this.base;
    // Not chosen yet, or nobody there to choose.
    if (this.direct || (!o && (this.autoCenter || !this.seen))) return NEUTRAL_EYE;
    const q = o ?? NEUTRAL_EYE;
    this.toScreen(q.x, q.y, q.z, h);
    if (this.centred || this.aside) h.x = h.y = 0;
    else if (this.flip < 0) h.x = 2 * this.camX - h.x; // a picture seen in the mirror has the seat on the other side as well
    return h;
  }
  private readonly base: Vec3 = { ...NEUTRAL_EYE }; private readonly there: Vec3 = { ...NEUTRAL_EYE }; private readonly here: Vec3 = { ...NEUTRAL_EYE };
  /** Where the user sits, without jumps. Hands are put into the room as seen from here, so that reaching forward does not
   *  move them sideways on the screen, and moving the head does not move them in the room. */
  readonly seat: Vec3 = (this.state.seat = { ...NEUTRAL_EYE });
  /** Distance of the eyes from the camera in units of 10 cm, 0 when unknown. */
  get measuredDistance() { return this.seen ? this.pose.eye.z : 0; }

  /** The user sits here now. 'same': the view needs no such help, because it is drawn from the measured place anyway. */
  recenter(): Recentred {
    if (!this.seen || this.since > HOLD_S) return 'nobody';
    const { raw, xy, z } = this;
    this.sure = true;
    if (this.direct) this.origin = { x: raw[0], y: raw[1], z: raw[2] }; else this.sit(xy.x[0], xy.x[1], z.x[0]);
    return this.direct || this.centred || !this.lid ? 'set' : 'same';
  }
  setExpression(mouthOpen: number, smile: number, browRaise: number) { this.expr[0] = mouthOpen; this.expr[1] = smile; this.expr[2] = browRaise; }
  triggerBlink() { this.blinkEdge = true; }

  /** The expected place `h` seconds after the last result, relative to straight on. Nobody can say how a head moves on for longer than half a second. */
  private course(h: number, out: Float64Array) {
    h = clamp(h + HIDDEN_S, 0, 0.5);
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
    if (this.jump) { goal.set(was); err.fill(0); slip.fill(0); }
    else if (this.fresh) for (let i = 0; i < 3; i++) err[i] = goal[i] - was[i];
    const { next } = this;
    this.course(h, next);
    for (let i = 0; i < 3; i++) {
      if (this.fresh && !this.jump) slip[i] = speed[i] - (next[i] - was[i]) / dt;
      const c = slip[i] + w * err[i];
      err[i] = (err[i] + c * dt) * k; slip[i] = (slip[i] - w * c * dt) * k;
      speed[i] = (next[i] + err[i] - goal[i]) / dt; goal[i] = next[i] + err[i];
    }
    this.fresh = this.jump = false;
    return goal;
  }
  /** How late the picture is, and whether it is better not to show the effect at all. */
  private judge(dt: number, now: number) {
    const r = this.reading, o = this.origin;
    r.seen = this.state.present; r.fps = r.seen && this.every > 0 ? 1 / this.every : 0;
    const seat = o && !this.direct ? this.toScreen(o.x, o.y, o.z, this.there) : o ?? NEUTRAL_EYE;
    r.eye.x = r.absolute.x - seat.x; r.eye.y = r.absolute.y - seat.y; r.eye.z = r.absolute.z - seat.z + NEUTRAL_EYE.z;
    if (this.direct || !r.seen) return;
    const age = clamp((now - this.lastT) / 1000, 0, 1);
    this.age = this.age ? this.age + (age - this.age) * damp(2, dt) : age;
    r.lagMs = 1000 * (this.age - TRUST * (1 - Math.exp(-(this.age + HIDDEN_S) / TRUST)) + 0.5 * this.every);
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
    const { seat } = this, to = this.home(), near = damp(3, dt);
    seat.x += (to.x - seat.x) * near; seat.y += (to.y - seat.y) * near; seat.z += (to.z - seat.z) * near;
    const k = this.direct ? 1 : damp(22, dt);
    if (s.present) {
      const p = this.predict(dt, now), o = this.glide.step(dt), show = smooth(this.reading.strength), home = this.home(), q = this.origin ?? NEUTRAL_EYE, { there, here } = this;
      // How far the head is from the seat, turned from the camera's axes into the screen's.
      if (this.direct) { here.x = p[0]; here.y = p[1]; here.z = p[2]; }
      else { this.toScreen(q.x, q.y, q.z, there); this.toScreen(q.x + p[0] * show, q.y + p[1] * show, q.z + p[2] * show, here); here.x -= there.x; here.y -= there.y; here.z -= there.z; }
      const more = this.strength;
      // After a loss or a recentre, blend back in over about half a second instead of jumping.
      this.rejoin = Math.min(1, this.rejoin + dt * 1.8);
      const j = this.direct || this.rejoin >= 1 ? 1 : damp(4 + 30 * this.rejoin ** 2, dt);
      s.eye.x += (home.x + here.x * more * this.flip - s.eye.x) * j; s.eye.y += (home.y + here.y * more - s.eye.y) * j; s.eye.z += (home.z + here.z - s.eye.z) * j;
      s.yaw += (o[0] - s.yaw) * j; s.pitch += (o[1] - s.pitch) * j; s.roll += (o[2] - s.roll) * j;
      s.mouthOpen += (this.expr[0] - s.mouthOpen) * k;
      s.smile += (this.expr[1] - s.smile) * k;
      s.browRaise += (this.expr[2] - s.browRaise) * k;
      return;
    }
    const e = damp(1.8, dt), back = this.since > STAY_S || !this.seen ? damp(0.9, dt) : 0, home = this.home();
    s.eye.x += (home.x - s.eye.x) * back; s.eye.y += (home.y - s.eye.y) * back; s.eye.z += (home.z - s.eye.z) * back;
    s.yaw -= s.yaw * e; s.pitch -= s.pitch * e; s.roll -= s.roll * e;
    s.mouthOpen -= s.mouthOpen * e; s.smile -= s.smile * e; s.browRaise -= s.browRaise * e;
  }
}
const smooth = (x: number) => x * x * (3 - 2 * x);
