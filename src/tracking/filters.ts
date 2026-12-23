import { clamp } from '../core/math';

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

/** Never predict further ahead than this, even from a slow camera. */
export const MAX_PREDICT = 0.034;

/**
 * Turns samples arriving at camera rate into motion at render rate: short linear prediction, with the
 * difference to each new sample blended out instead of jumping. Prediction uses the smaller of the last two
 * velocities and extrapolates a slow-down, so a stopping hand does not overshoot.
 */
export class Glide {
  readonly out: Float64Array;
  private readonly target: Float64Array;
  private readonly rawVel: Float64Array;
  private readonly vel: Float64Array;
  private readonly err: Float64Array;
  private age = 0;
  private primed = false;
  constructor(readonly n: number, public rate = 45, public predict = true) {
    this.out = new Float64Array(n);
    this.target = new Float64Array(n);
    this.rawVel = new Float64Array(n);
    this.vel = new Float64Array(n);
    this.err = new Float64Array(n);
  }
  reset() { this.primed = false; }
  /** sampleDt: seconds since the previous sample. */
  push(p: ArrayLike<number>, sampleDt: number) {
    const { n, out, target, rawVel, vel, err } = this;
    if (!this.primed) return this.snap(p);
    const usable = this.predict && sampleDt > 0.001 && sampleDt < 0.12;
    for (let i = 0; i < n; i++) {
      const v = usable ? (p[i] - target[i]) / sampleDt : 0, prev = rawVel[i];
      rawVel[i] = v;
      if (v * prev <= 0) vel[i] = 0;
      else if (Math.abs(v) >= Math.abs(prev)) vel[i] = (v + prev) / 2;
      else { const e = v - (prev - v) * 0.7; vel[i] = e * v > 0 ? e : 0; }
      target[i] = p[i];
      err[i] = out[i] - p[i];
    }
    this.age = 0;
  }
  snap(p: ArrayLike<number>) {
    for (let i = 0; i < this.n; i++) this.out[i] = this.target[i] = p[i];
    this.vel.fill(0); this.rawVel.fill(0); this.err.fill(0);
    this.age = 0;
    this.primed = true;
  }
  step(dt: number, horizon = MAX_PREDICT): Float64Array {
    this.age += dt;
    const h = Math.min(this.age, horizon, MAX_PREDICT), k = Math.exp(-this.rate * dt);
    for (let i = 0; i < this.n; i++) {
      this.err[i] *= k;
      this.out[i] = this.target[i] + this.vel[i] * h + this.err[i];
    }
    return this.out;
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
