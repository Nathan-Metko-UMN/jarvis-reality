import { LOOP_TRACKS } from '../src/core/types';
import { capacityFor } from '../src/audio/rhythm/clip';
import { LooperCore, OVERDUB_BUFS, STATES, STATUS_FIELDS, type AudioBufs, type LooperCommand } from '../src/audio/rhythm/looperCore';
import { MIN_BPM } from '../src/audio/rhythm/transport';

type Input = (frame: number) => number | [number, number];
/** Drives a LooperCore like the worklet and the main-thread wrapper do. */
export class Rig {
  readonly core: LooperCore;
  frame = 0; out: number[] = []; outR: number[] = [];
  freed = 0; allocated = 0; messages = 0;
  status = new Float64Array(1 + LOOP_TRACKS * STATUS_FIELDS);
  peaks: Float32Array[] = Array.from({ length: LOOP_TRACKS }, () => new Float32Array(64));
  states: string[][] = Array.from({ length: LOOP_TRACKS }, () => ['empty']);
  bpm = 0; private beat = 0; private seg = 0; record = true;
  input: Input = () => 0;
  constructor(readonly sr = 48000) {
    this.core = new LooperCore(sr, LOOP_TRACKS, e => {
      this.messages++;
      if (e.t === 'status') this.status.set(e.data);
      else if (e.t === 'peaks') this.peaks[e.i].set(e.peaks);
      else this.freed++;
    });
  }
  buf(bars: number): AudioBufs { this.allocated++; const n = capacityFor(bars, MIN_BPM, this.core.sizes); return { l: new Float32Array(n), r: new Float32Array(n) }; }
  send(c: LooperCommand) { this.core.handle(c); }
  start(bpm: number, delay = 0) { this.bpm = bpm; this.seg = this.frame + delay; this.beat = 0; this.send({ t: 'grid', frame: this.seg, beat: 0, beatsPerFrame: bpm / 60 / this.sr, start: true }); }
  beatAt(f = this.frame) { return this.beat + (f - this.seg) * this.bpm / 60 / this.sr; }
  tempo(bpm: number, delay = 1000) {
    const f = Math.max(this.frame + delay, this.seg); this.beat = this.beatAt(f); this.seg = f; this.bpm = bpm;
    this.send({ t: 'grid', frame: f, beat: this.beat, beatsPerFrame: bpm / 60 / this.sr, start: false });
  }
  toggle(i = 0, bars = 1) { this.send({ t: 'toggle', i, bars, bufs: [this.buf(bars)] }); }
  overdub(i = 0, bars = 1) { this.send({ t: 'overdub', i, bars, bufs: Array.from({ length: OVERDUB_BUFS }, () => this.buf(bars)) }); }
  state(i = 0) { return STATES[this.core.tracks[i].state]; }
  private l = new Float32Array(128); private r = new Float32Array(128); private ol = new Float32Array(128); private or = new Float32Array(128);
  block() {
    for (let i = 0; i < 128; i++) { const v = this.input(this.frame + i); if (typeof v === 'number') this.l[i] = this.r[i] = v; else [this.l[i], this.r[i]] = v; }
    this.core.process(this.l, this.r, this.ol, this.or, 128, this.frame);
    if (this.record) for (let i = 0; i < 128; i++) { this.out.push(this.ol[i]); this.outR.push(this.or[i]); }
    this.frame += 128;
    for (let i = 0; i < LOOP_TRACKS; i++) { const s = this.states[i], v = this.state(i); if (s[s.length - 1] !== v) s.push(v); }
  }
  /** run until at least this frame */
  to(frame: number) { while (this.frame < frame) this.block(); }
  /** run to a beat of the current tempo */
  toBeat(b: number) { this.to(this.seg + (b - this.beat) / this.bpm * 60 * this.sr); }
}
export const maxStep = (x: ArrayLike<number>, a: number, b: number) => { let m = 0; for (let i = a + 1; i < b; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return m; };
export const rms = (x: ArrayLike<number>, a: number, b: number) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
/** Power of one frequency (Goertzel), relative to a full-scale sine = 1. */
export function tone(x: ArrayLike<number>, a: number, b: number, hz: number, sr: number) {
  let re = 0, im = 0, w = 0;
  for (let i = a; i < b; i++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - a) / (b - a)), p = 2 * Math.PI * hz * i / sr; re += x[i] * h * Math.cos(p); im += x[i] * h * Math.sin(p); w += h; }
  return 2 * Math.hypot(re, im) / w;
}
