/** Everything a person can do with a model in the room. Lengths in the room are in units of 10 cm. */
import { Quaternion, Vector3 } from 'three';
import { dist3, letGo, lower, point, raise, steer, wait } from './act';
import { type Act, type App, W, H } from './app';
import type { Hand } from './person';
import type { Scenario } from './score';

const BOTH = ['room', 'ar'] as const;
const hand = (app: App): Hand => (app.rng.chance(0.7) ? app.me.right : app.me.left);
/** Projected half size of the model, px. */
function halfPx(app: App): [number, number] {
  const m = app.item!, p = app.px(m.position), a = app.px({ x: m.position.x + m.half.x * m.size, y: m.position.y + m.half.y * m.size, z: m.position.z });
  return [Math.abs(a[0] - p[0]), Math.abs(a[1] - p[1])];
}
interface Grab { at: number; took: number; /** the app took it while the hand was still open */ early?: boolean }
/** Reach for the model and take it. `side`: which part of it, in half sizes. */
function* take(app: App, h: Hand, g: Grab, how: 'pinch' | 'fist' = 'pinch', side: [number, number] = [app.rng.between(-0.4, 0.4), app.rng.between(-0.4, 0.4)]): Act {
  const c = app.px(app.item!.position), s = halfPx(app);
  yield* point(app, h, c[0] + side[0] * s[0], c[1] + side[1] * s[1], { what: how === 'fist' ? 'fist' : 'touch', good: 35 });
  yield app.rng.between(0.1, 0.35);
  g.early = app.count('grab') > 0;
  const t0 = app.t, d = how === 'fist' ? h.hold('fist') : h.pinch();
  g.at = t0 + d * 0.8;
  yield d + 0.45;
  g.took = app.first('grab', t0 - 0.05)?.t ?? NaN;
}
const held = (app: App) => app.item!.held;
const grabWhy = (app: App, g: Grab) => (g.early ? 'grabbed before the pinch' : !(g.took >= 0) ? 'not grabbed' : held(app) < 1 ? 'slipped off' : '');

const grabbing = (id: string, label: string, how: 'pinch' | 'fist'): Scenario => ({
  id, label, mode: 'workspace', views: BOTH,
  async run(app) {
    const h = hand(app), g: Grab = { at: 0, took: NaN };
    let lost = 0;
    app.watch.push(() => { if (g.took >= 0 && !held(app)) lost++; });
    await app.run((function* () { yield* raise(app, h); yield* take(app, h, g, how); yield 1.2; })());
    const n = app.count('grab'), why = grabWhy(app, g) || (n > 1 ? 'let go and took it again' : lost ? 'slipped off' : '');
    return { ok: !why, why, react: g.took - g.at, unwanted: Math.max(0, n - 1) };
  },
});

/** Turning: which way the model must go. The room is the user's own space, the camera view is a mirror. */
export const mirrored = (app: App, v: Vector3) => (app.view === 'ar' ? new Vector3(-v.x, -v.y, v.z) : v);
export function turned(a: Quaternion, b: Quaternion): Vector3 {
  const q = a.clone().invert().premultiply(b); if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  const s = Math.hypot(q.x, q.y, q.z); return s < 1e-6 ? new Vector3() : new Vector3(q.x, q.y, q.z).multiplyScalar((2 * Math.atan2(s, q.w)) / s);
}
const turning = (id: string, label: string, axis: [number, number, number]): Scenario => ({
  id, label, mode: 'workspace', views: BOTH, unit: 'deg',
  async run(app) {
    const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, before = new Quaternion(), after = new Quaternion(), r = app.rng;
    // Wrists turn further inwards than outwards.
    const a = r.between(0.55, 0.85) * r.sign(), want = new Vector3(...axis).multiplyScalar(a);
    await app.run((function* () {
      yield* raise(app, h); yield* take(app, h, g); before.copy(m.quaternion);
      yield h.rotate(want.x, want.y, want.z, 0.7 * h.who.slow); yield 0.5; after.copy(m.quaternion);
    })());
    let why = grabWhy(app, g); if (why) return { ok: false, why };
    const got = turned(before, after), dir = mirrored(app, want).normalize(), along = got.dot(dir), rest = Math.sqrt(Math.max(0, got.lengthSq() - along * along)), size = Math.abs(a);
    why = along < -0.25 * size ? 'turned the wrong way' : along < 0.4 * size ? 'turned too little' : along > 2.2 * size ? 'turned too far' : rest > 0.65 * along ? 'turned about another axis' : '';
    // How far it turns is a matter of taste (the app may help the wrist); about which axis is not.
    return { ok: !why, why, err: (got.angleTo(dir) * 180) / Math.PI };
  },
});

/** Both hands take the model at its left and right side. */
function* takeBoth(app: App, g: Grab): Act {
  const { left, right } = app.me, c = app.px(app.item!.position), s = halfPx(app), r = app.rng; left.ready(); right.ready();
  // Hands must not stand in front of each other: at least a hand's width apart.
  const x = Math.max(s[0] * 0.7, 105), y = r.between(-0.2, 0.3) * s[1], al = app.aim(left, c[0] - x, c[1] + y), ar = app.aim(right, c[0] + x, c[1] + y);
  const d = Math.max(left.reach(...al, { width: 0.02 }), right.reach(...ar, { width: 0.02, delay: r.between(0, 0.15) }));
  yield d + app.me.reaction;
  g.early = app.count('grab') > 0; const t0 = app.t, dl = left.pinch(); yield r.between(0, 0.2); const dr = right.pinch(); g.at = app.t + dr * 0.8;
  yield Math.max(dl, dr) + 0.5; g.took = app.events.find((e) => e.what === 'grab' && e.t >= t0 && e.hands === 2)?.t ?? NaN;
}
const span = (app: App) => { const a = app.me.left.goal, b = app.me.right.goal; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
function* raiseBoth(app: App, hold: 'relaxed' | 'open' = 'relaxed'): Act {
  const { left, right } = app.me; for (const h of [left, right]) { h.anchor('palm'); h.place(h.side === 'right' ? 0.2 : -0.2, -0.5); h.set(hold); h.up = true; }
  yield Math.max(left.reach(-0.15, -0.05, left.goal[2]), right.reach(0.15, -0.05, right.goal[2])); yield app.me.reaction;
}

export const WORKSPACE: Scenario[] = [
  {
    id: 'hover', label: 'Reach for the model: it lights up', mode: 'workspace', views: BOTH,
    async run(app) {
      const h = hand(app), m = app.item!; let there = NaN, lit = 0, n = 0, first = NaN;
      app.watch.push(() => { if (m.hovered && first !== first) first = app.t; if (app.t > there + 0.3) { n++; if (m.hovered) lit++; } });
      await app.run((function* () { yield* raise(app, h); const c = app.px(m.position); yield* point(app, h, ...c, { good: 35 }); there = app.t; yield 1.3; })());
      const share = lit / Math.max(1, n), took = app.count('grab');
      return { ok: share > 0.9 && !took, why: took ? 'grabbed although open' : share < 0.1 ? 'never lit up' : 'flickers', react: Math.max(0, first - there), unwanted: took };
    },
  },
  grabbing('grab-pinch', 'Take it with a pinch', 'pinch'),
  grabbing('grab-fist', 'Take it with a fist', 'fist'),
  {
    id: 'place', label: 'Carry it to a spot and leave it there', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, r = app.rng, m1 = h.side === 'right' ? 1 : -1;
      const goal: [number, number] = [W / 2 + m1 * r.between(60, 330), H / 2 + r.between(-130, 130)], before = new Vector3(), after = new Vector3(); let let_ = 0;
      const missing = (): [number, number] => { const p = app.px(m.position); return [goal[0] - p[0], goal[1] - p[1]]; };
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return;
        const d = missing(), s = app.scale(h.side); yield h.nudge(d[0] * s[0], d[1] * s[1], 0, { width: 0.015 });
        yield* steer(app, h, missing, 14, 4); yield r.between(0.1, 0.3);
        before.copy(m.position); let_ = app.t; yield* letGo(app, h);
      })(), 0.8);
      after.copy(m.position);
      let why = g.early ? 'grabbed before the pinch' : !(g.took >= 0) ? 'not grabbed' : !let_ ? 'slipped off' : app.count('grab') > 1 && app.count('release', 0, let_) ? 'slipped off' : '';
      if (why) return { ok: false, why };
      const e = missing(), off = Math.hypot(...e) * 0.0229, freed = app.first('release', let_); // px on this screen -> cm
      why = held(app) || !freed ? 'would not let go' : app.events.some((x) => x.what === 'release' && x.thrown) ? 'flew off' : app.count('grab', let_) ? 'took it again' : off > 1.6 ? 'ended up elsewhere' : '';
      return { ok: !why, why, err: off, react: freed ? freed.t - let_ : undefined };
    },
  },
  {
    id: 'release', label: 'Let go: it stays exactly there', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, before = new Vector3(); let t0 = 0;
      const how = app.rng.chance(0.7) ? 'pinch' as const : 'fist' as const;
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g, how); if (!held(app)) return;
        yield h.nudge(app.rng.between(-0.05, 0.05), app.rng.between(-0.04, 0.04), 0); yield app.rng.between(0.15, 0.6);
        before.copy(m.position); t0 = app.t; yield* letGo(app, h, { fist: how === 'fist' });
      })(), 1);
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      // px by px as seen, plus depth, which weighs less because it is seen less
      const moved = new Vector3().copy(m.position).sub(before), err = Math.hypot(moved.x, moved.y, moved.z * 0.4) * 10, freed = app.first('release', t0), again = app.count('grab', t0);
      const why = held(app) || !freed ? 'would not let go' : freed.thrown ? 'flew off' : again ? 'took it again' : err > 1.2 ? 'dragged along' : '';
      return { ok: !why, why, err, react: freed ? freed.t - t0 : undefined, unwanted: again + (freed?.thrown ? 1 : 0) };
    },
  },
  turning('turn-roll', 'Turn it like a steering wheel', [0, 0, 1]),
  turning('turn-yaw', 'Turn it to the side', [0, 1, 0]),
  turning('turn-pitch', 'Tilt it forward and back', [1, 0, 0]),
  {
    id: 'depth', label: 'Push it away and pull it near', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, toward = app.rng.chance(0.5), d = app.rng.between(0.1, 0.17); let z0 = 0, z1 = 0, p0: [number, number] = [0, 0], p1 = p0;
      await app.run((function* () { yield* raise(app, h); yield* take(app, h, g); z0 = m.position.z; p0 = app.px(m.position); yield h.nudge(0, 0, toward ? -d : d); yield 0.5; z1 = m.position.z; p1 = app.px(m.position); })());
      let why = grabWhy(app, g); if (why) return { ok: false, why };
      // toward the camera = deeper into the room, but nearer in a mirror
      const got = (z1 - z0) * (toward ? -1 : 1) * (app.view === 'ar' ? -1 : 1), side = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * 0.0229;
      why = got < -0.2 ? 'went the wrong way' : got < 0.35 ? 'hardly moved' : '';
      return { ok: !why, why, err: app.view === 'room' ? side : undefined };
    },
  },
  {
    id: 'scale', label: 'Resize it with two hands', mode: 'workspace', views: BOTH, unit: '%',
    async run(app) {
      const g: Grab = { at: 0, took: NaN }, m = app.item!, r = app.rng, { left, right } = app.me; let s0 = 1, d0 = 1, s1 = 1, d1 = 1;
      await app.run((function* () {
        yield* raiseBoth(app); yield* takeBoth(app, g); if (held(app) < 2) return;
        s0 = m.size; d0 = span(app); const k = d0 < 0.13 ? r.between(1.35, 1.8) : r.pick([r.between(0.62, 0.8), r.between(1.3, 1.6)]), by = (d0 * (k - 1)) / 2, a = Math.max(left.nudge(-by, 0, 0), right.nudge(by, 0, 0));
        yield a + 0.4; s1 = m.size; d1 = span(app);
      })());
      if (!(g.took >= 0)) return { ok: false, why: g.early ? 'grabbed before the pinch' : 'not grabbed by both' };
      if (held(app) < 2) return { ok: false, why: 'one hand slipped off' };
      const err = Math.abs(s1 / s0 / (d1 / d0) - 1) * 100, gain = Math.log(s1 / s0) / Math.log(d1 / d0), why = gain < -0.05 ? 'grew instead of shrinking' : gain < 0.4 ? 'size hardly changed' : gain > 1.7 ? 'size changed too much' : '';
      return { ok: !why, why, err, react: g.took - g.at, unwanted: Math.max(0, app.count('release')) };
    },
  },
  {
    id: 'two-hand-turn', label: 'Turn it with two hands', mode: 'workspace', views: BOTH, unit: 'deg',
    async run(app) {
      const g: Grab = { at: 0, took: NaN }, m = app.item!, r = app.rng, { left, right } = app.me, q0 = new Quaternion(), q1 = new Quaternion(), a = r.between(0.45, 0.8) * r.sign();
      await app.run((function* () {
        yield* raiseBoth(app); yield* takeBoth(app, g); if (held(app) < 2) return; q0.copy(m.quaternion);
        const d = Math.max(0.035, span(app) / 2), dy = d * Math.sin(a), dx = d * (1 - Math.cos(a)); yield Math.max(right.nudge(-dx, dy, 0, { dur: 0.6 }), left.nudge(dx, -dy, 0, { dur: 0.6 })) + 0.45; q1.copy(m.quaternion);
      })());
      if (!(g.took >= 0)) return { ok: false, why: g.early ? 'grabbed before the pinch' : 'not grabbed by both' };
      if (held(app) < 2) return { ok: false, why: 'one hand slipped off' };
      const got = turned(q0, q1), off = Math.hypot(got.x, got.y), err = (Math.hypot(off, got.z - a) * 180) / Math.PI, gain = got.z / a, why = gain < -0.1 ? 'turned the wrong way' : gain < 0.45 ? 'hardly turned' : gain > 1.7 ? 'turned too far' : off > 0.6 * Math.abs(got.z) ? 'tipped over as well' : '';
      return { ok: !why, why, err };
    },
  },
  {
    id: 'two-hand-release', label: 'Let go after resizing: nothing happens', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const g: Grab = { at: 0, took: NaN }, m = app.item!, { left, right } = app.me, p0 = new Vector3(); let s0 = 1, t0 = 0;
      await app.run((function* () { yield* raiseBoth(app); yield* takeBoth(app, g); if (held(app) < 2) return; const by = span(app) * 0.15; yield Math.max(left.nudge(-by, 0, 0), right.nudge(by, 0, 0)) + 0.4; p0.copy(m.position); s0 = m.size; t0 = app.t; })());
      if (!t0) return { ok: false, why: g.early ? 'grabbed before the pinch' : 'not grabbed by both' };
      // Then the hands open wide and go apart, as after stretching anything.
      const away = function* (h: Hand, d: number): Act { yield* wait(d); const m1 = h.side === 'right' ? 1 : -1, o = h.release(); yield h.nudge(m1 * app.rng.between(0.06, 0.14), app.rng.between(-0.1, 0.03), 0, { delay: Math.max(0, o * 0.75 + app.rng.between(...h.who.leave)) }); };
      await app.runAll([away(left, 0), away(right, app.rng.between(0, 0.15))], 1);
      const err = dist3(m.position, p0) * 10, why = m.explode > 0.02 || app.count('explode') ? 'exploded' : held(app) ? 'would not let go' : app.events.some((e) => e.thrown) ? 'flew off' : Math.abs(m.size / s0 - 1) > 0.08 ? 'changed size' : err > 1.5 ? 'dragged along' : '';
      return { ok: !why, why, err, unwanted: why ? 1 : 0 };
    },
  },
  {
    id: 'throw', label: 'Throw it on purpose', mode: 'workspace', views: BOTH, unit: 'deg',
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, r = app.rng, a = r.between(-0.5, 0.7), m1 = h.side === 'right' ? 1 : -1, v = new Vector3(), dir = new Vector3(Math.cos(a) * m1, Math.sin(a), 0); let t0 = 0;
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return; yield 0.2;
        const d = r.between(0.22, 0.34), T = d / r.between(0.7, 1); h.nudge(-dir.x * 0.03, -dir.y * 0.03, 0, { dur: 0.2 }); yield 0.2;
        h.nudge(dir.x * d, dir.y * d, 0, { dur: T }); yield T * r.between(0.35, 0.55); t0 = app.t; h.release({ dur: 0.09 }); yield T;
      })(), 0.6);
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      const rel = app.first('release', t0); if (rel) v.fromArray(rel.v as number[]); // before it bounces off the edge of the view
      const err = (v.angleTo(dir) * 180) / Math.PI, why = !rel ? 'would not let go' : !rel.thrown ? 'dropped instead of flying' : err > 45 ? 'flew somewhere else' : '';
      return { ok: !why, why, err: rel?.thrown ? err : undefined, react: rel ? rel.t - t0 : undefined };
    },
  },
  {
    id: 'swing-stop', label: 'Swing it, stop, let go: it does not fly', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, r = app.rng, m1 = h.side === 'right' ? 1 : -1, p0 = new Vector3(); let t0 = 0;
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return;
        yield h.nudge(m1 * r.between(0.1, 0.16), r.between(-0.05, 0.05), 0, { dur: r.between(0.25, 0.4) }) + r.between(0.2, 0.35);
        if (!held(app)) return; p0.copy(m.position); t0 = app.t; yield* letGo(app, h);
      })(), 1);
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      const err = dist3(m.position, p0) * 10, why = app.events.some((e) => e.thrown) ? 'flew off' : held(app) ? 'would not let go' : err > 2 ? 'dragged along' : '';
      return { ok: !why, why, err, unwanted: why === 'flew off' ? 1 : 0 };
    },
  },
  {
    id: 'cross', label: 'Other hand passes in front: still held', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const h = hand(app), o = h === app.me.right ? app.me.left : app.me.right, g: Grab = { at: 0, took: NaN }, m = app.item!, p0 = new Vector3(), m1 = o.side === 'right' ? 1 : -1; let t0 = 0, worst = 0;
      app.watch.push(() => { if (t0) worst = Math.max(worst, dist3(m.position, p0) * 10); });
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return; p0.copy(m.position); t0 = app.t;
        // Nearer to the camera than the holding hand, over to the far side and back.
        o.anchor('palm'); o.place(m1 * 0.24, -0.1, h.goal[2] - 0.1); o.set('relaxed'); o.up = true; yield 0.3;
        yield o.reach(-m1 * 0.16, app.rng.between(-0.08, 0.02), h.goal[2] - 0.1, { dur: 0.8 }) + 0.2; yield o.reach(m1 * 0.24, -0.1, h.goal[2] - 0.1, { dur: 0.8 }) + 0.2; o.up = false; yield 0.5;
      })());
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      const why = app.events.some((e) => e.thrown) ? 'flew off' : app.count('release', t0) || app.count('grab', t0) ? 'dropped or changed hands' : held(app) !== 1 ? 'dropped or changed hands' : worst > 5 ? 'jumped' : '';
      return { ok: !why, why, err: worst, unwanted: app.count('release', t0) };
    },
  },
  {
    id: 'leave-picture', label: 'Hand leaves the picture with it, comes back', mode: 'workspace', views: BOTH,
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }, m = app.item!, m1 = h.side === 'right' ? 1 : -1, r = app.rng; let t0 = 0, x = 0, y = 0;
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return; t0 = app.t; [x, y] = [h.goal[0], h.goal[1]];
        yield h.reach(m1 * 0.62, y - 0.05, h.goal[2], { dur: 0.7 }) + r.between(0.8, 1.5); yield h.release(); yield h.reach(x, y, h.goal[2]) + 0.6;
      })());
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      const [px, py] = app.px(m.position), why = app.events.some((e) => e.thrown) ? 'flew off' : held(app) ? 'still stuck to the hand' : px < 0 || px > W || py < 0 || py > H ? 'out of sight' : '';
      return { ok: !why, why };
    },
  },
  {
    id: 'second-hand', label: 'Other hand joins and goes: still held', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const h = hand(app), o = h === app.me.right ? app.me.left : app.me.right, g: Grab = { at: 0, took: NaN }, m = app.item!, p0 = new Vector3(), m1 = o.side === 'right' ? 1 : -1; let t0 = 0, worst = 0;
      app.watch.push(() => { if (t0) worst = Math.max(worst, dist3(m.position, p0) * 10); });
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return; p0.copy(m.position); t0 = app.t;
        // Comes up beside the holding hand, stays there for a while and goes down again.
        o.anchor('palm'); o.place(m1 * 0.2, -0.45, h.goal[2]); o.set('relaxed'); o.up = true;
        yield o.reach(h.goal[0] + m1 * 0.24, h.goal[1], h.goal[2]) + app.rng.between(0.6, 1.2); yield o.reach(m1 * 0.24, -0.45, h.goal[2]) + 0.2; o.up = false; yield 0.4;
      })());
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      const why = app.events.some((e) => e.thrown) ? 'flew off' : app.count('release', t0) || held(app) !== 1 ? 'dropped' : app.count('grab', t0) ? 'the other hand took it' : worst > 5 ? 'jumped' : '';
      return { ok: !why, why, err: worst, unwanted: app.count('release', t0) + app.count('grab', t0) };
    },
  },
  {
    id: 'hand-over', label: 'Take it with the other hand, let go with the first', mode: 'workspace', views: BOTH, unit: 'cm',
    async run(app) {
      const g: Grab = { at: 0, took: NaN }, m = app.item!, [a, b] = app.rng.chance(0.5) ? [app.me.left, app.me.right] : [app.me.right, app.me.left], p0 = new Vector3(); let t0 = 0, x = 0, moved = NaN, kept = false;
      await app.run((function* () {
        yield* raiseBoth(app); yield* takeBoth(app, g); if (held(app) < 2) return; p0.copy(m.position); t0 = app.t;
        yield a.release(); yield a.nudge(a.side === 'right' ? 0.12 : -0.12, -0.05, 0) + 0.5; kept = held(app) === 1; moved = dist3(m.position, p0) * 10;
        x = m.position.x; const palm = app.core.hands[b.side].state.palm, px = palm.x; yield b.nudge(b.side === 'right' ? 0.06 : -0.06, 0, 0) + 0.5; x = (m.position.x - x) / (palm.x - px || 1);
      })());
      if (!t0) return { ok: false, why: 'not grabbed by both' };
      const why = app.events.some((e) => e.thrown) ? 'flew off' : !kept ? 'dropped' : moved > 5 ? 'jumped' : x < 0.5 || x > 1.6 ? 'does not follow the second hand' : '';
      return { ok: !why, why, err: moved, unwanted: app.count('release', t0) - 1 > 0 ? 1 : 0 };
    },
  },
  {
    id: 'pinch-fist', label: 'Pinch, close to a fist, carry it: still held', mode: 'workspace', views: BOTH,
    async run(app) {
      const h = hand(app), g: Grab = { at: 0, took: NaN }; let t0 = 0;
      await app.run((function* () {
        yield* raise(app, h); yield* take(app, h, g); if (!held(app)) return; t0 = app.t;
        yield h.hold('fist') + 0.4; yield h.nudge(app.rng.between(0.05, 0.09) * app.rng.sign(), 0, 0) + 0.3; yield h.pinch() + 0.5;
      })());
      if (!t0) return { ok: false, why: grabWhy(app, g) || 'slipped off' };
      const n = app.count('release', t0), why = app.events.some((e) => e.thrown) ? 'flew off' : app.count('remove') || app.count('explode') ? 'did something else' : n || !held(app) ? 'dropped' : '';
      return { ok: !why, why, unwanted: n };
    },
  },
  {
    id: 'delete', label: 'Thumb down over it: it is gone', mode: 'workspace', views: BOTH,
    async run(app) {
      const h = hand(app), m1 = h.side === 'right' ? 1 : -1; let t0 = 0; const gone = () => app.first('remove', t0);
      await app.run((function* () {
        yield* raise(app, h, 'fist'); yield* point(app, h, ...app.px(app.item!.position), { what: 'fist', good: 40, tries: 0 });
        h.hold([0.02, 0.95, 0.95, 0.95, 0.95]); yield h.rotate(0, 0, m1 * 1.75, 0.6); t0 = app.t; for (let i = 0; i < 30 && !gone(); i++) yield 0.1;
      })());
      const ok = !!gone(), grabbed = app.count('grab');
      return { ok, why: grabbed ? 'grabbed instead' : 'not deleted', react: ok ? gone()!.t - t0 : undefined, unwanted: grabbed };
    },
  },
  {
    id: 'explode', label: 'Take it apart with two open hands', mode: 'workspace', views: BOTH,
    async run(app) {
      const { left, right } = app.me, m = app.item!, r = app.rng;
      await app.run((function* () {
        yield* raiseBoth(app, 'relaxed'); const c = app.px(m.position), x = Math.max(halfPx(app)[0] * 0.6, 120);
        left.hold('open'); right.hold('open'); const l = app.aim(left, c[0] - x, c[1], 'cursor'), q = app.aim(right, c[0] + x, c[1], 'cursor');
        yield Math.max(left.reach(...l), right.reach(...q)) + r.between(0.4, 0.8);
        // Pull until it has come apart, or the hands are as far out as they are comfortable.
        for (let i = 0; i < 3 && m.explode < 0.5; i++) { const by = r.between(0.07, 0.1); yield Math.max(left.nudge(-by, 0, 0), right.nudge(by, 0, 0)) + 0.3; }
      })());
      const grabbed = app.count('grab'), why = grabbed ? 'grabbed instead' : m.explode < 0.3 ? 'did not come apart' : '';
      return { ok: !why, why, unwanted: grabbed };
    },
  },
  {
    id: 'double-pinch', label: 'Pinch it twice: other look', mode: 'workspace', views: BOTH,
    async run(app) {
      const h = hand(app), r = app.rng, m = app.item!; let end = 0;
      await app.run((function* () {
        yield* raise(app, h); const c = app.px(m.position); yield* point(app, h, ...c, { good: 35 }); yield 0.2;
        for (let i = 0; i < 2; i++) { yield h.pinch(1, { dur: r.between(0.09, 0.16) }) + r.between(0.03, 0.1); yield h.release({ dur: r.between(0.09, 0.15), to: i ? 0 : r.between(0, 0.3) }) * 0.9 + r.between(0.03, 0.12); if (!i) end = app.t; } end = app.t;
      })(), 0.7);
      const n = app.count('style'), why = n === 1 ? (app.events.some((e) => e.thrown) ? 'flew off' : '') : n ? 'changed more than once' : 'no change';
      return { ok: !why, why, react: n ? app.first('style')!.t - end : undefined };
    },
  },
  {
    id: 'idle-room', label: '60 s of talking hands: nothing happens', mode: 'workspace', views: BOTH, share: 0.12, unit: '/min',
    async run(app) {
      const s = 60; await app.runAll([chatter(app, app.me.left, s), chatter(app, app.me.right, s)]);
      const n = app.count('grab') + app.count('style') + app.count('explode') + app.count('remove') + app.count('click');
      return { ok: n === 0, why: app.count('remove') ? 'deleted it' : app.count('explode') ? 'exploded it' : app.count('click') ? 'pressed a button' : 'grabbed it', unwanted: n, err: (n * 60) / s };
    },
  },
];

/** Hands of somebody who is talking: they wander, open and half close, meet, scratch a nose, and never mean anything. */
export function* chatter(app: App, h: Hand, seconds: number): Act {
  const r = app.rng, m = h.side === 'right' ? 1 : -1, end = app.t + seconds;
  yield* raise(app, h);
  while (app.t < end) {
    const what = r.u();
    if (what < 0.6) { h.reach(m * r.between(0.02, 0.3), r.between(-0.22, 0.12), h.who.distance + r.between(-0.07, 0.07)); yield r.between(0.2, 0.9); }
    if (what > 0.35 && what < 0.8) {
      const c = h.relaxed.map((v) => Math.max(0.05, Math.min(0.8, v + r.between(-0.25, 0.22)))); h.hold(c, r.between(0.2, 0.5));
      // Fingers come near the thumb without touching it.
      if (r.chance(0.35)) h.pinch(1, { depth: r.between(0.2, 0.6), dur: r.between(0.2, 0.5) });
      h.rotate(r.between(-0.25, 0.25) - (h.quat()[0] > 0.2 ? 0.3 : 0), r.between(-0.2, 0.2), r.between(-0.2, 0.2), 0.5); yield r.between(0.3, 0.8);
    }
    if (what > 0.93) { yield* lower(app, h); yield r.between(0.5, 1.5); yield* raise(app, h); }
    yield r.between(0, 0.7);
  }
  h.up = false; yield 0.3;
}
