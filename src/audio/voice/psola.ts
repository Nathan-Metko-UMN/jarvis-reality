import { clampN, sine } from '../engine/dsp/common';
import { type History, similarity, summit } from './history';

const MARKS = 256;

/** What a GrainVoice reads: pick() points `at`/`period`/`gain` to one cycle of the source. */
export interface GrainSource {
  readonly buf: Float32Array; readonly mask: number;
  /** Current period of the source in samples. */
  readonly base: number;
  at: number; period: number; gain: number;
  /** The cycle closest to `want` whose centre is not after `latest` (sample numbers). */
  pick(want: number, latest: number): void;
}

/** Follows the live voice cycle by cycle: one mark per period, each at the energy centre of its glottal pulse. */
export class LiveMarks implements GrainSource {
  readonly t = new Float64Array(MARKS); readonly p = new Float32Array(MARKS);
  /** Marks written so far; mark i lives in slot i % MARKS. The current voiced run starts at mark `run`. */
  count = 0; run = 0;
  active = false;
  base = 320; at = 0; period = 320; gain = 1;
  readonly buf: Float32Array; readonly mask: number;
  constructor(readonly wide: History, private readonly low: History) { this.buf = wide.buf; this.mask = wide.mask; }

  private push(t: number, p: number) { const i = this.count++ % MARKS; this.t[i] = t; this.p[i] = p; }
  get last() { return this.t[(this.count - 1) % MARKS]; }

  /** `reach` = how far back (samples) marks must exist when a voice starts. */
  update(voiced: boolean, period: number, reach: number) {
    if (!voiced) { this.active = false; return; }
    this.base = period;
    const end = this.low.end;
    if (!this.active) {
      this.active = true; this.run = this.count;
      let c = end - 0.5 * period; c += this.centre(c, period);
      if (c > end - 0.25 * period) c -= period;
      for (let k = Math.ceil((c - end + reach) / period); k >= 0; k--) this.push(c - k * period, period);
      return;
    }
    for (let c = this.last + period; c + 0.25 * period <= end; c = this.last + period) {
      c = this.match(period);
      const e = this.centre(c, period);
      this.push(c + clampN(0.08 * e, -0.01 * period, 0.01 * period), period);
    }
  }

  /** Next mark: where the waveform looks most like it did around the last one. */
  private match(period: number): number {
    const last = this.last, a = Math.round(last), ahead = Math.floor(period * 0.25), w = Math.round(period), c = Math.round(period);
    const span = Math.max(2, Math.round(period * 0.1)), stride = Math.max(1, Math.round(period / 160));
    let best = -2, at = c, l = -2, r = -2, prev = -2;
    for (let d = c - span; d <= c + span; d++) {
      if (a + d + ahead > this.low.end) break;
      const v = similarity(this.low, a + ahead, a + d + ahead, w, stride);
      if (d === at + 1 && prev === best) r = v;
      if (v > best) { best = v; at = d; l = prev; r = -2; }
      prev = v;
    }
    return last + (best > 0.5 ? at + (l > -2 && r > -2 ? summit(l, best, r) : 0) : period);
  }

  /** Distance from c to the centre of energy of its cycle, -P/2..P/2. */
  private centre(c: number, period: number): number {
    const { buf, mask } = this.low, a = Math.round(c - 0.75 * period), n = Math.round(period), stride = Math.max(1, n >> 6);
    let re = 0, im = 0;
    for (let i = 0; i < n; i += stride) { const e = buf[(a + i) & mask] ** 2, ph = (a + i - c) / period + 1; re += e * sine(ph + 0.25); im += e * sine(ph); }
    return (Math.atan2(im, re) / (2 * Math.PI)) * period;
  }

  pick(want: number, latest: number) {
    const target = Math.min(want, latest); let i = this.count - 1;
    if (target > this.t[i % MARKS] + 0.5 * this.base) { // not marked yet: assume the voice goes on like this
      this.period = this.base;
      this.at = this.t[i % MARKS] + Math.floor((target - this.t[i % MARKS]) / this.base + 0.5) * this.base;
      if (this.at > latest) this.at -= this.base;
      return;
    }
    const first = Math.max(this.run, this.count - MARKS + 1);
    while (i > first && (this.t[i % MARKS] > latest || Math.abs(this.t[(i - 1) % MARKS] - want) < Math.abs(this.t[i % MARKS] - want))) i--;
    this.at = this.t[i % MARKS]; this.period = this.p[i % MARKS];
  }
}

const HANN = new Float32Array(4098);
for (let i = 0; i < HANN.length; i++) HANN[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 4096);

const GRAINS = 20;
/**
 * One voice made of windowed single cycles. The distance between cycles sets the pitch, the speed at which each
 * cycle is read sets the formants, so the two are independent.
 */
export class GrainVoice {
  private readonly t0 = new Float64Array(GRAINS); private readonly s0 = new Float64Array(GRAINS);
  private readonly len = new Float32Array(GRAINS); private readonly rate = new Float32Array(GRAINS); private readonly amp = new Float32Array(GRAINS);
  private live = 0;
  private next = 0; private running = false;
  constructor(private readonly sr: number) {}

  stop() { this.running = false; this.live = 0; }

  /** Adds n samples to out. `now` = number of the first one; `delay` = how far the output trails the input. */
  process(src: GrainSource, out: Float32Array, n: number, now: number, ratio: number, rate: number, delay: number) {
    const base = src.base;
    ratio = clampN(ratio, (17 * base) / this.sr, (2400 * base) / this.sr);
    // Above the lowest formant a voice would fade away; singers open their mouth there, which moves the formants up.
    const high = (ratio * this.sr) / (base * 800); if (high > 1) rate *= Math.min(2, high ** 0.7);
    const half = base / rate;
    const step = base / ratio;
    if (!this.running) { // join as if it had been sounding already, in phase with the plain delayed voice
      this.running = true; this.live = 0;
      src.pick(now - delay, now);
      this.next = src.at + delay;
      while (this.next > now - half) this.next -= step;
    }
    if (this.next < now - 2 * half - step) this.next = now - half;
    while (this.next - half < now + n) { this.spawn(src, this.next, ratio, rate, delay); this.next += step; }

    const { buf, mask } = src;
    for (let g = 0; g < this.live; g++) {
      const t0 = this.t0[g], len = this.len[g], rt = this.rate[g], s0 = this.s0[g], amp = this.amp[g], w = 4096 / len;
      const from = Math.max(0, Math.ceil(t0 - now)), to = Math.min(n, Math.ceil(t0 + len - now));
      for (let i = from; i < to; i++) {
        const age = now + i - t0, x = s0 + age * rt, k = Math.floor(x), f = x - k;
        const a = buf[(k - 1) & mask], b = buf[k & mask], c = buf[(k + 1) & mask], d = buf[(k + 2) & mask];
        const c1 = 0.5 * (c - a), c2 = a - 2.5 * b + 2 * c - 0.5 * d, c3 = 0.5 * (d - a) + 1.5 * (b - c);
        out[i] += (((c3 * f + c2) * f + c1) * f + b) * HANN[(age * w + 0.5) | 0] * amp;
      }
      if (t0 + len <= now + n) this.drop(g--);
    }
  }

  private spawn(src: GrainSource, ts: number, ratio: number, rate: number, delay: number) {
    src.pick(ts - delay, ts + src.base / rate - src.base * 1.02 - 3);
    if (this.live === GRAINS) this.drop(0);
    const g = this.live++, p = src.period;
    this.t0[g] = ts - p / rate; this.s0[g] = src.at - p; this.len[g] = (2 * p) / rate; this.rate[g] = rate;
    // More cycles per second or longer ones carry more power; the voice should stay equally loud.
    this.amp[g] = src.gain * clampN(Math.sqrt(rate / ratio), 0.3, 2);
  }

  private drop(g: number) {
    const l = --this.live;
    this.t0[g] = this.t0[l]; this.s0[g] = this.s0[l]; this.len[g] = this.len[l]; this.rate[g] = this.rate[l]; this.amp[g] = this.amp[l];
  }
}
