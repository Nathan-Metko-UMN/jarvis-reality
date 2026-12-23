import { clamp, smoothstep } from '../core/math';

const alpha = (cutoff: number, dt: number) => { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); };

/**
 * One Euro filter over a flat vector of n values. Each consecutive `group` values share one speed estimate
 * (their derivative norm), so a point is smoothed equally on all its axes and does not curve while moving.
 */
export class OneEuro {
  readonly x: Float64Array;
  private readonly dx: Float64Array;
  private primed = false;
  constructor(readonly n: number, private readonly group = n, public minCutoff = 1, public beta = 0.5, public dCutoff = 2) {
    this.x = new Float64Array(n);
    this.dx = new Float64Array(n);
  }
  reset() { this.primed = false; }
  /** Filters `input` into `this.x` (returned; reused between calls). */
  step(input: ArrayLike<number>, dt: number): Float64Array {
    const { x, dx, n, group } = this;
    if (!this.primed || !(dt > 0)) {
      if (!this.primed) { for (let i = 0; i < n; i++) x[i] = input[i]; dx.fill(0); this.primed = true; }
      return x;
    }
    const ad = alpha(this.dCutoff, dt);
    for (let g = 0; g < n; g += group) {
      let speed = 0;
      for (let i = g; i < g + group; i++) {
        dx[i] += ((input[i] - x[i]) / dt - dx[i]) * ad;
        speed += dx[i] * dx[i];
      }
      const a = alpha(this.minCutoff + this.beta * Math.sqrt(speed), dt);
      for (let i = g; i < g + group; i++) x[i] += (input[i] - x[i]) * a;
    }
    return x;
  }
}

/** Share of the delay that is predicted away, at most that many seconds; and how much of a correction is done per sample.
 *  Together with the reach in step() a compromise on recorded arm movements: more means less lag, but hands that swing past
 *  their target. */
const LEAD = 0.2, MAX_LEAD = 0.02, BLEND = 1.4;
/** People slow down faster and faster toward the end of a movement. */
const BRAKE = 2;

/**
 * Turns samples arriving 10 to 30 times a second into motion at render rate: short linear prediction, with the
 * difference to each new sample blended out instead of jumping. A slow-down is carried on until the hand would stand
 * still, so that a stop does not overshoot; a speed-up is only half believed. All times follow the measured rate:
 * at 12 samples a second the movement has to last until the next one, or the hand walks in steps.
 */
export class Glide {
  readonly out: Float64Array;
  private readonly target: Float64Array;
  private readonly rawVel: Float64Array;
  private readonly vel: Float64Array;
  /** Speed lost per second, never negative. */
  private readonly brake: Float64Array;
  private readonly err: Float64Array;
  private age = 0; private every = 1 / 30; private lead = 0;
  private primed = false;
  constructor(readonly n: number, public predict = true) {
    this.out = new Float64Array(n);
    this.target = new Float64Array(n);
    this.rawVel = new Float64Array(n);
    this.vel = new Float64Array(n);
    this.brake = new Float64Array(n);
    this.err = new Float64Array(n);
  }
  reset() { this.primed = false; }
  /** sampleDt: seconds since the previous sample. late: how old this one is; part of that is predicted away. */
  push(p: ArrayLike<number>, sampleDt: number, late = 0) {
    const { n, out, target, rawVel, vel, brake, err } = this;
    if (!this.primed) return this.snap(p);
    const usable = this.predict && sampleDt > 0.001 && sampleDt < 0.2;
    this.every += (Math.min(0.12, Math.max(0.012, sampleDt)) - this.every) * 0.3;
    this.lead = Math.min(MAX_LEAD, late * LEAD);
    for (let i = 0; i < n; i++) {
      const v = usable ? (p[i] - target[i]) / sampleDt : 0, prev = rawVel[i];
      rawVel[i] = v;
      brake[i] = 0;
      if (v * prev <= 0) vel[i] = 0;
      else if (Math.abs(v) >= Math.abs(prev)) vel[i] = (v + prev) / 2;
      else {
        // v is the speed half a sample ago.
        const lost = Math.abs(prev - v) * BRAKE, now = Math.abs(v) - lost / 2;
        vel[i] = now > 0 ? now * Math.sign(v) : 0; brake[i] = lost / sampleDt;
      }
      target[i] = p[i];
      err[i] = out[i] - this.ahead(i, this.lead);
    }
    this.age = 0;
  }
  private ahead(i: number, h: number) {
    const v = this.vel[i], b = this.brake[i], t = b > 0 ? Math.min(h, Math.abs(v) / b) : h;
    return this.target[i] + v * t - 0.5 * b * t * t * Math.sign(v);
  }
  snap(p: ArrayLike<number>) {
    for (let i = 0; i < this.n; i++) this.out[i] = this.target[i] = p[i];
    this.vel.fill(0); this.rawVel.fill(0); this.brake.fill(0); this.err.fill(0);
    this.age = this.lead = 0;
    this.primed = true;
  }
  step(dt: number): Float64Array {
    this.age += dt;
    const h = this.lead + Math.min(this.age, this.every * 0.95, 0.02 + this.every * 0.4), k = Math.exp((-BLEND * dt) / this.every);
    for (let i = 0; i < this.n; i++) {
      this.err[i] *= k;
      this.out[i] = this.ahead(i, h) + this.err[i];
    }
    return this.out;
  }
}
/**
 * Place and speed of a slowly moving thing from noisy samples that arrive late, and where it is by now. The slower it moves, the
 * more samples are averaged; the averaging itself costs no delay once it moves steadily. All n values share one speed.
 */
export class Lead {
  readonly x: Float64Array;
  readonly v: Float64Array;
  private readonly out: Float64Array;
  private primed = false; private pace = 0; private slowing = 0; private keep = 1;
  /** calm, quick: seconds averaged at rest and while moving. still, brisk: the speeds between which one becomes the other. */
  constructor(readonly n: number, public calm: number, public quick: number, private readonly still: number, private readonly brisk: number) {
    this.x = new Float64Array(n); this.v = new Float64Array(n); this.out = new Float64Array(n);
  }
  reset() { this.primed = false; }
  push(p: ArrayLike<number>, dt: number) {
    const { n, x, v } = this;
    if (!this.primed) { for (let i = 0; i < n; i++) x[i] = p[i]; v.fill(0); this.pace = this.slowing = 0; this.keep = 1; this.primed = true; return; }
    let off = 0;
    for (let i = 0; i < n; i++) off += (p[i] - x[i] - v[i] * dt) ** 2;
    // A movement shows in the speed so far or, when it begins, in how far off the expectation was.
    const go = smoothstep(this.still, this.brisk, Math.max(this.pace, Math.sqrt(off) / (dt + 0.06)));
    const r = Math.exp(-dt / (this.calm * (this.quick / this.calm) ** go)), a = 1 - r * r, b = (1 - r) ** 2;
    let speed = 0, before = 0;
    for (let i = 0; i < n; i++) {
      const e = p[i] - x[i] - v[i] * dt;
      before += v[i] ** 2;
      x[i] += v[i] * dt + a * e; v[i] += (b * e) / dt;
      speed += v[i] ** 2;
    }
    this.pace = Math.sqrt(speed);
    // Heads stop faster and faster, so more than what was lost since the last sample is lost again, or the picture would run past.
    const lost = Math.max(0, Math.sqrt(before) - this.pace);
    this.slowing = (2.5 * lost) / dt; this.keep = lost > 0 ? Math.max(0, 1 - (1.2 * lost) / Math.max(1e-6, this.pace)) : 1;
  }
  /** Where it is `h` seconds after the last sample. Speed is not trusted for long and not at all when hardly any. */
  at(h: number, trust: number): Float64Array {
    const { n, x, v, out, pace, keep } = this;
    let far = pace > 1e-6 ? trust * (1 - Math.exp(-h / trust)) * smoothstep(this.still * 0.5, this.still * 1.6, pace) : 0;
    if (this.slowing > 0) { const stop = (pace * keep) / this.slowing; far = Math.min(far, h < stop ? h - (h * h) / (2 * stop) : stop / 2); }
    for (let i = 0; i < n; i++) out[i] = x[i] + v[i] * keep * far;
    return out;
  }
}
/**
 * Drops a single wild sample: a jump is only believed when the following sample confirms it.
 * A sample that continues the current motion is never a jump, however fast.
 */
export class OutlierGate {
  private readonly last: Float64Array;
  private readonly vel: Float64Array;
  private readonly suspect: Float64Array;
  private have = false;
  private doubting = false;
  constructor(private readonly n: number, private readonly limit: number) {
    this.last = new Float64Array(n); this.vel = new Float64Array(n); this.suspect = new Float64Array(n);
  }
  reset() { this.have = this.doubting = false; }
  accept(p: ArrayLike<number>, dt: number): boolean {
    const { n, last, vel, suspect } = this;
    if (this.have) {
      let jump = 0, move = 0, toSuspect = 0;
      for (let i = 0; i < n; i++) {
        jump += (p[i] - last[i] - vel[i] * dt) ** 2;
        move += (vel[i] * dt) ** 2;
        toSuspect += (p[i] - suspect[i]) ** 2;
      }
      const limit = this.limit * Math.max(1, dt / 0.033) + Math.sqrt(move);
      if (Math.sqrt(jump) > limit && !(this.doubting && Math.sqrt(toSuspect) < limit)) {
        for (let i = 0; i < n; i++) suspect[i] = p[i];
        this.doubting = true;
        return false;
      }
    }
    for (let i = 0; i < n; i++) {
      vel[i] = this.have && !this.doubting && dt > 0 ? (p[i] - last[i]) / dt : 0;
      last[i] = p[i];
    }
    this.have = true;
    this.doubting = false;
    return true;
  }
}

/** settings.smoothing 0..1 -> [minCutoff Hz, beta] between a responsive and a smooth pair. */
export function tune(f: OneEuro, smoothing: number, fast: [number, number], smooth: [number, number]) {
  const s = clamp(smoothing);
  f.minCutoff = fast[0] * (smooth[0] / fast[0]) ** s;
  f.beta = fast[1] * (smooth[1] / fast[1]) ** s;
}
