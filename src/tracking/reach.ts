/**
 * How far a hand has to move, whatever camera looks at it. Nobody tells the app how wide a camera sees: the same movement
 * crosses a third of one picture and two thirds of another. But every picture contains a ruler. The palm is 9 cm long, so the
 * picture is so many centimetres wide where the hand is; the angle of the lens cancels out of that. The room is steered in
 * those centimetres. How far away the hand is does depend on the lens, so only changes from its usual distance count.
 *
 * All of it changes slowly and never while a hand holds something: a mapping that follows the hand would swallow its movements.
 */
import { clamp } from '../core/math';

/** Metres of hand movement across the whole screen, and from top to bottom. */
const ACROSS = 0.58, UPDOWN = 0.29;
/** At most this share of the picture: the hand must not leave it before it reaches the edge of the screen. */
const SHARE_X = 0.66, SHARE_Y = 0.58;
/** The middle of the screen is this many metres below the eyes, as far as the picture reaches. Without a face: this share from the top. */
const BELOW = 0.09, CENTRE_Y = 0.54;
/** Hands are held at this share of the distance of the eyes. */
const BEFORE_FACE = 0.8;
/** Seconds of looking at hands until the first guess is replaced, and in which later changes arrive. */
const LEARN = 0.6, FOLLOW = 7;
/** Distance of a hand (m) at which depth has its natural scale, and how much of a different one is the lens and not the person. */
export const USUAL_DISTANCE = 0.475;
const LENS = 0.7;
/** In the camera view the picture shows this many metres where the hands are, or less. A difference below PLAY is left alone. */
const SHOWN = 0.76, CLOSEST = 1.6, PLAY = 0.12;

export class Reach {
  /** Metres across the picture at the distance of the hands, and their usual distance as measured (the lens is in it). */
  span = 0.665; distance = USUAL_DISTANCE;
  /** Where in the picture the middle of the screen is, from the top. */
  centre = CENTRE_Y;
  /** Enlargement of the camera view, see ScreenInfo.zoom. */
  zoom = 1; private zoomTo = 1;
  /** seconds for which hands were seen, and whether a face has given a first guess */
  private seen = 0; private guessed = false; private last = -1; private faceV = -1; private ratio = 0.5625;

  reset() { this.span = 0.665; this.distance = USUAL_DISTANCE; this.centre = CENTRE_Y; this.zoom = this.zoomTo = 1; this.seen = 0; this.guessed = false; this.last = this.faceV = -1; }
  copy(o: Reach) { Object.assign(this, o); }

  /** Before any hand is up, the face says how wide the picture is. v: height of the eyes in the picture; metres: their distance as measured. */
  face(v: number, metres: number, wide: number, ratio: number, busy: boolean) {
    if (!(metres > 0.2)) return;
    this.ratio = ratio;
    this.faceV = this.faceV < 0 ? v : busy ? this.faceV : this.faceV + (v - this.faceV) * 0.02;
    if (!this.guessed && !this.seen) { this.guessed = true; this.distance = metres * BEFORE_FACE; this.span = wide * this.distance; }
    this.place();
  }
  /** wide: metres across the picture one metre away, through the lens the app assumes. t: ms */
  hand(metres: number, wide: number, ratio: number, busy: boolean, t: number) {
    const dt = this.last < 0 ? 0.033 : clamp((t - this.last) / 1000, 0, 0.1); this.last = Math.max(this.last, t); this.ratio = ratio;
    if (busy && this.seen > LEARN) return;
    if (!this.seen && !this.guessed) { this.distance = metres; this.span = wide * metres; }
    this.seen += dt;
    const k = 1 - Math.exp(-dt / (this.seen < LEARN ? 0.2 : FOLLOW));
    this.distance += (metres - this.distance) * k; this.span = wide * this.distance;
    this.place();
  }
  /** Once per frame. The picture must not swim, so it moves seldom and then quickly. */
  update(dt: number, busy: boolean) {
    const want = clamp(this.span / SHOWN, 1, CLOSEST);
    if (!busy && (this.guessed || this.seen > LEARN) && Math.abs(want / this.zoomTo - 1) > PLAY) this.zoomTo = want;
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
  depth(metres: number) { return USUAL_DISTANCE + (metres - this.distance) * (USUAL_DISTANCE / this.distance) ** LENS; }
}
