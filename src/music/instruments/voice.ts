import type { AudioEngine, VoiceInput, VoiceParams } from '../../core/types';
import { clamp, damp, smoothstep } from '../../core/math';
import { noteName } from '../../core/scales';
import { harmonyInterval } from '../harmony';
import { type Instrument, Label, type MusicFrame, SIDE_EDGE } from '../instrument';
import { type HandInput, SlowDown, Stepper } from '../machines';
import { HARMONY_EDGES, PITCH_EDGES, PITCH_STEPS, formantShift, harmonyLevel, robotAmount, stageDistance, voiceDelay } from '../mapping';
import { AMBER, CYAN, ICE, type RGB, WHITE, mixRGB } from '../paint';
import type { ChordsInstrument } from './chords';

const AS_SUNG = PITCH_STEPS.indexOf(0);
const percent = (name: string) => (v: number) => (v ? `${name} ${v}%` : `${name} off`);

export class VoiceInstrument implements Instrument {
  private input: VoiceInput | null = null; private micId = '';
  private readonly p: VoiceParams = {
    dry: 1, pitch: 0, formant: 0, harmonies: [], harmonyLevel: 0, tune: 0, key: 0, scale: 'minor', vocoder: 0, carrier: [], freeze: 0, delay: 0, reverb: 0,
  };
  /** one array per number of voices, so nothing is allocated while singing */
  private readonly parts: number[][] = [[], [0], [0, 0], [0, 0, 0]];
  private readonly voices = new Stepper(HARMONY_EDGES); private readonly step = new SlowDown(PITCH_EDGES, AS_SUNG);
  private delay = 0; private wide = 0; private robot = 0; private formant = 0; private frozen = false; private sung = 60;
  private level = 0; private readonly seen = [0, 0];
  private readonly tDelay = new Label(percent('Delay')); private readonly tRobot = new Label(percent('Robot')); private readonly tNote = new Label(noteName);
  private readonly tPitch = new Label(v => (v ? `Pitch ${v > 0 ? '+' : '−'}${Math.abs(v)}` : 'Pitch as sung')); private readonly tVoices = new Label(v => (v ? `Harmony +${v}` : 'Harmony off'));
  private readonly tThroat = new Label(v => (v > 0 ? `Throat smaller ${v}%` : `Throat larger ${-v}%`));
  private readonly mix: [number, number, number] = [0, 0, 0];
  constructor(private readonly chords: ChordsInstrument) {}

  /** every height and shape of the hands means something here */
  readonly armsFree = false;
  /** (a blocked or missing microphone is explained by the hint line of the UI) */
  readonly hint = 'Sing. Hands apart adds delay, the left hand up adds harmonies, the right hand up or down shifts the pitch.';
  enter(): void {}
  release(): void {
    const v = this.input; this.input = null;
    this.calm();
    if (v) { this.send(v); v.stop(); }
  }
  retry(): void { const s = this.input?.state; if (s === 'denied' || s === 'no-mic' || s === 'error') this.input = null; } // update() opens it again
  /** Back to the plain voice. */
  private calm(): void { this.voices.step = 0; this.step.reset(); this.delay = this.wide = this.robot = this.formant = 0; this.frozen = false; }
  private open(audio: AudioEngine, micId: string): void {
    if (this.input && micId === this.micId) return;
    const v = audio.voice; this.input = v; this.micId = micId;
    // (start() replaces the device in use.) Leaving while Windows still asks for permission must not end with an open microphone.
    v.start(micId || undefined).then(() => { if (this.input !== v) v.stop(); }, err => { console.error('microphone', err); });
  }
  readout(): string {
    if (!this.input || this.input.state !== 'on') return this.input?.state === 'starting' ? 'Starting the microphone' : '';
    return this.input.pitch > 0 ? this.tNote.set(Math.round(this.input.pitch)) : '';
  }

  update(f: MusicFrame): void {
    const { L, R, dt } = f, set = f.ctx.settings;
    this.open(f.audio, set.micId);
    const v = this.input!, both = L.usable && R.usable, dist = both ? stageDistance(L.x, L.y, R.x, R.y, f.s) : 0;
    L.engaged = R.engaged = false;
    if (L.live) { this.voices.update(L.y); this.frozen = L.fist; } else if (!L.usable) { this.voices.step = 0; this.frozen = false; }
    // A hand that got lost low is on its way to the lap: do not hold its pitch.
    if (R.live) this.step.update(dt, R.y); else if (!R.usable || (!R.raw.present && R.y < -0.5)) this.step.reset();
    const k = damp(12, dt);
    this.delay += ((both ? voiceDelay(dist) : 0) - this.delay) * k;
    this.wide += ((both && this.frozen ? smoothstep(0.25, 0.75, dist) : 0) - this.wide) * k;
    this.robot += ((R.usable ? robotAmount(R.openness) : 0) - this.robot) * k;
    this.formant += ((R.usable ? formantShift(R.roll) : 0) - this.formant) * k;
    if (v.pitch > 0) this.sung = v.pitch;
    this.send(v, set.key, set.scale, L.usable ? harmonyLevel(L.y) : 0, L.usable || R.usable ? set.pitchSnap * 0.5 : 0);
    this.draw(f, v, both);
  }

  private send(v: VoiceInput, key = this.p.key, scale = this.p.scale, level = 0, tune = 0): void {
    const p = this.p, n = this.voices.step, parts = this.parts[n], zero = (x: number) => (x < 0.004 ? 0 : x);
    for (let i = 0; i < n; i++) parts[i] = harmonyInterval(this.sung, i, key, scale);
    p.key = key; p.scale = scale; p.tune = tune;
    p.pitch = PITCH_STEPS[this.step.step]; p.formant = Math.abs(this.formant) < 0.004 ? 0 : this.formant;
    p.harmonies = parts; p.harmonyLevel = n ? level : 0;
    p.vocoder = zero(this.robot); p.carrier = this.chords.carrier(key, scale);
    p.freeze = this.frozen ? 1 : 0; p.delay = zero(Math.max(this.delay, this.wide * 0.6)); p.reverb = zero(this.wide * 0.9);
    v.set(p);
  }

  private draw(f: MusicFrame, v: VoiceInput, both: boolean): void {
    const { paint, dt, L, R } = f, u = paint.u, on = v.state === 'on';
    this.level += ((on ? v.level : 0) - this.level) * damp(v.level > this.level ? 30 : 8, dt);
    for (let i = 0; i < 2; i++) this.seen[i] += ((f.hands[i].usable ? 1 : 0) - this.seen[i]) * damp(9, dt);
    const a = (both ? Math.min(this.seen[0], this.seen[1]) : 0) * f.fade, A = L.at.palm, B = R.at.palm, c: RGB = this.frozen ? AMBER : mixRGB(CYAN, ICE, this.level, this.mix);
    if (a > 0.02) {
      paint.line(A.x, A.y, B.x, B.y, 1 + 5 * this.level, c, a);
      paint.text(this.tDelay.set(Math.round(this.delay * 20) * 5), (A.x + B.x) / 2, (A.y + B.y) / 2 - 18 * u, WHITE, a * 0.9);
    }
    this.guide(f, L, 0, this.voices.step / 3, 3, this.tVoices.set(this.voices.step), this.frozen ? 1 : 0, this.frozen ? 'Frozen' : 'Fist freezes', this.frozen);
    const throat = Math.round(this.formant * 20) * 5;
    this.guide(f, R, 1, this.step.step / (PITCH_STEPS.length - 1), PITCH_STEPS.length - 1, this.tPitch.set(PITCH_STEPS[this.step.step]), throat ? Math.abs(this.formant) : this.robot,
      throat ? this.tThroat.set(throat) : this.tRobot.set(Math.round(this.robot * 20) * 5), false);
  }

  /** The two axes of one hand as a thin L beside it: height upwards, closing or turning along the foot. */
  private guide(f: MusicFrame, h: HandInput, i: number, up: number, steps: number, upText: string, along: number, alongText: string, hot: boolean): void {
    const { paint } = f, u = paint.u, a = this.seen[i] * f.fade; if (a < 0.02) return;
    const p = h.at.palm, out = i ? 1 : -1, edge = SIDE_EDGE * paint.w + 100 * u;
    const x = clamp(p.x + out * 84 * u, edge, paint.w - edge), y = clamp(p.y + 30 * u, 150 * u, paint.h - 150 * u), high = 88 * u, foot = 60 * u, mid = x + (out * foot) / 2;
    paint.line(x, y, x, y - high, 1, WHITE, a * 0.45); paint.line(x, y, x + out * foot, y, 1, WHITE, a * 0.45);
    for (let k = 0; k <= steps; k++) { const t = y - (high * k) / steps; paint.line(x, t, x + out * 4 * u, t, 1, WHITE, a * 0.45); }
    paint.diamond(x, y - high * up, 4.5, CYAN, a, 1); paint.diamond(x + out * foot * clamp(along), y, 4.5, hot ? AMBER : CYAN, a, 1);
    paint.text(upText, mid, y - high - 16 * u, WHITE, a); paint.text(alongText, mid, y + 18 * u, hot ? AMBER : WHITE, a * 0.9);
    paint.diamond(p.x, p.y, 5, WHITE, a);
  }
}
