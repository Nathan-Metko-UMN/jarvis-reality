import type { LoopState } from '../../core/types';
import { BeatMap } from './beatMap';
import { BINS_PER_BEAT, Clip, ClipReader, OnsetDetector, capacityFor, sizesFor, type Sizes } from './clip';
import { MIN_BPM } from './transport';

/**
 * The loop box: DSP and state machine, independent of Web Audio so it runs in the worklet and in node.
 *
 * Every boundary is a beat position converted to a frame through the transport's grid, so tempo changes move
 * boundaries correctly. Recorded audio becomes a Clip that is played by a ClipReader locked to the grid.
 *
 * Overdub never modifies audio in place: each pass renders "what is playing + input" into a fresh clip while
 * the old one keeps playing, then the new clip takes over at the pass boundary. That gives undo for free and
 * works at any tempo, because the new clip has its own beat-to-sample mapping.
 */
export interface AudioBufs { l: Float32Array; r: Float32Array }
export type LooperCommand =
  /** frames of the grid segment; `start` restarts the clock at that frame, false = tempo change */
  | { t: 'grid'; frame: number; beat: number; beatsPerFrame: number; start: boolean }
  | { t: 'stop' }
  | { t: 'toggle'; i: number; bars: number; bufs: AudioBufs[] }
  | { t: 'overdub'; i: number; bars: number; bufs: AudioBufs[] }
  | { t: 'clear' | 'undo'; i: number }
  | { t: 'volume'; i: number; v: number }
  | { t: 'latency'; frames: number }
  | { t: 'dispose' };
/** Commands that can change a track's state; both sides count them to know whether a status is up to date. */
export const countsAsChange = (c: LooperCommand) => c.t !== 'volume' && c.t !== 'latency' && !(c.t === 'grid' && !c.start);
export type LooperEvent =
  | { t: 'status'; data: Float64Array }
  | { t: 'peaks'; i: number; peaks: Float32Array }
  | { t: 'free'; bufs: AudioBufs };

export const STATES: readonly LoopState[] = ['empty', 'armed', 'recording', 'playing', 'overdub', 'muted'];
const EMPTY = 0, ARMED = 1, RECORDING = 2, PLAYING = 3, OVERDUB = 4, MUTED = 5;
/** status message layout: [state-changing commands processed, then per track: state, bars, start beat, level] */
export const STATUS_FIELDS = 4;
const STATUS_EVERY = 1024;
const MAX_UNDO = 3;
const BLOCK = 128;
/** Audio buffers an overdub needs: two passes overlap at their boundary while a third is still playing. */
export const OVERDUB_BUFS = 3;

class Writer {
  clip: Clip | null = null;
  start = 0;
  overdub = false;
  /** From this clip index on, audio is copied from `fillOff` samples earlier (take shorter than the loop). */
  fillAt = Infinity; fillOff = 0;
  bin = -1;
  /** Input gate, in loop time (input time minus latency): open from gateOn to gateOff with short ramps. */
  gate = 1; gateOn = -Infinity; gateOff = Infinity;
  readonly det: OnsetDetector;
  constructor(sr: number) { this.det = new OnsetDetector(sr); }
}
interface UndoEntry { kind: 'overdub' | 'clear'; clip: Clip }

class Track {
  state = EMPTY;
  bars = 1;
  anchor = 0;
  clip: Clip | null = null;
  readonly reader: ClipReader;
  readonly writers: Writer[] = [];
  readonly undo: UndoEntry[] = [];
  private readonly spare: Clip[] = [];

  private rec: Clip | null = null; private recW: Writer | null = null;
  private recBeat = 0; private endBeat = 0; private finishing = false; private tail = false;

  /** clip being written by the current overdub pass, and the one of the pass after it */
  private od: Clip | null = null; private odNext: Clip | null = null; private passes = 0;
  private odBeat = Infinity; private odOffBeat = Infinity; private openAt = Infinity;

  private muteBeat = Infinity; private muteTo = false;
  private gain = 1; private gainTo = 1;
  private vol = 1; volTo = 1;
  level = 0; peaksDirty = false;

  constructor(private readonly core: LooperCore) {
    this.reader = new ClipReader(core.sizes, core.grid);
    for (let i = 0; i < 4; i++) this.writers.push(new Writer(core.sizes.sr));
  }

  // ── commands (between render quanta, f = first frame not yet rendered) ──

  toggle(f: number, bars: number, bufs: AudioBufs[]): void {
    this.take(bufs);
    switch (this.state) {
      case EMPTY: this.arm(f, bars); break;
      case ARMED: this.disarm(f); break;
      case RECORDING: this.finish(f); break;
      case OVERDUB: this.stopOverdub(f); break;
      default:
        if (this.odBeat < Infinity) { this.odBeat = Infinity; break; }
        if (!this.core.running) { this.state = this.state === MUTED ? PLAYING : MUTED; this.gain = this.gainTo = this.state === MUTED ? 0 : 1; break; }
        if (this.muteBeat < Infinity) { this.muteBeat = Infinity; this.gainTo = this.state === MUTED ? 0 : 1; break; }
        this.muteTo = this.state !== MUTED;
        this.muteBeat = this.core.next(f, 0.25);
    }
    this.returnSpares(f);
  }
  overdub(f: number, bars: number, bufs: AudioBufs[]): void {
    this.take(bufs);
    if (this.core.running) switch (this.state) {
      case EMPTY: this.arm(f, bars); break;
      case ARMED: break;
      case RECORDING: this.finish(f); this.odBeat = this.odBeat < Infinity ? Infinity : this.endBeat; break;
      case OVERDUB: this.stopOverdub(f); break;
      default: this.odBeat = this.odBeat < Infinity ? Infinity : this.core.next(f, 0.25);
    }
    this.returnSpares(f);
  }
  clear(f: number): void {
    if (this.state === ARMED) this.disarm(f);
    else if (this.state === RECORDING) this.dropTake(f);
    else if (this.clip) {
      this.dropPass(f);
      this.pushUndo('clear', this.clip, f);
      this.clip = null;
      this.reader.goto(null);
      this.muteBeat = this.odBeat = Infinity;
      this.state = EMPTY;
    }
    this.returnSpares(f);
  }
  undoLast(f: number): void {
    if (this.state === RECORDING) this.dropTake(f);
    else {
      if (this.state === ARMED) this.disarm(f);
      const passes = this.passes, pending = this.od !== null;
      this.odBeat = Infinity;
      this.dropPass(f);
      // Only the first pass was running: dropping it already is the undo.
      const e = pending && passes === 0 ? undefined : this.undo.pop();
      if (e) {
        const wasEmpty = this.state === EMPTY;
        if (this.clip) this.core.discard(this.clip, f);
        this.clip = e.clip;
        this.bars = e.clip.beats / 4;
        if (wasEmpty) { this.state = PLAYING; this.gain = this.gainTo = 1; }
        this.reader.goto(e.clip);
      }
      if (this.state === OVERDUB) this.state = PLAYING;
    }
    this.peaksDirty = true;
    this.returnSpares(f);
  }
  /** The clock stopped: takes are dropped; an overdub pass is completed silently on the old grid. */
  stop(f: number): void {
    if (this.state === ARMED) this.disarm(f);
    else if (this.state === RECORDING) this.dropTake(f);
    this.odBeat = Infinity;
    if (this.state === OVERDUB) { this.closeGate(f); this.state = PLAYING; }
    if (this.muteBeat < Infinity) {
      this.muteBeat = Infinity;
      this.state = this.muteTo ? MUTED : PLAYING;
      this.gainTo = this.muteTo ? 0 : 1;
    }
    this.returnSpares(f);
  }
  /** The clock restarts at beat 0. Loops move by whole bars so the oldest one begins with it. */
  restart(f: number): void { this.dropPass(f); for (const w of this.writers) if (w.clip) this.dropWriter(w); this.reader.jump(null, f); }
  shift(beats: number): void {
    this.anchor -= beats;
    if (this.clip) this.clip.startBeat -= beats;
    for (const u of this.undo) u.clip.startBeat -= beats;
  }
  resume(f: number): void { if (this.clip && this.gainTo > 0) this.reader.jump(this.clip, f); }
  /** New tempo from frame f on, for clips being recorded. */
  tempo(f: number, beat: number, samplesPerBeat: number): void {
    for (const w of this.writers) if (w.clip && w.clip.len === Infinity) w.clip.addPoint(beat - w.clip.startBeat, f - w.start, samplesPerBeat);
  }

  // ── state changes ──

  private arm(f: number, bars: number): void {
    const c = this.core.running ? this.spare.pop() : undefined;
    if (!c) return;
    if (c.l.length < capacityFor(bars, MIN_BPM, this.core.sizes)) { this.core.discard(c, f); return; }
    this.rec = c; this.recW = null; this.tail = this.finishing = false;
    this.bars = bars;
    this.recBeat = this.core.next(f, 4);
    this.endBeat = this.recBeat + bars * 4;
    this.state = ARMED;
  }
  private disarm(f: number): void {
    if (this.recW) this.dropWriter(this.recW);
    if (this.rec) this.core.discard(this.rec, f);
    this.rec = this.recW = null; this.tail = false;
    this.state = EMPTY;
  }
  private dropTake(f: number): void {
    this.odBeat = Infinity;
    this.dropPass(f);
    if (this.tail) { this.reader.goto(null); this.clip = null; }
    this.disarm(f);
  }
  private finish(f: number): void {
    if (this.finishing || this.tail || !this.rec || !this.recW) return;
    const end = Math.min(this.endBeat, this.core.next(f, 4)), played = Math.round((end - this.recBeat) / 4);
    this.finishing = true;
    if (end >= this.endBeat) return;
    let bars = 1;
    while (bars < played) bars *= 2;
    this.endBeat = end;
    this.bars = bars;
    this.rec.beats = bars * 4;
  }
  private stopOverdub(f: number): void {
    this.odOffBeat = this.odOffBeat < Infinity ? Infinity : this.core.next(f, 0.25);
  }
  /** Abandon the overdub pass being recorded. */
  private dropPass(f: number): void {
    if (this.reader.clip !== this.clip && this.od) this.reader.goto(this.clip);
    for (const c of [this.od, this.odNext]) if (c) { for (const w of this.writers) if (w.clip === c) this.dropWriter(w); this.core.discard(c, f); }
    this.od = this.odNext = null; this.passes = 0; this.openAt = Infinity;
    this.odOffBeat = Infinity;
    if (this.state === OVERDUB) this.state = PLAYING;
  }
  private closeGate(at: number): void {
    for (const w of this.writers) if (w.clip && w.overdub) w.gateOff = at;
    this.odOffBeat = this.openAt = Infinity;
  }
  private dropWriter(w: Writer): void { w.clip = null; }
  private pushUndo(kind: UndoEntry['kind'], clip: Clip, f: number): void {
    this.undo.push({ kind, clip });
    if (this.undo.length > MAX_UNDO) this.discardClip(this.undo.shift()!.clip, f);
  }
  private discardClip(c: Clip, f: number): void {
    for (const w of this.writers) if (w.clip === c) this.dropWriter(w);
    this.core.discard(c, f);
  }
  private take(bufs: AudioBufs[]): void { for (const b of bufs) this.spare.push(new Clip(b.l, b.r, this.core.sizes.pre)); }
  private returnSpares(f: number): void {
    const keep = this.odBeat < Infinity || this.od || this.state === OVERDUB ? OVERDUB_BUFS : 0;
    while (this.spare.length > keep) this.core.discard(this.spare.pop()!, f);
  }
  private openWriter(c: Clip, startBeat: number, beats: number, start: number, overdub: boolean, like?: Writer): Writer | null {
    const w = this.writers.find(x => !x.clip);
    if (!w) return null;
    c.begin(startBeat, beats, 1 / this.core.grid.rateAt(start));
    w.clip = c; w.start = start; w.overdub = overdub; w.fillAt = Infinity; w.bin = -1;
    w.gate = like ? like.gate : overdub ? 0 : 1;
    w.gateOn = like ? like.gateOn : overdub ? start : -Infinity;
    w.gateOff = like ? like.gateOff : Infinity;
    w.det.reset();
    return w;
  }

  /** Executes everything due at frame f; returns the frame of the next event. */
  private step(f: number): number {
    const { grid, sizes: { fade, pre } } = this.core;
    let next = Infinity;
    if (this.state === ARMED) {
      const start = this.recW ? this.recW.start : Math.round(grid.timeAt(this.recBeat));
      if (!this.recW && f >= start - pre) {
        this.recW = this.openWriter(this.rec!, this.recBeat, this.bars * 4, start, false);
        if (!this.recW) { this.disarm(f); return f + 1; }
        this.rec!.peaks.fill(0);
        this.core.prefill(this.recW.clip!, f - this.core.latency - start);
      }
      if (f >= start) {
        this.state = RECORDING;
        this.anchor = this.recBeat;
        while (this.undo.length) this.discardClip(this.undo.pop()!.clip, f);
      } else next = this.recW ? start : start - pre;
    }
    if (this.state === RECORDING) {
      const end = Math.round(grid.timeAt(this.endBeat)), w = this.recW!, c = this.rec!;
      if (!this.tail && f >= end - fade) {
        this.tail = true;
        this.clip = c;
        const half = c.beats / 2;
        if (this.endBeat < this.recBeat + c.beats) {
          w.gateOff = end - fade;
          w.fillAt = end - w.start;
          w.fillOff = w.fillAt - Math.round(c.sampleAt(this.endBeat - this.recBeat - half));
        }
        this.gain = this.gainTo = 1;
        this.reader.goto(c, end);
      }
      if (f >= end) { this.state = PLAYING; this.rec = this.recW = null; this.tail = false; }
      else next = Math.min(next, this.tail ? end : end - fade);
    }
    if (this.odBeat < Infinity && this.clip) {
      const start = Math.round(grid.timeAt(this.odBeat));
      if (f >= start - fade) {
        // Reopening while the last pass is still being completed just opens the gate again.
        let ok = this.od !== null;
        if (!ok) {
          const c = this.spare.pop();
          if (c && c.l.length >= capacityFor(this.bars, MIN_BPM, this.core.sizes) && this.openWriter(c, this.odBeat, this.clip.beats, start, true)) {
            this.od = c; this.passes = 0; ok = true;
            c.peaks.set(this.clip.peaks);
          } else if (c) this.core.discard(c, f);
        }
        if (ok) {
          for (const w of this.writers) if (w.clip && w.overdub) { w.gateOn = start; w.gateOff = Infinity; }
          this.openAt = start;
          if (this.gainTo === 0) { if (this.gain === 0) this.reader.jump(this.clip, f); this.gainTo = 1; }
          this.muteBeat = Infinity;
        }
        this.odBeat = Infinity;
      } else next = Math.min(next, start - fade);
    }
    if (this.openAt < Infinity) {
      if (f >= this.openAt) { this.openAt = Infinity; this.state = OVERDUB; } else next = Math.min(next, this.openAt);
    }
    if (this.odOffBeat < Infinity) {
      const at = Math.round(grid.timeAt(this.odOffBeat));
      if (f >= at) { this.closeGate(at); if (this.state === OVERDUB) this.state = PLAYING; }
      else next = Math.min(next, at);
    }
    if (this.od) {
      const c = this.od, endBeat = c.startBeat + c.beats, end = Math.round(grid.timeAt(endBeat));
      if (f >= end - fade && this.reader.clip !== c) {
        if ((this.state === OVERDUB || this.openAt < Infinity) && this.odOffBeat > endBeat) {
          const b = this.spare.pop();
          if (b && this.openWriter(b, endBeat, c.beats, end, true, this.writers.find(w => w.clip === c))) { this.odNext = b; b.peaks.set(c.peaks); }
          else { if (b) this.core.discard(b, f); this.closeGate(end); this.state = PLAYING; }
        }
        this.reader.goto(c, end);
      }
      if (f >= end) {
        // The replaced clip is still needed for undo after the first pass; later ones are intermediate results.
        if (this.passes++ === 0) this.pushUndo('overdub', this.clip!, f);
        else this.spareOrDiscard(this.clip!, f);
        this.clip = c;
        this.od = this.odNext; this.odNext = null;
        if (!this.od) { this.passes = 0; this.returnSpares(f); }
        else next = Math.min(next, f + 1);
        this.peaksDirty = true;
      } else next = Math.min(next, this.reader.clip === c ? end : end - fade);
    }
    if (this.muteBeat < Infinity) {
      const at = Math.round(grid.timeAt(this.muteBeat)), to = this.muteTo ? 0 : 1;
      if (f >= at - fade && this.gainTo !== to) {
        if (to && this.gain === 0) this.reader.jump(this.clip, f);
        this.gainTo = to;
      }
      if (f >= at) { this.state = this.muteTo ? MUTED : PLAYING; this.muteBeat = Infinity; }
      else next = Math.min(next, this.gainTo === to ? at : at - fade);
    }
    return next;
  }
  /** Intermediate overdub results are recycled: after one more pass their audio is no longer referenced. */
  private spareOrDiscard(c: Clip, f: number): void {
    for (const w of this.writers) if (w.clip === c) this.dropWriter(w);
    if (this.od || this.odNext) this.spare.push(c); else this.core.discard(c, f);
  }

  // ── audio ──

  get idle(): boolean {
    return this.state === EMPTY && !this.reader.active && this.level < 1e-4 && this.writers.every(w => !w.clip);
  }

  render(f: number, n: number, inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, at: number, audible: Float32Array): void {
    const end = at + n;
    while (at < end) {
      const m = Math.max(1, Math.min(end - at, this.step(f) - f));
      this.block(f, m, inL, inR, outL, outR, at, audible);
      f += m; at += m;
    }
  }
  private block(f: number, n: number, inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, at: number, audible: Float32Array): void {
    const { core } = this, { bufL, bufR, sizes: { fade } } = core;
    let overdubbing = false;
    for (const w of this.writers) if (w.clip) { if (w.overdub) overdubbing = true; else this.write(w, f, n, inL, inR, at); }
    if (this.gain > 0 || this.gainTo > 0 || overdubbing) {
      if (this.reader.active) {
        this.reader.render(f, n, bufL, bufR, 0);
        if (overdubbing) for (const w of this.writers) if (w.clip && w.overdub) this.write(w, f, n, inL, inR, at);
        const step = 1 / fade, k = core.volCoef;
        let { gain, vol, level } = this;
        for (let i = 0; i < n; i++) {
          if (gain < this.gainTo) gain = Math.min(1, gain + step); else if (gain > this.gainTo) gain = Math.max(0, gain - step);
          vol += (this.volTo - vol) * k;
          const g = gain * vol * audible[at + i], x = bufL[i] * g, y = bufR[i] * g;
          outL[at + i] += x; outR[at + i] += y;
          const a = Math.max(x < 0 ? -x : x, y < 0 ? -y : y);
          if (a > level) level = a;
        }
        this.gain = gain; this.vol = vol; this.level = level;
      }
    } else if (this.reader.active) this.reader.jump(null, f);
    this.level *= core.levelDecay ** n;
  }

  /** Adds this block to a clip: (overdub) what is playing, now; the input, `latency` samples further back. */
  private write(w: Writer, f: number, n: number, inL: Float32Array, inR: Float32Array, at: number): void {
    const { core } = this, { bufL, bufR, env, latency, grid, sizes: { pre, post, fade } } = core;
    const c = w.clip!, { l, r } = c, cap = l.length;
    if (c.len === Infinity) {
      const end = Math.round(grid.timeAt(c.startBeat + c.beats));
      if (f >= end) c.len = end - w.start;
    }
    const last = c.len + post, i0 = f - w.start;
    let peak = 0;
    if (w.overdub) {
      for (let i = Math.max(0, -pre - i0); i < n; i++) {
        const j = i0 + i;
        if (j >= last || j + pre >= cap) break;
        const x = bufL[i], y = bufR[i];
        l[j + pre] = x; r[j + pre] = y;
        const a = Math.max(Math.abs(x), Math.abs(y)); if (a > peak) peak = a;
      }
    } else if (i0 + n > w.fillAt - fade) {
      for (let i = Math.max(0, w.fillAt - fade - i0); i < n; i++) {
        const j = i0 + i;
        if (j >= last || j + pre >= cap) break;
        const g = Math.min(1, (j - w.fillAt + fade + 1) / fade), s = j - w.fillOff + pre;
        const x = l[s] * g, y = r[s] * g;
        l[j + pre] += x; r[j + pre] += y;
        const a = Math.max(Math.abs(x), Math.abs(y)); if (a > peak) peak = a;
      }
    }
    if (i0 >= 0 && i0 < c.len) {
      const b = this.binAt(c, f);
      if (b !== w.bin) { w.bin = b; if (w.overdub) c.peaks[b] = 0; }
      if (peak > c.peaks[b]) c.peaks[b] = peak;
    }
    const k0 = i0 - latency;
    peak = 0;
    const d = 1 / fade;
    let g = w.gate;
    for (let i = 0, t = f - latency; i < n; i++, t++) {
      env[i] = g = t >= w.gateOn - fade && t < w.gateOff ? Math.min(1, g + d) : Math.max(0, g - d);
    }
    w.gate = g;
    for (let i = Math.max(0, -pre - k0); i < n; i++) {
      const j = k0 + i;
      if (j >= last || j + pre >= cap) break;
      const x = inL[at + i] * env[i], y = inR[at + i] * env[i];
      l[j + pre] += x; r[j + pre] += y;
      const a = Math.max(Math.abs(x), Math.abs(y)); if (a > peak) peak = a;
    }
    if (peak > 0 && k0 >= 0 && k0 < c.len) { const b = this.binAt(c, f - latency); if (peak > c.peaks[b]) c.peaks[b] = peak; }
    w.det.push(c, Math.max(0, k0), Math.min(k0 + n, c.len, cap - pre));
    if (k0 + n >= last) this.dropWriter(w);
  }
  private binAt(c: Clip, f: number): number {
    const N = c.beats, b = (this.core.grid.beatAt(f) - this.anchor) % N;
    return Math.min(N * BINS_PER_BEAT - 1, Math.floor((b < 0 ? b + N : b) * BINS_PER_BEAT + 1e-6));
  }
  /** 64 display peaks for the whole loop. */
  peaks64(out: Float32Array): void {
    out.fill(0);
    const c = this.state === RECORDING || this.state === ARMED ? this.rec : this.od ?? this.clip;
    if (!c) return;
    // While recording, show the take against its planned length.
    const per = c.beats * BINS_PER_BEAT / 64;
    for (let i = 0; i < 64; i++) for (let j = 0; j < per; j++) { const v = c.peaks[i * per + j]; if (v > out[i]) out[i] = Math.min(1, v); }
  }
  get writing(): boolean { return this.writers.some(w => w.clip !== null); }
}

export class LooperCore {
  readonly sizes: Sizes;
  /** frames <-> beats */
  readonly grid = new BeatMap();
  readonly tracks: Track[] = [];
  running = false;
  latency = 0;
  /** first frame not yet rendered */
  now = 0;
  private synced = false; private off = 0; private offCount = 0;
  readonly bufL = new Float32Array(BLOCK); readonly bufR = new Float32Array(BLOCK); readonly env = new Float32Array(BLOCK);
  readonly volCoef: number; readonly levelDecay: number;
  private readonly audible = new Float32Array(BLOCK);
  private run = 0; private startFrame = 0; private started = false;
  /** last `pre` input samples (circular), so a take can include audio from just before the record command */
  private readonly histL: Float32Array; private readonly histR: Float32Array; private histAt = 0;
  private readonly trash: { clip: Clip; at: number }[] = [];
  private handled = 0; private sinceStatus = 0; private changed = true; private wasIdle = false;
  private readonly status: Float64Array;
  private readonly peaks = new Float32Array(64); private peakTurn = 0;

  constructor(sr: number, tracks: number, private readonly post: (e: LooperEvent, transfer?: Transferable[]) => void) {
    this.sizes = sizesFor(sr);
    this.volCoef = 1 - Math.exp(-1 / (0.01 * sr));
    this.levelDecay = Math.exp(-1 / (0.18 * sr));
    this.histL = new Float32Array(this.sizes.pre); this.histR = new Float32Array(this.sizes.pre);
    this.grid.reset(0, 0, 1 / sr);
    for (let i = 0; i < tracks; i++) this.tracks.push(new Track(this));
    this.status = new Float64Array(1 + tracks * STATUS_FIELDS);
  }

  /** Next multiple of `beats` that still leaves room for the crossfade in front of it. */
  next(f: number, beats: number): number {
    const lead = beats === 4 ? 1 : this.sizes.fade + 1;
    return (Math.floor(Math.max(0, this.grid.beatAt(f + lead)) / beats + 1e-9) + 1) * beats;
  }
  /** Copies already heard input into the pre-roll of a clip whose writer starts at clip index `first`. */
  prefill(c: Clip, first: number): void {
    const n = this.histL.length;
    for (let j = Math.max(-this.sizes.pre, first - n); j < Math.min(0, first); j++) {
      const h = (this.histAt + n + (j - first)) % n;
      c.l[j + c.pre] = this.histL[h]; c.r[j + c.pre] = this.histR[h];
    }
  }
  /** Gives a clip's memory back once no crossfade can still read it. */
  discard(clip: Clip, f: number): void { this.trash.push({ clip, at: f + this.sizes.sr * 0.05 }); }

  handle(c: LooperCommand): void {
    const f = this.now, t = 'i' in c ? this.tracks[c.i] : undefined;
    if (countsAsChange(c)) { this.handled++; this.changed = true; }
    switch (c.t) {
      case 'grid':
        if (c.start) this.start(f, c.frame, c.beat, c.beatsPerFrame);
        else if (this.running) {
          this.grid.push(c.frame, c.beat, c.beatsPerFrame);
          // Arrived late: apply from here, at the beat the new segment has reached by now.
          if (c.frame < f) { this.grid.prune(f); this.tempo(f); }
        }
        break;
      case 'stop':
        this.running = false;
        for (const x of this.tracks) x.stop(f);
        break;
      case 'toggle': t?.toggle(f, c.bars, c.bufs); break;
      case 'overdub': t?.overdub(f, c.bars, c.bufs); break;
      case 'clear': t?.clear(f); break;
      case 'undo': t?.undoLast(f); break;
      case 'volume': if (t) t.volTo = c.v; break;
      case 'latency': this.latency = Math.max(0, Math.round(c.frames)); break;
    }
  }
  private start(f: number, frame: number, beat: number, rate: number): void {
    let ref = Infinity;
    for (const t of this.tracks) { t.restart(f); if (t.clip) ref = Math.min(ref, t.anchor); }
    if (ref < Infinity) for (const t of this.tracks) t.shift(ref);
    this.grid.reset(frame, beat, rate);
    this.running = true; this.started = false; this.run = 0;
    this.startFrame = Math.max(f, Math.round(frame) - this.sizes.fade);
  }
  private tempo(f: number): void {
    const beat = this.grid.beatAt(f), spb = 1 / this.grid.rateAt(f);
    for (const t of this.tracks) t.tempo(f, beat, spb);
  }

  /**
   * Turns the host's frame counter into one that can be relied on. Chromium now and then repeats a value of
   * `currentFrame` for one render quantum although time went on; following it would shift a whole block of
   * audio. A deviation is only believed when it lasts.
   */
  private follow(host: number): number {
    if (!this.synced || host === this.now) { this.synced = true; this.offCount = 0; return host; }
    const off = host - this.now;
    if (off !== this.off) { this.off = off; this.offCount = 0; }
    if (++this.offCount < 8) return this.now;
    this.offCount = 0;
    return host;
  }
  /** Before the first block there is no own frame count yet. */
  seek(host: number): void { if (!this.synced) this.now = host; }

  /** Renders n frames (n <= 128) starting at absolute frame `f`. Outputs are overwritten. */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number, f: number): void {
    f = this.follow(f);
    this.now = f;
    outL.fill(0); outR.fill(0);
    let at = 0;
    while (at < n) {
      const { grid } = this;
      let m = n - at;
      if (f < this.startFrame) { m = Math.min(m, this.startFrame - f); f += m; at += m; continue; }
      if (!this.started) { this.started = true; for (const t of this.tracks) t.resume(f); }
      if (grid.n > 1) {
        if (grid.t[1] <= f) { grid.prune(f); this.tempo(f); }
        if (grid.n > 1) m = Math.min(m, Math.ceil(grid.t[1] - f));
      }
      const d = 1 / this.sizes.fade, to = this.running ? 1 : 0;
      if (this.run === to) this.audible.fill(to, at, at + m);
      else for (let i = 0; i < m; i++) {
        this.run = to ? Math.min(1, this.run + d) : Math.max(0, this.run - d);
        this.audible[at + i] = this.run;
      }
      for (const t of this.tracks) {
        if (t.idle || (this.run === 0 && !this.running && !t.writing)) {
          t.level = 0;
          if (!t.clip) t.reader.jump(null, f);
          continue;
        }
        const s = t.state;
        t.render(f, m, inL, inR, outL, outR, at, this.audible);
        if (s !== t.state) this.changed = true;
      }
      f += m; at += m;
    }
    const h = this.histL.length;
    for (let i = 0; i < n; i++) {
      this.histL[this.histAt] = inL[i]; this.histR[this.histAt] = inR[i];
      if (++this.histAt === h) this.histAt = 0;
    }
    this.now = f;
    if (this.trash.length && this.trash[0].at <= f) {
      const { clip } = this.trash.shift()!;
      this.post({ t: 'free', bufs: { l: clip.l, r: clip.r } }, [clip.l.buffer as ArrayBuffer, clip.r.buffer as ArrayBuffer]);
    }
    this.report(n);
  }

  private report(n: number): void {
    this.sinceStatus += n;
    if (!this.changed && this.sinceStatus < STATUS_EVERY) return;
    let idle = true;
    const s = this.status;
    s[0] = this.handled;
    for (let i = 0, k = 1; i < this.tracks.length; i++, k += STATUS_FIELDS) {
      const t = this.tracks[i];
      if (!t.idle) idle = false;
      s[k] = t.state; s[k + 1] = t.bars; s[k + 2] = t.anchor; s[k + 3] = Math.min(1, t.level);
      if (this.changed) t.peaksDirty = true;
    }
    if (this.changed || !idle || !this.wasIdle) this.post({ t: 'status', data: s });
    // At most one waveform per report keeps messages small.
    for (let j = 0; j < this.tracks.length; j++) {
      const i = (this.peakTurn + j) % this.tracks.length, t = this.tracks[i];
      if (!t.peaksDirty && !t.writing) continue;
      t.peaks64(this.peaks);
      t.peaksDirty = false;
      this.post({ t: 'peaks', i, peaks: this.peaks });
      this.peakTurn = i + 1;
      break;
    }
    this.wasIdle = idle; this.changed = false; this.sinceStatus = 0;
  }
}
