import type { AudioEngine, ChordParams, ScaleName } from '../../core/types';
import { clamp, damp, remap } from '../../core/math';
import { type Chord, SHAPES, chordsOf } from '../harmony';
import { type Instrument, LOWER_EDGE, type MusicFrame, SIDE_EDGE } from '../instrument';
import { ShapeLatch, handShape } from '../machines';
import { deadzone } from '../mapping';
import { CYAN, type RGB, WHITE } from '../paint';

const SIDES = ['left', 'right'] as const;
/** the same colours as the skeletons on the hands */
const COLOUR: readonly RGB[] = [CYAN, WHITE];
/** thumb..pinky up, for the little drawings: 1..5 fingers, rock, pinky */
const DRAWN = ['01000', '01100', '01110', '01111', '11111', '01001', '00001'] as const;

export class ChordsInstrument implements Instrument {
  readonly hint = 'Hold up one to five fingers: each hand plays its own chord, and raising the hand makes it louder.';
  private chords: Chord[] = []; private key = -1; private scale: ScaleName | '' = '';
  private readonly latch = [new ShapeLatch(), new ShapeLatch()];
  private readonly p: ChordParams[] = SIDES.map((_, i) => ({ notes: [], level: 0, brightness: 0.5, attack: 0.35, motion: 0.25, pan: i ? 0.25 : -0.25 }));
  private readonly lit = new Float32Array(SHAPES); private readonly tag = [0, 0]; private readonly names = ['', ''];
  private said = '';
  private last = 0;

  get armsFree(): boolean { return !this.latch[0].shape && !this.latch[1].shape; }
  /** Notes of the last chord played (the home chord at first): the voice instrument sings its robot voice on them. */
  carrier(key: number, scale: ScaleName): readonly number[] {
    this.inKey(key, scale);
    return this.chords[this.last].carrier;
  }
  private inKey(key: number, scale: ScaleName): void {
    if (key !== this.key || scale !== this.scale) { this.key = key; this.scale = scale; this.chords = chordsOf(key, scale); }
  }
  enter(): void {}
  release(audio: AudioEngine): void { for (let i = 0; i < 2; i++) { this.latch[i].reset(); audio.chord(SIDES[i], null); } this.said = ''; }
  readout(): string { return this.said; }

  update(f: MusicFrame): void {
    const { key, scale } = f.ctx.settings;
    this.inKey(key, scale);
    let changed = false;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], latch = this.latch[i], p = this.p[i], was = latch.shape;
      // Only a dropout is bridged: a hand that goes to the controls stops playing.
      if (h.live) latch.update(f.dt, h.fist ? 0 : handShape(h.raw.extended)); else if (h.captured || !h.usable) latch.reset();
      if (latch.shape !== was) changed = true;
      h.engaged = false;
      if (!latch.shape) { if (was) f.audio.chord(SIDES[i], null); continue; }
      const c = this.chords[latch.shape - 1];
      p.notes = i ? c.high : c.low; this.last = latch.shape - 1; this.names[i] = c.name;
      p.level = remap(h.y, -0.65, 0.7, 0.2, 1); p.brightness = clamp(0.45 + 0.55 * deadzone(i ? -h.roll : h.roll, 0.12, 0.8));
      f.audio.chord(SIDES[i], p);
      if (latch.shape !== was) f.paint.ripple(h.at.palm.x, h.at.palm.y, 0.8);
    }
    if (changed) this.said = SIDES.map((_, i) => (this.latch[i].shape ? this.names[i] : '')).filter(Boolean).join('  +  ');
    this.draw(f);
  }

  private draw(f: MusicFrame): void {
    const { paint, dt } = f, { u, w, h: H } = paint;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], on = this.latch[i].shape > 0;
      this.tag[i] += ((on ? 1 : 0) - this.tag[i]) * damp(on ? 20 : 8, dt);
      const a = this.tag[i] * f.fade; if (a < 0.02) continue;
      const half = paint.textWidth(this.names[i], true) / 2, q = h.at.wrist;
      const edge = SIDE_EDGE * w + half + 24 * u, x = clamp(q.x, edge, w - edge), y = clamp(q.y + 30 * u, 60 * u, H * (1 - LOWER_EDGE) - 76 * u), c = COLOUR[i];
      paint.text(this.names[i], x, y, c, a, 0, true);
      const bx = x + (i ? -1 : 1) * (half + 14 * u), top = y - 22 * u, low = y + 12 * u;
      paint.line(bx, low, bx, top, 1, WHITE, a * 0.35);
      paint.line(bx, low, bx, low + (top - low) * this.p[i].level, 3, c, a);
    }
    // What the shapes do in this key, small, along the lower edge.
    const step = 74 * u, y0 = H * (1 - LOWER_EDGE) - 14 * u;
    for (let k = 0; k < SHAPES; k++) {
      const on = this.latch[0].shape === k + 1 || this.latch[1].shape === k + 1, x = w / 2 + (k - 3) * step;
      this.lit[k] += ((on ? 1 : 0) - this.lit[k]) * damp(on ? 25 : 7, dt);
      const c = on ? CYAN : WHITE, a = f.fade * (0.45 + 0.55 * this.lit[k]);
      for (let n = 0; n < 5; n++) {
        const up = DRAWN[k][n] === '1', fx = x + (n - 2) * 5.5 * u, tall = up ? (n === 0 ? 8 : n === 4 ? 13 : 17) : 2.5;
        paint.line(fx, y0 - 14 * u, fx, y0 - (14 + tall) * u, 1.8, c, a * (up ? 1 : 0.55));
      }
      paint.text(this.chords[k].short, x, y0, c, a);
    }
  }
}
