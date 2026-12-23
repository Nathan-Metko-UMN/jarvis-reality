/** Everything between raw model output and TrackingFrame. No DOM, no worker: the camera, the simulator and the tests all drive this. */
import { DEFAULT_SETTINGS } from '../core/settings';
import type { ScreenInfo, Settings, Side, TrackingFrame } from '../core/types';
import { ArmChannel, type WristHint } from './armTracker';
import { GRACE_MS, HandChannel, toAimAndLocal } from './handChannel';
import { HandMapper } from './handMapping';
import { HeadChannel } from './headTracker';
import { HandAssigner, type Detection } from './identity';
import { PALM_POINTS } from './handGeometry';
import type { RawFace, RawHand, RawPose } from './protocol';

const SIDES: readonly Side[] = ['left', 'right'];

export class TrackingCore {
  readonly hands: Record<Side, HandChannel>;
  readonly arms: Record<Side, ArmChannel>;
  readonly head: HeadChannel;
  readonly frame: TrackingFrame;
  settings: Readonly<Settings> = DEFAULT_SETTINGS;
  screen: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 };
  private readonly assigner = new HandAssigner();
  private readonly mapper = new HandMapper();
  private readonly wrists: Record<Side, WristHint> = { left: { x: 0, y: 0, distance: 0, t: -1e9 }, right: { x: 0, y: 0, distance: 0, t: -1e9 } };
  private readonly aim = new Float64Array(3);
  private readonly local = new Float64Array(63);
  private lastHandsAt = -1;
  private handInterval = 33;
  private headDistance = 0.6;

  constructor(direct: boolean) {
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
    for (const h of SIDES) this.hands[h].configure(s.smoothing);
    this.head.configure(s.smoothing);
  }

  /** t: capture time, now: arrival time, both performance.now() ms */
  pushHands(raw: readonly RawHand[], width: number, height: number, t: number, now: number) {
    if (this.lastHandsAt >= 0) this.handInterval += (Math.min(500, now - this.lastHandsAt) - this.handInterval) * 0.15;
    this.lastHandsAt = now;
    this.frame.timestamp = t;
    this.frame.frameId++;
    const ratio = height / width;
    const detections: Detection[] = raw.map((h) => {
      let x = 0, y = 0, size = 0;
      for (const i of PALM_POINTS) { x += h.image[i * 3] / 5; y += (h.image[i * 3 + 1] * ratio) / 5; }
      for (let i = 0; i < 21; i++) size = Math.max(size, Math.hypot(h.image[i * 3] - x, h.image[i * 3 + 1] * ratio - y));
      return { x, y, size: size * 2, label: h.label, score: h.score };
    });
    const chosen = this.assigner.assign(detections, t);
    for (const side of SIDES) {
      const h = raw[chosen[side]];
      if (!h) continue;
      this.mapper.map(h, width, height, this.settings.cameraFov, this.settings.reach, this.screen);
      this.hands[side].push(this.mapper.aim, this.mapper.local, h.score, t, now);
      const w = this.wrists[side];
      w.x = h.image[0]; w.y = h.image[1]; w.distance = this.mapper.distance; w.t = t;
    }
  }
  /** Simulator entry: 21 world points of a hand whose side is known. */
  pushWorldHand(side: Side, world: ArrayLike<number>, now: number) {
    toAimAndLocal(world, this.aim, this.local);
    this.hands[side].push(this.aim, this.local, 1, now, now);
  }
  pushFace(f: RawFace | null, width: number, height: number, t: number) {
    this.head.pushFace(f, width, height, this.settings.cameraFov, this.screen, t);
    if (f) {
      const eye = this.head.measuredDistance;
      if (eye > 0) this.headDistance = eye / 10;
    }
  }
  pushPose(p: RawPose | null, width: number, height: number, t: number) {
    for (const s of SIDES) {
      const w = this.wrists[s];
      this.arms[s].pushPose(p, width, height, t - w.t < 150 ? w : null, this.headDistance);
    }
  }

  update(dt: number, now: number) {
    this.head.update(dt);
    // On a slow machine results are sparse; do not mistake the gap between them for a lost hand.
    const grace = Math.max(GRACE_MS, this.handInterval * 2.5);
    for (const s of SIDES) {
      this.hands[s].update(dt, now, grace, this.screen, this.head.state.eye, this.settings.parallax);
      this.arms[s].update(dt);
    }
  }

  /** Camera stopped or changed: everything disappears at the next update, with proper release edges. */
  clear() {
    for (const s of SIDES) { this.hands[s].drop(); this.arms[s].reset(); this.wrists[s].t = -1e9; }
    this.head.reset();
    this.assigner.reset();
    this.lastHandsAt = -1;
    this.handInterval = 33;
  }
}
