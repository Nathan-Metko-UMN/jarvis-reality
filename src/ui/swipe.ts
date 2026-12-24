/** Big, open-handed arm movements: they turn pages instead of working on whatever is under the hand. Judged from where the
 *  camera pictures showed the hand, in real metres: near and far away it is the same movement, and while a fast hand is too
 *  blurred to be found, the places before and after still tell. */
import { damp } from '../core/math';
import type { HandState, Side } from '../core/types';

export interface Swipe {
  /** side: one hand sideways. both: both hands sideways together. up: one hand upwards. */
  what: 'side' | 'both' | 'up';
  /** -1 = to the user's left, 1 = to the right; 0 for up */
  dir: -1 | 0 | 1;
  hand: Side;
  /** metres and seconds of the part that counted */
  travel: number; seconds: number;
}

/** Metres to cover: about half of what a forearm turning at the elbow does. */
export const SIDE = 0.25, BOTH = 0.14, UP = 0.18;
/** Mean speed over that way, m/s. Hands that talk, point or reach stay below it nearly always. */
const FAST = 0.95, RAISE = 0.8;
/** A longer way may be slower. */
const FAR = 0.37, EASY = 0.6;
/** seconds: the longest a swipe takes, and after which a hand that comes back is a new one. Big swipes end outside the picture. */
const LONGEST = 0.62, LOST = 1.2;
/** After a swipe the hand comes back: the other direction does not count for this long. */
const RETURN = 1.5, AGAIN = 0.4;
/** After pressing a control the hand may go anywhere. */
const ANY = 2;
/** Slow enough to be at rest, m/s. */
const REST = 0.4;
/** seconds after which a hand that was on its way to a control has got there */
const WAIT = 0.15;

/** Metres across the picture that leave room for a whole swipe. Where a camera shows less, less of a swipe is seen, and has to do. */
const ROOM = 0.66, LEAST = 0.68;
/** seconds and metres: a hand at rest that vanished in a blur and turns up this far away so soon has swiped */
const BLUR = 0.75, LEAP = 0.27;

/** t: seconds, when the picture was taken */
interface Sample { t: number; x: number; y: number; open: boolean; /** tangent of the angle off the middle of the picture; most cameras see 0.7 */ edge: number }
interface Stroke { d: number; across: number; seconds: number; open: boolean; from: number }
const NONE: Stroke = { d: 0, across: 0, seconds: 0, open: false, from: 0 };

class Track {
  readonly samples: Sample[] = [];
  /** seconds since the fingers last held something */
  free = 9; private depth = 0; private unseen = 0;
  /** when it last moved more than a little, on the clock given to push() */
  lastMove = -9;
  /** How much of a swipe this camera shows, 1 = all that is needed. */
  room = 1;
  clear() { this.samples.length = 0; }
  /** true when there is a new picture of the hand */
  push(h: HandState, dt: number, now: number): boolean {
    const a = this.samples, t = h.seen.at / 1000, last = a.length ? a[a.length - 1].t : -9;
    if (h.present) this.free = h.pinch[0].down || h.pinch[1].down || h.gesture === 'fist' ? 0 : this.free + dt; else this.free += dt;
    if (h.seen.at < 0) return false;
    // Of a hand that is gone only the last place counts, not how it left.
    if (t === last) { if ((this.unseen += dt) > LOST) a.splice(0, a.length - 1); return false; }
    this.unseen = 0;
    if (t < last || t - last > LOST) this.clear();
    this.room = Math.min(1, Math.max(LEAST, (h.seen.span ?? ROOM) / ROOM));
    const gap = Math.min(0.2, t - last), z = this.depth = a.length ? this.depth + (h.seen.distance - this.depth) * damp(3, gap) : h.seen.distance, k = z / h.seen.distance;
    a.push({ t, x: h.seen.x * k, y: h.seen.y * k, open: h.openness > 0.5 && this.free > 0, edge: Math.max(Math.abs(h.seen.x), Math.abs(h.seen.y) * 1.7) / h.seen.distance });
    while (a[0].t < t - 1.9) a.shift();
    if (this.speed > 0.3) this.lastMove = now;
    return true;
  }
  /** seconds between two pictures of the hand after which it was away, not only blurred; more when pictures are rare */
  get gone() { const a = this.samples; let least = 0.2; for (let i = 1; i < a.length; i++) least = Math.min(least, a[i].t - a[i - 1].t); return 0.2 + 2.5 * least; }
  get last() { const a = this.samples; return a.length ? a[a.length - 1].t : -9; }
  /** The longest fast way along one axis that ends at the last picture. */
  stroke(axis: 'x' | 'y', least = FAST): Stroke {
    const a = this.samples, n = a.length - 1;
    if (n < 1) return NONE;
    const end = a[n], tail = end.t - a[n - 1].t; let best = NONE, open = +end.open, count = 1;
    for (let i = n - 1; i >= 0 && end.t - a[i].t <= LONGEST; i--) {
      if (a[i + 1].t - a[i].t > this.gone) break; // see returned()
      count++; if (a[i].open) open++;
      const d = end[axis] - a[i][axis], took = end.t - a[i].t;
      // The hand may have set off just before the next picture and arrived just after the one before.
      const really = Math.max(took * 0.55, took - 0.45 * (a[i + 1].t - a[i].t + tail)), way = Math.abs(d);
      // What the first picture of a hand shows is the end of its way into view.
      if (a[i].t - a[0].t < 0.09) break;
      if (way > Math.abs(best.d) && way / really >= (least === FAST && way > FAR * this.room ? EASY : least)) best = { d, across: Math.abs(axis === 'x' ? end.y - a[i].y : end.x - a[i].x), seconds: took, open: open >= count * 0.5 || this.wasOpen(i), from: i };
    }
    return best;
  }
  /** Set off fast, out of the picture, and is back now: the same way, unless it came back somewhere else entirely. */
  returned(axis: 'x' | 'y'): Stroke {
    const a = this.samples, n = a.length - 1, was = a[n - 1];
    if (n < 4 || a[n].t - was.t <= this.gone) return NONE;
    let i = n - 2; while (i > 0 && a[i].t > was.t - 0.15) i--;
    const v = (was[axis] - a[i][axis]) / Math.max(0.03, was.t - a[i].t), d = a[n][axis] - a[i][axis], other = axis === 'x' ? 'y' : 'x';
    // Too fast to be seen leaving, it still shows at the border first when it comes back.
    const sure = v * Math.sign(d) > 0.2 || (v * Math.sign(d) > -0.05 && a[n].edge > 0.4 && Math.abs(d) > (axis === 'x' ? FAR : UP) * this.room)
      || (a[n].t - was.t < BLUR && Math.abs(d) > Math.max(LEAP * this.room, EASY * (a[n].t - was.t)) && this.settled(n - 1));
    return a[i].t - a[0].t >= 0.09 && sure ? { d, across: Math.abs(a[n][other] - a[i][other]), seconds: a[n].t - a[i].t, open: a[i].open || was.open || this.wasOpen(i), from: i } : NONE;
  }
  /** before it set off: what is made of a blurred hand says little */
  private wasOpen(i: number) {
    const a = this.samples; let n = 0, open = 0;
    for (let k = i; k >= 0 && a[k].t > a[i].t - 0.3; k--) { n++; if (a[k].open) open++; }
    return n > 1 && open > n * 0.6;
  }
  /** m/s over the last tenth of a second */
  get speed() {
    const a = this.samples, end = a[a.length - 1]; if (a.length < 2 || this.unseen > this.gone) return 0; // away is as good as at rest
    let i = a.length - 2; while (i > 0 && a[i].t > end.t - 0.1) i--;
    return Math.hypot(end.x - a[i].x, end.y - a[i].y) / Math.max(1e-3, end.t - a[i].t);
  }
  /** The hand had been in view and at rest before it set off: it did not just come up from the lap. */
  settled(from: number, least = 0.2, most = 0.05) {
    const a = this.samples, at = a[from]; let i = from; while (i > 0 && a[i].t > at.t - least && a[i].t - a[i - 1].t <= this.gone) i--;
    return at.t - a[i].t >= least && Math.hypot(at.x - a[i].x, at.y - a[i].y) < most;
  }
}

export class Swipes {
  private readonly tracks: Record<Side, Track> = { left: new Track(), right: new Track() };
  private t = 0; private fired = -9; private firedDir = 0;
  /** The hand that is at a control, or came from one: its way back is no swipe either. */
  private reach: Side | null = null; private ready = true;
  /** One hand has swiped. The other may be about to turn up having done the same, and this one may have been on its way to a button. */
  private pending: { swipe: Swipe; until: number; drop: number } | null = null;

  /** Forget what the hands did, e.g. while a dialog is open. */
  reset() { this.reach = null; this.tracks.left.clear(); this.tracks.right.clear(); this.ready = true; this.pending = null; }

  /** Once per frame. Returns a swipe on the frame on which it is complete. `up`: upward swipes count too. `over`: hands that point at a control. */
  update(hands: Record<Side, HandState>, dt: number, up: boolean, over: Readonly<Record<Side, boolean>> = { left: false, right: false }): Swipe | null {
    this.t += dt;
    const { left, right } = this.tracks, a = left.push(hands.left, dt, this.t), b = right.push(hands.right, dt, this.t);
    for (const s of ['left', 'right'] as const) if (over[s] && !this.tracks[s].free) this.arrived(s, ANY);
    // The way back begins when the hand leaves the control, however long it stayed.
    if (this.reach && (over[this.reach] || this.tracks[this.reach].free < 0.35)) this.fired = this.t;
    const since = this.t - this.fired;
    if (since > RETURN) this.reach = null;
    if (!this.ready) {
      if (since > AGAIN && left.speed < REST && right.speed < REST) { this.ready = true; left.clear(); right.clear(); }
      return null;
    }
    const { pending } = this;
    if (a || b) {
      // Fingers that hold something, or just did, are at work.
      if (Math.min(left.free, right.free) < 0.35) { if (pending) this.arrived(pending.swipe.hand, pending.swipe.dir); return null; }
      const way = (q: Track, fresh: boolean, axis: 'x' | 'y') => { const s = q.stroke(axis, axis === 'y' ? RAISE : FAST); return s.d || !fresh ? s : q.returned(axis); };
      const l = way(left, a, 'x'), r = way(right, b, 'x'), level = (q: Stroke) => q.open && q.across < 0.5 * Math.abs(q.d);
      const { room } = left.last > right.last ? left : right;
      const back = (d: number) => since < RETURN && (this.firedDir === ANY || Math.sign(d) === -this.firedDir);
      const hand: Side = Math.abs(l.d) > Math.abs(r.d) ? 'left' : 'right', [one, other] = hand === 'left' ? [l, r] : [r, l], rest = this.tracks[hand === 'left' ? 'right' : 'left'];
      const dir = Math.sign(one.d) as -1 | 1, made: Swipe = { what: 'side', dir, hand, travel: Math.abs(one.d), seconds: one.seconds };
      if (pending) {
        const o = pending.swipe.hand === 'left' ? r : l;
        if (o.d * pending.swipe.dir > BOTH * 0.8 * room) return this.fire({ ...pending.swipe, what: 'both' });
        if (o.d * pending.swipe.dir < -0.09) this.pending = null; // hands that part or meet do something else
      } else if (!back(one.d)) {
        if (l.d * r.d > 0 && Math.abs(other.d) > BOTH * room && level(l) && level(r)) return this.fire({ ...made, what: 'both' });
        if (Math.abs(one.d) > SIDE * room && level(one)) {
          const slow = rest.stroke('x', 0.25).d; // even a slower second hand means something
          if (slow * dir < -0.07) return null;
          // Hands that talk move both, and keep moving: a swipe sets off from rest, while the other hand rests or comes along.
          if (!this.tracks[hand].settled(one.from, 0.12, 0.07) || (slow * dir < 0.05 && this.t - rest.lastMove < 0.3)) return null;
          // The other hand is lost for a moment, or on its way along: give it time.
          const wait = this.tracks[hand].last - rest.last < 1 && (slow * dir > 0.05 || this.tracks[hand].last - rest.last > 0.04);
          this.pending = { swipe: made, until: this.t + (wait ? 0.22 : WAIT), drop: this.t + 0.7 };
        }
      }
      if (up && !this.pending && since > 1) for (const side of ['left', 'right'] as const) {
        const track = this.tracks[side], u = way(track, side === 'left' ? a : b, 'y'), rest = this.tracks[side === 'left' ? 'right' : 'left'], alone = track.last - rest.last > 0.6; // two hands in view are talking or at work
        if (u.d > UP * room && u.open && u.across < 0.4 * u.d && alone && track.settled(u.from, 0.25)) return this.fire({ what: 'up', dir: 0, hand: side, travel: u.d, seconds: u.seconds });
      }
    }
    if (this.pending && over[this.pending.swipe.hand]) {
      // It came to rest on a button: that was no swipe. A swipe that ends there goes away again soon.
      if (this.t > this.pending.drop) { this.arrived(this.pending.swipe.hand, this.pending.swipe.dir); left.clear(); right.clear(); }
    } else if (this.pending && this.t > this.pending.until) {
      const { swipe } = this.pending, one = this.tracks[swipe.hand], rest = this.tracks[swipe.hand === 'left' ? 'right' : 'left'];
      // It vanished as the first one set off and has not come back: gone the same way, out of the picture.
      const lost = one.last - rest.last;
      return this.fire(lost > swipe.seconds * 0.6 + 0.1 && lost < 1 && rest.stroke('y', 0.25).d > -0.07 ? { ...swipe, what: 'both' } : swipe);
    }
    return null;
  }
  private arrived(hand: Side, dir: number) { this.fired = this.t; this.firedDir = dir; this.reach = hand; this.pending = null; }
  private fire(s: Swipe): Swipe { this.reach = null; this.fired = this.t; this.firedDir = s.dir; this.ready = false; this.pending = null; return s; }
}
