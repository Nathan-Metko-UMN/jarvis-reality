import type { AudioEngine } from '../../core/types';
import { clamp, damp, lerp, smoothstep } from '../../core/math';
import { midiToHz, noteName } from '../../core/scales';
import { type Instrument, Label, type MusicFrame } from '../instrument';
import { deadzone, fingerOpen, harmonicRoot, partialSlot, partialStretch, pushAmount, stageDistance } from '../mapping';
import { CYAN, ICE, WHITE, mixRGB } from '../paint';

const N = 10;
/** log2 of the highest partial at the widest stretch: the right end of the comb */
const TOP = Math.log2(N ** 1.6);

export class HarmonicsInstrument implements Instrument {
  readonly hint = 'Raise single fingers: each one adds an overtone. Moving the palms apart spreads them.';
  private playing = false;
  /** what the ear gets, and a slower copy for the eye */
  private readonly partials = new Float32Array(N); private readonly shown = new Float32Array(N);
  private readonly p = { root: 110, partials: this.partials, stretch: 1, level: 0, shimmer: 0, pan: 0 };
  private series = 1; private alpha = 0;
  private readonly note = new Label(noteName); private readonly spread = new Label(v => (v === 100 ? 'natural overtones' : `overtones ×${(v / 100).toFixed(2)}`));
  private readonly numbers = Array.from({ length: N }, (_, i) => String(i + 1)); private readonly mix: [number, number, number] = [0, 0, 0];

  /** the hands are often high here, but only at the very top of the picture together */
  readonly armsFree = true;
  enter(): void { this.shown.fill(0); }
  release(audio: AudioEngine): void { this.playing = false; this.partials.fill(0); this.p.level = 0; audio.harmonics(null); }
  readout(): string { return this.playing ? `${this.note.text}  ·  ${this.spread.set(Math.round(this.series * 100))}` : ''; }

  update(f: MusicFrame): void {
    const { hands: [L, R], dt } = f, p = this.p, set = f.ctx.settings;
    let sum = 0, y = 0, n = 0, roll = 0, z = 0, pan = 0;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], on = h.usable && !h.captured;
      h.engaged = false;
      for (let k = 0; k < 5; k++) {
        const s = partialSlot(i === 1, k), t = on ? fingerOpen(h.curl[k]) : 0;
        this.partials[s] += (t - this.partials[s]) * damp(t > this.partials[s] ? 45 : 22, dt);
        sum += this.partials[s];
      }
      if (on) { y += h.y; z += h.z; pan += h.x; roll += Math.abs(h.roll); n++; }
    }
    // Fists (or no hands) are silence; anything else sings.
    const loud = smoothstep(0.15, 1.1, sum);
    if (n && (loud > 0.02 || this.playing)) {
      const midi = harmonicRoot(y / n, set.key, set.scale, set.pitchSnap);
      p.root = midiToHz(midi); this.note.set(Math.round(midi));
      const target = n === 2 ? partialStretch(stageDistance(L.x, L.y, R.x, R.y, f.s)) : 1;
      this.series += (target - this.series) * damp(26, dt);
      if (Math.abs(this.series - target) < 0.002) this.series = target;
      p.stretch = this.series; p.shimmer = deadzone(roll / n, 0.22, 0.95);
      p.level = loud * (0.4 + 0.6 * pushAmount(z / n)); p.pan = clamp((pan / n) * 0.6, -1, 1);
      this.playing = loud > 0.02;
      // Keep the pitch grounded when the pinky that owns the fundamental is curled.
      const own = this.partials[0]; this.partials[0] = Math.max(own, 0.22 * loud);
      f.audio.harmonics(p);
      this.partials[0] = own;
    } else if (this.playing) this.release(f.audio);
    this.draw(f);
  }

  /** A comb between the palms: tooth k is overtone k, as tall as its finger is open, spaced as it sounds. */
  private draw(f: MusicFrame): void {
    const { dt, paint, L, R } = f, u = paint.u;
    for (let i = 0; i < N; i++) this.shown[i] += (this.partials[i] - this.shown[i]) * damp(this.partials[i] > this.shown[i] ? 40 : 10, dt);
    for (let i = 0; i < 2; i++) if (f.hands[i].usable) for (let k = 0; k < 5; k++) {
      const v = this.shown[partialSlot(i === 1, k)], t = f.hands[i].at.tips[k];
      if (v > 0.08) paint.diamond(t.x, t.y, 3 + 3 * v, mixRGB(CYAN, ICE, v, this.mix), v * f.fade, v);
    }
    this.alpha += ((this.playing && L.usable && R.usable ? 1 : 0) - this.alpha) * damp(10, dt);
    const a = this.alpha * f.fade, A = L.at.palm, B = R.at.palm; if (a < 0.02) return;
    const len = Math.hypot(B.x - A.x, B.y - A.y) || 1, tx = (B.x - A.x) / len, ty = (B.y - A.y) / len, from = Math.min(70 * u, len * 0.25), to = len - from, high = 54 * u * (0.7 + 0.5 * f.ctx.audio.level);
    paint.line(A.x + tx * from, A.y + ty * from, A.x + tx * to, A.y + ty * to, 1, WHITE, a * 0.5);
    let free = -1e9;
    for (let i = 0; i < N; i++) {
      const v = this.shown[i], at = lerp(from, to, 0.02 + 0.96 * (Math.log2((i + 1) ** this.series) / TOP)), x = A.x + tx * at, y = A.y + ty * at, r = 4 * u + high * v;
      paint.line(x, y, x + ty * r, y - tx * r, 1.8, mixRGB(CYAN, ICE, v * 0.6, this.mix), a * (0.4 + 0.6 * v));
      if (at > free) { free = at + (i === N - 2 ? 22 : 16) * u; paint.text(this.numbers[i], x - ty * 14 * u, y + tx * 14 * u, WHITE, a * (0.5 + 0.5 * v)); }
    }
    paint.text(this.note.text, (A.x + B.x) / 2, (A.y + B.y) / 2 - high - 26 * u, WHITE, a, 0, true);
  }
}
