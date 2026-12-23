/** The instruments. Notes and drums are read from what the sound engine was asked to play. */
import type { ChordParams, InstrumentName } from '../../src/core/types';
import { chordsOf } from '../../src/music/harmony';
import { letGo, point, raise, wait } from './act';
import { type Act, type App, H, W } from './app';
import type { Hand } from './person';
import type { Scenario } from './score';
import { chatter } from './workspace';

interface Str { a: { x: number; y: number }; b: { x: number; y: number }; midi: number; gone: boolean; held: number[] }
const strings = (app: App): Str[] => ((app.music as unknown as { strings: { strings: Str[] } }).strings.strings).filter((s) => !s.gone);
const midi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
const sideOf = (h: Hand) => (h.side === 'right' ? 1 : -1);
const mine = (app: App) => (app.rng.chance(0.6) ? app.me.right : app.me.left);
const def = (instrument: InstrumentName, s: Omit<Scenario, 'mode' | 'views' | 'instrument' | 'group'> & { views?: Scenario['views'] }): Scenario => ({ mode: 'music', views: ['ar'], instrument, group: `MUSIC: ${instrument}`, ...s });
/** the strings on this hand's side, from top to bottom */
const row = (app: App, h: Hand) => strings(app).filter((s) => ((s.a.x + s.b.x) / 2 - W / 2) * sideOf(h) > 0).sort((p, q) => p.a.y + p.b.y - q.a.y - q.b.y);
const at = (s: Str, u: number): [number, number] => [s.a.x + (s.b.x - s.a.x) * u, s.a.y + (s.b.y - s.a.y) * u];

/** Counting on the fingers: which are straight for the seven chord shapes. */
const SHAPES = ['01000', '01100', '01110', '01111', '11111', '01001', '00001'];
const chordShape = (k: number) => [...SHAPES[k]].map((c, i) => (c === '1' ? (i ? 0.04 : 0.05) : i ? 0.93 : 0.8));

export const MUSIC: Scenario[] = [
  def('strings', {
    id: 'string-pluck', label: 'Pluck one string',
    async run(app) {
      const h = mine(app), r = app.rng; let t0 = 0, want = 0, cross = 0;
      await app.run((function* () {
        yield* raise(app, h); h.hold('point'); yield 0.45; const l = row(app, h), s = r.pick(l), p = at(s, r.between(0.35, 0.65)), dir = r.sign(); want = s.midi;
        yield* point(app, h, p[0], p[1] - dir * 42, { what: 'index', good: 14 }); yield 0.15;
        const g = app.scale(h.side); t0 = app.t; const d = h.nudge(0, dir * 84 * g[1], 0, { dur: r.between(0.16, 0.35) }); cross = t0 + d / 2; yield d;
      })(), 0.5);
      const n = app.events.filter((e) => e.what === 'pluck' && e.t >= t0), early = app.count('pluck', 0, t0 - 0.01), good = n.filter((e) => Math.abs(midi(e.freq as number) - want) < 0.5);
      const why = n.length > good.length ? 'another string rang as well' : !good.length ? 'silent' : good.length > 1 ? 'rang twice' : '';
      return { ok: !why, why, react: good.length ? good[0].t - cross : undefined, unwanted: early + n.length - Math.min(1, good.length) };
    },
  }),
  def('strings', {
    id: 'string-strum', label: 'Strum all strings of one side',
    async run(app) {
      const h = mine(app), r = app.rng; let t0 = 0, count = 0;
      await app.run((function* () {
        yield* raise(app, h); h.hold([0.4, 0.06, 0.08, 0.1, 0.12]); yield 0.4; const l = row(app, h); count = l.length; const top = at(l[0], 0.5), low = at(l[l.length - 1], 0.5), x = (top[0] + low[0]) / 2;
        yield* point(app, h, x, top[1] - 70, { what: 'index', good: 30, tries: 0 }); yield 0.2; t0 = app.t;
        const g = app.scale(h.side); yield h.nudge(0, (low[1] - top[1] + 250) * g[1], 0, { dur: r.between(0.3, 0.7) });
      })(), 0.4);
      const n = app.events.filter((e) => e.what === 'pluck' && e.t >= t0), diff = new Set(n.map((e) => Math.round(midi(e.freq as number)))).size;
      return { ok: diff === count && n.length === count, why: diff < count ? 'a string stayed silent' : 'a string rang twice', unwanted: n.length - diff };
    },
  }),
  def('strings', {
    id: 'string-create', label: 'Pull a new string out of the air', unit: 'semitones',
    async run(app) {
      const { left, right } = app.me, r = app.rng; let n0 = 0, before = 0, closed = 0;
      const fresh = () => strings(app)[n0];
      await app.runAll([(function* () {
        for (const h of [left, right]) { h.anchor('palm'); h.place(sideOf(h) * 0.2, -0.5); h.up = true; }
        const y = r.between(0.72, 0.86) * H - 40, c = W / 2; app.me.left.anchor('touch');
        const l = app.aim(left, c - 75, y), q = app.aim(right, c + 75, y); yield Math.max(left.reach(...l), right.reach(...q)) + 0.4; n0 = strings(app).length;
        const d = left.pinch(); yield r.between(0, 0.12); const e = right.pinch(); closed = app.t + e * 0.8; yield Math.max(d, e) + 0.12;
        const w = r.between(0.09, 0.2); yield Math.max(left.nudge(-w, r.between(-0.02, 0.02), 0), right.nudge(w, r.between(-0.02, 0.02), 0)) + 0.35; before = fresh()?.midi ?? NaN;
        const a = r.between(0, 0.12); left.release(); yield a; right.release(); yield 0.15; left.nudge(-0.05, -0.05, 0); yield right.nudge(0.05, -0.05, 0);
      })()], 0.7);
      const s = fresh(), err = s ? Math.abs(s.midi - before) : NaN, why = !s ? (before === before ? 'vanished again' : 'no string') : strings(app).length > n0 + 1 ? 'two strings' : err > 1.6 ? 'its note jumped on letting go' : '';
      return { ok: !why, why, err, unwanted: Math.max(0, strings(app).length - n0 - 1), react: undefined, ...(closed ? {} : { why: 'no string' }) };
    },
  }),
  def('strings', {
    id: 'string-bend', label: 'Take a string by its end and stretch it', unit: 'semitones',
    async run(app) {
      const h = mine(app), r = app.rng; let s: Str | null = null, m0 = 0, m1 = 0, held = 0, closed = 0, took = NaN;
      app.watch.push(() => { if (s && closed && took !== took && s.held.some((x) => x >= 0)) took = app.t; });
      await app.run((function* () {
        yield* raise(app, h); s = r.pick(row(app, h)); const inner = Math.abs(s.a.x - W / 2) < Math.abs(s.b.x - W / 2) ? s.a : s.b; m0 = s.midi;
        yield* point(app, h, inner.x, inner.y, { what: 'cursor', good: 16 }); yield 0.15; const d = h.pinch(); closed = app.t + d * 0.8; yield d + 0.3; held = s.held.some((x) => x >= 0) ? 1 : 0; if (!held) return;
        yield h.nudge(-sideOf(h) * r.between(0.03, 0.06), 0, 0) + 0.4; m1 = s.midi; yield* letGo(app, h);
      })(), 0.5);
      const err = held ? Math.abs(s!.midi - m1) : NaN, why = !held ? 'end not grabbed' : Math.abs(m1 - m0) < 0.5 ? 'note did not change' : err > 1.6 ? 'its note jumped on letting go' : '';
      return { ok: !why, why, err, react: took - closed };
    },
  }),
  def('strings', {
    id: 'string-delete', label: 'Close a fist on a string: it is gone',
    async run(app) {
      const h = mine(app); let n0 = 0, target: Str | null = null;
      await app.run((function* () { yield* raise(app, h); const l = row(app, h); n0 = strings(app).length; target = app.rng.pick(l); const p = at(target, 0.5); yield* point(app, h, ...p, { what: 'fist', good: 15 }); yield 0.2; yield h.hold('fist') + 1.5; h.hold('relaxed'); })(), 0.4);
      const l = strings(app), n = n0 - l.length, why = n > 1 ? 'more than one gone' : !n ? 'still there' : l.includes(target!) ? 'the wrong one is gone' : '';
      return { ok: !why, why, unwanted: Math.max(0, n - 1) };
    },
  }),
  ...['one finger', 'two fingers', 'three fingers', 'four fingers', 'five fingers', 'index and little', 'little finger'].map((name, k) => def('chords', {
    id: `chord-${k + 1}`, label: `Chord with ${name}`,
    async run(app) {
      const h = mine(app), r = app.rng, all = chordsOf(app.settings.key, app.settings.scale), notes = (p: ChordParams | null) => p?.notes.join() ?? '', want = (h.side === 'right' ? all[k].high : all[k].low).join();
      let t0 = Infinity, first = NaN, on = 0, n = 0, changes = 0, last = '';
      app.watch.push(() => {
        const now = notes(app.audio.last.chord[h.side]);
        if (app.t > t0) { if (now === want && first !== first) first = app.t; if (app.t > t0 + 0.45) { n++; if (now === want) on++; if (last !== now && n > 1) changes++; } }
        last = now;
      });
      await app.run((function* () { yield* raise(app, h); h.hold(r.chance(0.5) ? 'relaxed' : chordShape(r.pick([0, 1, 2, 3, 4]))); yield 0.8; const d = h.hold(chordShape(k)); t0 = app.t + d * 0.8; yield d + 0.3; h.nudge(r.between(-0.03, 0.03), r.between(-0.05, 0.08), 0, { dur: 0.8 }); yield 1.6; })());
      const share = on / Math.max(1, n);
      return { ok: share > 0.9 && changes < 2, why: share > 0.9 ? 'flickers' : share > 0.1 ? 'comes and goes' : 'another chord', react: first - t0, unwanted: changes };
    },
  })),
  def('stretch', {
    id: 'stretch', label: 'Stretch a note between two pinches', unit: 'gaps',
    async run(app) {
      const { left, right } = app.me, r = app.rng; let from = Infinity, to = 0, off = 0, n = 0, f0 = 0, f1 = 0, closed = 0, start = NaN;
      app.watch.push(() => { const s = app.audio.last.stretch; if (closed && s && start !== start) start = app.t; if (app.t > from && app.t < to) { n++; if (!s) off++; } });
      await app.run((function* () {
        for (const h of [left, right]) { h.anchor('palm'); h.place(sideOf(h) * 0.2, -0.5); h.up = true; }
        const l = app.aim(left, W / 2 - 130, H * 0.5), q = app.aim(right, W / 2 + 130, H * 0.5); yield Math.max(left.reach(...l), right.reach(...q)) + 0.3;
        const d = Math.max(left.pinch(), right.pinch()); closed = app.t + d * 0.8; yield d + 0.35; from = app.t; to = from + 1.6; f0 = app.audio.last.stretch?.freq ?? 0;
        const w = r.between(0.06, 0.14); left.nudge(-w, 0, 0, { dur: 0.7 }); right.nudge(w, 0, 0, { dur: 0.7 }); yield 1.2; f1 = app.audio.last.stretch?.freq ?? 0; yield 0.4; left.release(); yield right.release();
      })(), 0.7);
      const why = !f0 ? 'no sound' : off ? 'broke off' : !(f1 > f0 * 1.1) ? 'note did not follow' : app.audio.last.stretch ? 'did not stop' : '';
      return { ok: !why, why, react: start - closed, unwanted: off ? 1 : 0 };
    },
  }),
  def('voice', {
    id: 'voice-zones', label: 'Raise the right hand: voice goes up, and stays',
    async run(app) {
      const h = app.me.right, r = app.rng; let from = Infinity, n = 0, ok = 0, rest = 0, m = 0; const pitch = () => app.audio.last.voice?.pitch ?? 0;
      app.watch.push(() => { if (app.t > 1.2 && app.t < from - 1) { m++; if (!pitch()) rest++; } if (app.t > from) { n++; if (pitch() > 0) ok++; } });
      await app.run((function* () { yield* raise(app, h); h.reach(h.goal[0], 0, h.goal[2]); yield 1.4; from = app.t + 1.05; const q = app.aim(h, W * 0.62, H * r.between(0.1, 0.17)); yield h.reach(h.goal[0], Math.min(q[1], 0.15 * h.goal[2] / 0.5), h.goal[2]); yield Math.max(0, from - app.t) + 1.2; })());
      const a = ok / Math.max(1, n), b = rest / Math.max(1, m), why = b < 0.9 ? 'wrong pitch with the hand at rest' : a < 0.9 ? 'pitch did not go up' : '';
      return { ok: !why, why };
    },
  }),
  def('time', {
    id: 'time-hold', label: 'Fist holds time, pulling apart slows it',
    async run(app) {
      const { left, right } = app.me; let closed = 0, start = NaN, from = Infinity, to = 0, off = 0, slow = 1;
      app.watch.push(() => { const g = app.audio.last.grain; if (closed && g && start !== start) start = app.t; if (app.t > from && app.t < to && !g) off++; });
      await app.run((function* () { for (const h of [left, right]) { h.anchor('palm'); h.place(sideOf(h) * 0.2, -0.5); h.up = true; } yield Math.max(left.reach(-0.09, 0, left.goal[2]), right.reach(0.09, 0, right.goal[2])) + 0.3; const d = right.hold('fist'); closed = app.t + d * 0.8; yield d + 0.4; from = app.t; to = from + 1.3; right.nudge(0.07, 0, 0, { dur: 0.6 }); left.nudge(-0.07, 0, 0, { dur: 0.6 }); yield 1.2; slow = app.audio.last.grain?.speed ?? 1; yield 0.1; yield right.hold('relaxed'); })(), 0.7);
      const why = start !== start ? 'not grabbed' : off ? 'let go by itself' : !(slow < 0.85) ? 'did not slow down' : app.audio.last.grain ? 'did not stop' : '';
      return { ok: !why, why, react: start - closed, unwanted: off ? 1 : 0 };
    },
  }),
  def('beat', {
    id: 'beat-taps', label: 'Drum with four fingers, 8 hits', unit: 'hits wrong',
    async run(app) {
      const h = mine(app), r = app.rng, drums = h.side === 'right' ? ['kick', 'snare', 'hat', 'clap'] : ['tom', 'rim', 'openHat', 'crash'], want: { t: number; d: string }[] = [], late: number[] = [];
      await app.run((function* () { yield* raise(app, h); for (let i = 0; i < 8; i++) { const f = 1 + Math.floor(r.u() * 4), d = h.pinch(f, { dur: r.between(0.08, 0.15) }); want.push({ t: app.t + d * 0.8, d: drums[f - 1] }); yield d + r.between(0.06, 0.12); yield h.release({ dur: r.between(0.09, 0.15) }); yield Math.max(0, r.between(0.1, 0.25)); } })(), 0.6);
      const hits = app.events.filter((e) => e.what === 'hit'), used = new Set<number>(); let good = 0;
      for (const w of want) { const i = hits.findIndex((e, k) => !used.has(k) && e.drum === w.d && e.t > w.t - 0.08 && e.t < w.t + 0.55); if (i >= 0) { used.add(i); good++; late.push(hits[i].t - w.t); } }
      const extra = hits.length - good; late.sort((a, b) => a - b);
      return { ok: good >= 7 && extra <= 1, why: good < 7 ? 'hits missing' : 'extra hits', err: 8 - good + extra, react: late[late.length >> 1], unwanted: extra };
    },
  }),
  def('beat', {
    id: 'groove-hold', label: 'Hold the left palm still: beat starts, and stays',
    async run(app) {
      const h = app.me.left; let t0 = 0, on = false, began = NaN;
      app.watch.push(() => { if (t0 && app.audio.drums.playing && began !== began) began = app.t; });
      await app.run((function* () { yield* raise(app, h); h.hold('open'); h.reach(h.goal[0], 0.03, h.goal[2]); yield 0.5; t0 = app.t; yield 1.6; on = app.audio.drums.playing; h.hold('relaxed'); h.anchor('palm'); yield app.rng.between(0, 0.15); yield h.reach(-0.2, -0.5, h.goal[2]); h.up = false; })(), 0.6);
      const why = !on ? 'no beat' : !app.audio.drums.playing ? 'stopped when the hand went down' : '';
      return { ok: !why, why, react: began - t0 };
    },
  }),
  def('strings', {
    id: 'idle-music', label: '60 s of talking hands: nothing happens', share: 0.12, unit: '/min', views: ['ar'],
    async run(app) {
      const s = 60; await app.run(wait(0.1)); // the first strings are hung in the first frame
      const before = strings(app).length; await app.runAll([chatter(app, app.me.left, s), chatter(app, app.me.right, s)]);
      // A hand that waves through the strings is meant to be heard; pressed controls, new or lost strings and other instruments are not.
      const n = app.count('click') + app.events.filter((e) => e.what.startsWith('loop')).length + app.count('instrument') + Math.abs(strings(app).length - before);
      return { ok: !n, why: app.count('instrument') ? 'changed the instrument' : app.count('click') ? 'pressed a button' : 'strings changed', unwanted: n, err: (n * 60) / s };
    },
  }),
];
export { wait };
export type { Act };
