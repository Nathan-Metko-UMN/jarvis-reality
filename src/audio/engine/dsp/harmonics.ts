import { Rand, Smooth, clampN, sine, smoothK } from './common';

export const PARTIALS = 10;
export interface HarmonicControls {
  gate: number; root: number; stretch: number; level: number; shimmer: number; pan: number;
  partials: ArrayLike<number>;
}
const BLOCK = 32;

/** Rough inverse of the ear's sensitivity at moderate level, limited to a few dB either way. */
export function loudnessComp(hz: number): number {
  const f2 = hz * hz;
  const a = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2)) * 1.2589;
  return clampN((1 / Math.max(a, 1e-3)) ** 0.4, 0.6, 1.6);
}
/** Fades partials out before they could reach Nyquist. */
export const nyquistFade = (hz: number, sr: number) => clampN((0.47 - hz / sr) / 0.06, 0, 1);

/** Ten fingers = ten sine partials at root * n^stretch, each doubled by a slowly beating twin. */
export class HarmonicBank {
  private rnd: Rand;
  private root = new Smooth(Math.log2(110)); private stretch = new Smooth(1);
  private level = new Smooth(); private shim = new Smooth(); private pan = new Smooth();
  private amps = Array.from({ length: PARTIALS }, () => new Smooth());
  private phA = new Float64Array(PARTIALS); private phB = new Float64Array(PARTIALS);
  private aL = new Float64Array(PARTIALS); private aR = new Float64Array(PARTIALS);
  private bL = new Float64Array(PARTIALS); private bR = new Float64Array(PARTIALS);
  private lfo = new Float64Array(PARTIALS);
  active = false;

  constructor(private sr: number, seed = 11) {
    this.rnd = new Rand(seed);
    for (let i = 0; i < PARTIALS; i++) { this.phA[i] = this.rnd.next(); this.phB[i] = this.rnd.next(); this.lfo[i] = this.rnd.next(); }
  }

  process(L: Float32Array, R: Float32Array, n: number, c: HarmonicControls): boolean {
    L.fill(0, 0, n); R.fill(0, 0, n);
    const gate = c.gate > 0.5;
    if (!gate && !this.active) return false;
    if (gate && !this.active) {
      this.active = true;
      this.root.snap(Math.log2(clampN(c.root, 16, 4000))); this.stretch.snap(clampN(c.stretch, 0.2, 3));
      this.pan.snap(clampN(c.pan, -1, 1)); this.shim.snap(clampN(c.shimmer, 0, 1));
    }
    for (let o = 0; o < n; o += BLOCK) this.block(L, R, o, Math.min(BLOCK, n - o), gate, c);
    if (!gate && this.level.y < 1e-6) {
      this.active = false; this.level.snap(0);
      for (const a of this.amps) a.snap(0);
      this.aL.fill(0); this.aR.fill(0); this.bL.fill(0); this.bR.fill(0);
    }
    return true;
  }

  private block(L: Float32Array, R: Float32Array, o: number, m: number, gate: boolean, c: HarmonicControls) {
    const sr = this.sr;
    if (gate) {
      this.root.step(Math.log2(clampN(c.root, 16, 4000)), smoothK(0.02, sr, m));
      this.stretch.step(clampN(c.stretch, 0.2, 3), smoothK(0.03, sr, m));
      this.shim.step(clampN(c.shimmer, 0, 1), smoothK(0.05, sr, m));
      this.pan.step(clampN(c.pan, -1, 1), smoothK(0.03, sr, m));
    }
    const lv = clampN(c.level, 0, 1);
    const level = this.level.step(gate ? lv : 0, smoothK(gate ? 0.02 : 0.28, sr, m));
    const shim = this.shim.y, st = this.stretch.y, root = this.root.y;

    let sum = 0;
    for (let i = 0; i < PARTIALS; i++) {
      const t = gate ? clampN(c.partials[i], 0, 1) : this.amps[i].y;
      // Quick to answer a finger, slow to fade: partials glow after the finger folds.
      const a = this.amps[i].step(t, smoothK(t > this.amps[i].y ? 0.022 : 0.16, sr, m));
      sum += a * a;
    }
    // More fingers = fuller, but nowhere near ten times louder.
    const total = 0.52 * level / Math.sqrt(0.55 + sum * 0.6);
    const kr = 1 / m;
    for (let i = 0; i < PARTIALS; i++) {
      const num = i + 1;
      this.lfo[i] += (0.09 + 0.043 * i) * m / sr * (1 + 3 * shim); if (this.lfo[i] >= 1) this.lfo[i] -= 1;
      const slow = sine(this.lfo[i]), slow2 = sine(this.lfo[i] * 2 + 0.31 * i + 1);
      const f = 2 ** (root + st * Math.log2(num) + slow * (0.0004 + 0.0022 * shim));
      const beat = 0.4 + 0.035 * i + shim * (0.6 + 0.28 * i);
      const incA = f / sr, incB = (f + beat) / sr;
      const g = this.amps[i].y * total * nyquistFade(f + beat, sr) * loudnessComp(f) / num ** 0.28;
      const trem = 1 - shim * 0.45 * (0.5 + 0.5 * slow2);
      const twin = 0.2 + 0.42 * shim;
      const p = clampN(this.pan.y * 0.8 + (i & 1 ? 1 : -1) * (0.1 + 0.065 * i), -1, 1), th = (p + 1) * Math.PI / 4;
      const q = clampN(this.pan.y * 0.8 - (i & 1 ? 1 : -1) * (0.1 + 0.065 * i), -1, 1), tq = (q + 1) * Math.PI / 4;
      const aLt = g * trem * Math.cos(th), aRt = g * trem * Math.sin(th);
      const bLt = g * twin * Math.cos(tq), bRt = g * twin * Math.sin(tq);
      let aL = this.aL[i], aR = this.aR[i], bL = this.bL[i], bR = this.bR[i];
      if (g < 1e-7 && aL < 1e-7 && aR < 1e-7) { this.aL[i] = this.aR[i] = this.bL[i] = this.bR[i] = 0; continue; }
      const daL = (aLt - aL) * kr, daR = (aRt - aR) * kr, dbL = (bLt - bL) * kr, dbR = (bRt - bR) * kr;
      let pa = this.phA[i], pb = this.phB[i];
      for (let j = o, e = o + m; j < e; j++) {
        pa += incA; if (pa >= 1) pa -= 1;
        pb += incB; if (pb >= 1) pb -= 1;
        aL += daL; aR += daR; bL += dbL; bR += dbR;
        const x = sine(pa), y = sine(pb);
        L[j] += x * aL + y * bL; R[j] += x * aR + y * bR;
      }
      this.phA[i] = pa; this.phB[i] = pb;
      this.aL[i] = aL; this.aR[i] = aR; this.bL[i] = bL; this.bR[i] = bR;
    }
  }
}
