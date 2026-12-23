import { Rand, Smooth, Svf, clampN, finite, sine, smoothK } from './common';

/** Allpass coefficients of an elliptic half-band polyphase filter (Valenzuela & Constantinides). */
export function polyphaseCoefs(count: number, transition: number): Float64Array {
  let k = Math.tan((1 - transition * 2) * Math.PI / 4); k *= k;
  const kk = (1 - k * k) ** 0.25, e = 0.5 * (1 - kk) / (1 + kk), e4 = e ** 4;
  const q = e * (1 + e4 * (2 + e4 * (15 + 150 * e4))), order = count * 2 + 1;
  return Float64Array.from({ length: count }, (_, idx) => {
    const c = idx + 1; let num = 0, den = 0.5;
    for (let i = 0, s = 1; i < 40; i++, s = -s) num += q ** (i * (i + 1)) * Math.sin((i * 2 + 1) * c * Math.PI / order) * s;
    for (let i = 1, s = -1; i < 40; i++, s = -s) den += q ** (i * i) * Math.cos(i * 2 * c * Math.PI / order) * s;
    const w = (num * q ** 0.25 / den) ** 2;
    const x = Math.sqrt((1 - w * k) * (1 - w / k)) / (1 + w);
    return (1 - x) / (1 + x);
  });
}

const HILBERT = polyphaseCoefs(16, 0.0007);
class Hilbert {
  private x = new Float64Array(HILBERT.length * 2); private y = new Float64Array(HILBERT.length * 2);
  private prev = 0; private t = 0;
  re = 0; im = 0;
  tick(v: number) {
    let a = v, b = this.prev; this.prev = v;
    const { x, y } = this, t = (this.t ^= 1), n = HILBERT.length;
    // y[n] = c (x[n] + y[n-2]) - x[n-2], two histories interleaved by parity
    for (let i = 0; i < n; i += 2) {
      let p = i * 2 + t, o = HILBERT[i] * (a + y[p]) - x[p];
      x[p] = a; y[p] = o; a = o;
      p = (i + 1) * 2 + t; o = HILBERT[i + 1] * (b + y[p]) - x[p];
      x[p] = b; y[p] = o; b = o;
    }
    this.re = a; this.im = b;
  }
  clean() {
    for (let i = 0; i < this.x.length; i++) {
      if (!(Math.abs(this.x[i]) > 1e-18 && Math.abs(this.x[i]) < 1e6)) this.x[i] = 0;
      if (!(Math.abs(this.y[i]) > 1e-18 && Math.abs(this.y[i]) < 1e6)) this.y[i] = 0;
    }
  }
}

/** Single-sideband frequency shifter; bit-exact bypass at 0 Hz. */
export class FrequencyShifter {
  private hl = new Hilbert(); private hr = new Hilbert();
  private hz = new Smooth(); private wet = new Smooth(); private mix = 0; private phase = 0;
  constructor(private sr: number) {}
  process(inL: Float32Array, inR: Float32Array, L: Float32Array, R: Float32Array, n: number, target: number) {
    const on = Math.abs(target) > 0.01;
    const hz = this.hz.step(on ? clampN(target, -8000, 8000) : 0, smoothK(0.02, this.sr, n));
    let wet = this.wet.step(on ? 1 : 0, smoothK(0.012, this.sr, n));
    if (!on && wet < 1e-4) { wet = 0; this.wet.snap(0); if (this.mix === 0) this.hz.snap(0); }
    if (wet === 0 && this.mix === 0) { L.set(inL); R.set(inR); this.phase = 0; return; }
    const inc = hz / this.sr, dm = (wet - this.mix) / n;
    for (let i = 0; i < n; i++) {
      this.mix += dm; const m = this.mix, a = clampN(inL[i], -8, 8), b = clampN(inR[i], -8, 8);
      this.phase += inc; if (this.phase >= 1) this.phase -= 1; else if (this.phase < 0) this.phase += 1;
      const s = sine(this.phase), c = sine(this.phase + 0.25);
      this.hl.tick(a); this.hr.tick(b);
      L[i] = a + ((this.hl.re * c - this.hl.im * s) - a) * m;
      R[i] = b + ((this.hr.re * c - this.hr.im * s) - b) * m;
    }
    this.mix = wet; this.hl.clean(); this.hr.clean();
  }
}

/** Sample-rate and bit reduction. Quantises in a companded domain so quiet tails do not gate away. */
export class Crusher {
  private amt = new Smooth(); private mix = 0; private phase = 0;
  private hl = 0; private hr = 0; private ll = 0; private lr = 0;
  constructor(private sr: number) {}
  process(inL: Float32Array, inR: Float32Array, L: Float32Array, R: Float32Array, n: number, amount: number) {
    let a = this.amt.step(clampN(amount, 0, 1), smoothK(0.02, this.sr, n));
    if (amount < 0.004 && a < 1e-3) { a = 0; this.amt.snap(0); }
    const t = clampN(a / 0.1, 0, 1), wet = t * t * (3 - 2 * t) * 0.92;
    if (wet === 0 && this.mix === 0) {
      for (let i = 0; i < n; i++) { L[i] = clampN(inL[i], -8, 8); R[i] = clampN(inR[i], -8, 8); }
      this.ll = this.lr = this.hl = this.hr = 0; return;
    }
    const rate = Math.min(1, (26000 * (2600 / 26000) ** a) / this.sr);
    const q = 2 ** (9 - 6.2 * a), lp = Math.min(1, 2.6 * rate), dm = (wet - this.mix) / n;
    for (let i = 0; i < n; i++) {
      this.mix += dm; const x = clampN(inL[i], -8, 8), y = clampN(inR[i], -8, 8);
      this.phase += rate;
      if (this.phase >= 1) {
        this.phase -= 1;
        const sx = Math.round(Math.sqrt(Math.abs(x)) * q) / q, sy = Math.round(Math.sqrt(Math.abs(y)) * q) / q;
        this.hl = x < 0 ? -sx * sx : sx * sx; this.hr = y < 0 ? -sy * sy : sy * sy;
      }
      this.ll += (this.hl - this.ll) * lp; this.lr += (this.hr - this.lr) * lp;
      L[i] = x + (this.ll - x) * this.mix; R[i] = y + (this.lr - y) * this.mix;
    }
    this.mix = wet;
  }
}

/** DJ filter (transparent at 0.5) followed by stereo width with mono bass. */
export class Strip {
  private lo = new Smooth(); private hi = new Smooth(); private res = new Smooth(); private w = new Smooth(1);
  private f = Array.from({ length: 8 }, () => new Svf());
  private lpMix = 0; private hpMix = 0; private side = 0; private width = 1; private makeup = 1;
  private hpK: number;
  constructor(private sr: number) { this.hpK = smoothK(1 / (2 * Math.PI * 130), sr); this.w.snap(Strip.widthGain(0.35)); }
  /** 0 = narrow but not mono, 0.36 = untouched, 1 = very wide */
  static widthGain(width: number) { return 0.6 + 1.1 * clampN(width, 0, 1); }
  process(inL: Float32Array, inR: Float32Array, L: Float32Array, R: Float32Array, n: number, filter: number, resonance: number, width: number) {
    const sr = this.sr, k = smoothK(0.018, sr, 32), f = this.f;
    const d = clampN(filter, 0, 1) - 0.5;
    const loT = clampN((-d - 0.015) / 0.485, 0, 1), hiT = clampN((d - 0.015) / 0.485, 0, 1);
    for (let o = 0; o < n; o += 32) {
      const e = Math.min(n, o + 32), kr = 1 / (e - o);
      const lo = this.lo.step(loT, k), hi = this.hi.step(hiT, k), res = this.res.step(clampN(resonance, 0, 1), k);
      const wT = this.w.step(Strip.widthGain(width), k);
      const lpT = lo < 1e-4 ? 0 : clampN(lo / 0.05, 0, 1), hpT = hi < 1e-4 ? 0 : clampN(hi / 0.05, 0, 1);
      const useLp = lpT > 0 || this.lpMix > 0, useHp = hpT > 0 || this.hpMix > 0;
      const q = 0.75 + 5.5 * res * res;
      if (useLp) { const c = 19000 * (85 / 19000) ** lo; f[0].set(c, 0.62, sr); f[1].set(c, q, sr); f[2].set(c, 0.62, sr); f[3].set(c, q, sr); }
      if (useHp) { const c = 22 * (8500 / 22) ** hi; f[4].set(c, 0.62, sr); f[5].set(c, q, sr); f[6].set(c, 0.62, sr); f[7].set(c, q, sr); }
      const dl = (lpT - this.lpMix) * kr, dh = (hpT - this.hpMix) * kr, dw = (wT - this.width) * kr;
      const dm = (1 / (1 + 0.5 * res * Math.max(lpT, hpT)) - this.makeup) * kr;
      for (let i = o; i < e; i++) {
        let x = clampN(inL[i], -8, 8), y = clampN(inR[i], -8, 8);
        this.lpMix += dl; this.hpMix += dh; this.width += dw; this.makeup += dm;
        if (useLp) {
          f[0].tick(x); f[1].tick(f[0].lp); f[2].tick(y); f[3].tick(f[2].lp);
          x += (f[1].lp - x) * this.lpMix; y += (f[3].lp - y) * this.lpMix;
        }
        if (useHp) {
          f[4].tick(x); f[5].tick(f[4].hp); f[6].tick(y); f[7].tick(f[6].hp);
          x += (f[5].hp - x) * this.hpMix; y += (f[7].hp - y) * this.hpMix;
        }
        const m = (x + y) * 0.5, s = (x - y) * 0.5;
        this.side += (s - this.side) * this.hpK;
        const sd = (s - this.side) * this.width;
        L[i] = (m + sd) * this.makeup; R[i] = (m - sd) * this.makeup;
      }
      this.lpMix = lpT; this.hpMix = hpT; this.width = wT;
    }
    if (Math.abs(this.side) < 1e-15) this.side = 0;
    for (const x of f) x.clean();
  }
}

/** Build-up riser: filtered stereo noise and a faint rising whistle, chopped in tempo. */
export class Riser {
  private rnd = new Rand(21); private amt = new Smooth(); private g = 0;
  private a = new Svf(); private b = new Svf(); private ha = new Svf(); private hb = new Svf();
  private beat = 0; private phase = 0; private trem = 1;
  constructor(private sr: number) {}
  /** beat: transport position in beats; bps: beats per second */
  process(L: Float32Array, R: Float32Array, n: number, amount: number, beat: number, bps: number): boolean {
    const target = clampN(amount, 0, 1), sr = this.sr;
    let a = this.amt.step(target, smoothK(0.03, sr, n));
    if (target === 0 && a < 1e-4) { a = 0; this.amt.snap(0); }
    // Free-run between control updates, leaning towards the transport.
    let err = finite(beat, this.beat) - this.beat; err -= Math.round(err);
    this.beat += clampN(bps, 0.2, 8) * n / sr + (Math.abs(err) > 0.2 ? err : err * 0.03);
    this.beat -= Math.floor(this.beat);
    if (a === 0 && this.g === 0) { L.fill(0, 0, n); R.fill(0, 0, n); return false; }
    const fc = 260 * (9500 / 260) ** a, q = 0.9 + 2.2 * a;
    this.a.set(fc, q, sr); this.b.set(fc * 1.04, q, sr); this.ha.set(fc * 0.45, 0.7, sr); this.hb.set(fc * 0.45, 0.7, sr);
    const div = a < 0.5 ? 2 : a < 0.82 ? 4 : 8, x = (this.beat * div) % 1;
    const chop = 0.5 + 0.5 * Math.cos(Math.PI * 2 * x), depth = 0.35 + 0.45 * a;
    const tT = 1 - depth + depth * chop * chop, gT = a ** 1.4 * 0.42;
    const dt = (tT - this.trem) / n, dg = (gT - this.g) / n, inc = (fc * 0.5) / sr;
    for (let i = 0; i < n; i++) {
      this.trem += dt; this.g += dg;
      this.a.tick(this.rnd.bi()); this.b.tick(this.rnd.bi());
      this.ha.tick(this.a.lp); this.hb.tick(this.b.lp);
      this.phase += inc; if (this.phase >= 1) this.phase -= 1;
      const w = sine(this.phase) * 0.09, g = this.trem * this.g;
      L[i] = (this.ha.hp + w) * g; R[i] = (this.hb.hp + w) * g;
    }
    this.trem = tT; this.g = gT;
    return true;
  }
}
