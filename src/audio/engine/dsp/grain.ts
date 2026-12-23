import { Rand, Smooth, clampN, sine, smoothK } from './common';
import type { GrainBuffer } from './grainbuffer';

export interface GrainControls {
  gate: number; position: number; speed: number; pitch: number; size: number; spray: number; level: number;
}
const POOL = 20, OVERLAP = 4;
const RANGE = 120, CORR = 256; // quarter-rate samples: +-10 ms search over a 21 ms window at 48 kHz
const FINE = 6, FCORR = 256;

class Grain {
  buf: GrainBuffer | null = null;
  pos = 0; rate = 1; mip = 0; age = 0; len = 1; gl = 0; gr = 0;
}

/**
 * Granular time-stretcher. Every new grain is slid by up to 10 ms to the place where it lines up best
 * with the waveform the previous grain is playing (WSOLA), so held tones stay smooth at any speed.
 */
export class GrainPlayer {
  private grains = Array.from({ length: POOL }, () => new Grain());
  private buf: GrainBuffer | null = null;
  private last: Grain | null = null;
  private rnd: Rand;
  private pos = new Smooth(0.5); private speed = new Smooth(1); private pitch = new Smooth(); private level = new Smooth();
  private offset = 0; private wait = 0; private dir = 1; private gain = 0; private flip = 1;
  private ref = new Float32Array(CORR); private cand = new Float32Array(CORR + 2 * RANGE);
  private fref = new Float32Array(FCORR); private fcand = new Float32Array(FCORR + 2 * FINE);
  active = false;

  constructor(private sr: number, seed = 5) { this.rnd = new Rand(seed); }

  /** Swapping while playing is click-free: sounding grains finish on the old buffer. */
  setBuffer(b: GrainBuffer) { this.buf = b; }
  /** 0..1 */
  get playhead(): number { const p = this.pos.y + this.offset; return p - Math.floor(p); }

  process(L: Float32Array, R: Float32Array, n: number, c: GrainControls): boolean {
    L.fill(0, 0, n); R.fill(0, 0, n);
    const gate = c.gate > 0.5 && this.buf !== null, sr = this.sr;
    if (!gate && !this.active) return false;
    if (!this.active) {
      this.active = true; this.offset = 0; this.wait = 0; this.last = null;
      this.pos.snap(clampN(c.position, 0, 1)); this.pitch.snap(clampN(c.pitch, -24, 24)); this.speed.snap(clampN(c.speed, -4, 4));
    }
    const buf = this.buf!;
    if (gate) {
      const before = this.pos.y;
      const p = this.pos.step(clampN(c.position, 0, 1), smoothK(0.025, sr, n));
      this.speed.step(clampN(c.speed, -4, 4), smoothK(0.03, sr, n));
      this.pitch.step(clampN(c.pitch, -24, 24), smoothK(0.02, sr, n));
      // Playback runs on from the hand; scrubbing pulls the playhead back under the hand.
      this.offset *= Math.exp(-14 * Math.abs(p - before));
    }
    this.offset += (this.speed.y * n) / buf.frames;
    this.offset -= Math.round(this.offset);
    const level = this.level.step(gate ? clampN(c.level, 0, 1) : 0, smoothK(gate ? 0.02 : 0.22, sr, n));

    const size = clampN(c.size, 0.02, 0.4), spray = clampN(c.spray, 0, 1);
    const sounding = gate || level > 1e-5;
    this.wait -= n;
    if (sounding) {
      while (this.wait < 0) {
        // `wait` is where inside this block the grain is due, so spacing is sample accurate.
        this.spawn(buf, size, spray, clampN(n + this.wait, 0, n - 1) | 0, n);
        this.wait += (size * sr) / OVERLAP * (1 + spray * 0.5 * this.rnd.bi());
      }
    } else this.wait = 0;

    let any = false;
    for (const g of this.grains) if (g.buf) { this.render(g, L, R, n); any = true; }
    const g0 = this.gain, dg = (level - g0) / n;
    for (let i = 0; i < n; i++) { const a = g0 + dg * (i + 1); L[i] *= a; R[i] *= a; }
    this.gain = level;
    if (!sounding && !any) { this.active = false; this.level.snap(0); this.gain = 0; }
    return true;
  }

  private spawn(buf: GrainBuffer, size: number, spray: number, at: number, n: number) {
    let g: Grain | null = null;
    for (const x of this.grains) if (!x.buf) { g = x; break; }
    if (!g) return;
    const N = buf.frames, sp = this.speed.y;
    if (sp < -0.03) this.dir = -1; else if (sp > 0.03) this.dir = 1;
    const rate = this.dir * 2 ** (this.pitch.y / 12), len = Math.round(size * this.sr);
    let start = (this.pos.y + this.offset) * N + sp * (at - n) - rate * len * 0.5;
    if (spray > 0) start += this.rnd.bi() * (spray * spray * 0.35 * N + spray * 0.03 * this.sr);
    const prev = this.last;
    if (prev && prev.buf === buf && spray < 0.4 && prev.rate * rate > 0)
      start = this.align(buf, start, prev.pos + prev.rate * (at + Math.min(0, prev.age)), this.dir);
    start = ((start % N) + N) % N;
    const ar = Math.abs(rate);
    g.buf = buf; g.pos = start; g.rate = rate; g.mip = ar > 2.4 ? 2 : ar > 1.2 ? 1 : 0;
    g.len = len; g.age = -at; // starts `at` samples into this block
    // Coherent grains add in amplitude, scattered ones in power.
    const amp = 0.5 + 0.28 * spray;
    this.flip = -this.flip;
    const pan = this.flip * (0.04 + 0.7 * spray) * (0.4 + 0.6 * this.rnd.next()), th = (pan + 1) * Math.PI / 4;
    g.gl = amp * Math.SQRT2 * Math.cos(th); g.gr = amp * Math.SQRT2 * Math.sin(th);
    this.last = g;
  }

  /** Returns the start near `want` that best continues the waveform at `cont`. */
  private align(buf: GrainBuffer, want: number, cont: number, dir: number): number {
    const { mono } = buf, M = mono.length, N = buf.frames, { ref, cand, fref, fcand } = this;
    const wrap = (i: number, m: number) => ((i % m) + m) % m;
    let r = wrap(Math.round(cont / 4), M), k = wrap(Math.round(want / 4) - dir * RANGE, M), er = 1e-9;
    for (let i = 0; i < CORR; i++) { const v = (ref[i] = mono[r]); er += v * v; r += dir; if (r >= M) r = 0; else if (r < 0) r = M - 1; }
    for (let i = 0; i < cand.length; i++) { cand[i] = mono[k]; k += dir; if (k >= M) k = 0; else if (k < 0) k = M - 1; }
    if (er < 1e-6) return want;
    let e = 1e-9, best = -Infinity, off = 0;
    for (let i = 0; i < CORR; i++) e += cand[i] * cand[i];
    for (let o = 0; o <= 2 * RANGE; o++) {
      let s = 0; for (let i = 0; i < CORR; i++) s += ref[i] * cand[o + i];
      const score = (s / Math.sqrt(Math.max(e, 1e-9))) * (1 - 0.12 * Math.abs(o - RANGE) / RANGE);
      if (score > best) { best = score; off = o - RANGE; }
      if (o < 2 * RANGE) e += cand[o + CORR] ** 2 - cand[o] ** 2;
    }
    if (best <= 0) return want;
    // Refine at full rate; keep the sub-sample phase of the running grain.
    const { l, r: rr } = buf.mips[0], ci = Math.floor(cont), frac = cont - ci;
    const base = Math.round(want / 4) * 4 + dir * off * 4;
    let a = wrap(ci, N), b = wrap(base - dir * FINE, N);
    for (let i = 0; i < FCORR; i++) { fref[i] = l[a + 1] + rr[a + 1]; a += dir; if (a >= N) a = 0; else if (a < 0) a = N - 1; }
    for (let i = 0; i < fcand.length; i++) { fcand[i] = l[b + 1] + rr[b + 1]; b += dir; if (b >= N) b = 0; else if (b < 0) b = N - 1; }
    let fb = -Infinity, fo = 0;
    for (let o = 0; o <= 2 * FINE; o++) {
      let s = 0, q = 1e-9;
      for (let i = 0; i < FCORR; i++) { const v = fcand[o + i]; s += fref[i] * v; q += v * v; }
      s /= Math.sqrt(q); if (s > fb) { fb = s; fo = o - FINE; }
    }
    return base + dir * fo + frac;
  }

  private render(g: Grain, L: Float32Array, R: Float32Array, n: number) {
    const buf = g.buf!, { l, r } = buf.mips[g.mip], div = 1 << g.mip, N = buf.frames / div;
    let i = 0;
    if (g.age < 0) { i = -g.age; g.age = 0; }
    let p = g.pos / div; const step = g.rate / div, inv = 0.5 / g.len;
    let age = g.age;
    const { gl, gr } = g, end = Math.min(n, i + g.len - age);
    for (; i < end; i++) {
      const j = p | 0, t = p - j;
      const w = sine(age * inv), e = w * w;
      const a0 = l[j], a1 = l[j + 1], a2 = l[j + 2], a3 = l[j + 3];
      const b0 = r[j], b1 = r[j + 1], b2 = r[j + 2], b3 = r[j + 3];
      // 4-point Hermite
      L[i] += ((((1.5 * (a1 - a2) + 0.5 * (a3 - a0)) * t + (a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3)) * t + 0.5 * (a2 - a0)) * t + a1) * e * gl;
      R[i] += ((((1.5 * (b1 - b2) + 0.5 * (b3 - b0)) * t + (b0 - 2.5 * b1 + 2 * b2 - 0.5 * b3)) * t + 0.5 * (b2 - b0)) * t + b1) * e * gr;
      p += step; if (p >= N) p -= N; else if (p < 0) { p += N; if (p >= N) p = 0; }
      age++;
    }
    g.pos = p * div; g.age = age;
    if (age >= g.len) { g.buf = null; if (this.last === g) this.last = null; }
  }
}
