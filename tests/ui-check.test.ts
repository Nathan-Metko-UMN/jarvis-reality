import { describe, expect, it } from 'vitest';
import { projectToScreen } from '../src/core/projection';
import { CHECK_TASKS, fingerCount, PracticeCube, type Sight } from '../src/ui/checkTasks';
import type { GestureName, HandState, ScreenInfo, Side, ViewName } from '../src/core/types';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z }), DT = 1 / 30;
const hand = (side: Side): HandState => ({
  side, present: false, appeared: false, vanished: false, seen: { at: -1, x: 0, y: 0, distance: .5, scale: 6 }, confidence: 1, points: Array.from({ length: 21 }, () => v()), palm: v(0, 0, -2.5), velocity: v(), pinchPoint: v(0, 0, -2.5),
  cursor: { x: .5, y: .5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0, curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0], spread: .3, openness: 1,
  pinch: [0, 1, 2, 3].map(() => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 0 })) as HandState['pinch'], gesture: 'open', gestureHeld: 0,
});
const screen: ScreenInfo = { width: 6.2, height: 3.9, pxWidth: 1440, pxHeight: 900 } as ScreenInfo;
function rig(id: string) {
  const hands = { left: hand('left'), right: hand('right') }, cube = new PracticeCube(), judge = CHECK_TASKS.find(t => t.id === id)!.judge();
  const s = { frame: { hands } as Sight['frame'], cube, eye: v(0, 0, 6), screen, dt: DT, view: 'room' as ViewName };
  let best = 0;
  const run = (sec: number) => { for (let t = 0; t < sec; t += DT) { cube.update(hands, s.eye, screen); best = Math.max(best, judge(s)); } return best; };
  const show = (side: Side, g: GestureName, fingers: HandState['extended'] = [true, true, true, true, true]) => { const h = hands[side]; h.present = true; h.gesture = g; h.extended = fingers; h.openness = g === 'open' ? 1 : .2; h.pinch[0].down = g === 'pinch'; };
  const move = (side: Side, x: number, y: number, z: number, sec = .3) => { const p = hands[side].pinchPoint, a = { ...p }, n = Math.round(sec / DT); for (let i = 1; i <= n; i++) { p.x = a.x + (x - a.x) * i / n; p.y = a.y + (y - a.y) * i / n; p.z = a.z + (z - a.z) * i / n; run(DT / 2); } return best; };
  return { s, hands, cube, run, show, move, best: () => best };
}

describe('gesture check', () => {
  it('has short tasks in both modes', () => {
    expect(CHECK_TASKS).toHaveLength(14); expect(new Set(CHECK_TASKS.map(t => t.id)).size).toBe(14);
    expect(CHECK_TASKS.reduce((n, t) => n + t.seconds, 0)).toBeLessThan(110);
    expect(CHECK_TASKS.filter(t => t.mode === 'music').length).toBeGreaterThanOrEqual(3);
  });
  it('wants two open hands, and forgives a dropout', () => {
    const r = rig('open-both'); r.show('left', 'open'); expect(r.run(2)).toBe(0);
    r.show('right', 'open'); r.run(.5); r.hands.right.present = false; r.run(.1); r.hands.right.present = true; expect(r.run(.5)).toBe(1);
  });
  it('sees letting go only after a pinch', () => {
    const r = rig('let-go'); r.show('right', 'pinch'); expect(r.run(1)).toBe(.5); r.show('right', 'open'); expect(r.run(.5)).toBe(1);
  });
  it('moves the cube left with the hand, not with a pinch beside it', () => {
    const r = rig('move-left'); r.show('right', 'open'); r.run(.1); r.show('right', 'pinch'); r.run(.1);
    expect(r.move('right', 1.5, 0, -2.5)).toBeLessThan(.05); expect(r.move('right', -2, 0, -2.5)).toBe(1);
    const far = rig('move-left'); far.hands.right.pinchPoint.x = 3.4; far.show('right', 'pinch'); far.run(.1); expect(far.move('right', 0, 0, -2.5)).toBe(0); expect(far.cube.grabs).toBe(0);
  });
  it('tells near from far', () => {
    for (const [id, z] of [['push', -3.6], ['pull', -1.4]] as const) {
      const r = rig(id); r.show('left', 'pinch'); r.run(.1);
      expect(r.move('left', 0, 0, -5 - z)).toBeLessThan(.05); expect(r.move('left', 0, 0, z)).toBe(1);
      // In the camera picture the cube comes nearer when the hand goes to the screen, like a mirror image.
      const m = rig(id); m.s.view = 'ar'; m.show('left', 'pinch'); m.run(.1); expect(m.move('left', 0, 0, z)).toBeLessThan(.05); expect(m.move('left', 0, 0, -5 - z)).toBe(1);
    }
  });
  it('turns the cube with the hand and counts the angle', () => {
    const r = rig('turn'); r.show('right', 'pinch'); r.run(.1); r.hands.right.rotation = { x: 0, y: 0, z: Math.sin(.35), w: Math.cos(.35) };
    expect(r.run(.1)).toBe(1); expect(r.cube.turned).toBeCloseTo(.7, 3);
  });
  it('makes it bigger with two hands only', () => {
    const r = rig('bigger'); r.hands.left.pinchPoint.x = -.4; r.hands.right.pinchPoint.x = .4; r.show('left', 'pinch'); r.run(.1);
    r.show('right', 'pinch'); r.run(.1); expect(r.best()).toBe(0); expect(r.cube.holders).toHaveLength(2);
    r.move('left', -.8, 0, -2.5); expect(r.move('right', .8, 0, -2.5)).toBe(1); expect(r.cube.size).toBeGreaterThan(1.4);
  });
  it('keeps the cube still under a new or returning grip', () => {
    const r = rig('push'); r.hands.right.pinchPoint.x = .4; r.show('right', 'pinch'); r.run(.2); expect(r.cube.pos).toEqual(v(0, 0, -2.5));
    r.move('right', .9, .2, -3); const at = { ...r.cube.pos }; r.show('right', 'open'); r.run(.1); r.show('right', 'pinch'); r.run(.1); expect(Math.hypot(r.cube.pos.x - at.x, r.cube.pos.y - at.y, r.cube.pos.z - at.z)).toBeLessThan(1e-9); expect(r.cube.drops).toBe(1);
  });
  it('waits in the middle for a hand that is still closed from the task before', () => {
    const r = rig('turn'); r.show('right', 'pinch'); r.run(.1); r.move('right', -3, 0, -2.5); r.cube.home(); r.run(.1); expect(r.cube.holders).toHaveLength(0);
    r.move('right', 0, 0, -2.5); r.run(.1); expect(r.cube.holders).toEqual(['right']); expect(Math.abs(r.cube.pos.x)).toBeLessThan(1.6);
  });
  it('counts one to five in order', () => {
    const r = rig('count'), up = (n: number) => r.show('right', 'open', [n > 4, n > 0, n > 1, n > 2, n > 3]);
    up(3); expect(r.run(.5)).toBe(0); for (let n = 1; n <= 5; n++) { up(n); expect(r.run(.3)).toBeCloseTo(n / 5); }
    r.hands.right.pinch[0].down = true; expect(fingerCount(r.hands.right)).toBe(0);
  });
  it('counts wide swings, not trembling', () => {
    const swing = (w: number) => { const r = rig('swipe'); r.show('right', 'point'); for (let i = 0; i < 60; i++) { r.hands.right.points[8].x = w * Math.sin(i / 3); r.run(DT / 2); } return r.best(); };
    expect(swing(1.2)).toBe(1); expect(swing(.1)).toBe(0);
    expect(projectToScreen(v(1.2, 0, 0), v(0, 0, 6), screen).x).toBeLessThan(.75);
  });
});
