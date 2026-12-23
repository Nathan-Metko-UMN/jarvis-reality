/** The gesture check without its looks: a practice cube held by the tracked hands, and what counts as having done each task.
 *  The cube is the check's own, so nothing the user has open is ever touched. */
import { clamp } from '../core/math';
import { projectToScreen } from '../core/projection';
import { Swipes } from './swipe';
import type { HandState, ModeName, Quat, ScreenInfo, Side, TrackingFrame, Vec3, ViewName } from '../core/types';

const SIDES: readonly Side[] = ['left', 'right'];
const mul = (a: Quat, b: Quat): Quat => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});
const inv = (q: Quat): Quat => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
const START: Quat = mul({ x: Math.sin(.15), y: 0, z: 0, w: Math.cos(.15) }, { x: 0, y: Math.sin(-.25), z: 0, w: Math.cos(-.25) });
const gripping = (h: HandState) => h.present && (h.pinch[0].down || h.gesture === 'fist');
const gripPoint = (h: HandState) => (h.pinch[0].down ? h.pinchPoint : h.palm);

/** Edge length of the untouched cube, world units. */
export const CUBE = 0.75;
const HOME: Vec3 = { x: 0, y: 0, z: -2.5 };

export class PracticeCube {
  readonly pos: Vec3 = { ...HOME }; rot: Quat = { ...START }; size = 1;
  /** Hands holding it right now. */
  readonly holders: Side[] = [];
  grabs = 0; drops = 0;
  private was = { left: false, right: false };
  private from = { p: { ...HOME }, hand: { ...HOME }, q: { ...START }, r: { ...START }, size: 1, gap: 1 };
  private pinched = { left: false, right: false };

  /** A hand still closed since before the cube went back takes it when it comes there: nobody opens the hand between tasks. */
  private late = { left: false, right: false };

  /** Back to the middle, out of every hand. */
  home() {
    Object.assign(this.pos, HOME); this.rot = { ...START }; this.size = 1; this.grabs = this.drops = 0; this.anchored = false;
    this.holders.length = 0; this.late.left = this.late.right = true;
  }
  private anchored = false;

  update(hands: Record<Side, HandState>, eye: Vec3, screen: ScreenInfo) {
    let changed = !this.anchored;
    for (const s of SIDES) {
      const h = hands[s], grip = gripping(h), at = this.holders.indexOf(s);
      if (at >= 0 && !grip) { this.holders.splice(at, 1); this.drops++; changed = true; }
      if (!grip) this.late[s] = false;
      if (at < 0 && grip && (!this.was[s] || this.late[s]) && this.near(gripPoint(h), eye, screen, this.was[s] ? .5 : 1)) { this.holders.push(s); this.grabs++; changed = true; }
      // Going over from a pinch to a fist moves the point it hangs on.
      if (grip && this.pinched[s] !== h.pinch[0].down) { this.pinched[s] = h.pinch[0].down; changed = true; }
      this.was[s] = grip;
    }
    if (!this.holders.length) {
      this.anchored = false;
      const x = screen.width * .35, y = screen.height * .3; // never left where no hand gets
      this.pos.x = clamp(this.pos.x, -x, x); this.pos.y = clamp(this.pos.y, -y, y);
      return;
    }
    const a = hands[this.holders[0]], b = this.holders.length > 1 ? hands[this.holders[1]] : null, p = gripPoint(a), q = b && gripPoint(b);
    const at = q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 } : p, gap = q ? Math.max(.3, Math.hypot(p.x - q.x, p.y - q.y)) : 1, f = this.from;
    if (changed) { this.anchored = true; Object.assign(f.p, this.pos); f.hand = { ...at }; f.q = { ...this.rot }; f.r = { ...a.rotation }; f.size = this.size; f.gap = gap; return; }
    this.pos.x = f.p.x + at.x - f.hand.x; this.pos.y = f.p.y + at.y - f.hand.y; this.pos.z = clamp(f.p.z + at.z - f.hand.z, -9, 1.5);
    if (b) this.size = clamp(f.size * gap / f.gap, .4, 1.7); else this.rot = mul(mul(a.rotation, inv(f.r)), f.q);
  }
  private near(p: Vec3, eye: Vec3, s: ScreenInfo, reach: number) {
    const a = projectToScreen(p, eye, s), b = projectToScreen(this.pos, eye, s);
    return Math.hypot((a.x - b.x) * s.width, (a.y - b.y) * s.height) < (CUBE * .8 * this.size + s.height * .15) * (this.holders.length ? 1.8 : reach); // the second hand has less room
  }
  /** Angle turned since home(), radians. */
  get turned() { const d = mul(this.rot, inv(START)); return 2 * Math.acos(Math.min(1, Math.abs(d.w))); }
}

export interface Sight { frame: TrackingFrame; cube: PracticeCube; eye: Vec3; screen: ScreenInfo; dt: number; view: ViewName }
/** Called every frame: 0..1, where 1 means done. */
export type Judge = (s: Sight) => number;
export interface CheckTask { id: string; mode: ModeName; prompt: string; tip: string; seconds: number; cube?: true; judge(): Judge }

/** Has to be true for `need` seconds; short dropouts only cost a little. */
function held(need: number, ok: (s: Sight) => boolean): () => Judge {
  return () => { let t = 0; return s => { t = clamp(t + (ok(s) ? s.dt : -s.dt), 0, need); return t / need; }; };
}
const any = (s: Sight, ok: (h: HandState) => boolean) => SIDES.some(d => s.frame.hands[d].present && ok(s.frame.hands[d]));
const straight = (h: HandState) => +h.extended[1] + +h.extended[2] + +h.extended[3] + +h.extended[4];
const isOpen = (h: HandState) => h.present && !h.pinch[0].down && (h.gesture === 'open' || h.openness > .7);
/** Fingers held up, as people count; 0 when that cannot be said. */
export function fingerCount(h: HandState): number {
  if (!h.present || h.pinch.some(p => p.down)) return 0;
  const n = straight(h);
  return n < 4 ? n : h.extended[0] ? 5 : 4;
}
const onCube = (value: (c: PracticeCube, s: Sight) => number) => (): Judge => s => (s.cube.holders.length ? clamp(value(s.cube, s)) : 0);
/** How far the cube has moved on the screen, in screen widths. */
const shiftX = (s: Sight) => projectToScreen(s.cube.pos, s.eye, s.screen).x - projectToScreen(HOME, s.eye, s.screen).x;
/** Which way the cube goes when the hand goes to the screen: into the room, but nearer in the camera picture, as in a mirror. */
const forward = (c: PracticeCube, s: Sight) => (HOME.z - c.pos.z) * (s.view === 'ar' ? -1 : 1) / DEPTH;
const DEPTH = 0.7, TURN = 0.6;
const big = (what: 'side' | 'both') => (): Judge => { const swipes = new Swipes(); let done = false; return s => +(done ||= swipes.update(s.frame.hands, s.dt, false)?.what === what); };

export const CHECK_TASKS: readonly CheckTask[] = [
  { id: 'open-both', mode: 'workspace', prompt: 'Hold both open hands up', tip: 'Palms toward the camera, fingers apart.', seconds: 7, judge: held(.8, s => SIDES.every(d => isOpen(s.frame.hands[d]))) },
  { id: 'pinch-hold', mode: 'workspace', prompt: 'Pinch and hold', tip: 'Touch thumb and index finger together, with either hand.', seconds: 7, judge: held(1, s => any(s, h => h.pinch[0].down)) },
  { id: 'let-go', mode: 'workspace', prompt: 'Let go', tip: 'Open your fingers again.', seconds: 7, judge: () => {
    let closed = 0, t = 0; // a real pinch first, not a flicker
    return s => { const now = any(s, h => h.pinch[0].down); if (closed < .3) { closed = now ? closed + s.dt : 0; return 0; } t = !now && any(s, isOpen) ? t + s.dt : 0; return t > .3 ? 1 : .5; };
  } },
  { id: 'move-left', mode: 'workspace', cube: true, prompt: 'Grab the cube and move it left', tip: 'Pinch on the cube, then move your hand to the left.', seconds: 7, judge: onCube((_, s) => -shiftX(s) / .12) },
  { id: 'turn', mode: 'workspace', cube: true, prompt: 'Grab the cube and turn it', tip: 'Hold it and turn your hand like a door knob.', seconds: 7, judge: onCube(c => c.turned / TURN) },
  { id: 'push', mode: 'workspace', cube: true, prompt: 'Push the cube toward the screen', tip: 'Hold it and move your hand forward, away from you.', seconds: 7, judge: onCube(forward) },
  { id: 'pull', mode: 'workspace', cube: true, prompt: 'Pull the cube toward your body', tip: 'Hold it and move your hand back, toward you.', seconds: 7, judge: onCube((c, s) => -forward(c, s)) },
  { id: 'bigger', mode: 'workspace', cube: true, prompt: 'Make the cube bigger', tip: 'Pinch it with both hands and pull them apart.', seconds: 8, judge: onCube(c => (c.size - 1) / .3) },
  { id: 'point', mode: 'music', prompt: 'Point with one finger', tip: 'Index finger up, the others closed.', seconds: 7, judge: held(.6, s => any(s, h => h.gesture === 'point' || h.gesture === 'gun')) },
  { id: 'fist', mode: 'music', prompt: 'Make a fist', tip: 'Close the whole hand.', seconds: 7, judge: held(.6, s => any(s, h => h.gesture === 'fist')) },
  { id: 'count', mode: 'music', prompt: 'Count 1, 2, 3, 4, 5', tip: 'Hold up one more finger each time, thumb last.', seconds: 14, judge: () => {
    let n = 0, t = 0;
    return s => { t = any(s, h => fingerCount(h) === n + 1) ? t + s.dt : 0; if (t > .2) { n++; t = 0; } return n / 5; };
  } },
  { id: 'big-swipe', mode: 'music', prompt: 'Swing one open hand to the side', tip: 'Quickly and far, about 12 inches, as if you turn a big page.', seconds: 8, judge: big('side') },
  { id: 'big-both', mode: 'music', prompt: 'Swing both open hands to the same side', tip: 'Both together, quickly.', seconds: 8, judge: big('both') },
  { id: 'swipe', mode: 'music', prompt: 'Brush quickly left and right', tip: 'Three or four times, with a pointing finger, as if brushing strings.', seconds: 7, judge: () => {
    const last = { left: { x: 0, dir: 0, n: 0 }, right: { x: 0, dir: 0, n: 0 } };
    return s => {
      let best = 0;
      for (const d of SIDES) {
        const h = s.frame.hands[d], l = last[d];
        if (!h.present) continue;
        const { x } = projectToScreen(h.points[8], s.eye, s.screen);
        if (h.appeared || !l.dir) { l.x = x; l.dir ||= 1; }
        // The turning point follows the finger; a swing counts once it has gone far enough back.
        if ((x - l.x) * l.dir > 0) l.x = x;
        else if (Math.abs(x - l.x) > .11) { l.x = x; l.dir = -l.dir; l.n++; }
        best = Math.max(best, l.n / 5);
      }
      return Math.min(1, best);
    };
  } },
];

/** What the camera sees of the hands, in words the user can act on. */
export function describe(s: Sight, task: CheckTask): string {
  const { left, right } = s.frame.hands, seen = +left.present + +right.present;
  if (!seen) return 'No hand in view';
  if (task.cube && s.cube.holders.length) return s.cube.holders.length > 1 ? 'Both hands hold the cube' : task.id === 'bigger' ? 'One hand holds it. Now the other' : 'You hold the cube';
  if (task.cube) return any(s, gripping) ? 'Pinch seen, but not on the cube' : 'Hand seen. Pinch on the cube';
  if (task.id === 'count') { const n = Math.max(fingerCount(left), fingerCount(right)); return n ? `${n} finger${n > 1 ? 's' : ''} seen` : 'Hand seen'; }
  if (any(s, h => h.pinch[0].down)) return 'Pinch seen';
  if (any(s, h => h.gesture === 'fist')) return 'Fist seen';
  if (any(s, h => h.gesture === 'point')) return 'Pointing finger seen';
  const open = +isOpen(left) + +isOpen(right);
  return open === 2 ? 'Both open hands seen' : open ? `Open ${left.present && isOpen(left) ? 'left' : 'right'} hand seen` : seen > 1 ? 'Both hands seen' : 'One hand seen';
}
