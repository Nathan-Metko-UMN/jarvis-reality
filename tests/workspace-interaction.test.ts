import { Quaternion, Vector3 } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Body, type InteractionHost, Interactor, type ReleaseInfo, MAX_SCALE, MIN_SCALE, type Pose, touchScore } from '../src/workspace/interaction';
import { FakeUser, SCREEN } from './workspace-hands';

class Box implements Body {
  position = new Vector3(); quaternion = new Quaternion(); size = 1; half = new Vector3(0.6, 0.5, 0.4);
  velocity = new Vector3(); spin = new Vector3(); explode = 0; grabbable = true; hovered = false; held = 0;
  constructor(readonly name: string, x = 0, y = 0, z = -3.5) { this.position.set(x, y, z); }
  setScale(s: number) { this.size = s; }
}
class Host implements InteractionHost {
  bodies: Box[] = []; selected: Box | null = null; log: string[] = []; moves: Pose[][] = [];
  onGrab(b: Body, side: string, n: number) { this.selected = b as Box; this.log.push(`grab ${side} ${n}`); }
  onRelease(_: Body, side: string, r: ReleaseInfo) { this.log.push(`release ${side}${r.thrown ? ' thrown' : ''}${r.reason === 'open' ? '' : ` ${r.reason}`}`); }
  onMoved(p: Pose[]) { this.moves.push(p); }
  onDoublePinch(b: Body) { this.log.push(`double ${(b as Box).name}`); }
  onDelete(b: Body) { this.log.push(`delete ${(b as Box).name}`); this.bodies = this.bodies.filter((x) => x !== b); }
  onExplodeEnd(_: Body, from: number) { this.log.push(`explode from ${from}`); }
}

const DT = 1 / 60;
let u: FakeUser, h: Host, i: Interactor, a: Box;
const frame = (n = 1, each?: (k: number) => void) => { for (let k = 0; k < n; k++) { each?.(k); u.step(DT); i.update(u.hands, u.eye, SCREEN, u.capture, DT); } };
/** largest single-frame movement while running `n` frames */
const jump = (n: number, each?: (k: number) => void) => {
  let max = 0; const p = a.position.clone();
  frame(0);
  for (let k = 0; k < n; k++) { frame(1, () => each?.(k)); max = Math.max(max, p.distanceTo(a.position)); p.copy(a.position); }
  return max;
};
const grab = (side: 'left' | 'right' = 'right', x = 0.2, y = 0.1, z = -3.3) => { u[side].show().at(x, y, z); frame(5); u[side].pinch(); frame(2); };

beforeEach(() => { u = new FakeUser(); h = new Host(); a = new Box('a'); h.bodies = [a]; i = new Interactor(h); });

describe('hover', () => {
  it('accepts a hand far off in depth but not off to the side', () => {
    const eye = { x: 0, y: 0, z: 6 };
    expect(touchScore(a, { x: 0, y: 0, z: -1.5 }, eye)).toBeLessThan(2);
    expect(touchScore(a, { x: 2.4, y: 0, z: -3.5 }, eye)).toBe(Infinity);
  });
  it('prefers the model that is under the hand on screen', () => {
    const b = new Box('b', 1.6, 0, -4.6); h.bodies.push(b);
    u.right.show().at(1.3, 0, -3.4); frame(3);
    expect(b.hovered).toBe(true); expect(a.hovered).toBe(false);
  });
  it('ignores a hand that the UI has captured', () => {
    u.capture.right = true; grab();
    expect(a.hovered).toBe(false); expect(a.held).toBe(0);
  });
});

describe('one hand', () => {
  it('follows 1:1 in x, y and z without a jump at the grab', () => {
    const p = a.position.clone(); grab();
    expect(a.held).toBe(1); expect(a.position.distanceTo(p)).toBeLessThan(1e-9);
    frame(60, () => u.right.move(0.01, 0.005, -0.02)); frame(30);
    expect(a.position.x - p.x).toBeCloseTo(0.6, 1); expect(a.position.y - p.y).toBeCloseTo(0.3, 1);
    expect(Math.abs(a.position.z - p.z + 1.2)).toBeLessThan(0.25);
  });
  it('is rock solid under tracking jitter', () => {
    grab(); const p = a.position.clone(), q = a.quaternion.clone();
    frame(120, (k) => { u.right.at(0.2 + 0.009 * Math.sin(k * 2.1), 0.1 + 0.009 * Math.cos(k * 1.7), -3.3 + 0.04 * Math.sin(k)).rotate(0.015 * Math.sin(k), 0.015 * Math.cos(k * 1.3), 0); });
    expect(a.position.distanceTo(p)).toBeLessThan(1e-6); expect(a.quaternion.angleTo(q)).toBeLessThan(1e-6);
  });
  it('turns with the wrist about its own middle, a little further than the wrist', () => {
    for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) {
      a.position.set(0, 0, -3.5); a.quaternion.identity(); u.right.rotate(0, 0, 0);
      grab(); const p = a.position.clone(); frame(60, (k) => u.right.rotate(axis[0] * k / 59 * 0.8, axis[1] * k / 59 * 0.8, axis[2] * k / 59 * 0.8)); frame(30);
      const got = a.quaternion.angleTo(new Quaternion()); expect(got).toBeGreaterThan(0.7); expect(got).toBeLessThan(1.05); expect(a.position.distanceTo(p)).toBeLessThan(1e-6);
      u.right.pinch(false); frame(30); expect(a.held).toBe(0);
    }
  });
  it('is not tilted by the forearm while it is carried', () => {
    grab(); frame(40, (k) => u.right.move(0.03, 0).rotate(0, 0, -0.3 * k / 39)); frame(20);
    expect(a.position.x).toBeCloseTo(1.2, 1); expect(a.quaternion.angleTo(new Quaternion())).toBeLessThan(0.02);
  });
  it('works with a fist, and survives fist <-> pinch', () => {
    u.right.show().at(0, 0, -3.5).gesture('open'); frame(5);
    u.right.gesture('fist'); frame(2); expect(a.held).toBe(1);
    u.right.pinch(); frame(2); u.right.gesture('pinch');
    expect(jump(10)).toBeLessThan(0.02); expect(a.held).toBe(1); expect(h.log).toEqual(['grab right 1']);
    u.right.gesture('open').pinch(false); frame(8); expect(a.held).toBe(0);
  });
  it('stays exactly put when let go slowly', () => {
    grab(); frame(30, () => u.right.move(0.02, 0)); frame(20);
    const p = a.position.clone(); u.right.pinch(false); frame(1); expect(h.log.at(-1)).toBe('release right');
    frame(120); expect(a.position.distanceTo(p)).toBe(0);
    expect(h.moves).toHaveLength(1); expect(h.moves[0][0].p.x).toBe(0);
  });
  it('keeps a slow drift at release from becoming a throw', () => {
    grab(); frame(30, () => u.right.move(0.02, 0)); u.right.pinch(false); frame(1);
    expect(h.log.at(-1)).toBe('release right'); expect(a.velocity.length()).toBe(0);
  });
  it('does not take a relaxed, half closed hand for a fist', () => {
    u.right.show().at(0, 0, -3.5).gesture('open'); frame(5); u.right.gesture('fist').fingers(null, 0.38);
    frame(30); expect(a.held).toBe(0); u.right.fingers(null, 0.1); frame(2); expect(a.held).toBe(1);
  });
  /** What the tracker really delivers: the fingers open over 0.2 s, the hand leaves at the same time, and the release arrives late. */
  const leave = (sides: ('left' | 'right')[], vx: number, vy: number) => {
    frame(20, (k) => { for (const s of sides) { u[s].fingers(0.15 + 0.05 * k).move((s === 'left' ? -1 : 1) * vx * (k > 3 ? 1 : 0), vy * (k > 3 ? 1 : 0)); if (k === 13) u[s].pinch(false).gesture('none'); } });
    for (const s of sides) u[s].fingers(null);
  };
  it('stays where it was although the hand leaves while it opens', () => {
    grab(); frame(30, () => u.right.move(0.02, 0)); frame(20); const p = a.position.clone(), q = a.quaternion.clone(); expect(a.held).toBe(1);
    leave(['right'], 0.06, -0.05); frame(60);
    expect(h.log).toEqual(['grab right 1', 'release right']); expect(a.position.distanceTo(p)).toBeLessThan(0.03); expect(a.quaternion.angleTo(q)).toBeLessThan(0.02); expect(a.velocity.length()).toBe(0);
  });
  it('two hands leaving change neither size nor place, and do not pull it apart', () => {
    grab('right', 0.5, 0); grab('left', -0.5, 0); expect(a.held).toBe(2);
    frame(20, () => { u.left.move(-0.01, 0); u.right.move(0.01, 0); }); frame(20); const p = a.position.clone(), s = a.size; expect(s).toBeGreaterThan(1.2);
    leave(['left', 'right'], 0.05, 0); u.left.gesture('open'); u.right.gesture('open'); frame(60, () => { u.left.move(-0.01, 0); u.right.move(0.01, 0); });
    expect(a.held).toBe(0); expect(a.position.distanceTo(p)).toBeLessThan(0.05); expect(Math.abs(a.size / s - 1)).toBeLessThan(0.03); expect(a.explode).toBe(0); expect(h.log.join()).not.toMatch(/thrown|explode/);
  });
  it('a pinch that is misread as open for a moment holds on', () => {
    grab(); frame(20); u.right.pinch(false).fingers(0.55, 0.3); frame(15); expect(a.held).toBe(1);
    u.right.pinch().fingers(null); frame(20, () => u.right.move(0.02, 0)); expect(h.log).toEqual(['grab right 1']); expect(a.position.x).toBeCloseTo(0.4, 1);
    u.right.pinch(false).fingers(0.55, 0.3); frame(35); expect(a.held).toBe(0);
  });
  it('never leaves a model where it cannot be reached again', () => {
    grab(); frame(80, () => u.right.move(0.06, 0.03)); frame(30); expect(a.position.x).toBeGreaterThan(4); u.right.pinch(false); frame(60);
    const k = (6 - a.position.z) / 6; expect(Math.abs(a.position.x)).toBeLessThan(k * SCREEN.width / 2); expect(Math.abs(a.position.y)).toBeLessThan(k * SCREEN.height / 2);
  });
  it('flies when thrown, slows down, and stays in the room', () => {
    grab(); frame(9, () => u.right.move(0.09, 0.01)); u.right.pinch(false); frame(1);
    expect(h.log.at(-1)).toBe('release right thrown');
    const v = a.velocity.x; expect(v).toBeGreaterThan(3.5); expect(v).toBeLessThan(6.5);
    let max = 0, turned = false;
    frame(600, () => { max = Math.max(max, a.position.x); turned ||= a.velocity.x < 0; });
    expect(turned).toBe(true); expect(max).toBeLessThan(3); expect(a.velocity.length()).toBe(0);
    expect(Math.abs(a.position.x)).toBeLessThan(2.4);
  });
});

describe('lost tracking', () => {
  it('neither flings nor moves the model, and holding resumes without a jump', () => {
    grab(); frame(10, () => u.right.move(0.08, 0));
    const p = a.position.clone();
    u.right.show(false); frame(12); expect(a.held).toBe(1); expect(a.position.distanceTo(p)).toBe(0);
    u.right.show().move(1.2, 0.6); expect(jump(3)).toBeLessThan(1e-6);
    frame(20, () => u.right.move(0.02, 0)); expect(a.position.x - p.x).toBeCloseTo(0.4, 1);
  });
  it('drops in place when the hand is gone for good', () => {
    grab(); frame(10, () => u.right.move(0.08, 0)); const p = a.position.clone();
    u.right.show(false); frame(12); u.right.pinch(false); frame(30); expect(a.held).toBe(1); frame(40); expect(h.log.at(-1)).toBe('release right lost');
    expect(a.held).toBe(0); expect(a.velocity.length()).toBe(0); expect(a.position.distanceTo(p)).toBe(0);
  });
  it('holds on through a dropout during which the tracker calls the pinch open', () => {
    grab(); frame(10, () => u.right.move(0.05, 0)); const p = a.position.clone();
    u.right.show(false).pinch(false); frame(30); u.right.show(); frame(6); expect(a.held).toBe(1); u.right.pinch(); frame(3);
    expect(h.log).toEqual(['grab right 1']); expect(a.position.distanceTo(p)).toBeLessThan(1e-6);
    frame(20, () => u.right.move(0.02, 0)); expect(a.position.x - p.x).toBeCloseTo(0.4, 1);
  });
  it('does not follow a teleporting hand', () => { grab(); expect(jump(3, (k) => { if (k === 1) u.right.at(-3, 1.4, -6); })).toBeLessThan(1e-6); });
  it('one of two hands dropping out keeps the other in control', () => {
    grab('right', 0.5, 0); grab('left', -0.5, 0); expect(a.held).toBe(2);
    u.left.show(false); expect(jump(5)).toBeLessThan(1e-6);
    expect(jump(20, () => u.right.move(0.02, 0))).toBeLessThan(0.03);
    u.left.show(); expect(jump(5)).toBeLessThan(1e-3);
  });
});

describe('two hands', () => {
  beforeEach(() => { grab('right', 0.5, 0, -3.4); });
  it('scales with distance and moves with the midpoint', () => {
    grab('left', -0.5, 0, -3.4); expect(h.log).toEqual(['grab right 1', 'grab left 2']);
    frame(50, () => { u.right.move(0.01, 0); u.left.move(-0.01, 0); }); frame(20);
    expect(a.size).toBeCloseTo(2, 1); expect(a.position.z).toBeCloseTo(-3.5, 1); expect(Math.abs(a.position.x)).toBeLessThan(0.02);
    const p = a.position.clone(), s = a.size;
    frame(30, () => { u.right.move(0, 0.01); u.left.move(0, 0.01); });
    expect(a.position.y - p.y).toBeCloseTo(0.3, 1); expect(a.size).toBeCloseTo(s, 1);
  });
  it('turns with the line between the hands in every axis', () => {
    grab('left', -0.5, 0, -3.4);
    frame(60, (k) => { const t = (k / 59) * (Math.PI / 2); u.right.at(0.5 * Math.cos(t), 0.5 * Math.sin(t), -3.4); u.left.at(-0.5 * Math.cos(t), -0.5 * Math.sin(t), -3.4); }); frame(30);
    const x = new Vector3(1, 0, 0).applyQuaternion(a.quaternion); expect(x.y).toBeGreaterThan(0.97);
  });
  it('yaws when one hand moves toward the screen', () => {
    grab('left', -0.5, 0, -3.4);
    frame(60, (k) => { const t = (k / 59) * 1.1; u.right.at(0.5 + 0.5 * Math.cos(t), 0, -3.4 - Math.sin(t)); u.left.at(-0.5 - 0.5 * Math.cos(t), 0, -3.4 + Math.sin(t)); }); frame(40);
    const x = new Vector3(1, 0, 0).applyQuaternion(a.quaternion); expect(x.z).toBeLessThan(-0.45); expect(Math.abs(x.y)).toBeLessThan(0.05);
  });
  it('changes 1 -> 2 -> 1 hands without a jump', () => {
    frame(20, () => u.right.move(0.01, 0.01).rotate(0.1, 0.2, 0.3));
    u.left.show().at(-0.4, 0.1, -3.2); frame(4); const s0 = a.size;
    u.left.pinch(); expect(jump(4)).toBeLessThan(1e-3); expect(a.held).toBe(2); expect(a.size).toBeCloseTo(s0, 3);
    frame(40, () => { u.left.move(-0.015, 0.01); u.right.move(0.01, -0.01); });  frame(20);
    const q = a.quaternion.clone(), s = a.size;
    u.right.pinch(false); expect(jump(5)).toBeLessThan(0.002); expect(a.held).toBe(1);
    expect(a.size).toBeCloseTo(s, 3); expect(a.quaternion.angleTo(q)).toBeLessThan(0.03);
    expect(jump(20, () => u.left.move(0.02, 0))).toBeLessThan(0.05);
  });
  it('respects the scale limits', () => {
    grab('left', -0.5, 0, -3.4); a.position.set(0, 0, -3.5);
    frame(300, () => { u.right.move(0.1, 0); u.left.move(-0.1, 0); }); expect(a.size).toBe(MAX_SCALE);
    a.size = 1; h.bodies = [a];
    u.right.pinch(false); u.left.pinch(false); frame(5); a.size = 0.2; a.position.set(0, 0, -3.5); u.right.at(0.5, 0); u.left.at(-0.5, 0); frame(5); u.right.pinch(); u.left.pinch(); frame(3);
    frame(60, () => { u.right.move(-0.0075, 0); u.left.move(0.0075, 0); }); frame(20); expect(a.size).toBeGreaterThanOrEqual(MIN_SCALE);
  });
});

describe('gestures', () => {
  const tap = (n = 6) => { u.right.pinch(); frame(n); u.right.pinch(false); frame(6); };
  it('double pinch cycles, single pinch and slow pinches do not', () => {
    u.right.show().at(0, 0); frame(5); tap(); tap(); expect(h.log.filter((l) => l.startsWith('double'))).toEqual(['double a']);
    expect(h.moves).toHaveLength(0);
    frame(60); tap(); frame(60); tap(); tap(40); expect(h.log.filter((l) => l.startsWith('double'))).toHaveLength(1);
  });
  it('double pinch on nothing does nothing', () => { u.right.show().at(2.6, 1.2); frame(5); tap(); tap(); expect(h.log).toEqual([]); });
  it('a steady thumbs down deletes, a short or moving one does not', () => {
    u.right.show().at(0, 0); frame(20); u.right.gesture('thumbsDown'); frame(40);
    expect(i.deleteTarget).toBe(a); expect(i.deleteProgress).toBeCloseTo(0.55, 1);
    u.right.gesture('none'); frame(20); expect(i.deleteTarget).toBe(null); expect(h.log).toEqual([]);
    u.right.at(-0.5, 0); frame(20); u.right.gesture('thumbsDown'); frame(74, () => u.right.move(0.014, 0)); expect(h.log).toEqual([]);
    u.right.at(0, 0).gesture('none'); frame(40); u.right.gesture('thumbsDown'); frame(80); expect(h.log).toEqual(['delete a']);
  });
  it('one long thumbs down deletes only one model', () => {
    h.bodies.push(new Box('b', 0.1, 0, -3.6)); u.right.show().at(0, 0); frame(5); u.right.gesture('thumbsDown'); frame(200);
    expect(h.log).toHaveLength(1);
  });
  it('open hands spreading around the selected model pull it apart', () => {
    h.selected = a; u.left.show().at(-0.5, 0).gesture('open'); u.right.show().at(0.5, 0).gesture('open'); frame(45);
    expect(a.explode).toBe(0);
    frame(60, () => { u.left.move(-0.015, 0); u.right.move(0.015, 0); }); expect(a.explode).toBeGreaterThan(0.4); expect(a.velocity.length()).toBe(0);
    const e = a.explode; u.left.gesture('none'); u.right.gesture('none'); frame(20);
    expect(a.explode).toBe(e); expect(h.log).toEqual(['explode from 0']);
  });
  it('pinching empty space with both hands turns and zooms everything', () => {
    const b = new Box('b', 1, 0.2, -5); h.bodies.push(b); const d = a.position.distanceTo(b.position);
    u.left.show().at(-2.4, 1.3); u.right.show().at(2.6, 1.3); frame(5); u.left.pinch(); u.right.pinch(); frame(3); expect(i.orbiting).toBe(true);
    const p = a.position.clone(); frame(1); expect(a.position.distanceTo(p)).toBe(0);
    frame(40, () => { u.left.move(0.03, 0); u.right.move(-0.03, 0); }); expect(a.size).toBeLessThan(0.7);
    expect(a.position.distanceTo(b.position)).toBeCloseTo(d * a.size, 2); expect(b.size).toBeCloseTo(a.size, 6);
    u.left.pinch(false); frame(2); expect(h.moves).toHaveLength(1); expect(h.moves[0]).toHaveLength(2);
  });
  it('one pinch in empty space does nothing', () => { u.right.show().at(2.8, 1.4); frame(4); u.right.pinch(); frame(30, () => u.right.move(-0.05, 0)); expect(a.position.x).toBe(0); expect(a.held).toBe(0); });
  it('passing and pushing hands do nothing', () => {
    h.selected = a; u.right.show().at(0, 0.12, 0).gesture('open'); u.left.show().at(-0.6, 0).gesture('open');
    frame(60, () => u.right.move(0, 0, -0.09)); u.right.at(-3, 0.12, -3.5); u.left.at(3, 0, -3); frame(20);
    for (let n = 0; n < 6; n++) frame(50, () => { const d = n % 2 ? -0.12 : 0.12; u.right.move(d, 0, 0.01 * d); u.left.move(-d, 0.004, 0); });
    expect(a.position.distanceTo(new Vector3(0, 0, -3.5))).toBe(0); expect(a.explode).toBe(0); expect(h.log).toEqual([]); expect(h.moves).toHaveLength(0);
  });
  it('a hand at rest takes whatever lights up: far aside, near, thin, and with fingers that never quite meet', () => {
    // where the middle of a model at (x, z) is seen from the eye, for a hand at z -2.5
    const aim = (x: number, z: number) => x * 8.5 / (6 - z);
    for (const [size, x, z, lift, gap] of [[0.4, 2, -6, 0, 0.15], [0.4, 0.8, 0.5, 0, 0.15], [0.7, 2, -5, 0, 0.15], [1, 0, -2.5, 0, 0.46]]) {
      const b = new Box('b', x, 0, z); b.setScale(size); h.bodies.splice(0, h.bodies.length, b);
      u.right.show().at(aim(x, z), lift, -2.5).fingers(gap).pinch(false); frame(40); u.right.pinch(); frame(40); expect(b.held, `${size} ${x} ${z}`).toBeGreaterThan(0); u.right.pinch(false).fingers(null); frame(30);
    }
  });
  it('fingers that close at rest and pull at once take the model along', () => {
    u.right.show().at(0, 0); frame(40); u.right.fingers(0.4).pinch(); frame(2); u.right.fingers(0.15);
    frame(20, () => u.right.move(0.035, 0)); expect(a.held).toBeGreaterThan(0); expect(a.position.x).toBeGreaterThan(0.3);
  });
});
