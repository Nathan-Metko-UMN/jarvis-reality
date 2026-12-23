import type { BeatMap } from './beatMap';

/** Peak resolution: 16 bins per beat, 8 bars maximum. */
export const BINS_PER_BEAT = 16;
export const MAX_BINS = 8 * 4 * BINS_PER_BEAT;
const MAX_POINTS = 256, MAX_ONSETS = 1024;

/** Sizes in samples that depend on the sample rate. */
export interface Sizes {
  sr: number;
  /** crossfade at the loop seam and in front of a transient */
  fade: number;
  /** samples kept before the start of a clip (>= fade) */
  pre: number;
  /** samples kept after the end of a clip */
  post: number;
}
export function sizesFor(sr: number): Sizes {
  const fade = Math.round(sr * 0.006);
  return { sr, fade, pre: fade + 32, post: Math.round(sr * 0.04) };
}
/** Buffer length that holds `bars` at `minBpm`. */
export const capacityFor = (bars: number, minBpm: number, s: Sizes) =>
  s.pre + Math.ceil((bars * 4 * 60 / minBpm) * s.sr) + s.post + 256;

/**
 * Recorded audio plus the mapping from musical position to sample index. The mapping has more than one piece
 * only if the tempo moved while the clip was being recorded. Index 0 is the clip's first beat; indices
 * -pre..-1 hold the pre-roll used by the seam crossfade.
 */
export class Clip {
  startBeat = 0; beats = 4;
  /** Exact length in samples, known once the end has been written. */
  len = Infinity;
  private pb = new Float64Array(MAX_POINTS);
  private ps = new Float64Array(MAX_POINTS);
  /** samples per beat of each piece */
  private pf = new Float64Array(MAX_POINTS);
  private pn = 0;
  readonly onsets = new Int32Array(MAX_ONSETS);
  onsetCount = 0;
  /** Peak per 1/16 beat, relative to the track's anchor. */
  readonly peaks = new Float32Array(MAX_BINS);

  constructor(public l: Float32Array, public r: Float32Array, readonly pre: number) {}

  begin(startBeat: number, beats: number, samplesPerBeat: number): void {
    this.startBeat = startBeat; this.beats = beats; this.len = Infinity;
    this.pb[0] = 0; this.ps[0] = 0; this.pf[0] = samplesPerBeat; this.pn = 1;
    this.onsetCount = 0;
  }
  /** Tempo changed while recording. */
  addPoint(beat: number, sample: number, samplesPerBeat: number): void {
    if (this.pn === MAX_POINTS) this.thin();
    const i = this.pn - 1;
    if (beat <= this.pb[i]) { this.pf[i] = samplesPerBeat; return; }
    this.pf[i] = (sample - this.ps[i]) / (beat - this.pb[i]);
    this.pb[this.pn] = beat; this.ps[this.pn] = sample; this.pf[this.pn] = samplesPerBeat; this.pn++;
  }
  private thin(): void {
    let k = 1;
    for (let i = 2; i < this.pn - 1; i += 2) { this.pb[k] = this.pb[i]; this.ps[k] = this.ps[i]; k++; }
    this.pb[k] = this.pb[this.pn - 1]; this.ps[k] = this.ps[this.pn - 1]; this.pf[k] = this.pf[this.pn - 1]; k++;
    for (let i = 0; i < k - 1; i++) this.pf[i] = (this.ps[i + 1] - this.ps[i]) / (this.pb[i + 1] - this.pb[i]);
    this.pn = k;
  }
  piece(beat: number): number {
    let i = this.pn - 1;
    while (i > 0 && this.pb[i] > beat) i--;
    return i;
  }
  slope(piece: number): number { return this.pf[piece]; }
  sampleAt(beat: number): number {
    const i = this.piece(beat);
    return this.ps[i] + (beat - this.pb[i]) * this.pf[i];
  }
  beatOf(sample: number): number {
    let i = this.pn - 1;
    while (i > 0 && this.ps[i] > sample) i--;
    return this.pb[i] + (sample - this.ps[i]) / this.pf[i];
  }
}

/** Finds attacks in audio as it is written, so that a stretched loop can keep every hit intact and on time. */
export class OnsetDetector {
  private readonly hop: number; private readonly gap: number;
  private n = 0; private e = 0; private d = 0; private last = 0; private avgE = 0; private avgD = 0; private lastOnset = 0;
  constructor(sr: number) { this.hop = Math.round(sr / 750); this.gap = Math.round(sr * 0.05); this.reset(); }
  reset(): void { this.n = this.e = this.d = this.last = this.avgE = this.avgD = 0; this.lastOnset = -1e9; }
  /** `from` .. `to` are clip indices >= 0 that hold final audio. */
  push(c: Clip, from: number, to: number): void {
    const { l, r } = c, hop = this.hop;
    for (let i = from; i < to; i++) {
      const x = l[i + c.pre] + r[i + c.pre], dx = x - this.last;
      this.last = x; this.e += x * x; this.d += dx * dx;
      if (++this.n < hop) continue;
      const e = this.e / hop, d = this.d / hop;
      this.n = 0; this.e = 0; this.d = 0;
      if ((e > 5 * this.avgE + 2e-4 || d > 8 * this.avgD + 2e-5) && i - this.lastOnset > this.gap && c.onsetCount < c.onsets.length) {
        this.lastOnset = i;
        c.onsets[c.onsetCount++] = this.attack(c, Math.max(0, i - 3 * hop), i);
      }
      // Fast rise, slow fall: the tail of a hit does not count as a new one.
      this.avgE += (e - this.avgE) * (e > this.avgE ? 0.5 : 0.12);
      this.avgD += (d - this.avgD) * (d > this.avgD ? 0.5 : 0.12);
    }
  }
  /** First sample in a..b that is clearly part of the hit. */
  private attack(c: Clip, a: number, b: number): number {
    const { l, r, pre } = c;
    let max = 0;
    for (let i = a; i <= b; i++) max = Math.max(max, Math.abs(l[i + pre] + r[i + pre]));
    for (let i = a; i <= b; i++) if (Math.abs(l[i + pre] + r[i + pre]) > 0.25 * max) return i;
    return b;
  }
}

/**
 * Plays a clip locked to the beat grid.
 *
 * Tempo equal to the recording: the source index is `frame - start of this cycle`, bit-exact.
 * Otherwise: time-domain stretch without resampling (pitch is kept). One voice plays the clip at its original
 * speed; when it is more than ~16 ms away from where the grid says it should be, it crossfades to the most
 * similar waveform position near the target (cross-correlation search, as in WSOLA). Detected attacks and the
 * loop start are jumped to exactly, just before they sound, so rhythm stays sharp and never drifts.
 */
export class ClipReader {
  private cur: Clip | null = null; private pos = 0;
  private old: Clip | null = null; private oldPos = 0;
  private fade = 0; private fadeLen = 1; private rho = 1;
  /** which repetition of the clip is playing */
  private k = 0;
  private nextOnset = 0;
  private wanted: Clip | null = null; private hasWanted = false; private until = 0;
  private readonly long: number; private readonly tol: number; private readonly range: number; private readonly bias: number;
  private readonly aligned: number; private readonly guard: number; private readonly minLen: number;
  /** Number of splices made; used by tests. */
  splices = 0;

  constructor(private readonly s: Sizes, private readonly grid: BeatMap) {
    const ms = s.sr / 1000;
    this.long = Math.round(12 * ms); this.tol = 16 * ms; this.range = 12 * ms; this.bias = 4 * ms;
    this.aligned = 0.5 * ms; this.guard = Math.round(11 * ms); this.minLen = Math.round(2 * ms);
  }
  get clip(): Clip | null { return this.hasWanted ? this.wanted : this.cur; }
  get active(): boolean { return this.cur !== null || this.old !== null || this.hasWanted; }
  /** Crossfade to another clip (or to silence) at its place on the grid; done by frame `until` if given. */
  goto(c: Clip | null, until = 0): void { this.wanted = c; this.hasWanted = true; this.until = until; }
  /** Start without a fade; for when the caller's own gain is still zero. */
  jump(c: Clip | null, f: number): void {
    this.hasWanted = false; this.old = null; this.fade = 0; this.cur = c;
    if (c) this.locate(c, f);
  }
  private locate(c: Clip, f: number): void {
    const g = this.grid, beat = g.beatAt(f);
    let k = Math.floor((beat - c.startBeat) / c.beats);
    // Inside the seam crossfade the next repetition is already fading in.
    if (f >= Math.round(g.timeAt(c.startBeat + (k + 1) * c.beats)) - this.s.fade) k++;
    this.k = k; this.nextOnset = 0;
    this.pos = this.exact(c, f, beat);
  }
  private exact(c: Clip, f: number, beat: number): number {
    return f - Math.round(f - c.sampleAt(beat - c.startBeat - this.k * c.beats));
  }
  private splice(c: Clip | null, pos: number, len: number, rho: number): void {
    this.old = this.cur; this.oldPos = this.pos;
    this.cur = c; this.pos = pos; this.fadeLen = this.fade = len; this.rho = rho;
    this.splices++;
  }

  /** Decides what happens at frame f. Returns how many frames can be rendered before asking again. */
  private plan(f: number, n: number): number {
    if (this.fade > 0) return Math.min(n, this.fade);
    this.old = null;
    if (this.hasWanted) {
      this.hasWanted = false;
      const c = this.wanted, from = this.pos;
      this.wanted = null;
      if (!c && !this.cur) return n;
      if (c) this.locate(c, f);
      const to = this.pos;
      this.pos = from;
      const left = this.until > f ? this.until - f : to < 0 ? -to : this.long;
      this.splice(c, to, Math.max(this.minLen, left), 1);
      return Math.min(n, this.fade);
    }
    const c = this.cur;
    if (!c) return n;
    const g = this.grid, { fade, sr } = this.s;
    const cycle = c.startBeat + this.k * c.beats, beat = g.beatAt(f);
    const seam = Math.round(g.timeAt(cycle + c.beats));
    if (f >= seam - fade) {
      this.k++; this.nextOnset = 0;
      this.splice(c, f - seam, Math.max(this.minLen, seam - f), 1);
      return Math.min(n, this.fade);
    }
    const off = beat - cycle, p = c.piece(off), spb = c.slope(p);
    const nominal = c.sampleAt(off), rate = spb * g.rateAt(f);
    const dev = this.pos - nominal;
    if (Math.abs(rate - 1) < 1e-9) {
      if (Math.abs(dev) > 1.5) {
        const len = Math.min(this.long, seam - fade - f);
        if (len >= this.minLen) {
          const to = this.exact(c, f, beat);
          this.splice(c, to, len, this.correlation(c, this.pos, to, len, 2));
        }
        return Math.min(n, len);
      }
      return Math.min(n, seam - fade - f);
    }

    // Stretching. Find the next place that must be hit exactly: an attack, or the start of the next repetition.
    let sync = c.len === Infinity ? Math.round(c.sampleAt(c.beats)) : c.len, syncT = seam;
    while (this.nextOnset < c.onsetCount) {
      const s = c.onsets[this.nextOnset], t = g.timeAt(cycle + c.beatOf(s));
      if (t < f + 16) { this.nextOnset++; continue; }
      if (t > seam - 2 * fade) break;
      if (t - fade <= f) {
        this.nextOnset++;
        const lead = Math.round(t - f);
        if (Math.abs(s - this.pos - lead) <= this.aligned) continue;
        // The crossfade is over a moment before the attack.
        const len = Math.max(this.minLen, lead - 24);
        this.splice(c, s - lead, len, this.correlation(c, this.pos, s - lead, len, 2));
        return Math.min(n, len);
      }
      sync = s; syncT = t;
      break;
    }
    const room = Math.floor(syncT - fade - f), ahead = this.long + fade + 128;
    const early = syncT - f - (sync - this.pos);
    const need = Math.abs(dev) > this.tol ? (dev > 0 ? -1 : 1) : early > this.aligned && this.pos + ahead >= sync ? -1 : 0;
    if (need && room >= this.minLen) {
      const len = Math.min(this.long, room), centre = nominal + need * this.bias, move = this.minLen;
      // Never land on an attack that has already been played, nor so close to the next one that it would sound early.
      const low = this.nextOnset > 0 ? c.onsets[this.nextOnset - 1] + this.guard : 0;
      let lo = Math.max(centre - this.range, low), hi = Math.min(centre + this.range, sync - ahead - 64);
      if (need < 0) hi = Math.min(hi, this.pos - move); else lo = Math.max(lo, this.pos + move);
      if (lo <= hi) this.splice(c, this.search(c, this.pos, Math.ceil(lo), Math.floor(hi), len), len, this.best);
      else if (need < 0 && low < this.pos - move) this.splice(c, Math.ceil(low), len, this.correlation(c, this.pos, Math.ceil(low), len, 2));
      if (this.fade) return Math.min(n, this.fade);
    }
    return Math.max(1, Math.min(n, Math.round(sr / 750), Math.ceil(syncT - fade - f)));
  }

  private best = 1;
  /** Clip index in lo..hi whose waveform best continues the one at `ref`. */
  private search(c: Clip, ref: number, lo: number, hi: number, len: number): number {
    let at = lo, best = -2;
    for (let p = lo; p <= hi; p += 4) { const q = this.correlation(c, ref, p, len, 4); if (q > best) { best = q; at = p; } }
    const a = Math.max(lo, at - 3), b = Math.min(hi, at + 3);
    best = -2;
    let fine = at;
    for (let p = a; p <= b; p++) { const q = this.correlation(c, ref, p, len, 2); if (q > best) { best = q; fine = p; } }
    this.best = best;
    return fine;
  }
  /** Normalised correlation -1..1 of the mono signal at two clip positions. */
  private correlation(c: Clip, a: number, b: number, len: number, step: number): number {
    const { l, r, pre } = c, max = l.length;
    a += pre; b += pre;
    if (a < 0 || b < 0 || a + len > max || b + len > max) return 0;
    let ab = 0, aa = 1e-9, bb = 1e-9;
    for (let i = 0; i < len; i += step) {
      const x = l[a + i] + r[a + i], y = l[b + i] + r[b + i];
      ab += x * y; aa += x * x; bb += y * y;
    }
    return ab / Math.sqrt(aa * bb);
  }

  /** Writes n frames for frames f.. into outL/outR (overwriting). */
  render(f: number, n: number, outL: Float32Array, outR: Float32Array, at: number): void {
    const end = at + n;
    while (at < end) {
      const m = this.plan(f, end - at);
      const { cur, old } = this;
      if (this.fade > 0) {
        // Smooth crossfade; the correlation tells how much level the overlap would lose and is compensated.
        const rho = Math.max(0, this.rho) * 2, inv = 1 / this.fadeLen;
        for (let i = 0; i < m; i++) {
          const t = (this.fadeLen - this.fade + i + 0.5) * inv;
          let b = t * t * (3 - 2 * t), a = 1 - b;
          if (cur && old) { const k = 1 / Math.sqrt(a * a + b * b + rho * a * b); a *= k; b *= k; }
          let x = 0, y = 0;
          if (cur) { const j = this.pos + i + cur.pre; if (j >= 0 && j < cur.l.length) { x = cur.l[j] * b; y = cur.r[j] * b; } }
          if (old) { const j = this.oldPos + i + old.pre; if (j >= 0 && j < old.l.length) { x += old.l[j] * a; y += old.r[j] * a; } }
          outL[at + i] = x; outR[at + i] = y;
        }
        this.fade -= m; this.oldPos += m; this.pos += m;
        if (this.fade === 0) this.old = null;
      } else if (cur) {
        const s = this.pos + cur.pre, { l, r } = cur;
        if (s >= 0 && s + m <= l.length) for (let i = 0; i < m; i++) { outL[at + i] = l[s + i]; outR[at + i] = r[s + i]; }
        else for (let i = 0; i < m; i++) { const j = s + i, ok = j >= 0 && j < l.length; outL[at + i] = ok ? l[j] : 0; outR[at + i] = ok ? r[j] : 0; }
        this.pos += m;
      } else { outL.fill(0, at, at + m); outR.fill(0, at, at + m); }
      at += m; f += m;
    }
  }
}
