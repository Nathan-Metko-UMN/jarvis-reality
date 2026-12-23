import { hzToMidi } from '../../core/scales';
import type { ScaleName } from '../../core/types';
import { clampN, smoothK } from '../engine/dsp/common';
import { Butterworth, HowlGuard, InputStage } from './condition';
import { Frozen } from './freeze';
import { History } from './history';
import { CARRIERS, HARMONIES } from './params';
import { PitchTracker } from './pitch';
import { GrainVoice, LiveMarks } from './psola';
import { NoteSlots } from './slots';
import { Tuner } from './tuner';
import { Vocoder } from './vocoder';

/** The voice comes out this much later than it went in. The first cycle of a shifted 70 Hz voice needs most of it. */
export const DELAY_SECONDS = 0.014;
const BLOCK = 128;
const HARMONY_PAN = [-0.75, 0.75, -0.4, 0.4];
/** A few cents and a few ms apart, so that harmonies sound like people and not like one organ pipe. */
const HARMONY_DETUNE = [-0.05, 0.06, 0.03, -0.035], HARMONY_LATE = [0.003, 0.0055, 0.0045, 0.002];

export interface VoiceControls {
  dry: number; pitch: number; formant: number; harmonyLevel: number; tune: number; key: number; scale: ScaleName; vocoder: number; freeze: number;
  /** The first `harmonyCount` / `carrierCount` entries count. */
  harmonies: Float32Array; harmonyCount: number;
  carrier: Float32Array; carrierCount: number;
}
export const defaultControls = (): VoiceControls => ({
  dry: 1, pitch: 0, formant: 0, harmonyLevel: 0, tune: 0, key: 0, scale: 'chromatic', vocoder: 0, freeze: 0,
  harmonies: new Float32Array(HARMONIES), harmonyCount: 0, carrier: new Float32Array(CARRIERS), carrierCount: 0,
});

/** A control smoothed per block and interpolated inside it. */
class Ramp {
  a = 0; b = 0;
  constructor(v = 0) { this.a = this.b = v; }
  step(target: number, k: number) { this.a = this.b; this.b += (target - this.b) * k; if (Math.abs(target - this.b) < 1e-5) this.b = target; }
  get silent() { return this.a === 0 && this.b === 0; }
}

/** The lead and its harmonies made from one source: the live voice or the frozen vowel. */
class Choir {
  readonly lead: GrainVoice; readonly others: GrainVoice[];
  /** Pitch shift in semitones: of the lead, and of the harmonies before their own interval. */
  leadShift = 0; partShift = 0;
  private readonly leadTune = new Tuner(); private readonly partTune = new Tuner();
  constructor(sr: number) { this.lead = new GrainVoice(sr); this.others = Array.from({ length: HARMONIES }, () => new GrainVoice(sr)); }
  aim(sung: number, pitch: number, tune: number, c: VoiceControls, dt: number) {
    this.leadShift = pitch; this.partShift = 0;
    if (tune <= 0) return;
    this.leadShift = this.leadTune.step(sung + pitch, c.key, c.scale, tune, dt) - sung;
    this.partShift = this.partTune.step(sung, c.key, c.scale, tune, dt) - sung;
  }
  stop() { this.lead.stop(); for (const v of this.others) v.stop(); this.leadTune.release(); this.partTune.release(); }
}

/** Everything between the microphone and the mixer. One mono input, one stereo output, any block size. */
export class VoiceCore {
  /** Input level for a meter, 0..1 over the range -60..-6 dBFS. */
  level = 0;
  /** The sung note, or 0. */
  midi = 0;
  /** Feedback was heard within the last seconds. */
  get howling() { return this.guard.recent; }
  get frozen() { return this.vowel.held; }

  private readonly wide: History; private readonly low: History;
  private readonly input: InputStage; private readonly guard: HowlGuard; private readonly lp: Butterworth;
  private readonly tracker: PitchTracker; private readonly marks: LiveMarks; private readonly vowel: Frozen;
  private readonly live: Choir; private readonly still: Choir; private readonly vocoder: Vocoder;
  private readonly parts = new NoteSlots(HARMONIES);
  private readonly x = new Float32Array(BLOCK); private readonly lead = new Float32Array(BLOCK); private readonly part = new Float32Array(BLOCK);
  private readonly dry = new Ramp(1); private readonly robot = new Ramp(); private readonly hold = new Ramp();
  private readonly voicing = new Ramp(); private readonly shifted = new Ramp(); private readonly harmony = new Ramp(); private readonly out = new Ramp(1); private readonly gate = new Ramp();
  private readonly delay: number;
  private pitch = 0; private formant = 0; private tune = 0; private wander = 0; private fullPower = 0; private lowPower = 0;
  private readonly fallback = new Float32Array(1);

  constructor(private readonly sr: number) {
    this.wide = new History(0.6 * sr); this.low = new History(0.1 * sr);
    this.input = new InputStage(sr); this.guard = new HowlGuard(sr); this.lp = new Butterworth('low', 3200, sr);
    this.tracker = new PitchTracker(sr); this.marks = new LiveMarks(this.wide, this.low); this.vowel = new Frozen(this.wide.buf.length);
    this.live = new Choir(sr); this.still = new Choir(sr); this.vocoder = new Vocoder(sr);
    this.delay = Math.round(DELAY_SECONDS * sr);
  }

  /** `input` null = no microphone signal. l and r are overwritten. */
  process(input: Float32Array | null, l: Float32Array, r: Float32Array, n: number, c: VoiceControls) {
    const { x } = this;
    for (let at = 0; at < n; at += BLOCK) {
      const m = Math.min(BLOCK, n - at);
      if (input) for (let i = 0; i < m; i++) x[i] = input[at + i]; else x.fill(0);
      if (n <= BLOCK) this.block(x, l, r, m, c); // the usual case, without making views
      else this.block(x, l.subarray(at, at + m), r.subarray(at, at + m), m, c);
    }
  }

  private block(x: Float32Array, l: Float32Array, r: Float32Array, n: number, c: VoiceControls) {
    const { sr, wide, low, tracker, marks, vowel, delay } = this, dt = n / sr, soft = smoothK(0.012, 1, dt);
    this.input.clean(x, n);
    this.guard.process(x, n, tracker.voiced && tracker.clarity > 0.85 ? sr / tracker.period : 0);
    if (this.guard.active) this.input.calm();
    this.input.shape(x, n, tracker.voiced);
    const now = wide.end;
    wide.write(x, n);
    const all = energy(x, n);
    this.lp.process(x, n); low.write(x, n);
    const k = smoothK(0.004, 1, dt);
    this.fullPower += (all - this.fullPower) * k; this.lowPower += (energy(x, n) - this.lowPower) * k;
    tracker.update(low, this.lowPower < 0.3 * this.fullPower);
    marks.update(tracker.voiced, tracker.period, delay + 3 * tracker.period);

    const db = 20 * Math.log10(this.input.rms + 1e-9), meter = clampN((db + 60) / 54, 0, 1);
    this.level += (meter - this.level) * smoothK(meter > this.level ? 0.01 : 0.15, 1, dt);
    this.midi = tracker.voiced ? hzToMidi(sr / tracker.period) : 0;

    if (c.freeze > 0.02) { if (!vowel.held) vowel.capture(marks, sr); }
    else if (vowel.held && this.hold.b < 0.004) { this.hold.b = 0; vowel.release(); this.still.stop(); }

    this.pitch += (c.pitch - this.pitch) * soft; this.formant += (c.formant - this.formant) * soft; this.tune += (c.tune - this.tune) * soft;
    if (Math.abs(c.pitch - this.pitch) < 1e-3) this.pitch = c.pitch;
    this.dry.step(c.dry, soft); this.robot.step(c.vocoder, soft); this.harmony.step(c.harmonyCount ? c.harmonyLevel : 0, soft);
    this.hold.step(vowel.held && c.freeze > 0.02 ? c.freeze : 0, smoothK(0.03, 1, dt));
    this.voicing.step(tracker.voiced ? 1 : 0, smoothK(0.0035, 1, dt));
    const plain = Math.abs(this.pitch) < 0.01 && Math.abs(this.formant) < 0.01 && this.tune < 0.01;
    this.shifted.step(plain ? 0 : 1, smoothK(0.008, 1, dt));
    this.out.step(this.guard.gain, 1); this.gate.step(this.input.gate, 1);
    if (this.voicing.silent) this.live.stop();
    this.parts.set(c.harmonies, c.harmonyCount);
    this.parts.step(dt, 0.02, 0.025);
    this.wander = (this.wander + dt * 0.23) % 1;

    // Lead: the plain delayed voice in consonants and when nothing is changed, cycles otherwise. Live and frozen share the work below.
    const { lead, part } = this, rate = 2 ** (this.formant * 0.58);
    lead.fill(0, 0, n); l.fill(0); r.fill(0);
    if (!this.voicing.silent) this.live.aim(hzToMidi(sr / marks.base), this.pitch, this.tune, c, dt);
    if (vowel.held) this.still.aim(hzToMidi(sr / vowel.base), this.pitch, this.tune, c, dt);
    const useLive = this.hold.a < 0.999 || this.hold.b < 0.999, useStill = vowel.held && !this.hold.silent;
    if (useLive) {
      if (!this.voicing.silent && !this.shifted.silent) {
        this.live.lead.process(marks, lead, n, now, ratio(this.live.leadShift), rate, delay);
        for (let i = 0; i < n; i++) lead[i] *= this.mix(this.voicing, i, n) * this.mix(this.shifted, i, n);
      } else this.live.lead.stop();
      for (let i = 0; i < n; i++) {
        const s = this.mix(this.voicing, i, n) * this.mix(this.shifted, i, n), h = this.mix(this.hold, i, n);
        lead[i] = (lead[i] + wide.buf[(now + i - delay) & wide.mask] * (1 - s)) * this.mix(this.gate, i, n) * Math.sqrt(1 - h * h);
      }
    }
    if (useStill) {
      part.fill(0, 0, n);
      this.still.lead.process(vowel, part, n, now, ratio(this.still.leadShift), rate, 0);
      for (let i = 0; i < n; i++) lead[i] += part[i] * this.mix(this.hold, i, n);
    }

    if (!this.harmony.silent) for (let v = 0; v < HARMONIES; v++) {
      const g = this.parts.gain[v];
      if (g === 0) { this.live.others[v].stop(); this.still.others[v].stop(); continue; }
      const off = this.parts.note[v] + HARMONY_DETUNE[v] * (1 + 0.6 * Math.sin(2 * Math.PI * (this.wander + v * 0.29)));
      const late = delay + Math.round(HARMONY_LATE[v] * sr), pan = HARMONY_PAN[v];
      const gl = g * 0.75 * Math.sqrt(1 - pan), gr = g * 0.75 * Math.sqrt(1 + pan);
      if (useLive) {
        part.fill(0, 0, n);
        if (!this.voicing.silent) this.live.others[v].process(marks, part, n, now, ratio(this.live.partShift + off), rate, late);
        for (let i = 0; i < n; i++) {
          const s = this.mix(this.voicing, i, n), h = this.mix(this.hold, i, n);
          // Everybody sings the vowel, but one loud S is enough.
          const y = (part[i] * s + wide.buf[(now + i - late) & wide.mask] * (1 - s) * 0.3) * this.mix(this.gate, i, n) * Math.sqrt(1 - h * h) * this.mix(this.harmony, i, n);
          l[i] += y * gl; r[i] += y * gr;
        }
      }
      if (useStill) {
        part.fill(0, 0, n);
        this.still.others[v].process(vowel, part, n, now, ratio(this.still.partShift + off), rate, 0);
        for (let i = 0; i < n; i++) { const y = part[i] * this.mix(this.hold, i, n) * this.mix(this.harmony, i, n); l[i] += y * gl; r[i] += y * gr; }
      }
    } else for (let v = 0; v < HARMONIES; v++) { this.live.others[v].stop(); this.still.others[v].stop(); }

    for (let i = 0; i < n; i++) { const y = lead[i] * this.mix(this.dry, i, n) * (1 - this.mix(this.robot, i, n)); l[i] += y; r[i] += y; }
    if (!this.robot.silent) {
      if (c.carrierCount) this.vocoder.notes.set(c.carrier, c.carrierCount);
      else { this.fallback[0] = 48 + c.key; this.vocoder.notes.set(this.fallback, 1); }
      this.vocoder.process(lead, l, r, n, (1 - this.voicing.b) * (1 - this.hold.b), this.robot.a, this.robot.b);
    }
    for (let i = 0; i < n; i++) { const g = this.mix(this.out, i, n); l[i] = limit(l[i] * g); r[i] = limit(r[i] * g); }
    if (!Number.isFinite(l[n - 1] + r[n - 1])) this.reset(l, r);
  }

  private mix(r: Ramp, i: number, n: number) { return r.a + ((r.b - r.a) * (i + 1)) / n; }

  private reset(l: Float32Array, r: Float32Array) {
    l.fill(0); r.fill(0);
    this.wide.buf.fill(0); this.low.buf.fill(0); this.lp.reset(); this.input.reset(); this.guard.reset(); this.tracker.reset();
    this.vocoder.reset(); this.vowel.release(); this.live.stop(); this.still.stop();
  }
}

const energy = (x: Float32Array, n: number) => { let e = 0; for (let i = 0; i < n; i++) e += x[i] * x[i]; return e; };
const ratio = (semitones: number) => 2 ** (semitones / 12);
/** Straight up to 0.7, then rounds off towards 1. */
const limit = (x: number) => { const a = x < 0 ? -x : x; if (a <= 0.7) return x; const y = 0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3); return x < 0 ? -y : y; };
