import type { AudioEngine } from '../../core/types';
import { clamp, damp, lerp } from '../../core/math';
import { type Instrument, Label, type MusicFrame, v3 } from '../instrument';
import { ClapDetector } from '../machines';
import { AT_HAND, DB_MAX, DB_MIN, EQ_NAMES, axisBand, bandAxis, deadzone, fromStage, pullWeight, shiftHz, stageDistance, toPx, wrapAngle } from '../mapping';
import { CYAN, ICE, type Pt, ROW, WHITE, mixRGB } from '../paint';

/** stage height of 0 dB, and stage units per dB: a pull follows the hand 1:1 */
const Y0 = -0.38, DB = 0.0145, HALF = 0.76, Z = -2.5, ROW_EQ = 1, ROW_SOUND = 2;
/** the "Flat" mark: above the highest place of the line (stage), and how near a pinch must be (window widths) */
const FLAT = { x: 0.62, y: 0.06 }, FLAT_NEAR = 0.04;
interface Pull { on: boolean; centre: number; y0: number; readonly from: Float32Array }

export class SculptInstrument implements Instrument {
  readonly hint = 'Pinch the line and pull it up or down to change the sound. Clap to make it flat again.';
  private uneven = 0;
  private playing = false;
  private readonly db = new Float32Array(8);
  private readonly pulls: readonly [Pull, Pull] = [{ on: false, centre: 0, y0: 0, from: new Float32Array(8) }, { on: false, centre: 0, y0: 0, from: new Float32Array(8) }];
  private readonly clap = new ClapDetector();
  private twoHand = false; private x0 = 0; private a0 = 0; private shift = 0; private sentShift = 0; private fists = 0;
  private readonly lit = new Float32Array(8);
  private readonly labels = Array.from({ length: 8 }, () => new Label(v => (v ? `${v > 0 ? '+' : '−'}${Math.abs(v)} dB` : '0 dB')));
  private readonly shiftText = new Label(v => `All sound ${v > 0 ? '+' : '−'}${Math.abs(v)} Hz`); private last = '';
  private readonly q = v3(); private readonly a: Pt = { x: 0, y: 0 }; private readonly b: Pt = { x: 0, y: 0 }; private readonly up: Pt = { x: 0, y: 0 }; private readonly mix: [number, number, number] = [0, 0, 0];

  get armsFree(): boolean { return !this.playing; }
  enter(): void { this.clap.reset(); }
  release(audio: AudioEngine): void {
    this.playing = this.twoHand = false; this.pulls[0].on = this.pulls[1].on = false; this.shift = this.sentShift = 0;
    audio.setFrequencyShift(0);
  }
  readout(): string { return this.pulls[0].on || this.pulls[1].on ? AT_HAND : this.last; }

  update(f: MusicFrame): void {
    const { L, R, dt, audio } = f;
    // The UI may change the EQ too: start from what is really set.
    if (!this.playing) for (let i = 0; i < 8; i++) this.db[i] = audio.bandGains[i] ?? this.db[i];
    this.gestures(f);
    let changed = false;
    for (let i = 0; i < 8; i++) if (Math.abs(this.db[i] - (audio.bandGains[i] ?? 0)) > 0.05) { audio.setBand(i, this.db[i]); changed = true; }
    this.shift += ((this.twoHand ? shiftHz(this.dx(f), this.twist(f)) : 0) - this.shift) * damp(this.twoHand ? 30 : 9, dt);
    if (Math.abs(this.shift) < 0.5 && !this.twoHand) this.shift = 0;
    if (Math.abs(this.shift - this.sentShift) > 0.3 || (this.shift === 0 && this.sentShift !== 0)) { this.sentShift = this.shift; audio.setFrequencyShift(this.shift); }
    if (!changed && !L.engaged && !R.engaged && this.shift === 0) this.playing = false;
    this.draw(f);
  }
  private dx(f: MusicFrame): number { return (f.L.gx + f.R.gx) / 2 - this.x0; }
  private angle(f: MusicFrame): number { return Math.atan2((f.R.gy - f.L.gy) * f.s.height, (f.R.gx - f.L.gx) * f.s.width); }
  private twist(f: MusicFrame): number { return wrapAngle(this.angle(f) - this.a0); }

  private gestures(f: MusicFrame): void {
    const { hands, dt, L, R } = f;
    for (let i = 0; i < 2; i++) {
      const h = hands[i], p = this.pulls[i];
      if (h.gripStart && this.uneven > 0.5 && this.overFlat(f, i)) this.flatten(f);
      else if (h.gripStart && h.gy > -0.75) { p.on = true; p.centre = axisBand(clamp((h.gx / HALF + 1) / 2)); p.y0 = h.gy; p.from.set(this.db); this.playing = true; }
      else if (p.on && !h.grip) p.on = false;
      h.engaged = p.on;
    }
    const both = this.pulls[0].on && this.pulls[1].on;
    if (both && !this.twoHand) { this.twoHand = true; this.x0 = (L.gx + R.gx) / 2; this.a0 = this.angle(f); }
    else if (!both && this.twoHand) {
      // One hand let go: the other must not yank its band by the distance travelled meanwhile.
      this.twoHand = false;
      for (let i = 0; i < 2; i++) { this.pulls[i].on = false; hands[i].engaged = false; }
    }
    for (let i = 0; i < 2 && !this.twoHand; i++) {
      const h = hands[i], p = this.pulls[i];
      if (p.on) {
        const db = deadzone(h.gy - p.y0, 0.012, 1.012) / DB;
        for (let b = 0; b < 8; b++) {
          const w = pullWeight(b, p.centre);
          if (w > 0.03) this.db[b] += (clamp(p.from[b] + db * w, DB_MIN, DB_MAX) - this.db[b]) * damp(45, dt);
        }
      }
    }
    const usable = L.live && R.live;
    const clap = this.clap.update(dt, usable, usable ? stageDistance(L.x, L.y, R.x, R.y, f.s) : 0);
    this.fists = usable && L.fist && R.fist ? this.fists + dt : 0;
    if (clap || (this.fists > 0.14 && this.fists - dt <= 0.14)) this.flatten(f);
  }
  private overFlat(f: MusicFrame, i: number): boolean { const h = f.hands[i]; return h.live && Math.min(stageDistance(h.gx, h.gy, FLAT.x, FLAT.y, f.s), stageDistance(h.px, h.py, FLAT.x, FLAT.y, f.s)) < FLAT_NEAR; }
  /** how firmly hand `i` holds band `b` */
  private grip(i: number, b: number): number { const p = this.pulls[i]; return p.on ? pullWeight(b, p.centre) : 0; }
  private flatten(f: MusicFrame): void {
    this.db.fill(0); this.pulls[0].on = this.pulls[1].on = false; this.twoHand = false; this.playing = true;
    f.paint.ripple((f.L.at.palm.x + f.R.at.palm.x) / 2, (f.L.at.palm.y + f.R.at.palm.y) / 2, 1);
  }

  private draw(f: MusicFrame): void {
    const { dt, paint, s, eye } = f, u = paint.u, { a: A, b: B, up } = this, eq = paint.rows[ROW_EQ], sound = paint.rows[ROW_SOUND], bands = f.ctx.audio.bands;
    toPx(fromStage(-HALF, Y0, Z, s, this.q), eye, s, A); toPx(fromStage(HALF, Y0, Z, s, this.q), eye, s, B); toPx(fromStage(-HALF, Y0 + DB, Z, s, this.q), eye, s, up);
    const perDb = A.y - up.y;
    for (let i = 0; i < ROW; i++) {
      const t = i / (ROW - 1), c = axisBand(t), k = Math.min(6, Math.floor(c)), x = c - k, b = t * 63, n = Math.min(62, Math.floor(b));
      eq[i] = lerp(this.db[k], this.db[k + 1], x * x * (3 - 2 * x)); sound[i] = eq[i] * perDb + lerp(bands[n] ?? 0, bands[n + 1] ?? 0, b - n) * 110 * u;
    }
    paint.rowsChanged();
    const fade = f.fade, loud = clamp(f.ctx.audio.level * 4);
    paint.line(A.x, A.y, B.x, B.y, 1, WHITE, 0.22 * fade); // 0 dB
    paint.curve(A.x, A.y, B.x, B.y, 1, ICE, 0.6 * loud * fade, 0, 0, 1, ROW_SOUND, 1); // what sounds now
    paint.curve(A.x, A.y, B.x, B.y, 1.7, CYAN, fade, 0, 0, 1, ROW_EQ, perDb);
    let main = -1, big = 0.5;
    for (let i = 0; i < 8; i++) {
      const t = bandAxis(i), x = lerp(A.x, B.x, t), y0 = lerp(A.y, B.y, t), v = this.db[i], w = this.twoHand ? 0 : Math.max(this.grip(0, i), this.grip(1, i));
      this.lit[i] += ((w > 0.5 ? 1 : 0) - this.lit[i]) * damp(12, dt);
      const y = y0 - v * perDb, on = this.lit[i];
      paint.diamond(x, y, 4 + 3 * on, mixRGB(WHITE, CYAN, on, this.mix), fade, on * 0.5);
      paint.text(EQ_NAMES[i], x, y0 + 24 * u + Math.max(0, -v * perDb), WHITE, 0.6 * fade);
      if (on > 0.05) paint.text(this.labels[i].set(Math.round(v)), x, y - 22 * u, CYAN, on * fade, 0, true);
      if (Math.abs(v) > big) { big = Math.abs(v); main = i; }
    }
    if (this.twoHand) paint.line(f.L.at.pinch.x, f.L.at.pinch.y, f.R.at.pinch.x, f.R.at.pinch.y, 1.4, CYAN, fade);
    if (Math.abs(this.shift) >= 1.5) {
      this.last = this.shiftText.set(Math.round(this.shift));
      if (this.twoHand) paint.text(this.last, (f.L.at.pinch.x + f.R.at.pinch.x) / 2, (f.L.at.pinch.y + f.R.at.pinch.y) / 2 - 20 * u, WHITE, fade, 0, true);
    } else this.last = main >= 0 ? `${EQ_NAMES[main]} Hz  ${this.labels[main].set(Math.round(this.db[main]))}` : '';
    // The way back that needs no clap.
    this.uneven += ((big > 0.5 ? 1 : 0) - this.uneven) * damp(9, dt);
    if (this.uneven > 0.02) {
      const near = this.overFlat(f, 0) || this.overFlat(f, 1), a = this.uneven * fade;
      toPx(fromStage(FLAT.x, FLAT.y, Z, s, this.q), eye, s, A);
      paint.ring(A.x, A.y, 15, near ? CYAN : WHITE, a * (near ? 1 : 0.55), 1, 1.4, near ? 0.25 : 0); paint.line(A.x - 7 * u, A.y, A.x + 7 * u, A.y, 1.4, near ? CYAN : WHITE, a);
      paint.text('Flat', A.x, A.y + 28 * u, WHITE, a * 0.9);
    }
  }
}
