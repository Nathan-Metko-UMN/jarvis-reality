/**
 * How far a hand has to move, whatever camera looks at it. Nobody tells the app how wide a camera sees: the same movement
 * crosses a third of one picture and two thirds of another. But every picture contains a ruler. The palm is 9 cm long, so the
 * picture is so many centimetres wide where the hand is; the angle of the lens cancels out of that. The room is steered in
 * those centimetres. How far away the hand is does depend on the lens, so only changes from its usual distance count.
 *
 * All of it changes slowly and never while a hand holds something: a mapping that follows the hand would swallow its movements.
 */
import { clamp } from '../core/math';
import type { Side } from '../core/types';

/** Metres of hand movement across the whole screen, and from top to bottom. */
const ACROSS = 0.58, UPDOWN = 0.29;
/** At most this share of the picture: the hand must not leave it before it reaches the edge of the screen. */
const SHARE_X = 0.66, SHARE_Y = 0.58;
/** The middle of the screen is this many metres below the eyes, as far as the picture reaches. Without a face: this share from the top. */
const BELOW = 0.09, CENTRE_Y = 0.54;
/** Hands are held at this share of the distance of the eyes. */
const BEFORE_FACE = 0.8;
/** Seconds of looking at hands until the first guess is replaced; after how many the picture is left alone while hands are up; and
 *  the shortest and longest time (s) in which changes arrive: what was seen for long is not given up for a hand that reaches out. */
const LEARN = 0.6, SETTLED = 3, QUICK = 0.2, SLOW = 60;
/** What the face said about the distance of the hands counts like this many seconds. */
const TRUST = 1.5;
/** Distance of a hand (m) at which depth has its natural scale, and how much of a different one is the lens and not the person. */
export const USUAL_DISTANCE = 0.475;
const LENS = 0.7;
/** In the camera view the picture shows this many metres where the hands are, or less. A difference below PLAY is left alone. */
const SHOWN = 0.76, CLOSEST = 1.6, PLAY = 0.12;

/** One hand: its usual distance as measured (the lens is in it), and for how many seconds it was seen. */
interface Usual { distance: number; seen: number; last: number }
const usual = (): Usual => ({ distance: USUAL_DISTANCE, seen: 0, last: -1 });

export class Reach {
  /** Metres across the picture at the distance of the hands. */
  span = 0.665;
  /** Where in the picture the middle of the screen is, from the top. */
  centre = CENTRE_Y;
  /** Enlargement of the camera view, see ScreenInfo.zoom. */
  zoom = 1; private zoomTo = 1;
  /** Each hand has its own: one may rest beside the keyboard while the other works. */
  private sides: Record<Side, Usual> = { left: usual(), right: usual() };
  /** a face has given a first guess; the height of its eyes in the picture; what the app assumed about lens and picture */
  private guessed = false; private faceV = -1; private wide = 0; private ratio = 0.5625;

  reset() { Object.assign(this, new Reach()); }
  copy(o: Reach) { Object.assign(this, o, { sides: { left: { ...o.sides.left }, right: { ...o.sides.right } } }); }
  private get seen() { return Math.max(this.sides.left.seen, this.sides.right.seen); }
  /** The usual distance of the hands, as measured. */
  get distance() { const { left: l, right: r } = this.sides, a = Math.min(l.seen, 20), b = Math.min(r.seen, 20); return a + b > 0 ? (l.distance * a + r.distance * b) / (a + b) : l.distance; }

  /** Another assumed lens measures other distances; the picture is as wide as before. */
  private lens(wide: number) {
    if (this.wide && wide !== this.wide) { this.sides.left.distance *= this.wide / wide; this.sides.right.distance *= this.wide / wide; }
    this.wide = wide;
  }
  /** Before any hand is up, the face says how wide the picture is. v: height of the eyes in the picture; metres: their distance as measured. */
  face(v: number, metres: number, wide: number, ratio: number, busy: boolean) {
    if (!(metres > 0.2)) return;
    this.lens(wide); this.ratio = ratio;
    if (!busy) this.faceV = this.faceV < 0 ? v : this.faceV + (v - this.faceV) * 0.02;
    if (!this.seen) {
      const { left, right } = this.sides, d = metres * BEFORE_FACE;
      left.distance = right.distance = this.guessed ? left.distance + (d - left.distance) * 0.1 : d;
      this.guessed = true; this.span = wide * left.distance;
    }
    this.place();
  }
  /** wide: metres across the picture one metre away, through the lens the app assumes. t: ms */
  hand(side: Side, metres: number, wide: number, ratio: number, busy: boolean, t: number) {
    this.lens(wide); this.ratio = ratio;
    const u = this.sides[side], dt = u.last < 0 ? 0.033 : clamp((t - u.last) / 1000, 0, 0.1); u.last = Math.max(u.last, t);
    if (busy && u.seen > LEARN) return;
    if (!u.seen && !this.guessed) u.distance = metres;
    u.seen += dt;
    u.distance += (metres - u.distance) * (1 - Math.exp(-dt / clamp((this.guessed ? TRUST : 0) + u.seen * 0.7, QUICK, SLOW)));
    this.span = wide * this.distance;
    this.place();
  }
  /** Once per frame. The picture must not swim, so it moves seldom and then quickly, and not under hands that are at work.
   *  busy: something is held. up: a hand is in view. */
  update(dt: number, busy: boolean, up = busy) {
    const want = clamp(this.span / SHOWN, 1, CLOSEST);
    if (!busy && (this.guessed || this.seen > LEARN) && !(up && this.seen > SETTLED) && Math.abs(want / this.zoomTo - 1) > PLAY) this.zoomTo = want;
    if (!busy) this.zoom += (this.zoomTo - this.zoom) * (1 - Math.exp(-dt / 0.25));
  }
  private place() {
    const tall = this.span * this.ratio, half = this.updown / tall / 2, room = Math.max(0, 0.5 - half - 0.08);
    this.centre = this.faceV < 0 ? CENTRE_Y : clamp(this.faceV + BELOW / tall, 0.5 - room, 0.5 + room);
  }
  /** metres for the whole width and height of the screen */
  get across() { return Math.min(ACROSS, SHARE_X * this.span); }
  get updown() { return Math.min(UPDOWN, SHARE_Y * this.span * this.ratio); }
  /** share of the picture that is the whole screen */
  get shareX() { return this.across / this.span; }
  get shareY() { return this.updown / (this.span * this.ratio); }
  /** The distance of a hand as it would be through the usual lens, held by somebody who sits as usual. */
  depth(side: Side, metres: number) { const u = this.sides[side].distance; return USUAL_DISTANCE + (metres - u) * (USUAL_DISTANCE / u) ** LENS; }
}
