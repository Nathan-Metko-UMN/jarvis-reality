/**
 * Raw camera landmarks -> screen aim, depth and a metric, undistorted hand shape in world axes.
 *
 * The camera looks at the user: its x runs to the user's LEFT, its y down, its z away from the screen. So
 *   real space = (-x, -y, +z), a proper rotation. The ROOM view shows exactly that: what is on the screen is the user's own
 *     hand reaching in. Toward the camera is deeper (-z), and every turn has the direction the user feels.
 *   The AR view shows a MIRROR: real space with z reversed, S = diag(1, 1, -1). Toward the camera is nearer to the viewer (+z),
 *     as the growing hand in the picture says. Turns become S R S: roll stays, yaw and pitch reverse, as in any mirror.
 * Recognition always works on the real hand (`local`), because a mirrored right hand would look like a left one.
 */
import { clamp, invLerp } from '../core/math';
import { coverSize, HAND_Z_MAX, HAND_Z_MIN, HAND_Z_NEUTRAL, imageToScreen, NEUTRAL_EYE } from '../core/projection';
import type { Quat, ScreenInfo, Side, ViewName } from '../core/types';
import { createFeatures, measure, palmSize, PALM_POINTS, PALM_SIZE } from './handGeometry';
import { fitPalm, mulQuat } from './palmFit';
import type { RawHand } from './protocol';

/** Fraction of the camera image that spans the whole screen at reach = 1. */
const REGION_X = 0.66, REGION_Y = 0.58;
/** Palm height in the image (from the top) that means "middle of the screen". */
const CENTRE_Y = 0.54;
/** People aim with thumb and index, which sit this far above the palm centre on the screen plane (0.17 pinched, 0.4 open). */
const AIM_LIFT = 0.25;
/** Real distance from the camera (units of 10 cm) that maps to HAND_Z_NEUTRAL, and world units per real unit. */
const Z_NEUTRAL_DIST = 4.75, Z_GAIN = 1.8;
/** In AR a held model has to grow exactly as the hand does, so its distance from the eye is proportional to the hand's from the camera. */
const Z_GAIN_AR = (NEUTRAL_EYE.z - HAND_Z_NEUTRAL) / Z_NEUTRAL_DIST;
/** Average adult palm size (wrist to knuckles) in metres. */
const REAL_PALM = 0.09;

/** The least-squares estimate reads this much short on average (measured against rendered hands at known distances). */
const FIT_BIAS = 0.9;

/**
 * Distance along the camera axis in metres: the geometric mean of two estimates whose errors are largely independent.
 * Neither relies on a single bone, so foreshortening does not read as moving away.
 *  1. palm size in the image landmarks, whose z shares the scale of x: a 3D length in pixels, free of rotation;
 *  2. the translation that best projects the metric hand onto all 21 image points.
 */
export function handDistance(h: RawHand, width: number, height: number, fovDeg: number): number {
  const f = width / 2 / Math.tan((fovDeg * Math.PI) / 360), n = 21, im = h.image, w = h.world;
  const px = (b: number) => Math.hypot((im[b * 3] - im[0]) * width, (im[b * 3 + 1] - im[1]) * height, (im[b * 3 + 2] - im[2]) * width);
  const bySize = (f * REAL_PALM) / Math.max(1, (px(5) + px(9) + px(17)) / 3);

  let su = 0, sv = 0, sru = 0, srv = 0, c = 0, d = 0;
  for (let i = 0; i < n; i++) {
    const u = (im[i * 3] - 0.5) * width, v = (im[i * 3 + 1] - 0.5) * height;
    const Z = w[i * 3 + 2], ru = u * Z - f * w[i * 3], rv = v * Z - f * w[i * 3 + 1];
    su += u; sv += v; sru += ru; srv += rv;
    c += u * ru + v * rv; d += u * u + v * v;
  }
  const byFit = ((su * sru + sv * srv) / n - c) / Math.max(1e-6, d - (su * su + sv * sv) / n) / FIT_BIAS;
  return Math.sqrt(bySize * clamp(byFit, bySize * 0.7, bySize * 1.4));
}

export class HandMapper {
  /** palm (sx, sy) on the screen plane, z in the world */
  readonly aim = new Float64Array(3);
  /** 21 offsets of the real hand from its palm centre, world axes and units. Never mirrored: for recognition. */
  readonly local = new Float64Array(63);
  /** What gets drawn. 'room': same as `local`. 'ar': x and y are offsets on the screen plane instead, so that every
   *  point lands exactly on its place in the camera picture; z stays a world offset, mirrored. */
  readonly shape = new Float64Array(63);
  /** Thumb tip to each fingertip in the picture / palm length. */
  readonly tips = new Float64Array(4);
  distance = 0.475;
  private view: ViewName = 'room';
  /** AR: units per metre of the real hand, screen units per metre one metre away, depth units per unit, where the palm is seen (metres at one metre). */
  private k = 1; private perMetre = 1; private sz = 1; private tx = 0; private ty = 0;
  private readonly flat = createFeatures();
  private readonly turn: Quat = { x: 0, y: 0, z: 0, w: 1 };

  map(h: RawHand, side: Side, width: number, height: number, fovDeg: number, reach: number, screen: ScreenInfo, view: ViewName) {
    // The model's hand size wobbles from frame to frame and says little about the real hand, so fix it.
    const size = palmSize(h.world) || REAL_PALM, k = PALM_SIZE / size;
    this.distance = clamp(handDistance(h, width, height, fovDeg), 0.12, 2);
    let px = 0, py = 0, x = 0, y = 0, z = 0;
    for (const i of PALM_POINTS) {
      px += h.image[i * 3] / 5; py += h.image[i * 3 + 1] / 5;
      x += h.world[i * 3] / 5; y += h.world[i * 3 + 1] / 5; z += h.world[i * 3 + 2] / 5;
    }
    this.aim[0] = clamp(((0.5 - px) / REGION_X) * reach, -0.95, 0.95) * screen.width;
    this.aim[1] = clamp(((CENTRE_Y - py) / REGION_Y) * reach, -1.05, 1.05) * screen.height - AIM_LIFT;
    this.aim[2] = clamp(HAND_Z_NEUTRAL + (this.distance * 10 - Z_NEUTRAL_DIST) * Z_GAIN, HAND_Z_MIN, HAND_Z_MAX);
    if (view === 'ar') {
      const cover = coverSize(width, height, screen), at = imageToScreen(px, py, cover);
      this.aim[0] = at.x; this.aim[1] = at.y;
      this.aim[2] = clamp(HAND_Z_NEUTRAL - (this.distance * 10 - Z_NEUTRAL_DIST) * Z_GAIN_AR, HAND_Z_MIN, HAND_Z_MAX);
    }
    for (let i = 0; i < 21; i++) {
      this.local[i * 3] = -(h.world[i * 3] - x) * k;
      this.local[i * 3 + 1] = -(h.world[i * 3 + 1] - y) * k;
      this.local[i * 3 + 2] = (h.world[i * 3 + 2] - z) * k;
    }
    this.straighten(h, side, width, height, fovDeg);
    const px3 = (b: number) => Math.hypot((h.image[b * 3] - h.image[0]) * width, (h.image[b * 3 + 1] - h.image[1]) * height, (h.image[b * 3 + 2] - h.image[2]) * width);
    const palm = Math.max(1, (px3(5) + px3(9) + px3(17)) / 3);
    for (let i = 0; i < 4; i++) this.tips[i] = Math.hypot((h.image[24 + i * 12] - h.image[12]) * width, (h.image[25 + i * 12] - h.image[13]) * height) / palm;
    this.view = view;
    if (view === 'room') { this.shape.set(this.local); return; }
    const cover = coverSize(width, height, screen);
    // Screen units per metre at the hand; depth behind the glass takes more of them to look right.
    const f = width / 2 / Math.tan((fovDeg * Math.PI) / 360);
    this.k = k; this.perMetre = (cover.width * f) / width;
    this.sz = (-(this.perMetre / this.distance / k) * (NEUTRAL_EYE.z - this.aim[2])) / NEUTRAL_EYE.z;
    this.tx = ((0.5 - px) * width) / f; this.ty = ((0.5 - py) * height) / f;
    for (let i = 0; i < 21; i++) {
      this.shape[i * 3] = (px - h.image[i * 3]) * cover.width;
      this.shape[i * 3 + 1] = (py - h.image[i * 3 + 1]) * cover.height;
      this.shape[i * 3 + 2] = this.local[i * 3 + 2] * this.sz;
    }
  }

  /** Where a point of the real hand, given like `local`, belongs in `shape`. */
  place(x: number, y: number, z: number, out: Float64Array, at: number) {
    if (this.view === 'room') { out[at] = x; out[at + 1] = y; out[at + 2] = z; return; }
    // Seen from the camera: whatever is nearer than the palm lies further out in the picture.
    const depth = Math.max(0.05, this.distance + z / this.k), to = this.perMetre / depth;
    out[at] = ((x - this.tx * z) / this.k) * to; out[at + 1] = ((y - this.ty * z) / this.k) * to; out[at + 2] = z * this.sz;
  }

  /** The fingers from the metric landmarks, but turned as the picture says (see palmFit.ts). */
  private straighten(h: RawHand, side: Side, width: number, height: number, fovDeg: number) {
    const { turn: q, local: p } = this, from = measure(p, side, this.flat).rotation;
    mulQuat(fitPalm(h, side, width, height, fovDeg, q), { x: -from.x, y: -from.y, z: -from.z, w: from.w }, q);
    // Where the two agree, half of each is steadier than either; where they do not, the picture is right.
    if (q.w < 0) { q.x = -q.x; q.y = -q.y; q.z = -q.z; q.w = -q.w; }
    const trust = 1 - 0.5 * invLerp(0.9, 0.45, 2 * Math.acos(Math.min(1, q.w)));
    q.x *= trust; q.y *= trust; q.z *= trust; q.w = 1 - (1 - q.w) * trust;
    const l = Math.hypot(q.x, q.y, q.z, q.w); q.x /= l; q.y /= l; q.z /= l; q.w /= l;
    for (let i = 0; i < 63; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
      p[i] = x + q.w * tx + q.y * tz - q.z * ty; p[i + 1] = y + q.w * ty + q.z * tx - q.x * tz; p[i + 2] = z + q.w * tz + q.x * ty - q.y * tx;
    }
  }
}
