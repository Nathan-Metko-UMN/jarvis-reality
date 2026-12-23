import type { AudioEngine, DrumName } from '../../core/types';
import { damp } from '../../core/math';
import { type Instrument, LOWER_EDGE, Label, type MusicFrame } from '../instrument';
import { GrooveHold, PinchSpeed } from '../machines';
import { AT_HAND, pinchVelocity, strikeVelocity } from '../mapping';
import { AMBER, CYAN, type Pt, WHITE, mixRGB } from '../paint';

/** index..pinky of the left and the right hand */
export const FINGER_DRUMS: readonly (readonly DrumName[])[] = [['tom', 'rim', 'openHat', 'crash'], ['kick', 'snare', 'hat', 'clap']];
const NAME: Record<DrumName, string> = { kick: 'Kick', snare: 'Snare', hat: 'Hat', openHat: 'Open hat', clap: 'Clap', tom: 'Tom', rim: 'Rim', crash: 'Crash' };
/** Air pads (stage positions of the right hand's four, mirrored for the left): part of the full light show only. */
const PADS = [[0.4, -0.3], [0.62, 0], [0.62, 0.36], [0.4, 0.66]] as const, PADS_FROM = 0.8, PAD_R = 0.05;
const STEPS = 16;
/** an open left hand that has just played a drum is waiting for its next beat, not asking for a groove */
const AFTER_HIT = 1.4;
/** A quick tap is over before the tracker is sure of the pinch: a fast touch this firm, by the nearest finger, is a hit. */
const FIRM = 0.62, QUICK = 4, REARM = 0.45;
/** how far from the wrist a label stays, in palm lengths */
const REACH = [2.15, 2.25, 2.1, 1.9] as const;
interface Finger { drum: DrumName; flash: number; cool: number; inside: boolean; armed: boolean; readonly speed: PinchSpeed; readonly label: Pt }

export class BeatInstrument implements Instrument {
  readonly hint = 'Touch your right thumb with a finger: kick, snare, hat, clap. Hold the left palm open and still for a ready-made beat.';
  private readonly fingers: readonly (readonly Finger[])[] = FINGER_DRUMS.map(row => row.map(drum => ({ drum, flash: 0, cool: 0, inside: false, armed: false, speed: new PinchSpeed(), label: { x: 0, y: 0 } })));
  private readonly groove = new GrooveHold(); private readonly tip: readonly [Pt, Pt] = [{ x: 0, y: 0 }, { x: 0, y: 0 }]; private readonly hadTip = [false, false];
  private readonly heard: { finger: Finger; v: number }[] = [];
  private sinceHit = 9; private ringOn = 0; private said = ''; private saidFor = 0; private styles: readonly string[] = [];
  private readonly density = new Label(v => `${this.styles[Math.floor(v / 1000)] ?? 'Beat'} ${v % 1000}%`);
  private readonly mix: [number, number, number] = [0, 0, 0]; private readonly stop: () => void;

  constructor(audio: AudioEngine) {
    // Hits come back at the time they are heard: flashes hang on that, so they line up with the sound, not the hand.
    this.stop = audio.drums.onHit((name, v) => { for (const row of this.fingers) for (const finger of row) if (finger.drum === name && this.heard.length < 24) this.heard.push({ finger, v }); });
  }
  get armsFree(): boolean { return !this.groove.active; }
  enter(): void { this.heard.length = 0; }
  release(): void { this.groove.reset(); this.saidFor = 0; this.hadTip[0] = this.hadTip[1] = false; }
  readout(): string { return this.groove.active || this.saidFor > 0 ? AT_HAND : ''; }

  update(f: MusicFrame): void {
    this.styles = f.audio.drums.styles; this.saidFor -= f.dt;
    this.dial(f);
    for (let i = 0; i < 2; i++) this.play(f, i);
    this.draw(f);
  }

  /** Left palm held open and still = groove dial: height is density, tilting it changes the style. */
  private dial(f: MusicFrame): void {
    const h = f.L, g = h.raw.gesture, d = f.audio.drums, on = this.groove.active, q = h.raw.pinch;
    this.sinceHit = q[0].down || q[1].down || q[2].down || q[3].down ? 0 : this.sinceHit + f.dt;
    // A relaxed, half-curled or lowered hand must not take over the beat.
    const ok = h.live && (on || this.sinceHit > AFTER_HIT) && (g === 'open' || g === 'four') && !h.grip && h.openness > (on ? 0.7 : 0.8) && h.y > (on ? -0.42 : -0.25);
    if (this.groove.update(f.dt, ok, h.speed, h.y, h.roll, Math.max(1, d.styles.length))) {
      const v = this.groove.density;
      d.generate(v, this.groove.style); d.playing = true; this.said = this.density.set(this.groove.style * 1000 + Math.round(v * 100));
      this.saidFor = 1.5;
    }
    h.engaged = this.groove.active;
  }

  private play(f: MusicFrame, i: number): void {
    const h = f.hands[i], raw = h.raw, tip = h.at.tips[1], was = this.tip[i];
    const speed = this.hadTip[i] ? Math.hypot(tip.x - was.x, tip.y - was.y) / f.paint.w / Math.max(f.dt, 0.004) : 0;
    was.x = tip.x; was.y = tip.y; this.hadTip[i] = h.live;
    for (let k = 0; k < 4; k++) {
      const g = this.fingers[i][k];
      g.speed.update(f.dt, raw.pinch[k].strength); g.cool -= f.dt;
      if (!h.live) { g.inside = g.armed = false; continue; }
      const q = raw.pinch, s = q[k].strength, tap = g.armed && s > FIRM && g.speed.rate > QUICK && !h.grip && s >= q[0].strength && s >= q[1].strength && s >= q[2].strength && s >= q[3].strength;
      let v = tap || (g.armed && q[k].pressed) ? pinchVelocity(g.speed.rate) : 0;
      if (v > 0) g.armed = false; else if (s < REARM || q[k].released) g.armed = true;
      if (f.ctx.settings.effects > PADS_FROM) {
        const d = Math.hypot(tip.x - this.padX(f, i, k), tip.y - this.padY(f, k)) / f.paint.w, inside = d < PAD_R * (g.inside ? 1.25 : 1);
        if (inside && !g.inside && speed > 0.35 && !this.groove.active) v = Math.max(v, strikeVelocity(speed * 4));
        g.inside = inside;
      }
      if (v <= 0 || g.cool > 0) continue;
      g.cool = 0.1; f.audio.drums.hit(g.drum, v, true);
      this.said = NAME[g.drum]; this.saidFor = 1.2; g.flash = Math.max(g.flash, 0.35);
    }
  }
  private padX(f: MusicFrame, i: number, k: number): number { return ((PADS[k][0] * (i ? 1 : -1) + 1) / 2) * f.paint.w; }
  private padY(f: MusicFrame, k: number): number { return ((1 - PADS[k][1]) / 2) * f.paint.h; }

  private draw(f: MusicFrame): void {
    const { paint, dt } = f, { u, w, h: H } = paint, d = f.audio.drums, pads = f.ctx.settings.effects > PADS_FROM;
    for (const { finger, v } of this.heard) {
      finger.flash = Math.max(finger.flash, 0.4 + 0.6 * v);
      const i = this.fingers[0].includes(finger) ? 0 : 1, k = this.fingers[i].indexOf(finger);
      if (pads) paint.ripple(this.padX(f, i, k), this.padY(f, k), v * 0.7);
    }
    this.heard.length = 0;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], row = this.fingers[i];
      for (let k = 0; k < 4; k++) {
        const g = row[k], t = h.at.tips[k + 1], p = h.at.palm, o = h.at.wrist, l = Math.hypot(t.x - o.x, t.y - o.y) || 1;
        // Beyond the fingertip, and beyond the knuckles of a curled finger.
        const far = Math.max(l + 20 * u, REACH[k] * Math.hypot(p.x - o.x, p.y - o.y));
        g.flash *= Math.exp(-dt * 7);
        const c = mixRGB(WHITE, CYAN, Math.min(1, g.flash * 1.5), this.mix);
        if (pads) { const x = this.padX(f, i, k), y = this.padY(f, k); paint.ring(x, y, (PAD_R * w) / u * (1 + 0.12 * g.flash), c, f.fade * (0.3 + 0.7 * g.flash), 1, 1.2, g.flash * 0.25); if (!h.usable) paint.text(NAME[g.drum], x, y, c, f.fade * 0.7); }
        if (!h.usable) continue;
        g.label.x = o.x + ((t.x - o.x) / l) * far; g.label.y = o.y + ((t.y - o.y) / l) * far;
        // Neighbouring fingertips can be closer than their names are long: step the name up, never over another one.
        for (let n = 0; n < k; n++) {
          const b = row[n].label, room = (paint.textWidth(NAME[g.drum]) + paint.textWidth(NAME[row[n].drum])) / 2 + 6 * u;
          if (Math.abs(b.x - g.label.x) < room && Math.abs(b.y - g.label.y) < 17 * u) g.label.y = b.y - 17 * u;
        }
        paint.text(NAME[g.drum], g.label.x, g.label.y, c, f.fade * (0.75 + 0.25 * g.flash), 0, g.flash > 0.45);
      }
    }
    this.ring(f, w / 2, H * (1 - LOWER_EDGE) - 58 * u, d);
    const g = this.groove, L = f.L;
    if (L.live && (g.active || g.progress > 0.3)) {
      paint.ring(L.at.palm.x, L.at.palm.y, 34, g.active ? CYAN : WHITE, f.fade * 0.9, g.active ? Math.max(0.02, g.density) : g.progress, 2);
      if (g.active) paint.text(this.said, L.at.palm.x, L.at.palm.y + 50 * u, WHITE, f.fade);
    }
  }
  /** One thin ring, one mark per sixteenth: bigger where kick or snare play, amber where the beat is now. */
  private ring(f: MusicFrame, x: number, y: number, d: AudioEngine['drums']): void {
    const { paint } = f, u = paint.u, r = 42;
    this.ringOn += ((d.playing ? 1 : 0) - this.ringOn) * damp(6, f.dt);
    const a = this.ringOn * f.fade; if (a < 0.02) return;
    paint.ring(x, y, r, WHITE, a * 0.35, 1, 1);
    for (let s = 0; s < STEPS; s++) {
      let any = 0; for (const lane of d.pattern) any = Math.max(any, lane[s]);
      const main = d.pattern[0][s] > 0 || d.pattern[1][s] > 0, now = d.step === s, t = (s / STEPS) * Math.PI * 2;
      if (any > 0 || now) paint.ring(x + Math.sin(t) * r * u, y - Math.cos(t) * r * u, main ? 3 : 1.6, now ? AMBER : WHITE, a * (now ? 1 : 0.85), 1, 1, 1);
    }
  }
  dispose(): void { this.stop(); }
}
