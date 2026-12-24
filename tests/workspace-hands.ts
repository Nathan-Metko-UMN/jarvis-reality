/** Synthetic hands for the workspace tests and the dev page. */
import { Euler, Quaternion } from 'three';
import type { FrameContext, GestureName, HandState, PinchState, ScreenInfo, Side, TrackingFrame } from '../src/core/types';
import { DEFAULT_SETTINGS } from '../src/core/settings';

const pinch = (): PinchState => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 9 });
export function makeHand(side: Side): HandState {
  return {
    side, present: false, appeared: false, vanished: false, seen: { at: -1, x: 0, y: 0, distance: 0.5, scale: 6 }, confidence: 1,
    points: Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 })), palm: { x: 0, y: 0, z: -3.5 }, velocity: { x: 0, y: 0, z: 0 }, pinchPoint: { x: 0, y: 0, z: -3.5 },
    cursor: { x: 0.5, y: 0.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0, curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0],
    spread: 0.5, openness: 0.7, pinch: [pinch(), pinch(), pinch(), pinch()], gesture: 'none', gestureHeld: 0,
  };
}

/** Drives one HandState the way the tracker would: set intentions, then step(dt). */
export class FakeHand {
  readonly state: HandState;
  private want = { present: false, pinch: false, gesture: 'none' as GestureName };
  private readonly pos = { x: 0, y: 0, z: -3.5 };
  /** thumb to index tip in palm lengths; null = whatever fits the pinch */
  private gap: number | null = null; private wide: number | null = null;
  constructor(side: Side) { this.state = makeHand(side); }
  show(v = true) { this.want.present = v; return this; }
  at(x: number, y: number, z = -3.5) { this.pos.x = x; this.pos.y = y; this.pos.z = z; return this; }
  move(x: number, y: number, z = 0) { return this.at(this.pos.x + x, this.pos.y + y, this.pos.z + z); }
  rotate(x: number, y: number, z: number) { const q = new Quaternion().setFromEuler(new Euler(x, y, z)); Object.assign(this.state.rotation, { x: q.x, y: q.y, z: q.z, w: q.w }); this.state.roll = z; return this; }
  pinch(v = true) { this.want.pinch = v; return this; }
  fingers(gap: number | null, openness: number | null = null) { this.gap = gap; this.wide = openness; return this; }
  gesture(g: GestureName) { this.want.gesture = g; return this; }
  step(dt: number) {
    const s = this.state, w = this.want;
    s.appeared = w.present && !s.present; s.vanished = !w.present && s.present; s.present = w.present;
    if (s.present) {
      for (const k of ['x', 'y', 'z'] as const) { s.velocity[k] = s.appeared ? 0 : (this.pos[k] - s.pinchPoint[k]) / dt; s.pinchPoint[k] = this.pos[k]; s.palm[k] = this.pos[k]; }
      s.palm.y -= 0.12;
      const [wrist, thumb, index, knuckle] = [s.points[0], s.points[4], s.points[8], s.points[9]], g = (this.gap ?? (w.pinch ? 0.15 : 0.9)) * 0.9;
      Object.assign(wrist, s.palm); Object.assign(knuckle, s.palm); wrist.y -= 0.45; knuckle.y += 0.45;
      Object.assign(thumb, s.pinchPoint); Object.assign(index, s.pinchPoint); thumb.x -= g / 2; index.x += g / 2;
      if (s.gesture !== w.gesture) { s.gesture = w.gesture; s.gestureHeld = 0; } else s.gestureHeld += dt;
      s.openness = this.wide ?? (w.gesture === 'fist' ? 0 : w.gesture === 'open' ? 1 : w.pinch ? 0.4 : 0.6);
      s.cursor.x = 0.5 + s.pinchPoint.x / 5; s.cursor.y = 0.5 - s.pinchPoint.y / 3;
    }
    const p = s.pinch[0], down = w.pinch;
    p.pressed = down && !p.down; p.released = !down && p.down; p.heldFor = p.down === down ? p.heldFor + dt : 0;
    p.down = down; p.strength = down ? 1 : 0.2;
  }
}

export const SCREEN: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: 1600, pxHeight: 900 };

export class FakeUser {
  readonly left = new FakeHand('left');
  readonly right = new FakeHand('right');
  readonly eye = { x: 0, y: 0, z: 6 };
  readonly capture = { left: false, right: false };
  time = 0;
  step(dt = 1 / 60) { this.left.step(dt); this.right.step(dt); this.time += dt; }
  get hands() { return { left: this.left.state, right: this.right.state }; }
  context(dt: number, screen: ScreenInfo = SCREEN): FrameContext {
    const arm = () => ({ present: false, extension: 0, raise: 0, elbow: 0, joints: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] as TrackingFrame['arms']['left']['joints'] });
    return {
      dt, time: this.time, settings: DEFAULT_SETTINGS, screen, uiCapture: this.capture, view: 'room', video: null,
      tracking: {
        timestamp: this.time * 1000, frameId: 0, hands: this.hands, arms: { left: arm(), right: arm() },
        head: { present: true, eye: this.eye, yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, smile: 0, browRaise: 0, blink: false },
      },
      audio: { bands: new Float32Array(64), waveform: new Float32Array(512), level: 0, bass: 0, mid: 0, treble: 0, beatPhase: 0, barPhase: 0, beat: false },
    };
  }
}
