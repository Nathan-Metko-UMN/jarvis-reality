import { clampN, finite, Rand, smoothK } from '../engine/dsp/common';

/** Second-order Butterworth sections in series. */
export class Butterworth {
  private readonly c: number[][]; private readonly z: Float64Array;
  constructor(kind: 'low' | 'high', hz: number, sr: number, sections = 2) {
    const w = (2 * Math.PI * hz) / sr, cos = Math.cos(w), sin = Math.sin(w), order = sections * 2;
    this.z = new Float64Array(sections * 2);
    this.c = Array.from({ length: sections }, (_, i) => {
      const alpha = sin * Math.sin((Math.PI * (2 * i + 1)) / (2 * order)), a0 = 1 + alpha;
      const b = kind === 'low' ? (1 - cos) / 2 : (1 + cos) / 2;
      return [b / a0, (kind === 'low' ? 2 : -2) * b / a0, (-2 * cos) / a0, (1 - alpha) / a0];
    });
  }
  process(x: Float32Array, n: number) {
    const { z } = this;
    for (let s = 0; s < this.c.length; s++) {
      const [b0, b1, a1, a2] = this.c[s]; let z1 = z[2 * s], z2 = z[2 * s + 1];
      for (let i = 0; i < n; i++) { const v = x[i], y = b0 * v + z1; z1 = b1 * v - a1 * y + z2; z2 = b0 * v - a2 * y; x[i] = y; }
      z[2 * s] = z1; z[2 * s + 1] = z2;
    }
  }
  reset() { this.z.fill(0); }
}

/** Brings a quiet laptop microphone to a steady level and tells speech from room noise. */
export class InputStage {
  /** 0..1, applied to the delayed voice, so it opens before the first consonant is heard. */
  gate = 0;
  /** Root mean square of the high-passed input. */
  rms = 0;
  private power = 0; private floor = 0.0006; private hold = 0; private open = false;
  private level = 2; private last = 2; private env = 0; private most = 8;
  private readonly hp: Butterworth; private readonly rand = new Rand(5);
  private readonly attack: number; private readonly release: number;

  constructor(private readonly sr: number) {
    this.hp = new Butterworth('high', 75, sr);
    this.attack = smoothK(0.003, sr); this.release = smoothK(0.12, sr);
  }

  /** Gives up the make-up gain that lets the room ring; it may come back slowly. */
  calm() { this.most = 1; }

  /** x is made finite and high-passed in place; call shape() next. */
  clean(x: Float32Array, n: number) {
    // The faint noise keeps every filter behind it out of the slow denormal range.
    for (let i = 0; i < n; i++) x[i] = clampN(finite(x[i], 0), -2, 2) + this.rand.bi() * 1e-9;
    this.hp.process(x, n);
  }

  shape(x: Float32Array, n: number, voiced: boolean) {
    const { sr } = this; let e = 0;
    for (let i = 0; i < n; i++) e += x[i] * x[i];
    this.power += (e / n - this.power) * smoothK(0.012, sr, n);
    const rms = (this.rms = Math.sqrt(this.power));

    // The noise floor sinks quickly and rises slowly, and never while somebody holds a note.
    if (rms < this.floor) this.floor += (rms - this.floor) * smoothK(0.08, sr, n);
    else if (!voiced) this.floor *= 1 + n / (0.9 * sr);
    this.floor = clampN(this.floor, 0.00012, 0.02);
    const threshold = Math.max(this.floor * 2.6, 0.0007) * (this.open ? 0.6 : 1);
    this.open = rms > threshold || (voiced && rms > 0.0005);
    this.hold = this.open ? 0.12 * sr : this.hold - n;
    const target = this.hold > 0 ? 1 : 0;
    this.gate += (target - this.gate) * smoothK(target ? 0.002 : 0.09, sr, n);

    this.most = Math.min(8, this.most * (1 + (0.04 * n) / sr));
    if (this.level > this.most) this.level += (this.most - this.level) * smoothK(0.03, sr, n);
    if (this.open && rms > threshold * 1.5) {
      const want = clampN(0.13 / rms, 0.5, this.most);
      this.level *= (want / this.level) ** smoothK(want > this.level ? 0.9 : 0.25, sr, n);
    }
    const from = this.last, slope = (this.level - from) / n;
    for (let i = 0; i < n; i++) {
      const v = x[i] * (from + slope * (i + 1)), a = Math.abs(v);
      this.env += (a - this.env) * (a > this.env ? this.attack : this.release);
      x[i] = this.env > 0.45 ? v * Math.sqrt(0.45 / this.env) : v;
    }
    this.last = this.level;
  }

  reset() { this.hp.reset(); this.power = this.env = this.gate = 0; this.level = this.last = 2; this.floor = 0.0006; this.hold = 0; this.open = false; this.most = 8; }
}

const N = 1024, HOP = 512;
/** Below this a laptop speaker cannot feed back, but a voice can sound like one plain tone. */
const LOWEST_HOWL = 300;
const PROBE_FRAMES = 14;
/**
 * Stops speaker-to-microphone feedback. A clean howl is one steady tone that keeps growing, which singing never is,
 * and is ducked within some 10 ms. A room that merely rings sounds much like a hummed note, so a suspiciously plain,
 * long sound is put to the test: the output dips by 9 dB for up to 0.15 s, and only feedback follows the dip (twice).
 * Afterwards the output comes back below the level at which it rang.
 */
export class HowlGuard {
  /** Gain for the whole output. */
  gain = 1;
  /** True while ducking. */
  active = false;
  /** True for a few seconds after every howl, for a hint on screen. */
  get recent() { return this.since < 4; }
  private since = 1e9; private ceiling = 1;
  private readonly x = new Float32Array(N); private fill = 0;
  private readonly re = new Float32Array(N); private readonly im = new Float32Array(N);
  private readonly win = new Float32Array(N); private readonly cos = new Float32Array(N / 2); private readonly sin = new Float32Array(N / 2);
  private bin = 0; private steady = 0; private rising = 0; private startLevel = 0; private lastLevel = 0; private anchor = 0;
  private plain = 0; private centre = 0; private probe = 0; private before = 0; private trust = 0; private patience = 4; private suspect = 0; private sung = 0;

  constructor(private readonly sr: number) {
    for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    for (let i = 0; i < N / 2; i++) { this.cos[i] = Math.cos((2 * Math.PI * i) / N); this.sin[i] = -Math.sin((2 * Math.PI * i) / N); }
  }

  /** Feed the high-passed microphone signal before any gain. `sung` = pitch in Hz of a clear voice, else 0. */
  process(x: Float32Array, n: number, sung: number) {
    this.sung = sung;
    for (let i = 0; i < n; i++) {
      this.x[this.fill++] = x[i];
      if (this.fill === N) { this.analyse(); this.x.copyWithin(0, HOP); this.fill = N - HOP; }
    }
    this.since += n / this.sr;
    this.active = this.since < 0.35;
    if (!this.active) this.ceiling = Math.min(1, this.ceiling * (1 + (0.04 * n) / this.sr));
    const target = this.active ? 0.05 : this.probe ? 0.35 * this.ceiling : this.ceiling;
    this.gain += (target - this.gain) * smoothK(this.active ? 0.006 : this.probe || target < this.gain ? 0.01 : this.since < 2 ? 0.3 : 0.03, this.sr, n);
  }

  private howl() {
    if (!this.active) this.ceiling = Math.max(0.1, this.ceiling * 0.5);
    this.active = true; this.since = 0;
    this.steady = this.rising = this.plain = this.probe = this.trust = this.suspect = 0; this.patience = 4;
  }

  private analyse() {
    const { re, im } = this, frame = HOP / this.sr; let total = 1e-12, peak = 0, k = 1;
    for (let i = 0; i < N; i++) { re[i] = this.x[i] * this.win[i]; im[i] = 0; }
    this.fft();
    for (let i = 1; i < N / 2; i++) { const e = re[i] * re[i] + im[i] * im[i]; re[i] = e; total += e; if (e > peak) { peak = e; k = i; } }
    const level = Math.sqrt(total / 0.375) / (N / 2) * Math.SQRT1_2;
    if (this.probe) {
      if (level < 0.5 * this.before) {
        // The singer may just have stopped: only a second proof counts.
        if (this.suspect > 0) { this.howl(); return; }
        this.probe = this.plain = 0; this.suspect = 3;
      } else if (--this.probe === 0) { this.trust = this.patience; this.patience = Math.min(60, this.patience * 2); this.plain = 0; }
    }
    this.trust -= frame; this.suspect -= frame;
    const at0 = (k * this.sr) / N;
    if (level < 0.002 || at0 < LOWEST_HOWL) { this.steady = this.rising = this.plain = 0; return; }

    // Ringing room: most of the sound within +-4 bins (190 Hz) of one place for some time, and not as overtones of a voice.
    const f0 = Math.round((this.sung * N) / this.sr), voice = f0 > 0 && f0 < 0.6 * k && this.around(f0, 1) > 0.003 * total;
    if (voice || this.around(k, 4) < 0.75 * total || Math.abs(k - this.centre) > 3) { this.plain = 0; this.centre = k; }
    else if (++this.plain * frame > (this.suspect > 0 ? 0.15 : 0.7) && !this.probe && this.trust <= 0 && !this.active && level > 0.012) { this.probe = PROBE_FRAMES; this.before = level; }

    // Clean howl.
    if (this.around(k, 2) < 0.85 * total) { this.steady = this.rising = 0; return; }
    const a = Math.log(re[k - 1] + 1e-20), b = Math.log(re[k]), c = Math.log(re[k + 1] + 1e-20), at = k + (0.5 * (a - c)) / (a - 2 * b + c);
    if (Math.abs(at - this.bin) > Math.max(0.06, 0.003 * at)) { this.steady = this.rising = 0; this.anchor = at; }
    if (Math.abs(at - this.anchor) > Math.max(0.03, 0.0025 * at)) { this.steady = 0; this.anchor = at; }
    this.steady++;
    if (this.rising && level > this.lastLevel * 1.04) this.rising++; else { this.rising = 1; this.startLevel = level; }
    this.bin = at; this.lastLevel = level;
    const growing = this.rising * frame > 0.09 && level > 4 * this.startLevel && level > 0.03;
    const ringing = this.steady * frame > 0.45 && level > 0.12;
    if (growing || ringing) this.howl();
  }

  /** Energy within +-w bins of k. */
  private around(k: number, w: number) { let e = 0; for (let i = Math.max(1, k - w); i <= Math.min(N / 2 - 1, k + w); i++) e += this.re[i]; return e; }

  private fft() {
    const { re, im, cos, sin } = this;
    for (let i = 1, j = 0; i < N; i++) {
      let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
      if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } // im is still all zero
    }
    for (let size = 2; size <= N; size *= 2) {
      const h = size / 2, st = N / size;
      for (let s = 0; s < N; s += size) for (let i = 0; i < h; i++) {
        const c = cos[i * st], d = sin[i * st], p = s + i, q = p + h;
        const r = re[q] * c - im[q] * d, m = re[q] * d + im[q] * c;
        re[q] = re[p] - r; im[q] = im[p] - m; re[p] += r; im[p] += m;
      }
    }
  }

  reset() { this.gain = this.ceiling = 1; this.since = 1e9; this.fill = this.steady = this.rising = this.plain = this.probe = this.trust = this.suspect = 0; this.active = false; this.x.fill(0); }
}
