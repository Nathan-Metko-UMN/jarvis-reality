/** Raw camera landmarks -> screen aim, depth and a metric, undistorted hand shape in world axes. */
import { clamp } from '../core/math';
import { HAND_Z_MAX, HAND_Z_MIN, HAND_Z_NEUTRAL } from '../core/projection';
import type { ScreenInfo } from '../core/types';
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

/** Distance along the camera axis in metres, by least squares over all 21 points: the translation that makes the
 *  metric hand project onto the image points. Uses whichever extent is visible, so a hand turned edge-on still works. */
export function handDistance(h: RawHand, width: number, height: number, fovDeg: number, scale = 1): number {
  const f = width / 2 / Math.tan((fovDeg * Math.PI) / 360), n = 21;
  let su = 0, sv = 0, sru = 0, srv = 0, c = 0, d = 0;
  for (let i = 0; i < n; i++) {
    const u = (h.image[i * 3] - 0.5) * width, v = (h.image[i * 3 + 1] - 0.5) * height;
    const Z = h.world[i * 3 + 2] * scale, ru = u * Z - f * h.world[i * 3] * scale, rv = v * Z - f * h.world[i * 3 + 1] * scale;
    su += u; sv += v; sru += ru; srv += rv;
    c += u * ru + v * rv; d += u * u + v * v;
  }
  const den = d - (su * su + sv * sv) / n;
  return den > 1e-6 ? ((su * sru + sv * srv) / n - c) / den : 0.5;
}

export class HandMapper {
  /** palm (sx, sy) on the screen plane, z in the world */
  readonly aim = new Float64Array(3);
  /** 21 offsets from the palm centre, world axes and units */
  readonly local = new Float64Array(63);
  distance = 0.475;

  map(h: RawHand, width: number, height: number, fovDeg: number, reach: number, screen: ScreenInfo) {
    // The model's hand size wobbles from frame to frame and says little about the real hand, so fix it.
    const size = palmSize(h.world) || REAL_PALM, k = PALM_SIZE / size;
    this.distance = clamp(handDistance(h, width, height, fovDeg, REAL_PALM / size), 0.12, 2);
    let px = 0, py = 0, x = 0, y = 0, z = 0;
    for (const i of PALM_POINTS) {
      px += h.image[i * 3] / 5; py += h.image[i * 3 + 1] / 5;
      x += h.world[i * 3] / 5; y += h.world[i * 3 + 1] / 5; z += h.world[i * 3 + 2] / 5;
    }
    this.aim[0] = clamp(((0.5 - px) / REGION_X) * reach, -0.95, 0.95) * screen.width;
    this.aim[1] = clamp(((CENTRE_Y - py) / REGION_Y) * reach, -1.05, 1.05) * screen.height - AIM_LIFT;
    this.aim[2] = clamp(HAND_Z_NEUTRAL + (this.distance * 10 - Z_NEUTRAL_DIST) * Z_GAIN, HAND_Z_MIN, HAND_Z_MAX);
    // Camera axes (x right, y down, z away from the camera) -> mirrored world: a proper rotation, chirality is kept.
    for (let i = 0; i < 21; i++) {
      this.local[i * 3] = -(h.world[i * 3] - x) * k;
      this.local[i * 3 + 1] = -(h.world[i * 3 + 1] - y) * k;
      this.local[i * 3 + 2] = (h.world[i * 3 + 2] - z) * k;
    }
  }
}
