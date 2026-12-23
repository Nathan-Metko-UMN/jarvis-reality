import type { AudioEngine, Settings, StretchParams } from '../../core/types';
import { clamp, damp, lerp } from '../../core/math';
import { midiToHz, noteName, snapMidi, softSnap } from '../../core/scales';
import { type Instrument, type MusicFrame, v3 } from '../instrument';
import { CrossingWatch, type HandInput, PROBES, across, along } from '../machines';
import { fromStage, lengthMidi, pluckVelocity, stageDistance, toPx } from '../mapping';
import { AMBER, CYAN, ICE, type Pt, type RGB, WHITE, mixRGB } from '../paint';
import { REST_Z, TUNINGS, layout } from '../tunings';

export const MAX_STRINGS = 10;
/** fractions of the window width */
const GRAB_END = 0.042, GRAB_MIDDLE = 0.026, START_NEAR = 0.3, MIN_LENGTH = 0.06, FIST_NEAR = 0.05;
/** a string carried this close to the edge of the window (fraction) is thrown away */
const EDGE = 0.025;
const FIST_TIME = 0.8;
/** ends of the note range that still sounds good */
const LOW = 28, HIGH = 96;

export interface Hung {
  /** stage positions (-1..1) of both ends, and their depth */
  ax: number; ay: number; az: number; bx: number; by: number; bz: number;
  /** semitones added to what the length alone would give; ready-made tunings use it to fit around the face */
  offset: number;
  /** keep exact semitones instead of the scale: a tuning that is meant to leave the key */
  chromatic: boolean;
}
class Str implements Hung {
  ax = 0; ay = 0; az = REST_Z; bx = 0; by = 0; bz = REST_Z; offset = 0; chromatic = false;
  midi = 60; label = ''; shown = -1;
  /** hand holding end a / end b / the middle, or -1 */
  readonly held = [-1, -1]; carried = -1;
  /** pulled out of thin air and not let go yet */
  fresh = false;
  readonly watch = new CrossingWatch();
  /** ends in window pixels, now and in the previous frame */
  readonly a: Pt = { x: 0, y: 0 }; readonly b: Pt = { x: 0, y: 0 }; readonly a0: Pt = { x: 0, y: 0 }; readonly b0: Pt = { x: 0, y: 0 };
  seen = false;
  /** id of its last pluck, and the look of its vibration */
  ring = -1; swing = 0; at = 0.5; clock = 0; glow = 0;
  fade = 0; delay = 0; gone = false; danger = 0;
  constructor(from: Partial<Hung> = {}) { Object.assign(this, from); }
  get busy(): boolean { return this.held[0] >= 0 || this.held[1] >= 0 || this.carried >= 0; }
}
interface Hit { s: Str; u: number; t: number; v: number; hand: number }

export class StringsInstrument implements Instrument {
  readonly hint = 'Pinch with both hands close together and pull apart to hang a string, then brush a finger through it.';
  readonly strings: Str[] = [];
  private set: Readonly<Settings> | null = null; private tuned = '';
  /** ready-made tuning to hang up in the next frame; five strings greet a first-time player */
  private pending = 1;
  /** hand pinches empty space: it plucks, and two of them make a string */
  private readonly free = [false, false];
  /** where a carried string is held, relative to its end a (stage) */
  private readonly grip = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  private readonly last = Array.from({ length: PROBES * 2 }, (): Pt => ({ x: 0, y: 0 })); private readonly known = new Uint8Array(PROBES * 2);
  private readonly speed = new Float32Array(PROBES * 2);
  private readonly hits: Hit[] = []; private readonly pool: Hit[] = [];
  private readonly fist = [0, 0]; private readonly closedFor = [9, 9]; private readonly fistOn: [Str | null, Str | null] = [null, null];
  private tone: Str | null = null;
  private readonly p: StretchParams = { freq: 220, level: 0, tension: 0.2, brightness: 0.4, fm: 0, vibrato: 0, unison: 0.1, pan: 0 };
  private said = ''; private saidFor = 0;
  private readonly q = v3(); private readonly mix: [number, number, number] = [0, 0, 0]; private width = 1280;

  get armsFree(): boolean { return !this.tone && !this.strings.some(s => s.busy); }
  get count(): number { let n = 0; for (const s of this.strings) if (!s.gone) n++; return n; }

  enter(): void {}
  release(audio: AudioEngine): void {
    for (const s of this.strings) { s.held[0] = s.held[1] = s.carried = -1; if (s.fresh) s.gone = true; }
    this.free[0] = this.free[1] = false; this.fist.fill(0); this.saidFor = 0; this.lift(0); this.lift(1);
    this.hush(audio);
  }
  readout(): string { return this.tone ? this.tone.label : this.saidFor > 0 ? this.said : ''; }

  clear(): void { this.pending = -1; for (const s of this.strings) s.gone = true; }
  load(i: number): void { this.clear(); if (TUNINGS[i]) this.pending = i; }
  private hang(): void {
    layout(this.pending, this.set!.key, this.set!.scale).forEach((h, k) => { const s = new Str(h); s.delay = k * 0.05; this.strings.push(s); });
    this.pending = -1; this.tuned = '';
  }
  /** the fingers of a hand are off the strings: wherever they come back is no pluck */
  private lift(hand: number): void {
    for (let n = hand * PROBES; n < (hand + 1) * PROBES; n++) if (this.known[n]) { this.known[n] = 0; for (const s of this.strings) s.watch.forget(n); }
  }

  update(f: MusicFrame): void {
    const { dt } = f, set = this.set = f.ctx.settings, key = `${set.key}${set.scale}`;
    this.width = f.paint.w; this.saidFor -= dt;
    if (this.pending >= 0) this.hang();
    for (let i = 0; i < 2; i++) this.grab(f, i);
    this.create(f);
    for (const s of this.strings) this.move(f, s);
    if (key !== this.tuned) { this.tuned = key; for (const s of this.strings) this.tune(f, s, true); }
    for (let i = 0; i < 2; i++) this.fistDelete(f, i);
    this.pluckAll(f);
    this.hold(f);
    for (let i = this.strings.length - 1; i >= 0; i--) {
      const s = this.strings[i];
      if (s.gone && s.fade <= 0.01) { if (s.ring >= 0) f.audio.mutePluck(s.ring); if (this.tone === s) this.hush(f.audio); this.strings.splice(i, 1); }
    }
    for (let i = 0; i < 2; i++) f.hands[i].engaged = this.holding(i);
    this.draw(f);
  }

  private holding(hand: number): boolean {
    for (const s of this.strings) if (!s.gone && (s.held[0] === hand || s.held[1] === hand || s.carried === hand)) return true;
    return false;
  }

  /** A new pinch takes the nearest end marker, else the body of a string, else nothing. */
  private grab(f: MusicFrame, i: number): void {
    const h = f.hands[i], p = h.at.pinch, w = this.width;
    if (h.gripStart) {
      let best: Str | null = null, end = -1, d = GRAB_END * w;
      for (const s of this.strings) if (!s.gone && s.seen && s.carried < 0) for (let e = 0; e < 2; e++) {
        const m = e ? s.b : s.a, x = Math.hypot(p.x - m.x, p.y - m.y);
        if (s.held[e] < 0 && x < d) { d = x; best = s; end = e; }
      }
      if (!best) {
        d = GRAB_MIDDLE * w;
        for (const s of this.strings) if (!s.gone && s.seen && !s.busy) {
          const x = Math.abs(across(s.a, s.b, p)), u = along(s.a, s.b, p);
          if (u > 0.12 && u < 0.88 && x < d) { d = x; best = s; }
        }
        if (best) { best.carried = i; this.grip[i].x = h.px - best.ax; this.grip[i].y = h.py - best.ay; }
      } else { best.held[end] = i; best.fresh = false; }
      if (!best) this.free[i] = true;
    }
    if (!h.grip) this.free[i] = false;
  }

  private create(f: MusicFrame): void {
    if (!this.free[0] || !this.free[1]) return;
    const { L, R } = f, d = stageDistance(L.px, L.py, R.px, R.py, f.s);
    if (d > START_NEAR) return;
    this.free[0] = this.free[1] = false;
    if (this.count >= MAX_STRINGS) { this.say(`${MAX_STRINGS} strings is the limit`); return; }
    const s = new Str(); s.fresh = true; s.held[0] = 0; s.held[1] = 1;
    s.ax = L.px; s.ay = L.py; s.bx = R.px; s.by = R.py; this.strings.push(s);
  }
  private say(text: string): void { this.said = text; this.saidFor = 1.6; }

  private move(f: MusicFrame, s: Str): void {
    let changed = false, dropped = false;
    for (let e = 0; e < 2; e++) {
      const i = s.held[e]; if (i < 0) continue;
      const h = f.hands[i];
      const x = h.grip ? h.px : h.let.x, y = h.grip ? h.py : h.let.y, z = h.grip ? h.z : h.let.z;
      if (e) { s.bx = x; s.by = y; s.bz = z; } else { s.ax = x; s.ay = y; s.az = z; }
      if (h.grip) changed = true; else { s.held[e] = -1; dropped = true; }
    }
    if (s.carried >= 0) {
      const h = f.hands[s.carried], g = this.grip[s.carried];
      const p = h.at.pinch, out = p.x < f.paint.w * EDGE || p.x > f.paint.w * (1 - EDGE) || p.y < f.paint.h * EDGE || p.y > f.paint.h * (1 - EDGE);
      if (h.grip) { const dx = h.px - g.x - s.ax, dy = h.py - g.y - s.ay; s.ax += dx; s.bx += dx; s.ay += dy; s.by += dy; s.danger = out ? 1 : 0; }
      else { s.carried = -1; if (s.danger >= 1 || out) s.gone = true; s.danger = 0; }
    }
    if (dropped && s.fresh) {
      // Nothing was pulled: two hands merely touched the air.
      if (stageDistance(s.ax, s.ay, s.bx, s.by, f.s) < MIN_LENGTH) s.gone = true;
      s.fresh = false;
    }
    if (changed || dropped) this.tune(f, s, dropped && s.held[0] < 0 && s.held[1] < 0);
    if (dropped && !s.gone && s.held[0] < 0 && s.held[1] < 0) this.pluck(f, s, 0.5, 0.35); // hear where it ended up
  }

  /** Pitch from length. `rest`: let go, so settle on a clean note unless the user wants free pitch. */
  private tune(f: MusicFrame, s: Str, rest: boolean): void {
    const { key, scale, pitchSnap } = f.ctx.settings;
    const raw = clamp(lengthMidi(stageDistance(s.ax, s.ay, s.bx, s.by, f.s)) + s.offset, LOW, HIGH);
    s.midi = s.chromatic ? (rest ? Math.round(raw) : raw) : rest && pitchSnap >= 0.35 ? snapMidi(raw, key, scale) : softSnap(raw, key, scale, pitchSnap);
    const n = Math.round(s.midi);
    if (n !== s.shown) { s.shown = n; s.label = noteName(n); }
  }

  /** The string in the hand sings softly while it is stretched, and what still rings bends along. */
  private hold(f: MusicFrame): void {
    let tone: Str | null = null;
    for (const s of this.strings) {
      if (s.gone || (s.held[0] < 0 && s.held[1] < 0)) continue;
      if (s.ring >= 0) f.audio.bendPluck(s.ring, midiToHz(s.midi));
      if (!tone || s === this.tone) tone = s;
    }
    if (!tone) { this.hush(f.audio); return; }
    const p = this.p; this.tone = tone;
    p.freq = midiToHz(tone.midi); p.level = 0.22; p.brightness = 0.32 + 0.2 * clamp((tone.midi - 40) / 36);
    p.pan = clamp((tone.ax + tone.bx) * 0.35, -1, 1);
    f.audio.stretch(p);
  }
  private hush(audio: AudioEngine): void { if (this.tone) { this.tone = null; audio.stretch(null); } }

  private fistDelete(f: MusicFrame, i: number): void {
    const h = f.hands[i]; let near: Str | null = null, d = FIST_NEAR * this.width;
    this.closedFor[i] = h.fistStart ? 0 : this.closedFor[i] + f.dt;
    if (h.steady && h.fist && h.speed < 6) for (const s of this.strings) {
      if (s.gone || !s.seen || s.busy) continue;
      const u = along(s.a, s.b, h.at.palm), x = Math.abs(across(s.a, s.b, h.at.palm));
      if (u > 0 && u < 1 && x < d) { d = x; near = s; }
    }
    // Between two strings the choice must not flip and start over.
    const kept = this.fistOn[i];
    // The fist must close ON the string: one that merely drifts over it while playing deletes nothing.
    if (!kept && this.closedFor[i] > 0.25) near = null;
    if (near && kept && near !== kept && !kept.gone && Math.abs(across(kept.a, kept.b, h.at.palm)) < FIST_NEAR * this.width) near = kept;
    this.fist[i] = near && near === kept ? this.fist[i] + f.dt : 0;
    this.fistOn[i] = near;
    if (near) near.danger = Math.max(near.danger, Math.min(0.99, this.fist[i] / FIST_TIME));
    if (near && this.fist[i] >= FIST_TIME) { near.gone = true; this.fist[i] = 0; this.fistOn[i] = null; }
  }

  // ── plucking ───────────────────────────────────────────────────────
  private pluckAll(f: MusicFrame): void {
    const { eye, s: screen, dt } = f;
    for (const s of this.strings) {
      s.a0.x = s.a.x; s.a0.y = s.a.y; s.b0.x = s.b.x; s.b0.y = s.b.y;
      toPx(fromStage(s.ax, s.ay, s.az, screen, this.q), eye, screen, s.a); toPx(fromStage(s.bx, s.by, s.bz, screen, this.q), eye, screen, s.b);
      if (!s.seen) { s.seen = true; s.a0.x = s.a.x; s.a0.y = s.a.y; s.b0.x = s.b.x; s.b0.y = s.b.y; }
      s.watch.tick(dt);
    }
    this.hits.length = 0;
    for (let i = 0; i < 2; i++) this.probe(f, i);
    this.hits.sort((a, b) => a.t - b.t); // a strum faster than the frame rate still rings from first to last
    for (const h of this.hits) this.pluck(f, h.s, h.u, h.v, h.hand);
  }
  private probe(f: MusicFrame, i: number): void {
    const h = f.hands[i], up = h.raw.extended, fingers = +up[1] + +up[2] + +up[3] + +up[4], able = h.steady && !h.fist && !this.holding(i), slack = this.width * 0.0035;
    if (!able) { this.lift(i); return; }
    for (let k = 0; k < PROBES; k++) {
      const n = i * PROBES + k, p = k < 5 ? h.at.tips[k] : h.at.pinch, was = this.last[n];
      // The thumb plays with an open hand only: next to a pointing finger it is just in the way.
      if (!(k === 5 ? h.grip : !h.grip && up[k] && (k > 0 || fingers > 2))) { if (this.known[n]) { this.known[n] = 0; for (const s of this.strings) s.watch.forget(n); } continue; }
      if (!this.known[n]) { this.known[n] = 1; was.x = p.x; was.y = p.y; this.speed[n] = 0; }
      const v = Math.hypot(p.x - was.x, p.y - was.y) / this.width / Math.max(f.dt, 0.004);
      this.speed[n] = Math.max(v, this.speed[n] * Math.exp(-f.dt * 25));
      for (const s of this.strings) if (!s.gone && !s.fresh && s.watch.test(n, s.a0, s.b0, s.a, s.b, was, p, slack) && this.speed[n] > 0.03) {
        const hit = this.pool[this.hits.length] ??= { s, u: 0, t: 0, v: 0, hand: 0 };
        hit.s = s; hit.u = s.watch.u; hit.t = s.watch.t; hit.v = pluckVelocity(this.speed[n]); hit.hand = i;
        this.hits.push(hit);
      }
      was.x = p.x; was.y = p.y;
    }
  }
  private pluck(f: MusicFrame, s: Str, u: number, v: number, hand = -1): void {
    const x = lerp(s.a.x, s.b.x, u), y = lerp(s.a.y, s.b.y, u);
    s.ring = f.audio.pluck({
      freq: midiToHz(s.midi), velocity: v, position: Math.abs(2 * u - 1), tone: clamp(1 - y / f.paint.h), pan: clamp((x / f.paint.w) * 1.5 - 0.75, -1, 1), decay: lerp(7, 2.6, clamp((s.midi - 40) / 40)),
    });
    s.swing = Math.max(s.swing, 0.25 + 0.75 * v); s.at = u; s.clock = 0; s.glow = Math.max(s.glow, v); this.say(s.label);
    if (hand < 0) return;
    f.paint.burst(x, y, 4 + 6 * v, 90 + 130 * v, ICE); f.paint.ripple(x, y, 0.4 + 0.6 * v);
  }

  // ── picture ────────────────────────────────────────────────────────
  private draw(f: MusicFrame): void {
    const { paint, dt } = f, u = paint.u;
    for (const s of this.strings) {
      s.delay -= dt;
      s.fade += ((s.gone || s.delay > 0 ? 0 : 1) - s.fade) * damp(s.gone ? 14 : 9, dt);
      s.swing *= Math.exp(-dt * 2.1); s.glow *= Math.exp(-dt * 2.6); s.clock += dt;
      const a = s.fade * f.fade, { a: A, b: B } = s, held = s.held[0] >= 0 || s.held[1] >= 0, len = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      let c: RGB = mixRGB(WHITE, s.busy ? CYAN : ICE, s.busy ? 0.8 : Math.min(1, s.glow * 1.6), this.mix);
      if (s.danger > 0.1) c = mixRGB(c, AMBER, Math.min(1, s.danger), this.mix);
      // Fundamental plus the octave, more of it the nearer the end it was plucked; long strings swing wider and slower.
      const size = s.swing * Math.min(15, 5 + len * 0.02) * u, rate = 62 - 22 * Math.min(1, len / (0.6 * paint.w)), two = 0.45 * (s.at < 0.5 ? 1 : -1) * Math.abs(2 * s.at - 1);
      const w1 = size * Math.cos(s.clock * rate), w2 = size * two * Math.cos(s.clock * rate * 2);
      if (size > 0.8) { // the blur of a moving string: its two outermost positions
        paint.curve(A.x, A.y, B.x, B.y, 1, ICE, a * 0.28 * Math.min(1, s.swing * 1.5), size, size * two); paint.curve(A.x, A.y, B.x, B.y, 1, ICE, a * 0.28 * Math.min(1, s.swing * 1.5), -size, size * two);
      }
      paint.curve(A.x, A.y, B.x, B.y, held ? 1.7 : 1.4, c, a * (0.86 + 0.14 * s.glow), w1, w2);

      const tx = (B.x - A.x) / len, ty = (B.y - A.y) / len; let nx = ty, ny = -tx; if (ny > 0) { nx = -nx; ny = -ny; }
      for (let k = 1; k < 4; k += 2) { const x = lerp(A.x, B.x, k / 4), y = lerp(A.y, B.y, k / 4), r = 3.5 * u; paint.line(x - nx * r, y - ny * r, x + nx * r, y + ny * r, 1.2, c, a * 0.8); }
      for (let e = 0; e < 2; e++) {
        const m = e ? B : A; let near = s.held[e] >= 0;
        for (const h of f.hands) if (!near && h.live && !h.grip && !h.fist) near = Math.hypot(h.at.pinch.x - m.x, h.at.pinch.y - m.y) < GRAB_END * this.width;
        paint.diamond(m.x, m.y, near ? 7 : 4.5, near ? CYAN : c, a, near ? 0.35 : 0);
      }
      const far = (13 + size * 0.5 + Math.abs(nx) * 9) * 1, lx = (A.x + B.x) / 2 + nx * far * u, ly = (A.y + B.y) / 2 + ny * far * u;
      paint.text(s.label, lx, ly, s.busy ? CYAN : c, a * (0.8 + 0.2 * Math.min(1, s.glow * 2)), 0, held);
      if (s.carried >= 0 && s.danger >= 1) paint.text('Let go to remove', clamp(lx, 80 * u, paint.w - 80 * u), clamp(ly - 20 * u, 40 * u, paint.h - 40 * u), AMBER, a);
      if (s.carried < 0) s.danger = 0;
    }
    for (let i = 0; i < 2; i++) if (this.fistOn[i] && this.fist[i] > 0.08) { const p = f.hands[i].at.palm; paint.ring(p.x, p.y, 30, AMBER, f.fade, this.fist[i] / FIST_TIME, 2); }
  }
}
