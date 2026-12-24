/** Everything between raw model output and TrackingFrame. No DOM, no worker: the camera, the simulator and the tests all drive this. */
import { clamp } from '../core/math';
import { coverSize } from '../core/projection';
import { DEFAULT_SETTINGS } from '../core/settings';
import type { ScreenInfo, Settings, Side, TrackingFrame, ViewName } from '../core/types';
import { ArmChannel, type WristHint } from './armTracker';
import { GRACE_MS, HandChannel, toAimAndLocal, type HandSample } from './handChannel';
import { HandMapper, handDistance } from './handMapping';
import { HeadChannel } from './headTracker';
import { HandAssigner, type Detection } from './identity';
import { PALM_POINTS } from './handGeometry';
import { unmirrorFace, unmirrorHand, unmirrorPose } from './mirror';
import type { RawFace, RawHand, RawPose } from './protocol';
import { Reach } from './reach';

const SIDES: readonly Side[] = ['left', 'right'];
/** Metres from the camera. Hands further away belong to somebody in the background. */
const MAX_DISTANCE = 1.2;
/** How long a hand may go missing while it holds something or is close to the other one, and while both are true. */
const HOLD_MS = 420, HIDDEN_MS = 2500;

export class TrackingCore {
  readonly hands: Record<Side, HandChannel>;
  readonly arms: Record<Side, ArmChannel>;
  readonly head: HeadChannel;
  readonly frame: TrackingFrame;
  settings: Readonly<Settings> = DEFAULT_SETTINGS;
  screen: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 };
  private viewName: ViewName = 'room';
  private readonly assigner = new HandAssigner();
  private readonly mapper = new HandMapper();
  /** What a movement of the hand means on the screen, learned from the picture. */
  readonly reach = new Reach();
  private readonly wrists: Record<Side, WristHint> = { left: { x: 0, y: 0, distance: 0, t: -1e9 }, right: { x: 0, y: 0, distance: 0, t: -1e9 } };
  private readonly aim = new Float64Array(3);
  private readonly local = new Float64Array(63);
  private readonly simulated: HandSample = { aim: this.aim, local: this.local, shape: this.local, place(x, y, z, out, at) { out[at] = x; out[at + 1] = y; out[at + 2] = z; } };
  /** When the hands were last seen over each other: the one behind is not reported until they part. */
  private overlap = -1e9;
  private lastHandsAt = -1;
  private handInterval = 33;
  private headDistance = 0.6;
  /** Hands of somebody in the background are taking up the two places the model has. */
  strangers = false;
  /** The hand model is being exchanged: until then a missing result says nothing about the hands. */
  patientUntil = -1;

  constructor(private readonly direct: boolean) {
    this.hands = { left: new HandChannel('left', { direct }), right: new HandChannel('right', { direct }) };
    this.arms = { left: new ArmChannel('left', direct), right: new ArmChannel('right', direct) };
    this.head = new HeadChannel(direct);
    this.frame = {
      timestamp: 0, frameId: 0,
      hands: { left: this.hands.left.state, right: this.hands.right.state },
      arms: { left: this.arms.left.state, right: this.arms.right.state },
      head: this.head.state,
    };
    this.configure(this.settings, this.screen);
  }

  configure(s: Readonly<Settings>, screen: ScreenInfo) {
    this.settings = s;
    this.screen = screen;
    // The simulator is given the same object and knows no camera.
    if (!this.direct) screen.zoom = this.reach.zoom;
    for (const h of SIDES) this.hands[h].configure(s.smoothing, this.view);
    this.head.configure(s, screen);
  }

  get view() { return this.viewName; }
  set view(v: ViewName) {
    if (v === this.viewName) return;
    this.viewName = v; this.head.anew();
    this.configure(this.settings, this.screen);
  }

  /** t: capture time, now: arrival time, both performance.now() ms */
  pushHands(all: readonly RawHand[], width: number, height: number, t: number, now: number) {
    if (this.settings.cameraMirrored) all = all.map(unmirrorHand);
    if (this.lastHandsAt >= 0) this.handInterval += (Math.min(500, now - this.lastHandsAt) - this.handInterval) * 0.15;
    this.lastHandsAt = now;
    this.frame.timestamp = t;
    this.frame.frameId++;
    // The detector runs with low thresholds so it does not miss hands; what it cannot even tell apart is noise.
    const far = all.map((h) => handDistance(h, width, height, this.settings.cameraFov));
    const near = all.filter((h, i) => far[i] < MAX_DISTANCE && !all.some((o, k) => k !== i && far[i] > far[k] * 1.25 && inside(h, o)));
    // Not for a hand inside another: looking again could keep the false one and lose the real one.
    this.strangers = all.length === 2 && far.some((d) => d >= MAX_DISTANCE);
    const raw = near.filter((h) => h.score >= 0.6);
    const ratio = height / width;
    const detections: Detection[] = raw.map((h) => {
      let x = 0, y = 0, size = 0;
      for (const i of PALM_POINTS) { x += h.image[i * 3] / 5; y += (h.image[i * 3 + 1] * ratio) / 5; }
      for (let i = 0; i < 21; i++) size = Math.max(size, Math.hypot(h.image[i * 3] - x, h.image[i * 3 + 1] * ratio - y));
      const w = h.world, far = (a: number, b: number) => Math.hypot(w[a * 3] - w[b * 3], w[a * 3 + 1] - w[b * 3 + 1], w[a * 3 + 2] - w[b * 3 + 2]);
      return { x, y, size: size * 2, label: h.label, score: h.score, gap: far(4, 8) / (far(0, 9) || 1) };
    });
    const chosen = this.assigner.assign(detections, t);
    const l = detections[chosen.left], r = detections[chosen.right];
    const apart = l && r ? Math.hypot(l.x - r.x, l.y - r.y) / (l.size + r.size) : 9, touching = apart < 0.4;
    if (apart < 0.6) this.overlap = now;
    const across = 2 * Math.tan((this.settings.cameraFov * Math.PI) / 360), busy = this.hands.left.holding || this.hands.right.holding;
    for (const side of SIDES) {
      const h = raw[chosen[side]];
      if (!h) continue;
      this.reach.hand(side, clamp(handDistance(h, width, height, this.settings.cameraFov), 0.12, 2), across, ratio, busy, t);
      this.mapper.map(h, side, width, height, this.settings.cameraFov, this.settings.reach, this.screen, this.view, this.reach);
      this.hands[side].push(this.mapper, this.view, h.score, t, now, touching ? 0.4 : atBorder(h) ? 0.12 : 0.03);
      const d = detections[chosen[side]], z = this.mapper.distance, wide = across * z, { seen } = this.hands[side].state;
      seen.at = t; seen.x = (0.5 - d.x) * wide; seen.y = (0.5 * ratio - d.y) * wide; seen.distance = z; seen.u = 1 - d.x; seen.v = d.y / ratio;
      seen.span = this.reach.span;
      seen.scale = this.view === 'ar' ? coverSize(width, height, this.screen).width / this.reach.span : (this.screen.width * this.settings.reach) / this.reach.across;
      const w = this.wrists[side];
      w.x = h.image[0]; w.y = h.image[1]; w.distance = this.mapper.distance; w.t = t;
    }
  }
  /** Simulator entry: 21 world points of a hand whose side is known. */
  pushWorldHand(side: Side, world: ArrayLike<number>, now: number) {
    toAimAndLocal(world, this.aim, this.local);
    this.hands[side].push(this.simulated, 'room', 1, now, now);
    // The whole screen is half a metre wide for it.
    const { seen } = this.hands[side].state, k = 0.5 / this.screen.width;
    seen.at = now; seen.x = this.aim[0] * k; seen.y = this.aim[1] * k; seen.scale = 1 / k;
  }
  pushFace(f: RawFace | null, width: number, height: number, t: number) {
    if (f && this.settings.cameraMirrored) f = unmirrorFace(f);
    this.head.pushFace(f, width, height, this.settings.cameraFov, t);
    if (f) {
      const eye = this.head.measuredDistance;
      if (eye > 0) {
        this.headDistance = eye / 10;
        this.reach.face((f.image[1] + f.image[3] + f.image[5] + f.image[7]) / 4, this.headDistance, 2 * Math.tan((this.settings.cameraFov * Math.PI) / 360), height / width, this.hands.left.holding || this.hands.right.holding);
      }
    }
  }
  pushPose(p: RawPose | null, width: number, height: number, t: number) {
    if (p && this.settings.cameraMirrored) p = unmirrorPose(p);
    for (const s of SIDES) {
      const w = this.wrists[s];
      this.arms[s].pushPose(p, width, height, t - w.t < 150 ? w : null, this.headDistance);
    }
  }

  update(dt: number, now: number) {
    this.reach.update(dt, this.hands.left.holding || this.hands.right.holding, this.hands.left.state.present || this.hands.right.state.present);
    this.screen.zoom = this.reach.zoom;
    this.head.update(dt, now);
    // On a slow machine results are sparse; do not mistake the gap between them for a lost hand.
    const grace = now < this.patientUntil ? 1500 : Math.max(GRACE_MS, this.handInterval * 2.5);
    for (const s of SIDES) {
      // The model loses hands in fast moves and behind the other hand. What they hold must not fall because of that.
      const near = now - this.overlap < HIDDEN_MS, wait = Math.max(grace, this.hands[s].holding ? (near ? HIDDEN_MS : HOLD_MS) : near ? HOLD_MS : 0);
      this.hands[s].update(dt, now, wait, this.screen, this.head.state.eye, this.viewName === 'ar' ? 0 : this.settings.parallax, this.head.seat);
      this.arms[s].update(dt);
    }
  }

  /** Camera stopped or changed: everything disappears at the next update, with proper release edges. */
  clear() {
    for (const s of SIDES) { this.hands[s].drop(); this.arms[s].reset(); this.wrists[s].t = -1e9; }
    this.head.reset();
    this.assigner.reset();
    this.lastHandsAt = -1; this.overlap = -1e9;
    this.strangers = false;
    this.handInterval = 33;
  }
}

/** Nearly all of `a` lies within the box around `b`. With one hand in view the model likes to see a second, smaller
 *  hand in its thumb. */
function inside(a: RawHand, b: RawHand): boolean {
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0, n = 0;
  for (let i = 0; i < 21; i++) {
    const x = b.image[i * 3], y = b.image[i * 3 + 1];
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const mx = (x1 - x0) * 0.08, my = (y1 - y0) * 0.08;
  for (let i = 0; i < 21; i++) {
    const x = a.image[i * 3], y = a.image[i * 3 + 1];
    if (x > x0 - mx && x < x1 + mx && y > y0 - my && y < y1 + my) n++;
  }
  return n >= 18;
}

/** Thumb, index or middle finger leave the picture. */
function atBorder(h: RawHand): boolean {
  for (const i of [4, 8, 12]) if (h.image[i * 3] < 0.01 || h.image[i * 3] > 0.99 || h.image[i * 3 + 1] < 0.01 || h.image[i * 3 + 1] > 0.99) return true;
  return false;
}
