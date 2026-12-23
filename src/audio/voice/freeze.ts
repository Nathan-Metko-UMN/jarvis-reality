import { clampN, Rand } from '../engine/dsp/common';
import type { History } from './history';
import type { GrainSource, LiveMarks } from './psola';

/** Cycles held; the walk in pick() needs 6. */
const MAX = 48, MIN = 6;

/** A held vowel: up to 0.4 s of the voice whose cycles are replayed in an ever-changing order. */
export class Frozen implements GrainSource {
  readonly buf: Float32Array; readonly mask: number;
  base = 320; at = 0; period = 320; gain = 1;
  held = false;
  private readonly t = new Float64Array(MAX); private readonly p = new Float32Array(MAX); private readonly g = new Float32Array(MAX);
  private readonly sharp = new Float32Array(MAX); private readonly like = new Float32Array(MAX); private readonly sorted = new Float32Array(MAX);
  private n = 0; private i = 0; private readonly rand = new Rand(11);

  constructor(size: number) { this.buf = new Float32Array(size); this.mask = size - 1; }

  release() { this.held = false; }

  /** Takes the last steady stretch of the voice; false if there is none (yet). */
  capture(m: LiveMarks, sr: number): boolean {
    const { wide } = m, slots = m.t.length, newest = wide.end - 4;
    if (m.count === m.run || newest - m.last > 0.3 * sr) return false;
    const oldest = Math.max(newest - 0.4 * sr, newest - this.mask + 0.05 * sr), { buf, mask } = wide;
    let n = 0, loudest = 0;
    for (let i = m.count - 1; i >= m.run && i > m.count - slots && n < MAX; i--) {
      const t = m.t[i % slots], p = m.p[i % slots], a = Math.round(t - p), b = Math.round(t + p);
      if (t + p > newest) continue;
      if (t - p < oldest) break;
      let e = 1e-12, sharp = 0;
      for (let k = a; k < b; k++) { const x = buf[k & mask]; e += x * x; sharp += (buf[(k + 1) & mask] - 2 * x + buf[(k - 1) & mask]) ** 2; }
      this.t[n] = t; this.p[n] = p; this.sharp[n] = sharp / (b - a); this.g[n] = e / (b - a);
      loudest = Math.max(loudest, this.g[n++]);
    }
    if (n < MIN || loudest < 1e-6) return false;
    // The newest cycle with an open mouth is the vowel; keep the others that look like it.
    const dull = 0.3 * this.median(this.sharp, n);
    let ref = 0; while (ref < n - 1 && (this.g[ref] < 0.4 * loudest || this.sharp[ref] < dull)) ref++;
    const rt = this.t[ref], rp = this.p[ref], energy = this.g[ref];
    for (let i = 0; i < n; i++) this.like[i] = this.g[i] < 0.12 * energy || Math.abs(this.p[i] / rp - 1) > 0.08 ? 0 : this.alike(wide, rt, this.t[i], rp);
    const s = this.sorted; s.fill(0); for (let i = 0; i < n; i++) s[i] = this.like[i]; s.sort();
    const enough = Math.min(0.9, s[MAX - MIN]);
    if (enough < 0.2) return false;
    let kept = 0;
    for (let i = 0; i < n; i++) {
      if (this.like[i] < enough) continue;
      this.t[kept] = this.t[i]; this.p[kept] = this.p[i]; this.g[kept++] = clampN(Math.sqrt(energy / this.g[i]), 0.5, 3);
    }
    this.buf.set(buf); // same size and addressing as the live history
    this.n = kept; this.base = this.median(this.p, kept); this.i = (this.rand.next() * kept) | 0; this.held = true;
    return true;
  }

  /** Likeness (-1..1) of the cycles around two marks. Works on the slope of the signal, where the upper formants count too. */
  private alike({ buf, mask }: History, a: number, b: number, period: number): number {
    let ab = 0, e = 1e-12;
    for (let i = Math.round(a - period / 2), k = Math.round(b - period / 2), end = i + period; i < end; i++, k++) {
      const x = buf[i & mask] - buf[(i - 1) & mask], y = buf[k & mask] - buf[(k - 1) & mask]; ab += x * y; e += x * x + y * y;
    }
    return (2 * ab) / e;
  }

  private median(a: Float32Array, n: number) {
    const s = this.sorted; s.fill(Infinity); for (let i = 0; i < n; i++) s[i] = a[i];
    s.sort(); return s[n >> 1];
  }

  /** Random walk with no standing still: neighbouring cycles fit together, yet no order ever repeats. */
  pick() {
    let step = 1 + (this.rand.next() * 3 | 0); if (this.rand.next() < 0.5) step = -step;
    let i = this.i + step; if (i < 0 || i >= this.n) i = this.i - step;
    this.i = i; this.at = this.t[i]; this.period = this.p[i]; this.gain = this.g[i];
  }
}
