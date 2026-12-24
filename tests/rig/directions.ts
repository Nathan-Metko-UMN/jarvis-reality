/**
 * Which way is which. Expectations are written down here from the camera's point of view, not read from the app:
 * the raw picture shows the user's right on its LEFT; a hand that comes toward the camera gets bigger.
 *   room   a window: the hand enters the scene. Right is right, up is up, toward the camera goes INTO the screen (-z).
 *   ar     a mirror: right is right, up is up, toward the camera comes NEARER (+z).
 * A mirror turns a rotation about x or y around, and leaves one about z as the user sees it.
 */
import { Quaternion, Vector3 } from 'three';
import type { Side, Vec3, ViewName } from '../../src/core/types';
import { DEFAULT_SETTINGS } from '../../src/core/settings';
import { TrackingCore } from '../../src/tracking/core';
import type { RawHand } from '../../src/tracking/protocol';
import { App, SCREEN, SIDES } from './app';
import type { V3 } from './hand';
import { Hand, PEOPLE } from './person';
import { Rng } from './rng';
import { CH, CONDITIONS, CW, FOV, face, perfect, useLens } from './sensor';
import { turned } from './workspace';
import { point, raise } from './act';

export interface Way { what: string; view: ViewName; ok: boolean; /** along the expected direction, 1 = as large as expected */ got: number }
const VIEWS: readonly ViewName[] = ['room', 'ar'];
const calm = { ...PEOPLE[1], tremor: 0, pitch: 0, yaw: 0, roll: 0, scatter: 0 };
const flip = (h: RawHand): RawHand => ({ ...h, label: h.label === 'left' ? 'right' : 'left', image: h.image.map((v, i) => (i % 3 ? v : 1 - v)), world: h.world.map((v, i) => (i % 3 ? v : -v)) });

/** The settled answer to a hand held at `at`, turned by `rot` (pitch, yaw, roll as in hand.ts). */
function seen(view: ViewName, side: Side, at: V3, rot: V3, mirrored: boolean, from = at) {
  const core = new TrackingCore(false), clock = { t: 0 }, h = new Hand(side, calm, new Rng(3), clock), j = new Float64Array(63);
  core.view = view; core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV, cameraMirrored: mirrored, parallax: view === 'ar' ? 0 : 1 }, SCREEN);
  h.anchor('palm'); h.place(...at); h.set('open'); h.rotate(...rot, 0.001, 0); clock.t = 1;
  // Depth counts from where the hand usually is, so it is there first.
  const usual = new Hand(side, calm, new Rng(3), clock), u = new Float64Array(63); usual.anchor('palm'); usual.place(...from); usual.set('open'); usual.joints(u); const before = perfect({ side, joints: u });
  for (let i = 0; i < 30; i++) { core.pushHands([mirrored ? flip(before) : before], CW, CH, i * 33, 10 + i * 33); core.update(0.033, 12 + i * 33); }
  h.joints(j); const raw = perfect({ side, joints: j });
  for (let i = 0; i < 40; i++) { core.pushHands([mirrored ? flip(raw) : raw], CW, CH, 1000 + i * 33, 1010 + i * 33); core.update(0.033, 1012 + i * 33); }
  const s = core.frame.hands[side];
  return { present: s.present && !core.frame.hands[side === 'left' ? 'right' : 'left'].present, palm: { ...s.palm }, q: new Quaternion(s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w), points: s.points.map((p) => ({ ...p })) };
}
const sub = (a: Vec3, b: Vec3) => new Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
/** `got` must point along `want`, and mostly along it. */
const way = (what: string, view: ViewName, got: Vector3, want: Vector3, least: number): Way => {
  const along = got.dot(want) / want.length(), across = Math.sqrt(Math.max(0, got.lengthSq() - along * along));
  return { what, view, ok: along > least && across < Math.max(along, 1e-9), got: +(along / want.length()).toFixed(2) };
};

export async function directions(): Promise<Way[]> {
  useLens();
  const out: Way[] = [];
  for (const view of VIEWS) for (const mirrored of [false, true]) for (const side of SIDES) {
    const m = side === 'right' ? 1 : -1, nearer = view === 'ar' ? 1 : -1, who = `${side} hand${mirrored ? ', mirroring camera' : ''}`, base: V3 = [m * 0.1, 0, 0.55], none: V3 = [0, 0, 0], a = seen(view, side, base, none, mirrored);
    if (!a.present) { out.push({ what: `${who}: known as the ${side} one`, view, ok: false, got: 0 }); continue; }
    const to = (d: V3) => sub(a.palm, seen(view, side, [base[0] + d[0], base[1] + d[1], base[2] + d[2]], none, mirrored, base).palm);
    out.push(way(`${who} goes right`, view, to([0.06, 0, 0]), new Vector3(1, 0, 0), 0.1), way(`${who} goes up`, view, to([0, 0.06, 0]), new Vector3(0, 1, 0), 0.1));
    // Moving straight at the camera also changes the place in the picture, which is right; only the depth is judged.
    const z = to([0, 0, -0.12]).z * nearer; out.push({ what: `${who} comes toward the camera`, view, ok: z > 0.2, got: +z.toFixed(2) });
    const flat = view === 'ar' ? -1 : 1;
    for (const [name, r, want] of [['fingers lean toward the user', [0.5, 0, 0], [flat, 0, 0]], ['turns to its left, seen from above', [0, 0.5, 0], [0, flat, 0]], ['turns like a wheel to the left', [0, 0, 0.5], [0, 0, 1]]] as [string, V3, V3][])
      out.push(way(`${who} ${name}`, view, turned(a.q, seen(view, side, base, r, mirrored).q), new Vector3(...want).multiplyScalar(0.5), 0.2));
    // The drawn hand must itself be the right way round, not only its rotation value.
    const lean = seen(view, side, base, [0.6, 0, 0], mirrored).points, tip = (lean[12].z - lean[0].z) * nearer;
    out.push({ what: `${who} is drawn leaning that way`, view, ok: tip < -0.15, got: +(-tip).toFixed(2) }, { what: `${who} has its thumb on the inside`, view, ok: (a.points[4].x - a.points[17].x) * m < 0, got: 1 });
  }
  // The head: the view must follow like a real window.
  const eye = (x: number, y: number, d: number) => {
    const core = new TrackingCore(false), rng = new Rng(5); core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV }, SCREEN); core.head.autoCenter = false;
    for (let i = 0; i < 90; i++) { const k = Math.min(1, Math.max(0, (i - 20) / 40)); core.pushFace(face(x * k, y * k, 0.6 + (d - 0.6) * k, rng, 0), CW, CH, i * 33); core.update(0.033, i * 33 + 5); }
    return { ...core.frame.head.eye };
  };
  const e0 = eye(0, 0, 0.6), side = sub(e0, eye(0.08, 0, 0.6)), up = sub(e0, eye(0, 0.05, 0.6)), close = sub(e0, eye(0, 0, 0.48));
  out.push({ what: 'head goes right', view: 'room', ok: side.x > 0.1, got: +side.x.toFixed(2) }, { what: 'head goes up', view: 'room', ok: up.y > 0.1, got: +up.y.toFixed(2) }, { what: 'head comes closer', view: 'room', ok: close.z < -0.1, got: +(-close.z).toFixed(2) });
  return out;
}

/** The same for a model in the hand: what the user looks at. */
export async function carried(): Promise<Way[]> {
  const out: Way[] = [], ideal = CONDITIONS.find((c) => c.ideal)!;
  for (const view of VIEWS) for (const [what, move, turn, want, least] of [
    ['model follows to the right', [0.06, 0, 0], null, [1, 0, 0], 0.08], ['model follows up', [0, 0.05, 0], null, [0, 1, 0], 0.08], ['model follows toward the camera', [0, 0, -0.14], null, [0, 0, view === 'ar' ? 1 : -1], 0.2],
    ['model tilts with the hand', null, [0.7, 0, 0], [view === 'ar' ? -1 : 1, 0, 0], 0.25], ['model turns sideways with the hand', null, [0, 0.7, 0], [0, view === 'ar' ? -1 : 1, 0], 0.25], ['model rolls with the hand', null, [0, 0, 0.7], [0, 0, 1], 0.25],
  ] as [string, V3 | null, V3 | null, V3, number][]) {
    const app = new App({ mode: 'workspace', view, cond: ideal, who: calm, seed: 11 }), m = app.item!, h = app.me.right, p0 = new Vector3(), q0 = new Quaternion(), got = new Vector3();
    await app.run((function* () {
      yield* raise(app, h); yield* point(app, h, ...app.px(m.position)); yield h.pinch() + 0.5; p0.copy(m.position); q0.copy(m.quaternion);
      if (move) yield h.nudge(...move, { dur: 0.6, exact: true }) + 0.5; else yield h.rotate(...turn!, 0.6, 0) + 0.5;
      if (move) got.copy(m.position).sub(p0); else got.copy(turned(q0, m.quaternion));
    })());
    app.end();
    const w = new Vector3(...want), along = got.dot(w), across = Math.sqrt(Math.max(0, got.lengthSq() - along * along));
    out.push({ what, view, ok: along > least && (move && move[2] ? true : across < along), got: +along.toFixed(2) });
  }
  return out;
}
