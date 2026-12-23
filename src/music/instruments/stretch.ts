import type { AudioEngine, StretchParams } from '../../core/types';
import { clamp, damp, invLerp, lerp } from '../../core/math';
import { midiToHz, noteName, softSnap } from '../../core/scales';
import { type Instrument, Label, type MusicFrame, v3 } from '../instrument';
import { STRETCH_MAX, STRETCH_MIN, deadzone, fingerOpen, fromStage, pushAmount, stageDistance, stretchMidi, tiltBend, toPx, wrapAngle } from '../mapping';
import { CYAN, ICE, type Pt, WHITE, mixRGB } from '../paint';

/** where the far end is pinned when only one hand plays */
const ANCHOR = [{ x: -0.5, y: 0 }, { x: 0.5, y: 0 }] as const, ANCHOR_Z = -2.5;

/** One end of the line: free, held by a hand, or pinned where a hand left it. */
class End { mode: 'free' | 'hand' | 'pinned' = 'free'; readonly s = { x: 0, y: 0 }; z = ANCHOR_Z; ease = 1; readonly px: Pt = { x: 0, y: 0 }; }

export class StretchInstrument implements Instrument {
  readonly hint = 'Pinch with both hands and pull apart: farther is higher, lifting it makes it brighter.';
  private playing = false;
  private readonly ends = [new End(), new End()] as const;
  private readonly p: StretchParams = { freq: 220, level: 0, tension: 0, brightness: 0.5, fm: 0, vibrato: 0, unison: 0, pan: 0 };
  private midi = 57; private bend = 0; private twist0 = 0; private twist = 0; private both = false; private fingers = 0;
  private alpha = 0; private amp = 0; private flash = 0; private clock = 0; private hush = 1;
  private readonly note = new Label(noteName); private readonly hz = new Label(v => `${v} Hz`);
  private readonly bright = new Label(v => `Bright ${v}%`); private readonly metal = new Label(v => `Metal ${v}%`); private readonly tones = new Label(v => `Overtones ${v}`);
  private readonly q = v3(); private readonly mix: [number, number, number] = [0, 0, 0];

  get armsFree(): boolean { return !this.playing; }
  enter(): void {}
  release(audio: AudioEngine): void {
    for (const e of this.ends) e.mode = 'free';
    this.playing = false; this.bend = this.twist = 0;
    audio.stretch(null);
  }
  readout(): string { return this.playing ? this.hz.text : ''; }

  update(f: MusicFrame): void {
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], e = this.ends[i], o = this.ends[1 - i];
      if (h.gripStart) {
        // Joining a note that already sounds glides over; a fresh note starts exactly at the hand.
        e.ease = this.playing ? 0 : 1; e.mode = 'hand';
        if (!this.playing) { e.s.x = h.gx; e.s.y = h.gy; this.hush = 1; }
        if (o.mode === 'free') { o.mode = 'pinned'; o.s.x = ANCHOR[1 - i].x; o.s.y = h.gy; o.z = h.gz; }
        this.playing = true;
      } else if (e.mode === 'hand' && !h.grip) {
        if (o.mode === 'hand') e.mode = 'pinned';
        else { this.flash = 1; this.release(f.audio); }
      }
      h.engaged = e.mode === 'hand';
    }
    if (this.playing) this.play(f);
    this.draw(f);
  }

  private play(f: MusicFrame): void {
    const { ends: [a, b], p } = this, { key, scale, pitchSnap } = f.ctx.settings;
    let z = 0, held = 0, open = 0, leaving = 0;
    for (let i = 0; i < 2; i++) {
      const e = this.ends[i], h = f.hands[i];
      if (e.mode !== 'hand') continue;
      e.ease = Math.min(1, e.ease + f.dt / 0.18);
      const k = e.ease >= 1 ? 1 : damp(lerp(10, 70, e.ease), f.dt);
      e.s.x += (h.gx - e.s.x) * k; e.s.y += (h.gy - e.s.y) * k; e.z = h.gz;
      z += h.gz; held++; if (h.opening) leaving++;
      for (let n = 2; n < 5; n++) open += fingerOpen(h.curl[n]);
    }
    if (!held) return;
    // The release is reported a moment after the fingers begin to open: fade from there, on the note that was held.
    this.hush += ((leaving === held ? 0 : 1) - this.hush) * damp(leaving === held ? 9 : 25, f.dt);
    const two = held === 2, dist = stageDistance(a.s.x, a.s.y, b.s.x, b.s.y, f.s);
    // Roll is measured from where it was at the grab, and re-zeroed without a jump when a hand joins or leaves.
    const rel = two ? wrapAngle(f.R.roll - f.L.roll) : (a.mode === 'hand' ? f.L : f.R).roll;
    if (two !== this.both || p.level === 0) { this.twist0 = rel - this.twist; this.both = two; }
    this.twist = wrapAngle(rel - this.twist0);
    const tilt = two ? Math.atan2((b.s.y - a.s.y) * f.s.height, Math.abs(b.s.x - a.s.x) * f.s.width) : 0;
    this.bend += (tiltBend(tilt) - this.bend) * damp(18, f.dt);

    const before = this.note.text;
    this.midi = softSnap(stretchMidi(dist, key), key, scale, pitchSnap);
    p.freq = midiToHz(this.midi + this.bend);
    p.tension = invLerp(STRETCH_MIN, STRETCH_MAX, dist);
    p.level = (0.38 + 0.62 * pushAmount(z / held, f.ctx.view)) * this.hush;
    this.fingers = open; p.unison = open / (held * 3); p.vibrato = p.unison * 0.35;
    p.brightness = clamp(invLerp(-0.55, 0.75, (a.s.y + b.s.y) / 2) * 0.85 + p.unison * 0.15);
    p.fm = deadzone(Math.abs(this.twist), 0.22, 1.15);
    p.pan = clamp(((a.s.x + b.s.x) / 2) * 0.9, -1, 1);
    f.audio.stretch(p);
    this.hz.set(Math.round(p.freq));
    if (this.note.set(Math.round(this.midi)) !== before) { this.flash = 1; f.paint.ripple(b.px.x, b.px.y, 0.5); f.paint.ripple(a.px.x, a.px.y, 0.5); }
  }

  /** The line is the string: its wave has as many bellies as the note is high, and stands still in silence. */
  private draw(f: MusicFrame): void {
    const { paint, dt } = f, u = paint.u, [a, b] = this.ends, p = this.p;
    this.alpha += ((this.playing ? 1 : 0) - this.alpha) * damp(this.playing ? 25 : 7, dt);
    this.flash *= Math.exp(-dt * 5); this.clock += dt;
    const al = this.alpha * f.fade; if (al < 0.02) return;
    if (this.playing) for (const e of this.ends) toPx(fromStage(e.s.x, e.s.y, e.z, f.s, this.q), f.eye, f.s, e.px);
    this.amp += ((this.playing ? (4 + 26 * Math.min(1, f.ctx.audio.level * 1.4)) * (1 - 0.6 * p.tension) : 0) - this.amp) * damp(14, dt);
    const A = a.px, B = b.px, n = 1 + Math.floor(p.tension * 6), k = this.amp * u, c = mixRGB(CYAN, ICE, 0.3 + 0.7 * this.flash, this.mix);
    const w1 = k * Math.cos(this.clock * 38), w2 = k * 0.5 * p.unison * Math.cos(this.clock * 53);
    paint.curve(A.x, A.y, B.x, B.y, 1, ICE, al * 0.25, k, 0, n); paint.curve(A.x, A.y, B.x, B.y, 1, ICE, al * 0.25, -k, 0, n);
    paint.curve(A.x, A.y, B.x, B.y, 1.7, c, al, w1, w2, n);
    for (const e of this.ends) paint.diamond(e.px.x, e.px.y, e.mode === 'hand' ? 6 : 5, e.mode === 'hand' ? CYAN : WHITE, al, e.mode === 'hand' ? 0.35 : 0);
    paint.text(this.note.text, (A.x + B.x) / 2, (A.y + B.y) / 2 - (24 + this.amp) * u, WHITE, al, 0, true);
    if (!this.playing) return;
    // One tag per hand: height on the left, fingers (or the twist, while there is one) on the right.
    const tag = 28 * u;
    if (a.mode === 'hand') paint.text(this.bright.set(Math.round(p.brightness * 20) * 5), A.x + 14 * u, A.y + tag, WHITE, al * 0.9, -1);
    if (b.mode === 'hand') paint.text(p.fm > 0.04 ? this.metal.set(Math.round(p.fm * 20) * 5) : this.tones.set(Math.round(this.fingers)), B.x - 14 * u, B.y + tag, WHITE, al * 0.9, 1);
  }
}
