import { clamp, damp } from '../core/math';
import { effectiveEye, HAND_Z_MAX, HAND_Z_MIN, HAND_Z_NEUTRAL, NEUTRAL_EYE } from '../core/projection';
import type { ArmState, HeadState, ScreenInfo, Settings, Side, Tracker, TrackerStatus, Vec3 } from '../core/types';
import { TrackingCore } from './core';
import { synthesizeHand, type HandPose } from './handModel';

export interface SimTracker extends Tracker {
  /** Applied exactly at the next update(). null removes the hand (after the usual grace period). */
  setHand(side: Side, pose: HandPose | null): void;
  setHead(eye: Vec3 | null, extra?: Partial<HeadState>): void;
  setArm(side: Side, arm: Partial<ArmState> | null): void;
  /** Mouse fallback. Move = right hand, left button = index pinch, right button = fist, wheel = depth,
   *  Shift = mirrored left hand too, Alt + move = head. Returns the detach function. */
  attachMouse(el: HTMLElement): () => void;
}

/** Simulated hand behind the mouse: eased targets so pinches open and close like real ones. */
interface MouseState {
  x: number; y: number; z: number; pinch: boolean; fist: boolean; both: boolean; inside: boolean;
  pinchAmount: number; fistAmount: number;
}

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
  const setStatus = (s: TrackerStatus) => { status = s; for (const cb of [...listeners]) cb(s); };

  function pushMouse(m: MouseState, dt: number) {
    const ease = damp(38, dt);
    m.pinchAmount += ((m.pinch ? 1 : 0) - m.pinchAmount) * ease;
    m.fistAmount += ((m.fist ? 1 : 0) - m.fistAmount) * ease;
    if (!m.inside) return;
    const c = 0.12 + 0.88 * m.fistAmount;
    for (const side of m.both ? (['right', 'left'] as const) : (['right'] as const)) {
      const sign = side === 'right' ? 1 : -1;
      const pose: HandPose = {
        palm: { x: 0, y: 0, z: m.z }, curl: [m.fistAmount, c, c + 0.03, c + 0.05, c + 0.06].map((v) => clamp(v)),
        spread: 0.35, pinch: m.pinchAmount > 0.01 ? 1 : 0, roll: 0.12 * sign, pitch: -0.25,
      };
      synthesizeHand(side, pose, points, m.pinchAmount);
      // Slide the hand so that its pinch point lies exactly under the mouse, seen from the current eye.
      const px = (points[12] + points[24]) / 2, py = (points[13] + points[25]) / 2, pz = (points[14] + points[26]) / 2;
      effectiveEye(core.head.state.eye, core.view === 'ar' ? 0 : core.settings.parallax, eye);
      const k = (eye.z - pz) / eye.z;
      const sx = (m.x - 0.5) * core.screen.width * sign, sy = (0.5 - m.y) * core.screen.height;
      const dx = eye.x + (sx - eye.x) * k - px, dy = eye.y + (sy - eye.y) * k - py;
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
    recenter() { core.head.recenter(); },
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
      const m: MouseState = mouse = { x: 0.5, y: 0.5, z: HAND_Z_NEUTRAL, pinch: false, fist: false, both: false, inside: false, pinchAmount: 0, fistAmount: 0 };
      const ac = new AbortController(), on = { signal: ac.signal };
      // Real controls keep working with the real mouse.
      const onControl = (e: Event) => !!(e.target as Element | null)?.closest?.('button, input, select, textarea, a, label, [role=button], [data-no-sim]');
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / (r.width || 1), y = (e.clientY - r.top) / (r.height || 1);
        m.both = e.shiftKey;
        if (e.altKey) {
          head = { eye: { x: (x - 0.5) * 6, y: (0.5 - y) * 4, z: NEUTRAL_EYE.z }, yaw: 0, pitch: 0, roll: 0 };
          return;
        }
        m.x = x; m.y = y; m.inside = true;
      }, on);
      el.addEventListener('pointerdown', (e) => {
        if (onControl(e)) return;
        if (e.button === 0) m.pinch = true;
        if (e.button === 2) m.fist = true;
      }, on);
      window.addEventListener('pointerup', (e) => { if (e.button === 0) m.pinch = false; if (e.button === 2) m.fist = false; }, on);
      window.addEventListener('pointercancel', () => { m.pinch = m.fist = false; }, on);
      window.addEventListener('blur', () => { m.pinch = m.fist = m.both = false; }, on);
      window.addEventListener('keydown', (e) => { if (e.key === 'Shift') m.both = true; if (e.key === 'Alt') e.preventDefault(); }, on);
      window.addEventListener('keyup', (e) => { if (e.key === 'Shift') m.both = false; }, on);
      el.addEventListener('pointerleave', () => { if (!m.pinch && !m.fist) m.inside = false; }, on);
      el.addEventListener('contextmenu', (e) => { if (!onControl(e)) e.preventDefault(); }, on);
      el.addEventListener('wheel', (e) => {
        if (!onControl(e)) m.z = clamp(m.z + clamp(e.deltaY, -120, 120) * 0.004, HAND_Z_MIN, HAND_Z_MAX);
      }, { passive: true, signal: ac.signal });
      return () => { ac.abort(); if (mouse === m) mouse = null; };
    },
  };
}
