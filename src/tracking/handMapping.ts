/** Raw camera landmarks -> screen aim, depth and a metric, undistorted hand shape in world axes. */
import { clamp } from '../core/math';
import { coverSize, HAND_Z_MAX, HAND_Z_MIN, HAND_Z_NEUTRAL, imageToScreen, NEUTRAL_EYE } from '../core/projection';
import type { ScreenInfo, ViewName } from '../core/types';
import { palmSize, PALM_POINTS, PALM_SIZE } from './handGeometry';
import type { RawHand } from './protocol';

/** Fraction of the camera image that spans the whole screen at reach = 1. */
const REGION_X = 0.66, REGION_Y = 0.58;
/** Palm height in the image (from the top) that means "middle of the screen". */
const CENTRE_Y = 0.54;
/** People aim with thumb and index, which sit this far above the palm centre on the screen plane (0.17 pinched, 0.4 open). */
const AIM_LIFT = 0.25;
/** Real distance from the camera (units of 10 cm) that maps to HAND_Z_NEUTRAL, and world units per real unit. */
const Z_NEUTRAL_DIST = 4.75, Z_GAIN = 1.8;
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
  /** 21 offsets from the palm centre, world axes and units */
  readonly local = new Float64Array(63);
  /** What gets drawn. 'room': same as `local`. 'ar': x and y are offsets on the screen plane instead, so that every
   *  point lands exactly on its place in the camera picture; z stays a world offset. */
  readonly shape = new Float64Array(63);
  distance = 0.475;

  map(h: RawHand, width: number, height: number, fovDeg: number, reach: number, screen: ScreenInfo, view: ViewName) {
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
    }
    // Camera axes (x right, y down, z away from the camera) -> mirrored world: a proper rotation, chirality is kept.
    for (let i = 0; i < 21; i++) {
      this.local[i * 3] = -(h.world[i * 3] - x) * k;
      this.local[i * 3 + 1] = -(h.world[i * 3 + 1] - y) * k;
      this.local[i * 3 + 2] = (h.world[i * 3 + 2] - z) * k;
    }
    if (view === 'room') { this.shape.set(this.local); return; }
    const cover = coverSize(width, height, screen);
    // Screen units per metre at the hand, times what the point's depth behind the glass adds.
    const depth = (cover.width / (2 * Math.tan((fovDeg * Math.PI) / 360)) / this.distance) * ((NEUTRAL_EYE.z - this.aim[2]) / NEUTRAL_EYE.z);
    for (let i = 0; i < 21; i++) {
      this.shape[i * 3] = (px - h.image[i * 3]) * cover.width;
      this.shape[i * 3 + 1] = (py - h.image[i * 3 + 1]) * cover.height;
      this.shape[i * 3 + 2] = (h.world[i * 3 + 2] - z) * depth;
    }
  }
}
