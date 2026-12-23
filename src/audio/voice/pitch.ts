import { clampN } from '../engine/dsp/common';
import { type History, similarity, summit } from './history';

const LOW_HZ = 66, HIGH_HZ = 1060;
const PEAKS = 64;

/**
 * Pitch of the newest samples: normalised autocorrelation (McLeod) at about 12 kHz with a window that grows
 * with the lag, so high voices are recognised within some 10 ms, then refined at the full rate.
 */
export class PitchTracker {
  /** Period in samples at the full rate; keeps its last value while unvoiced. */
  period: number;
  voiced = false;
  /** 0..1 how periodic the signal is. */
  clarity = 0;

  private readonly q: number;
  private readonly lo: number; private readonly hi: number; private readonly minWin: number;
  private readonly x: Float32Array; private readonly sum: Float64Array; private readonly r: Float32Array;
  private readonly peakAt = new Float32Array(PEAKS); private readonly peakR = new Float32Array(PEAKS);
  private misses = 0; private jumps = 0;

  constructor(private readonly sr: number) {
    this.q = Math.max(1, Math.round(sr / 12000));
    const fs = sr / this.q;
    this.lo = Math.floor(fs / HIGH_HZ); this.hi = Math.ceil(fs / LOW_HZ); this.minWin = Math.round(fs * 0.01);
    this.x = new Float32Array(this.hi + 2 + Math.ceil((this.hi + 1) * 1.2));
    this.sum = new Float64Array(this.x.length + 1);
    this.r = new Float32Array(this.hi + 2);
    this.period = sr / 150;
  }

  reset() { this.voiced = false; this.clarity = 0; this.misses = this.jumps = 0; }

  /** `h` holds the signal low-passed to about 3 kHz; `hiss` = most of the sound lies above that. */
  update(h: History, hiss = false) {
    const { x, sum, r, q, lo, hi, minWin } = this, n = x.length;
    // Smoothed once more ([1 4 6 4 1] at 12 kHz), or peaks between two lags would read too low.
    const { buf, mask } = h;
    for (let i = 0, k = h.end - 1 - (n + 1) * q; i < n; i++, k += q)
      x[i] = 0.0625 * (buf[(k - 2 * q) & mask] + buf[(k + 2 * q) & mask]) + 0.25 * (buf[(k - q) & mask] + buf[(k + q) & mask]) + 0.375 * buf[k & mask];
    for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + x[i] * x[i];
    if (sum[n] - sum[n - minWin] < minWin * 2.5e-7) { this.miss(0); return; } // below -66 dBFS

    for (let lag = 3; lag <= hi + 1; lag++) {
      const w = Math.max(minWin, Math.floor(lag * 1.2)); let s = 0;
      for (let i = n - w; i < n; i++) s += x[i] * x[i - lag];
      r[lag] = (2 * s) / (sum[n] - sum[n - w] + sum[n - lag] - sum[n - lag - w] + 1e-12);
    }
    let armed = false, peaks = 0, top = 0;
    for (let lag = 3; lag <= hi && peaks < PEAKS; lag++) {
      if (r[lag] < 0) armed = true;
      if (!armed || lag < lo || !(r[lag] > r[lag - 1] && r[lag] >= r[lag + 1]) || r[lag] < 0.3) continue;
      const d = summit(r[lag - 1], r[lag], r[lag + 1]), v = r[lag] - 0.25 * (r[lag - 1] - r[lag + 1]) * d;
      this.peakAt[peaks] = lag + d; this.peakR[peaks++] = v; top = Math.max(top, v);
    }
    // 2P always matches as well as P, so of two equal peaks the shorter wins; the less clean the signal, the less a
    // small difference between them means. A strong second harmonic makes P/2 good, but never as good as P.
    const doubt = 1 - top, cost = clampN(0.003 + doubt, 0, 0.12), stay = clampN(0.01 + 2 * doubt, 0, 0.12), prev = this.voiced ? this.period / q : 0;
    let best = -1, bestLag = 0, bestR = 0;
    for (let i = 0; i < peaks; i++) {
      // Fractions of the last period get the same bonus, or a wrong start on 2P or 3P would hold itself.
      const at = this.peakAt[i], part = at * Math.max(1, Math.min(3, Math.round(prev / at)));
      const near = prev ? Math.max(0, 1 - Math.abs(Math.log2(part / prev)) * 5) : 0;
      const score = this.peakR[i] - cost * Math.log2(at / lo) + stay * near;
      if (score > best) { best = score; bestLag = at; bestR = this.peakR[i]; }
    }
    if (!peaks || hiss) { this.miss(0); return; }
    // A hiss through a formant also repeats once or twice; a voice still does after 10 ms.
    const far = Math.round(Math.max(1, Math.floor(minWin / bestLag)) * bestLag);
    bestR = Math.min(bestR, Math.max(r[far - 1], r[far], r[Math.min(far, hi) + 1]) + 0.05);
    if (bestR < (this.voiced ? 0.5 : 0.72)) { this.miss(bestR); return; }

    let p = this.refine(h, bestLag * q, 1);
    // Measuring several periods at once divides the reading error of short ones.
    const many = Math.min(4, Math.floor(this.sr * 0.009 / p));
    if (many > 1 && bestR > 0.85) p = this.refine(h, p * many, many) / many;

    const jump = this.voiced && Math.abs(Math.log2(p / this.period)) > 0.3;
    if (jump && ++this.jumps < 3) return; // one odd frame must not make the voice leap
    this.period = !this.voiced || jump ? p : this.period + (p - this.period) * 0.6;
    this.jumps = this.misses = 0; this.voiced = true; this.clarity = Math.min(1, bestR);
  }

  private miss(r: number) {
    this.clarity = Math.max(0, r);
    if (this.voiced && ++this.misses >= (r > 0.3 ? 4 : 2)) this.reset();
  }

  private refine(h: History, lag: number, many: number): number {
    const w = Math.round(Math.min(this.sr * 0.016, Math.max(this.sr * 0.008, lag))), stride = w > 500 ? 2 : 1, c = Math.round(lag);
    const span = many > 1 ? 2 : this.q;
    let best = -2, at = c, a = 0, b = 0, last = -2;
    for (let l = c - span - 1; l <= c + span + 1; l++) {
      const v = similarity(h, h.end, h.end - l, w, stride);
      if (l === at + 1 && last === best) b = v;
      if (v > best) { best = v; a = last; at = l; b = -2; }
      last = v;
    }
    return a > -2 && b > -2 ? at + summit(a, best, b) : lag;
  }
}
