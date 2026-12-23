import { clampN, smoothK } from './common';

export const CEILING = 0.92;
const KNEE_DB = 7;
const K = 20 / Math.LN10;
const T_DB = K * Math.log(CEILING), START = 10 ** ((T_DB - KNEE_DB / 2) / 20);

/** Static curve: unity below the knee, never above CEILING. */
export function limiterGain(peak: number): number {
  if (peak <= START) return 1;
  const x = K * Math.log(peak);
  if (x >= T_DB + KNEE_DB / 2) return CEILING / peak;
  const d = x - T_DB + KNEE_DB / 2;
  return Math.exp(-(d * d) / (2 * KNEE_DB) / K);
}

/** Stereo-linked look-ahead limiter: DC blocker, soft knee, sliding minimum, box-smoothed gain. */
export class Limiter {
  readonly latency: number;
  private dl: Float32Array; private dr: Float32Array;
  private qv: Float64Array; private qi: Float64Array; private head = 0; private tail = 0;
  private box: Float64Array; private sum: number; private t = 0;
  private env = 1; private rel: number;
  private xl = 0; private xr = 0; private yl = 0; private yr = 0; private dc: number;
  /** last block's strongest gain reduction, 1 = none */
  reduction = 1;
  constructor(sr: number, lookahead = 0.0025) {
    const n = (this.latency = Math.max(8, Math.round(sr * lookahead)));
    this.dl = new Float32Array(n); this.dr = new Float32Array(n);
    this.box = new Float64Array(n).fill(1); this.sum = n;
    this.qv = new Float64Array(n + 2); this.qi = new Float64Array(n + 2);
    this.rel = smoothK(0.14, sr); this.dc = 1 - (2 * Math.PI * 7) / sr;
  }
  process(inL: Float32Array, inR: Float32Array, L: Float32Array, R: Float32Array, n: number) {
    const N = this.latency, cap = N + 2, { dl, dr, qv, qi, box, dc } = this;
    let red = 1;
    for (let i = 0; i < n; i++) {
      const a = clampN(inL[i], -64, 64) || 0, b = clampN(inR[i], -64, 64) || 0;
      this.yl = a - this.xl + dc * this.yl; this.xl = a;
      this.yr = b - this.xr + dc * this.yr; this.xr = b;
      const x = this.yl, y = this.yr, need = limiterGain(Math.max(Math.abs(x), Math.abs(y)));
      this.env += (1 - this.env) * this.rel; if (need < this.env) this.env = need;
      // Monotonic queue = minimum of the last N values.
      while (this.head !== this.tail && qv[(this.tail - 1 + cap) % cap] >= this.env) this.tail = (this.tail - 1 + cap) % cap;
      qv[this.tail] = this.env; qi[this.tail] = this.t; this.tail = (this.tail + 1) % cap;
      if (qi[this.head] <= this.t - N) this.head = (this.head + 1) % cap;
      const m = qv[this.head], j = this.t % N;
      this.sum += m - box[j]; box[j] = m;
      const g = this.sum / N; if (g < red) red = g;
      const j1 = (j + 1) % N; // oldest sample: N-1 behind
      dl[j] = x; dr[j] = y;
      L[i] = clampN(dl[j1] * g, -0.98, 0.98); R[i] = clampN(dr[j1] * g, -0.98, 0.98);
      this.t++;
    }
    if (Math.abs(this.yl) < 1e-15) this.yl = 0;
    if (Math.abs(this.yr) < 1e-15) this.yr = 0;
    if (this.t > 1e12) { // re-anchor long before doubles lose integer precision
      const s = this.t - (this.t % N); this.t -= s; for (let i = 0; i < cap; i++) qi[i] -= s;
    }
    this.reduction = red;
  }
}
