import { clamp, damp } from '../core/math';
import { effectiveEye, HAND_Z_MAX, HAND_Z_MIN, HAND_Z_NEUTRAL, NEUTRAL_EYE } from '../core/projection';
import type { ArmState, HeadState, ScreenInfo, Settings, Side, Tracker, TrackerStatus, Vec3 } from '../core/types';
import { TrackingCore } from './core';
import type { HeadReading } from './headTracker';
import { meetingPoint, synthesizeHand, type HandPose } from './handModel';

export interface SimTracker extends Tracker {
  /** see CameraTracker.head; never late */
  readonly head: Readonly<HeadReading>;
  /** Applied exactly at the next update(). null removes the hand (after the usual grace period). */
  setHand(side: Side, pose: HandPose | null): void;
  setHead(eye: Vec3 | null, extra?: Partial<HeadState>): void;
  setArm(side: Side, arm: Partial<ArmState> | null): void;
  /** Mouse fallback. Move = right hand, left button = index pinch, right button = fist, wheel = depth,
   *  Ctrl + move while a button is held = turn the hand on the spot, Shift = left hand too (pressed while a button is held it
   *  takes hold right beside the right one and mirrors every movement, otherwise it mirrors across the window),
   *  Alt + move = head. Returns the detach function. */
  attachMouse(el: HTMLElement): () => void;
}

/** Simulated hand behind the mouse: eased targets so pinches open and close like real ones. */
interface MouseState {
  x: number; y: number; z: number; pinch: boolean; fist: boolean; both: boolean; inside: boolean;
  /** How far each hand has closed; the left one closes only once it is there. */
  closed: Record<Side, { pinch: number; fist: number }>;
  /** Turned with Ctrl, and how far the mouse has run away from the hand meanwhile. */
  yaw: number; pitch: number; ox: number; oy: number;
  /** The left hand mirrors the right one through this point. */
  pivot: { x: number; y: number } | null;
}
/** Radians per pixel, and the first distance between the hands in window widths. */
const TURN = 0.008, APART = 0.08;
const ROLL = 0.12, PITCH = -0.25;


export function createSimTracker(): SimTracker {
  const core = new TrackingCore(true);
  const listeners = new Set<(s: TrackerStatus) => void>();
  const poses: Record<Side, HandPose | null> = { left: null, right: null };
  const points = new Float64Array(63);
  const eye: Vec3 = { x: 0, y: 0, z: 0 };
  let status: TrackerStatus = { kind: 'idle' };
  let clock = 0;
  let head: { eye: Vec3; yaw: number; pitch: number; roll: number } | null = null;
  let mouse: MouseState | null = null;
  const meets: Record<Side, Vec3> = { left: meetingPoint('left', { roll: -ROLL, pitch: PITCH }), right: meetingPoint('right', { roll: ROLL, pitch: PITCH }) };
  const setStatus = (s: TrackerStatus) => { status = s; for (const cb of [...listeners]) cb(s); };

  function pushMouse(m: MouseState, dt: number) {
    const ease = damp(38, dt), r = m.closed.right;
    if (!m.both) m.closed.left.pinch = m.closed.left.fist = 0;
    for (const side of m.both ? (['right', 'left'] as const) : (['right'] as const)) {
      const c = m.closed[side];
      if (side === 'left' && !core.hands.left.state.present) continue;
      c.pinch += ((m.pinch ? 1 : 0) - c.pinch) * ease;
      c.fist += ((m.fist ? 1 : 0) - c.fist) * ease;
    }
    // Only an open hand may turn back and catch up with the mouse: whatever was held would do the same.
    if (!m.pinch && !m.fist && r.pinch < 0.02 && r.fist < 0.02) { m.x += m.ox; m.y += m.oy; m.ox = m.oy = m.yaw = m.pitch = 0; if (!m.both) m.pivot = null; }
    if (!m.inside) return;
    for (const side of m.both ? (['right', 'left'] as const) : (['right'] as const)) {
      const right = side === 'right', sign = right ? 1 : -1, { pinch, fist } = m.closed[side], c = 0.12 + 0.88 * fist;
      const pose: HandPose = {
        palm: { x: 0, y: 0, z: m.z }, curl: [fist, c, c + 0.03, c + 0.05, c + 0.06].map((v) => clamp(v)),
        spread: 0.35, pinch: pinch > 0.01 ? 1 : 0, roll: ROLL * sign, yaw: right ? m.yaw : 0, pitch: PITCH + (right ? m.pitch : 0),
      };
      synthesizeHand(side, pose, points, pinch);
      // Slide the hand so that the place where its fingers meet lies exactly under the mouse, seen from the current eye. That
      // place is fixed to the palm: opening, closing or turning the hand must not move it, or letting go would be a throw.
      const at = meets[side], pz = m.z + at.z;
      effectiveEye(core.head.state.eye, core.view === 'ar' ? 0 : core.settings.parallax, eye);
      const k = (eye.z - pz) / eye.z;
      const x = right ? m.x : m.pivot ? 2 * m.pivot.x - m.x : 1 - m.x, y = !right && m.pivot ? 2 * m.pivot.y - m.y : m.y;
      const sx = (x - 0.5) * core.screen.width, sy = (0.5 - y) * core.screen.height;
      const dx = eye.x + (sx - eye.x) * k - at.x, dy = eye.y + (sy - eye.y) * k - at.y;
      for (let i = 0; i < 21; i++) { points[i * 3] += dx; points[i * 3 + 1] += dy; }
      core.pushWorldHand(side, points, clock);
    }
  }

  return {
    get status() { return status; },
    get frame() { return core.frame; },
    get view() { return core.view; },
    set view(v) { core.view = v; },
    video: null,
    head: core.head.reading,
    async start() { setStatus({ kind: 'simulated' }); },
    stop() { core.clear(); poses.left = poses.right = null; head = null; setStatus({ kind: 'idle' }); },
    async listCameras() { return []; },
    update(dt, nowMs) {
      // Own clock: scripted time and wall time both work, and a paused caller does not lose its hands.
      clock += Math.max(dt, 0) * 1000;
      core.frame.timestamp = nowMs;
      core.frame.frameId++;
      if (head) core.head.push(head, clock);
      for (const side of ['left', 'right'] as const) {
        const pose = poses[side];
        if (pose) core.pushWorldHand(side, synthesizeHand(side, pose, points), clock);
      }
      if (mouse) pushMouse(mouse, dt);
      core.update(dt, clock);
    },
    recenter() { return core.head.recenter(); },
    configure(s: Settings, screen: ScreenInfo) { core.configure(s, screen); },
    onStatus(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },

    setHand(side, pose) { poses[side] = pose && { ...pose, palm: { ...pose.palm } }; },
    setHead(at, extra = {}) {
      head = at && { eye: { ...at }, yaw: extra.yaw ?? 0, pitch: extra.pitch ?? 0, roll: extra.roll ?? 0 };
      core.head.setExpression(extra.mouthOpen ?? 0, extra.smile ?? 0, extra.browRaise ?? 0);
      if (extra.blink) core.head.triggerBlink();
    },
    setArm(side, arm) { core.arms[side].pushDirect(arm); },

    attachMouse(el) {
      const m: MouseState = mouse = { x: 0.5, y: 0.5, z: HAND_Z_NEUTRAL, pinch: false, fist: false, both: false, inside: false, closed: { left: { pinch: 0, fist: 0 }, right: { pinch: 0, fist: 0 } }, yaw: 0, pitch: 0, ox: 0, oy: 0, pivot: null };
      let px = 0, py = 0;
      const both = (on: boolean) => {
        if (on && !m.both && (m.pinch || m.fist)) m.pivot = { x: m.x - APART / 2, y: m.y };
        m.both = on;
      };
      const ac = new AbortController(), on = { signal: ac.signal };
      // Real controls keep working with the real mouse.
      const onControl = (e: Event) => !!(e.target as Element | null)?.closest?.('button, input, select, textarea, a, label, [role=button], [data-no-sim]');
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / (r.width || 1), y = (e.clientY - r.top) / (r.height || 1);
        const mx = e.clientX - px, my = e.clientY - py;
        px = e.clientX; py = e.clientY;
        both(e.shiftKey);
        if (e.altKey) {
          head = { eye: { x: (x - 0.5) * 6, y: (0.5 - y) * 4, z: NEUTRAL_EYE.z }, yaw: 0, pitch: 0, roll: 0 };
          return;
        }
        if (e.ctrlKey && (m.pinch || m.fist)) { m.yaw += mx * TURN; m.pitch += my * TURN; m.ox = x - m.x; m.oy = y - m.y; return; }
        m.x = x - m.ox; m.y = y - m.oy; m.inside = true;
      }, on);
      el.addEventListener('pointerdown', (e) => {
        if (onControl(e)) return;
        if (e.button === 0) m.pinch = true;
        if (e.button === 2) m.fist = true;
      }, on);
      window.addEventListener('pointerup', (e) => { if (e.button === 0) m.pinch = false; if (e.button === 2) m.fist = false; }, on);
      window.addEventListener('pointercancel', () => { m.pinch = m.fist = false; }, on);
      window.addEventListener('blur', () => { m.pinch = m.fist = false; both(false); }, on);
      window.addEventListener('keydown', (e) => { if (e.key === 'Shift') both(true); if (e.key === 'Alt') e.preventDefault(); }, on);
      window.addEventListener('keyup', (e) => { if (e.key === 'Shift') both(false); }, on);
      el.addEventListener('pointerleave', () => { if (!m.pinch && !m.fist) m.inside = false; }, on);
      el.addEventListener('contextmenu', (e) => { if (!onControl(e)) e.preventDefault(); }, on);
      el.addEventListener('wheel', (e) => {
        if (!onControl(e)) m.z = clamp(m.z + clamp(e.deltaY, -120, 120) * 0.004, HAND_Z_MIN, HAND_Z_MAX);
      }, { passive: true, signal: ac.signal });
      return () => { ac.abort(); if (mouse === m) mouse = null; };
    },
  };
}
