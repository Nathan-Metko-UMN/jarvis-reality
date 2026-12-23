/** The measuring part of the 3D calibration: does the head hold still, and which way does the camera see it move? */
import { clamp } from '../core/math';

/** Eyes in world units (10 cm), before Settings.headFlip. */
export interface HeadSample { present: boolean; x: number; y: number; /** distance from the screen */ z: number }

/** Seconds of sitting still that make a good straight-on position. */
export const STILL_FOR = 1.4;
/** Drift that still counts as sitting still; a head that breathes and nods a little moves less. */
const DRIFT = 0.28;

export class Stillness {
  private t = 0; private x = NaN; private y = 0; private z = 0;
  /** 0..1, 1 = still for long enough */
  update(dt: number, s: HeadSample): number {
    if (!s.present) { this.t = 0; this.x = NaN; return 0; }
    if (this.x !== this.x || Math.hypot(s.x - this.x, s.y - this.y) > DRIFT || Math.abs(s.z - this.z) > 2 * DRIFT) { this.x = s.x; this.y = s.y; this.z = s.z; this.t = 0; }
    return clamp((this.t += dt) / STILL_FOR);
  }
}

export type Way = 'left' | 'right';
/** seen: which way the camera saw the head go. '' = it hardly moved. */
export interface Move { asked: Way; seen: Way | ''; distance: number; seconds: number }
/** Units away from the middle that count as a lean, and past the middle after leaning the other way before. */
const LEAN = 0.4, LEAN_BACK = 0.25, HOLD = 0.08;
export const MOVE_LIMIT = 7;

/** One "move your head to the ...", measured from where the user sits. `last`: the side the head was seen on before; it often is still there. */
export class HeadMove {
  progress = 0; result: Move | null = null;
  private t = 0; private beyond = 0;
  constructor(readonly asked: Way, private readonly middle: number, private readonly last: Way | '' = '') {}
  update(dt: number, s: HeadSample): Move | null {
    if (this.result || !s.present) return this.result;
    this.t += dt;
    const x = s.x - this.middle, there = this.last ? Math.max(0, this.last === 'left' ? x : -x) : Math.abs(x), need = this.last ? LEAN_BACK : LEAN;
    this.beyond = there > need ? this.beyond + dt : 0; this.progress = clamp(there / need);
    const seen = this.beyond > HOLD;
    if (seen || this.t > MOVE_LIMIT) this.result = { asked: this.asked, seen: !seen ? '' : x > 0 ? 'right' : 'left', distance: Math.abs(x), seconds: this.t };
    return this.result;
  }
}

export type Depth = 'near' | 'far';
/** Units to come closer, and to go back again from there: 7 cm, little enough for a chair with a back. */
export const DEPTH_LEAN = 0.7;
/** One "lean closer" or "lean back". Distance is less steady than left and right, so it takes a little longer to believe. */
export class DepthMove {
  progress = 0; result: { asked: Depth; seen: boolean; distance: number; seconds: number } | null = null;
  private t = 0; private beyond = 0; private turn: number;
  /** `from`: where the head is now, in units from the screen */
  constructor(readonly asked: Depth, from: number) { this.turn = from; }
  update(dt: number, s: HeadSample) {
    if (this.result || !s.present) return this.result;
    this.t += dt;
    const way = this.asked === 'near' ? -1 : 1;
    if ((s.z - this.turn) * way < 0) this.turn = s.z; // still on its way in the other direction
    const gone = (s.z - this.turn) * way;
    this.progress = clamp(gone / DEPTH_LEAN); this.beyond = gone > DEPTH_LEAN ? this.beyond + dt : 0;
    const seen = this.beyond > 0.15;
    if (seen || this.t > MOVE_LIMIT) this.result = { asked: this.asked, seen, distance: gone, seconds: this.t };
    return this.result;
  }
}

/** The view angle with which a distance measured as `shown` becomes `real`: distances are in proportion to the focal length. */
export const FOV_MIN = 40, FOV_MAX = 120;
export function fovFor(fovDeg: number, shown: number, real: number): number {
  return clamp((Math.atan(Math.tan((fovDeg * Math.PI) / 360) * (shown / real)) * 360) / Math.PI, FOV_MIN, FOV_MAX);
}

/** What the moves so far say. 'again': one more move is needed to be sure of it. */
export function judge(moves: readonly Move[]): 'more' | 'again' | 'straight' | 'mirrored' | 'unclear' {
  if (moves.some(m => !m.seen)) return 'unclear';
  if (moves.length < 2) return 'more';
  const wrong = moves.filter(m => m.seen !== m.asked).length;
  if (!wrong) return 'straight';
  // Left and right are easily mixed up, and this answer turns the hands around as well: it has to be seen three times.
  return wrong < moves.length ? 'unclear' : moves.length > 2 ? 'mirrored' : 'again';
}

/** Later than this (ms) the room seems to swim after the head, or even to go the wrong way. Only used when the tracker does not say so itself. */
export const TOO_LATE = 200;

/** The head as the tracker measures it (tracking/headTracker.ts), before the 3D effect smooths, turns around or fades it. */
export interface HeadSense {
  readonly seen: boolean;
  /** Eye position from the camera's place, units of 10 cm. */
  readonly absolute: { x: number; y: number; z: number };
  /** ms from the head's movement to the picture that follows it. */
  readonly lagMs: number;
  /** face results per second */
  readonly fps: number;
  /** 0..1, how much of the effect is shown: 0 while it would come too late to look right. */
  readonly strength: number;
}
