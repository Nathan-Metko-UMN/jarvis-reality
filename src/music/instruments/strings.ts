import type { AudioEngine, Settings, StretchParams } from '../../core/types';
import { clamp, damp, lerp } from '../../core/math';
import { midiToHz, noteName, snapMidi, softSnap } from '../../core/scales';
import { type Instrument, type MusicFrame, v3 } from '../instrument';
import { CrossingWatch, type HandInput, PROBES, across, along } from '../machines';
import { AT_HAND, fromStage, lengthMidi, pluckVelocity, stageDistance, toPx, toStage } from '../mapping';
import { AMBER, CYAN, ICE, type Pt, type RGB, WHITE, mixRGB } from '../paint';
import { REST_Z, TUNINGS, layout } from '../tunings';

export const MAX_STRINGS = 10;
/** fractions of the window width */
const GRAB_END = 0.042, GRAB_MIDDLE = 0.026, START_NEAR = 0.3, MIN_LENGTH = 0.06, FIST_NEAR = 0.05;
/** a string carried this close to the edge of the window (fraction) is thrown away */
const EDGE = 0.025;
const FIST_TIME = 1;
/** seconds a removed string stays as a faint trace that a pinch brings back */
const TRACE = 5;
/** a hand unseen for no longer than this (seconds, after the tracker has given up on it) goes on with its stroke; stage units per second that are one */
const STROKE_GAP = 0.3, STROKE_SPEED = 0.8;
/** a note name that stood this long (seconds) is the one the string keeps, however the hand moves in letting go; semitones it may be off by then,
 *  and before that, so that the name does not flicker between two notes */
const READ = 0.2, SLIP = 2.6, CLING = 1.4;
const MEET = 0.2, TOGETHER = 1.2, JUST_SEEN = 1.8;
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
  midi = 60; label = ''; shown = -1; private shownFor = 0;
  /** the note whose name could be read last, while it is stretched */
  read = -1;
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
  /** seconds left as a trace, and where it hung before it was carried off */
  trace = 0; readonly home = { ax: 0, ay: 0, bx: 0, by: 0 };
  constructor(from: Partial<Hung> = {}) { Object.assign(this, from); }
  look(dt: number, n: number): void { if (n !== this.shown) this.shownFor = 0; else if ((this.shownFor += dt) > READ) this.read = n; }
  get busy(): boolean { return this.held[0] >= 0 || this.held[1] >= 0 || this.carried >= 0; }
}
interface Hit { s: Str; u: number; t: number; v: number; hand: number }

const earlier = (a: Hit, b: Hit): number => a.t - b.t;

export class StringsInstrument implements Instrument {
  readonly hint = 'Pinch with both hands close together and pull apart to hang a string, then brush a pointing finger through it.';
  readonly strings: Str[] = [];
  private set: Readonly<Settings> | null = null; private tuned = ''; private tunedKey = -1;
  /** ready-made tuning to hang up in the next frame; five strings greet a first-time player */
  private pending = 1;
  /** hand pinches empty space: it plucks, and two of them make a string */
  private readonly free = [false, false];
  /** seconds left for the fingertips of a new pinch to meet */
  private readonly meet = [0, 0]; private readonly freeFor = [0, 0];
  /** where a carried string is held, relative to its end a (stage) */
  private readonly grip = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  private readonly last = Array.from({ length: PROBES * 2 }, (): Pt => ({ x: 0, y: 0 })); private readonly known = new Uint8Array(PROBES * 2);
  /** window widths per second: the latest peak, for the loudness, and the mean, as a slow camera makes a hand move in jerks */
  private readonly speed = new Float32Array(PROBES * 2); private readonly pace = new Float32Array(PROBES * 2);
  private readonly hits: Hit[] = []; private readonly pool: Hit[] = [];
  private readonly fist = [0, 0]; private readonly closedFor = [9, 9]; private readonly gaps = [0, 1].map(() => ({ open: false, back: false, sure: false, x: 0, y: 0, vx: 0, vy: 0, dx: 0, dy: 0 })); private readonly palm = { x: 0, y: 0 }; private readonly offFor = [0, 0]; private readonly drift = [0, 0]; private readonly fistOn: [Str | null, Str | null] = [null, null];
  private tone: Str | null = null;
  private readonly p: StretchParams = { freq: 220, level: 0, tension: 0.2, brightness: 0.4, fm: 0, vibrato: 0, unison: 0.1, pan: 0 };
  private said = ''; private saidFor = 0;
  private readonly q = v3(); private readonly mix: [number, number, number] = [0, 0, 0]; private width = 1280;

  get armsFree(): boolean { if (this.tone) return false; for (const s of this.strings) if (s.busy) return false; return true; }
  get count(): number { let n = 0; for (const s of this.strings) if (!s.gone) n++; return n; }

  enter(): void {}
  release(audio: AudioEngine): void {
    for (const s of this.strings) { s.held[0] = s.held[1] = s.carried = -1; if (s.fresh) s.gone = true; }
    this.free[0] = this.free[1] = false; this.meet[0] = this.meet[1] = 0; this.fist.fill(0); this.saidFor = 0; this.lift(0); this.lift(1);
    this.hush(audio);
  }
  readout(): string { return this.tone ? AT_HAND : this.saidFor > 0 ? this.said : ''; }

  clear(): void { this.pending = -1; for (const s of this.strings) { s.gone = true; s.trace = 0; } }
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
    const { dt } = f, set = this.set = f.ctx.settings;
    this.width = f.paint.w; this.saidFor -= dt;
    if (this.pending >= 0) this.hang();
    for (let i = 0; i < 2; i++) this.grab(f, i);
    this.create(f);
    for (const s of this.strings) this.move(f, s);
    if (set.key !== this.tunedKey || set.scale !== this.tuned) { this.tunedKey = set.key; this.tuned = set.scale; for (const s of this.strings) this.tune(f, s, true); }
    for (let i = 0; i < 2; i++) this.fistDelete(f, i);
    this.pluckAll(f);
    this.hold(f);
    for (let i = this.strings.length - 1; i >= 0; i--) {
      const s = this.strings[i];
      if (s.gone && s.trace <= 0 && s.fade <= 0.01) { if (s.ring >= 0) f.audio.mutePluck(s.ring); if (this.tone === s) this.hush(f.audio); this.strings.splice(i, 1); }
    }
    for (let i = 0; i < 2; i++) f.hands[i].engaged = this.holding(i);
    this.draw(f);
  }

  private holding(hand: number): boolean {
    for (const s of this.strings) if (!s.gone && (s.held[0] === hand || s.held[1] === hand || s.carried === hand)) return true;
    return false;
  }

  /**
   * A new pinch takes the nearest end marker, else the body of a string, else nothing. Most people keep the hand still and
   * close the fingers, so what counts is where they aimed. Others bring the fingertips together ON the thing: if nothing was
   * aimed at, the place where they meet decides, once they have met.
   */
  private grab(f: MusicFrame, i: number): void {
    const h = f.hands[i];
    if (!h.grip) { this.free[i] = false; this.meet[i] = 0; return; }
    if (h.gripStart) {
      this.free[i] = false; this.meet[i] = MEET;
      if (this.takeEnd(i, h.at.hold)) this.meet[i] = 0;
    }
    if (this.meet[i] <= 0) return;
    this.meet[i] -= f.dt;
    if (this.meet[i] > 0 && h.raw.pinch[0].strength < 0.97) return;
    this.meet[i] = 0;
    if (this.takeEnd(i, h.at.pinch)) h.byFingers();
    else this.free[i] = !this.takeBody(h, i, h.at.hold) && !this.takeBody(h, i, h.at.pinch);
  }
  private takeEnd(i: number, p: Pt): boolean {
    let best: Str | null = null, end = -1, d = GRAB_END * this.width;
    for (const s of this.strings) if (!s.gone && s.seen && s.carried < 0) for (let e = 0; e < 2; e++) {
      const m = e ? s.b : s.a, x = Math.hypot(p.x - m.x, p.y - m.y);
      if (s.held[e] < 0 && x < d) { d = x; best = s; end = e; }
    }
    if (!best) return false;
    best.held[end] = i; best.fresh = false;
    return true;
  }
  private takeBody(h: HandInput, i: number, p: Pt): boolean {
    let best: Str | null = null, d = GRAB_MIDDLE * this.width;
    for (const s of this.strings) if (!s.gone && s.seen && !s.busy) {
      const x = Math.abs(across(s.a, s.b, p)), u = along(s.a, s.b, p);
      if (u > 0.12 && u < 0.88 && x < d) { d = x; best = s; }
    }
    if (!best && this.count < MAX_STRINGS) { // a trace is the last thing to be picked: it must not get in the way
      d = GRAB_END * this.width;
      for (const s of this.strings) if (s.gone && s.trace > 0) { const x = this.reach(s, p); if (x < d) { d = x; best = s; } }
      if (best) { best.gone = false; best.trace = best.danger = 0; }
    }
    if (!best) return false;
    best.carried = i; this.grip[i].x = h.gx - best.ax; this.grip[i].y = h.gy - best.ay;
    const o = best.home; o.ax = best.ax; o.ay = best.ay; o.bx = best.bx; o.by = best.by;
    return true;
  }

  /** pixels from a point to the string, ends included */
  private reach(s: Str, p: Pt): number { const u = clamp(along(s.a, s.b, p)); return Math.hypot(p.x - lerp(s.a.x, s.b.x, u), p.y - lerp(s.a.y, s.b.y, u)); }
  /** Deleting can be a slip of the hand: the string falls silent but stays within reach for a while. */
  private remove(f: MusicFrame, s: Str): void {
    s.gone = true; s.trace = TRACE;
    if (s.ring >= 0) { f.audio.mutePluck(s.ring); s.ring = -1; }
    s.swing = s.glow = 0;
  }

  /** Two hands pinch the air: a string between them. Side by side they hide each other, so the second one is often seen only
   *  once they are apart; then it counts if its pinch follows soon. */
  private create(f: MusicFrame): void {
    for (let i = 0; i < 2; i++) this.freeFor[i] = this.free[i] ? this.freeFor[i] + f.dt : 0;
    if (!this.free[0] || !this.free[1]) return;
    const { L, R } = f, near = stageDistance(L.gx, L.gy, R.gx, R.gy, f.s) < START_NEAR * (f.ctx.view === 'ar' ? Math.max(1, f.s.zoom ?? 1) : 1);
    if (!near && (Math.min(this.freeFor[0], this.freeFor[1]) < 0.1 || Math.abs(this.freeFor[0] - this.freeFor[1]) > TOGETHER || Math.min(L.age, R.age) > JUST_SEEN || L.gx > R.gx)) return;
    this.free[0] = this.free[1] = false;
    if (this.count >= MAX_STRINGS) { this.say(`${MAX_STRINGS} strings is the limit`); return; }
    const s = new Str(); s.fresh = true; s.held[0] = 0; s.held[1] = 1;
    s.ax = L.gx; s.ay = L.gy; s.bx = R.gx; s.by = R.gy; this.strings.push(s);
  }
  private say(text: string): void { this.said = text; this.saidFor = 1.6; }

  private move(f: MusicFrame, s: Str): void {
    let changed = false, dropped = false;
    for (let e = 0; e < 2; e++) {
      const i = s.held[e]; if (i < 0) continue;
      const h = f.hands[i];
      if (e) { s.bx = h.gx; s.by = h.gy; s.bz = h.gz; } else { s.ax = h.gx; s.ay = h.gy; s.az = h.gz; }
      if (h.grip) changed = true; else { s.held[e] = -1; dropped = true; }
    }
    if (s.carried >= 0) {
      const h = f.hands[s.carried], g = this.grip[s.carried];
      const p = h.at.pinch, out = p.x < f.paint.w * EDGE || p.x > f.paint.w * (1 - EDGE) || p.y < f.paint.h * EDGE || p.y > f.paint.h * (1 - EDGE);
      if (h.grip) { const dx = h.gx - g.x - s.ax, dy = h.gy - g.y - s.ay; s.ax += dx; s.bx += dx; s.ay += dy; s.by += dy; s.danger = out ? 1 : 0; }
      else { s.carried = -1; if (s.danger >= 1 || out) { const o = s.home; s.ax = o.ax; s.ay = o.ay; s.bx = o.bx; s.by = o.by; this.remove(f, s); } s.danger = 0; }
    }
    if (dropped && s.fresh) {
      // Nothing was pulled: two hands merely touched the air.
      if (stageDistance(s.ax, s.ay, s.bx, s.by, f.s) < MIN_LENGTH) s.gone = true;
      s.fresh = false;
    }
    if (changed || dropped) { const rest = dropped && s.held[0] < 0 && s.held[1] < 0; this.tune(f, s, rest, rest); }
    if (dropped && !s.gone && s.held[0] < 0 && s.held[1] < 0) this.pluck(f, s, 0.5, 0.35); // hear where it ended up
  }

  /** Pitch from length. `rest`: let go, so settle on a clean note unless the user wants free pitch. */
  private tune(f: MusicFrame, s: Str, rest: boolean, dropped = false): void {
    const { key, scale, pitchSnap } = f.ctx.settings;
    const raw = clamp(lengthMidi(stageDistance(s.ax, s.ay, s.bx, s.by, f.s)) + s.offset, LOW, HIGH);
    let clean = s.chromatic ? Math.round(raw) : pitchSnap >= 0.35 ? snapMidi(raw, key, scale) : softSnap(raw, key, scale, pitchSnap);
    if (s.read >= 0 && (dropped || !rest) && (s.chromatic || pitchSnap >= 0.35) && Math.abs(raw - s.read) < (dropped ? SLIP : CLING)) clean = s.read;
    s.look(rest ? 0 : f.dt, Math.round(clean));
    if (rest) s.read = -1;
    s.midi = rest ? clean : s.chromatic ? raw : softSnap(raw, key, scale, pitchSnap);
    const n = Math.round(clean); // the name is the note it will have once it is let go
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
    // The mean counts: a fist is hard to follow, and a jump of the tracker must not undo a second of patience.
    this.drift[i] = h.fistStart ? 0 : this.drift[i] + (h.speed - this.drift[i]) * damp(7, f.dt);
    if (h.steady && h.fist && this.drift[i] < 6) for (const s of this.strings) {
      if (s.gone || !s.seen || s.busy) continue;
      const u = along(s.a, s.b, h.at.palm), x = Math.abs(across(s.a, s.b, h.at.palm));
      if (u > 0 && u < 1 && x < d) { d = x; near = s; }
    }
    // Between two strings the choice must not flip and start over.
    const kept = this.fistOn[i];
    // The fist must close ON the string: one that merely drifts over it while playing deletes nothing.
    if (!kept && this.closedFor[i] > 0.25) near = null;
    if (near && kept && near !== kept && !kept.gone && Math.abs(across(kept.a, kept.b, h.at.palm)) < FIST_NEAR * this.width) near = kept;
    this.offFor[i] = near ? 0 : this.offFor[i] + f.dt;
    if (!near && kept && !kept.gone && h.fist && this.offFor[i] < 0.25) { kept.danger = Math.max(kept.danger, Math.min(0.99, this.fist[i] / FIST_TIME)); return; }
    this.fist[i] = near && near === kept ? this.fist[i] + f.dt : 0;
    this.fistOn[i] = near;
    if (near) near.danger = Math.max(near.danger, Math.min(0.99, this.fist[i] / FIST_TIME));
    if (near && this.fist[i] >= FIST_TIME) { this.remove(f, near); this.fist[i] = 0; this.fistOn[i] = null; }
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
    if (this.hits.length > 1) this.hits.sort(earlier); // a strum faster than the frame rate still rings from first to last
    for (const h of this.hits) this.pluck(f, h.s, h.u, h.v, h.hand);
  }
  /** A quick hand is often lost for a few pictures in the middle of a strum. True while such a hand catches up: it then plays what it
   *  passed unseen, but only if it was on its way there or still goes on. One that comes back at rest has moved without playing. */
  private stroke(f: MusicFrame, i: number): boolean {
    const h = f.hands[i], g = this.gaps[i];
    toStage(h.raw.palm, f.s, this.palm); const { x, y } = this.palm;
    if (h.fist || h.captured || h.state === 'gone' || this.holding(i)) { g.open = g.sure = false; g.x = x; g.y = y; g.vx = g.vy = 0; return false; }
    if (h.state === 'held') { g.open = h.lostFor < STROKE_GAP; g.back = g.sure = false; return false; }
    if (!g.open) { const k = damp(18, f.dt), dt = Math.max(f.dt, 0.004); g.vx += ((x - g.x) / dt - g.vx) * k; g.vy += ((y - g.y) / dt - g.vy) * k; g.x = x; g.y = y; return false; }
    if (!g.back) {
      const dx = x - g.x, dy = y - g.y, l = Math.hypot(dx, dy) || 1;
      g.back = true; g.dx = dx / l; g.dy = dy / l; g.x = x; g.y = y; g.sure = l > 0.05 && g.vx * g.dx + g.vy * g.dy > STROKE_SPEED;
    }
    g.sure ||= (x - g.x) * g.dx + (y - g.y) * g.dy > 0.05;
    if (h.ease < 1) return g.sure;
    const { sure } = g; g.open = g.sure = false; g.x = x; g.y = y; g.vx = g.vy = 0;
    if (!sure) this.lift(i);
    return sure;
  }
  private probe(f: MusicFrame, i: number): void {
    const h = f.hands[i], up = h.raw.extended, able = h.steady && !h.fist && !this.holding(i), slack = this.width * 0.0035;
    if (!this.stroke(f, i) && !able) { if (!this.gaps[i].open) this.lift(i); return; }
    for (let k = 0; k < PROBES; k++) {
      const n = i * PROBES + k, p = k < 5 ? h.at.tips[k] : h.at.pinch, was = this.last[n];
      // The thumb hangs so far below the fingers that its notes would come out of turn.
      if (!(k === 5 ? h.grip : k > 0 && !h.grip && up[k])) { if (this.known[n]) { this.known[n] = 0; for (const s of this.strings) s.watch.forget(n); } continue; }
      if (!this.known[n]) { this.known[n] = 1; was.x = p.x; was.y = p.y; this.speed[n] = this.pace[n] = 0; }
      const v = Math.hypot(p.x - was.x, p.y - was.y) / this.width / Math.max(f.dt, 0.004);
      this.speed[n] = Math.max(v, this.speed[n] * Math.exp(-f.dt * 25));
      this.pace[n] += (v - this.pace[n]) * damp(7, f.dt);
      const wait = clamp(0.1 / Math.max(0.01, this.pace[n]), 0.1, 0.6); // a slow hand needs longer to draw all its fingers through
      for (const s of this.strings) if (!s.gone && !s.fresh && s.watch.test(n, s.a0, s.b0, s.a, s.b, was, p, slack, wait) && this.speed[n] > 0.03) {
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
    s.swing = Math.max(s.swing, 0.25 + 0.75 * v); s.at = u; s.clock = 0; s.glow = Math.max(s.glow, v); this.say(AT_HAND);
    if (hand < 0) return;
    if (this.free[hand]) this.freeFor[hand] = 9; // it is a plectrum
    f.paint.burst(x, y, 4 + 6 * v, 90 + 130 * v, ICE); f.paint.ripple(x, y, 0.4 + 0.6 * v);
  }

  // ── picture ────────────────────────────────────────────────────────
  private drawTrace(f: MusicFrame, s: Str): void {
    const { paint } = f, { a: A, b: B } = s;
    s.trace -= f.dt;
    let near = false; for (const h of f.hands) if (h.live && !h.grip && !h.fist) near ||= this.reach(s, h.at.hold) < GRAB_END * this.width;
    const a = f.fade * Math.min(1, s.trace * 1.5) * (near ? 0.9 : 0.4), c = near ? CYAN : WHITE, x = (A.x + B.x) / 2, y = (A.y + B.y) / 2;
    for (let k = 0; k < 12; k++) paint.line(lerp(A.x, B.x, k / 12), lerp(A.y, B.y, k / 12), lerp(A.x, B.x, (k + 0.45) / 12), lerp(A.y, B.y, (k + 0.45) / 12), 1.2, c, a);
    paint.text('Pinch to bring it back', clamp(x, 100 * paint.u, paint.w - 100 * paint.u), y - 16 * paint.u, c, Math.min(1, a * 1.8));
  }
  private draw(f: MusicFrame): void {
    const { paint, dt } = f, u = paint.u;
    for (const s of this.strings) {
      s.delay -= dt;
      if (s.gone && s.trace > 0) this.drawTrace(f, s);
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
        for (const h of f.hands) if (!near && h.live && !h.grip && !h.fist) near = Math.hypot(h.at.hold.x - m.x, h.at.hold.y - m.y) < GRAB_END * this.width;
        paint.diamond(m.x, m.y, near ? 7 : 4.5, near ? CYAN : c, a, near ? 0.35 : 0);
      }
      const far = (13 + size * 0.5 + Math.abs(nx) * 9) * 1, lx = (A.x + B.x) / 2 + nx * far * u, ly = (A.y + B.y) / 2 + ny * far * u;
      paint.text(s.label, lx, ly, s.busy ? CYAN : c, a * (0.8 + 0.2 * Math.min(1, s.glow * 2)), 0, held);
      if (s.carried >= 0 && s.danger >= 1) paint.text('Let go to remove', clamp(lx, 80 * u, paint.w - 80 * u), clamp(ly - 20 * u, 40 * u, paint.h - 40 * u), AMBER, a);
      if (s.carried < 0) s.danger = 0;
    }
    for (let i = 0; i < 2; i++) if (this.fistOn[i] && this.fist[i] > 0.15) { const p = f.hands[i].at.palm; paint.ring(p.x, p.y, 30, AMBER, f.fade, this.fist[i] / FIST_TIME, 2); paint.text('Hold to remove', p.x, p.y + 48 * u, AMBER, f.fade); }
  }
}
