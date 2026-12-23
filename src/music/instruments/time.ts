import type { AudioEngine, GrainParams } from '../../core/types';
import { clamp, damp, lerp, smoothstep } from '../../core/math';
import { type Instrument, type MusicFrame, v3 } from '../instrument';
import { TimeHold } from '../machines';
import { deadzone, fromStage, grainSize, timePitch, timeSpeed, toPx } from '../mapping';
import { AMBER, CYAN, ICE, type Pt, ROW, WHITE } from '../paint';

const REST = [{ x: -0.62, y: 0 }, { x: 0.62, y: 0 }] as const, BARS = 2, ROW_PEAKS = 0;

export class TimeInstrument implements Instrument {
  readonly hint = 'Close a fist to grab the last two bars, then pull your hands apart to slow them down.';
  private playing = false;
  private readonly hold = new TimeHold();
  private readonly p: GrainParams = { position: 0.5, speed: 1, pitch: 0, size: 0.12, spray: 0, level: 0 };
  private readonly target = new Float32Array(ROW);
  private readonly ends: readonly [Pt, Pt] = [{ x: 0, y: 0 }, { x: 0, y: 0 }]; private readonly q = v3(); private readonly t: Pt = { x: 0, y: 0 };
  private token = 0; private ready = false; private seconds = 4; private offset = 0; private lastPos = 0.5; private head = 0.5;
  private alpha = 0; private thin = 1; private speedText = ''; private pitchText = ''; private key = '';

  get armsFree(): boolean { return !this.playing; }
  enter(): void {}
  release(audio: AudioEngine): void { this.playing = this.ready = false; this.token++; this.hold.reset(); audio.grain(null); }
  readout(): string { return this.playing ? `${this.speedText}${this.pitchText ? `  ·  ${this.pitchText}` : ''}` : ''; }

  update(f: MusicFrame): void {
    const { L, R, dt, audio } = f, h = this.hold, p = this.p, set = f.ctx.settings;
    const e = h.update(dt, L, R, REST, f.s);
    if (e === 'grab') this.grab(f); else if (e === 'release') this.release(audio);
    if (h.active) {
      const free = L.fist ? (R.fist ? null : R) : L;
      p.speed = timeSpeed(h.dist, h.ref);
      p.pitch = timePitch(h.dy, set.key, set.scale, set.pitchSnap);
      p.size = grainSize(h.roll);
      p.spray = free?.usable ? smoothstep(0.3, 0.9, free.spread) * smoothstep(0.5, 0.8, free.openness) : 0;
      p.position = clamp(0.5 + deadzone(h.dx, 0.05, 0.75) * 0.5);
      p.level = this.ready ? 0.9 : 0;
      if (this.ready) audio.grain(p);
      // The engine keeps playing on from the hand position and is pulled back by scrubbing: mirror that for the eye.
      this.offset = this.offset * Math.exp(-14 * Math.abs(p.position - this.lastPos)) + (p.speed * dt) / this.seconds;
      this.offset -= Math.round(this.offset); this.lastPos = p.position;
      this.head = (((p.position + this.offset) % 1) + 1) % 1;
      const key = `${p.speed.toFixed(2)}|${p.pitch.toFixed(1)}`;
      if (key !== this.key) {
        this.key = key;
        const st = Math.round(p.pitch * 10) / 10;
        this.speedText = p.speed < 0.02 ? 'Frozen' : p.speed === 1 ? 'Normal speed' : `Speed ×${p.speed.toFixed(2)}`;
        this.pitchText = st ? `Pitch ${st > 0 ? '+' : '−'}${Math.abs(st)}` : '';
      }
    }
    L.engaged = h.active && L.fist; R.engaged = h.active && R.fist;
    this.draw(f);
  }

  private grab(f: MusicFrame): void {
    this.playing = true; this.ready = false; this.offset = 0; this.lastPos = 0.5;
    this.seconds = (BARS * 240) / f.audio.transport.bpm;
    this.target.fill(0); f.paint.rows[ROW_PEAKS].fill(0);
    const token = ++this.token, palm = f.hands[this.hold.main].at.palm;
    f.paint.ripple(palm.x, palm.y, 1);
    f.audio.captureGrain(this.seconds).then(pk => {
      if (token !== this.token) return;
      const at = (i: number) => pk[Math.floor((i * pk.length) / ROW)] ?? 0;
      let max = 0.05;
      for (let i = 0; i < ROW; i++) max = Math.max(max, at(i));
      // pinned to the hands at both ends
      for (let i = 0; i < ROW; i++) this.target[i] = (at(i) / max) ** 0.8 * smoothstep(0, 8, Math.min(i, ROW - 1 - i));
      this.ready = true;
    }, err => { console.error('captureGrain', err); if (token === this.token) this.release(f.audio); });
  }

  private draw(f: MusicFrame): void {
    const { dt, paint } = f, u = paint.u, held = this.playing, p = this.p, [A, B] = this.ends;
    this.alpha += ((held ? 1 : 0) - this.alpha) * damp(held ? 20 : 8, dt);
    const a = this.alpha * f.fade; if (a < 0.02) return;
    if (held) for (let i = 0; i < 2; i++) {
      const h = f.hands[i], e = this.ends[i];
      if (h.usable) { this.t.x = h.at.palm.x; this.t.y = h.at.palm.y; } else toPx(fromStage(REST[i].x, REST[i].y, -2.5, f.s, this.q), f.eye, f.s, this.t);
      const k = this.alpha < 0.3 ? 1 : damp(h.usable ? 60 : 12, dt);
      e.x += (this.t.x - e.x) * k; e.y += (this.t.y - e.y) * k;
    }
    const row = paint.rows[ROW_PEAKS], k = damp(18, dt);
    for (let i = 0; i < ROW; i++) row[i] += (this.target[i] - row[i]) * k;
    paint.rowsChanged();
    // The more it is pulled, the thinner it gets.
    this.thin += (clamp(1 / Math.sqrt(this.hold.active ? this.hold.dist / this.hold.ref : 1), 0.5, 1.3) - this.thin) * damp(12, dt);
    const high = 46 * u * this.thin, c = held && p.speed < 0.02 ? ICE : CYAN;
    paint.curve(A.x, A.y, B.x, B.y, 1.4, c, a, 0, 0, 1, ROW_PEAKS, high); paint.curve(A.x, A.y, B.x, B.y, 1.4, c, a, 0, 0, 1, ROW_PEAKS, -high);
    for (let i = 0; i < 2; i++) paint.diamond(this.ends[i].x, this.ends[i].y, 6, WHITE, a, held && f.hands[i].fist ? 1 : 0);
    if (!held) return;
    const len = Math.hypot(B.x - A.x, B.y - A.y) || 1, nx = (B.y - A.y) / len, ny = -(B.x - A.x) / len, r = (row[Math.floor(this.head * (ROW - 1))] + 0.2) * high, x = lerp(A.x, B.x, this.head), y = lerp(A.y, B.y, this.head);
    paint.line(x - nx * r, y - ny * r, x + nx * r, y + ny * r, 2, AMBER, a);
    if (p.spray > 0.05 && Math.random() < p.spray * dt * 30) paint.burst(x, y, 1, 80, ICE);
    const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
    paint.text(this.speedText, mx, my - high - 20 * u, WHITE, a, 0, true);
    if (this.pitchText) paint.text(this.pitchText, mx, my + high + 20 * u, WHITE, a * 0.9);
  }
}
