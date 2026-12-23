import { describe, expect, it } from 'vitest';
import { AirPointer, SCROLL_START, type AirHand, type AirHost, type AirKind, type AirOptions, type AirTarget } from '../src/ui/air';
import type { Side } from '../src/core/types';

const DT = 1 / 60;
function rig(targets: AirTarget[]) {
  const log: string[] = [], dead = new Set<object>();
  const name = (k: object) => (k as { n: string }).n;
  const host: AirHost = {
    hover: () => {}, press: (s, k) => log.push(`press ${s} ${name(k)}`), click: (s, k) => log.push(`click ${s} ${name(k)}`),
    dragStart: (_s, k, x) => log.push(`start ${name(k)} ${x}`), dragMove: (_s, k, x) => log.push(`move ${name(k)} ${x}`),
    dragEnd: (_s, k, c) => log.push(`end ${name(k)} ${c ? 'cancelled' : 'ok'}`), scroll: (_s, k, dy) => log.push(`scroll ${name(k)} ${dy}`),
    middle: (_s, k) => log.push(`middle ${name(k)}`), alive: k => !dead.has(k),
  };
  const p = { left: new AirPointer('left', host), right: new AirPointer('right', host) };
  const was = { left: { down: false, present: false }, right: { down: false, present: false } };
  const opt: AirOptions = { snap: 40, mute: false };
  const taken = (k: object) => p.left.dragging === k || p.right.dragging === k;
  /** Holds the state for n frames; edges only on the first, as the tracker does. The palm moves with the cursor unless given. */
  const at = (x: number, y: number, down = false, n = 1, side: Side = 'right', extra: Partial<AirHand> = {}) => {
    for (let i = 0; i < n; i++) {
      const w = was[side], present = extra.present ?? true;
      p[side].step({ present, appeared: present && !w.present, x, y, down, pressed: down && !w.down, strength: down ? 1 : 0, middle: false, palmX: x + 60, palmY: y + 70, ...extra }, targets, DT, opt, taken);
      was[side] = { down, present };
    }
  };
  return { p, log, at, opt, dead, clicks: () => log.filter(l => l.startsWith('click')) };
}
const T = (n: string, kind: AirKind, x: number, y: number, w = 60, h = 40, scroller: object | null = null): AirTarget => ({ key: { n }, kind, x, y, w, h, scroller });

describe('air pinch', () => {
  it('clicks once when a pinch closes on a control, however long it is held', () => {
    const r = rig([T('a', 'button', 100, 100)]);
    r.at(130, 120, false, 10); expect(r.p.right.capture).toBe(true);
    r.at(130, 120, true, 60); r.at(130, 120, false, 5);
    expect(r.clicks()).toEqual(['click right a']);
  });
  it('locks the click: sliding off onto a neighbour while pinched changes nothing', () => {
    const r = rig([T('a', 'button', 100, 100), T('b', 'button', 400, 100)]);
    r.at(130, 120, false, 10); r.at(130, 120, true); r.at(430, 120, true, 20); r.at(430, 120, false, 5);
    expect(r.clicks()).toEqual(['click right a']);
  });
  it('snaps to the nearest control within reach, and not beyond', () => {
    const r = rig([T('a', 'button', 100, 100), T('b', 'button', 200, 100)]);
    r.at(188, 120, false, 6); r.at(188, 120, true); r.at(188, 120, false);
    expect(r.clicks()).toEqual(['click right b']);
    r.at(320, 120, false, 6); expect(r.p.right.capture).toBe(false);
    r.at(320, 120, true); expect(r.clicks()).toHaveLength(1);
  });
  // Real figures: thumb and index closing from an open hand shift their midpoint by about (67, 102) px while the palm stays put.
  const DRIFT = [67, 102], palm = { palmX: 190, palmY: 190 };
  it('presses the control the hand aims at however slowly the pinch closes', () => {
    for (const seconds of [0, 0.1, 0.35, 0.8, 1.5, 3]) for (const relaxed of [0, 0.3]) {
      const r = rig([T('a', 'button', 100, 100), T('b', 'button', 170, 200)]), n = Math.round(seconds / DT);
      const jitter = (i: number) => 0.03 * Math.sin(i * 2.3);
      for (let i = 0; i < 40; i++) r.at(130, 120, false, 1, 'right', { ...palm, strength: relaxed + jitter(i) });
      for (let i = 1; i < n; i++) r.at(130 + DRIFT[0] * i / n, 120 + DRIFT[1] * i / n, false, 1, 'right', { ...palm, strength: relaxed + (0.8 - relaxed) * i / n + jitter(i) });
      r.at(197, 222, true, 10, 'right', palm); r.at(130, 120, false, 5, 'right', palm);
      expect(r.clicks(), `${seconds} s from ${relaxed}`).toEqual(['click right a']);
    }
  });
  it('follows the palm when the hand travels while closing', () => {
    const r = rig([T('a', 'button', 100, 100), T('b', 'button', 400, 100)]);
    r.at(130, 120, false, 20);
    for (let i = 1; i <= 30; i++) r.at(130 + 12 * i, 120 + 3 * i, false, 1, 'right', { strength: i / 40, palmX: 190 + 10 * i, palmY: 190 });
    r.at(490, 210, true, 5, 'right', { palmX: 490, palmY: 190 });
    expect(r.clicks()).toEqual(['click right b']);
  });
  it('removes that drift from a drag, also while letting go', () => {
    const r = rig([T('s', 'drag', 100, 100, 200)]);
    r.at(150, 120, false, 20); r.at(217, 222, true, 1, 'right', { palmX: 210, palmY: 190 }); r.at(267, 222, true, 1, 'right', { palmX: 260, palmY: 190 });
    r.at(200, 120, true, 3, 'right', { strength: 0.8, palmX: 260, palmY: 190 }); r.at(200, 120, false);
    expect(r.log).toEqual(['press right s', 'start s 150', 'move s 200', 'end s ok']);
  });
  it('does not reach back for a control the whole hand has left', () => {
    const r = rig([T('a', 'button', 100, 100)]);
    r.at(130, 120, false, 20); r.at(230, 220, false, 5); r.at(230, 220, true); r.at(230, 220, false);
    r.at(130, 120, false, 20); r.at(400, 400, true);
    expect(r.log).toEqual([]); expect(r.p.right.capture).toBe(false);
  });
  it('never clicks with a pinch that began outside, and does not capture that hand', () => {
    const r = rig([T('a', 'button', 100, 100), T('p', 'surface', 80, 80, 400, 300)]);
    r.at(800, 500, false, 5); r.at(800, 500, true, 5); r.at(130, 120, true, 30);
    expect(r.p.right.capture).toBe(false);
    r.at(130, 120, false); expect(r.log).toEqual([]);
    r.at(130, 120, false, 6); r.at(130, 120, true); expect(r.clicks()).toHaveLength(1); // a fresh pinch works again
  });
  it('ignores a pinch reported just as a fast hand arrives', () => {
    const r = rig([T('a', 'button', 100, 100)]); r.opt.fast = 300;
    r.at(800, 500, false, 5); r.at(130, 120, true, 10);
    expect(r.log).toEqual([]); expect(r.p.right.capture).toBe(false);
  });
  it('ignores a hand that appears already pinching', () => {
    const r = rig([T('a', 'button', 100, 100)]);
    r.at(130, 120, true, 20); r.at(130, 120, false); expect(r.log).toEqual([]);
  });
  it('does not capture a hand sweeping past', () => {
    const r = rig([T('a', 'button', 100, 100)]);
    for (let x = 0; x < 400; x += 80) { r.at(x, 120); expect(r.p.right.capture).toBe(false); }
  });
  it('handles two hands at once', () => {
    const r = rig([T('a', 'button', 100, 100), T('b', 'button', 400, 100)]);
    r.at(130, 120, false, 6, 'left'); r.at(430, 120, false, 6, 'right');
    r.at(130, 120, true, 1, 'left'); r.at(430, 120, true, 1, 'right');
    expect(r.clicks()).toEqual(['click left a', 'click right b']);
  });
  it('gives a slider to one hand only', () => {
    const r = rig([T('s', 'drag', 100, 100, 200)]);
    r.at(150, 120, false, 6, 'left'); r.at(250, 120, false, 6, 'right');
    r.at(150, 120, true, 1, 'left'); r.at(250, 120, true, 5, 'right');
    expect(r.log.filter(l => l.startsWith('start'))).toEqual(['start s 150']);
    expect(r.p.right.capture).toBe(true);
  });
  it('drags far outside the slider and ends properly', () => {
    const r = rig([T('s', 'drag', 100, 100, 200)]);
    r.at(150, 120, false, 6); r.at(150, 120, true); r.at(900, 600, true); r.at(900, 600, false);
    expect(r.log).toEqual(['press right s', 'start s 150', 'move s 900', 'end s ok']);
  });
  it('cancels instead of finishing when the hand is lost or the control disappears', () => {
    const t = T('s', 'drag', 100, 100, 200), r = rig([t]);
    r.at(150, 120, false, 6); r.at(150, 120, true); r.at(150, 120, false, 1, 'right', { present: false });
    expect(r.log.at(-1)).toBe('end s cancelled'); expect(r.p.right.capture).toBe(false);
    r.at(150, 120, false, 6); r.at(150, 120, true); r.dead.add(t.key); r.at(160, 120, true, 3);
    expect(r.log.at(-1)).toBe('end s cancelled'); expect(r.p.right.capture).toBe(true);
  });
  it('scrolls a list from anywhere in it, and still clicks when the hand keeps still', () => {
    const list = T('list', 'scroll', 100, 100, 200, 300), item = T('i', 'button', 110, 150, 180, 40, list.key), r = rig([list, item]);
    r.at(200, 170, false, 6); r.at(200, 170, true); expect(r.clicks()).toEqual([]);
    r.at(203, 175, true, 5); r.at(203, 175, false); expect(r.clicks()).toEqual(['click right i']);
    r.log.length = 0;
    r.at(200, 170, false, 12); r.at(200, 170, true); r.at(200, 170 - SCROLL_START - 1, true); r.at(200, 100, true); r.at(200, 100, false);
    expect(r.clicks()).toEqual([]); expect(r.log.at(-1)).toBe(`scroll list ${170 - SCROLL_START - 1 - 100}`);
  });
  it('panels hold the hand without clicking anything', () => {
    const r = rig([T('p', 'surface', 100, 100, 400, 400)]);
    r.at(300, 300, false, 6); r.at(300, 300, true, 5);
    expect(r.p.right.capture).toBe(true); expect(r.log).toEqual([]);
  });
  it('middle pinch reports the hovered control', () => {
    const r = rig([T('a', 'drag', 100, 100)]);
    r.at(130, 120, false, 6); r.at(130, 120, false, 1, 'right', { middle: true }); expect(r.log).toEqual(['middle a']);
  });
  it('is mute while the real mouse does the clicking, but still captures', () => {
    const r = rig([T('a', 'button', 100, 100)]); r.opt.mute = true; r.opt.snap = 0;
    r.at(130, 120, false, 6); r.at(130, 120, true, 3);
    expect(r.log).toEqual([]); expect(r.p.right.capture).toBe(true);
    r.at(170, 120, false, 6); expect(r.p.right.capture).toBe(false);
  });
  it('takes a pinch that closed a moment before the hand had settled, but not one in passing', () => {
    const r = rig([T('a', 'button', 100, 100)]);
    r.at(300, 120, false, 20); for (let x = 290; x >= 130; x -= 4) r.at(x, 120); // 240 px/s
    expect(r.p.right.capture).toBe(true);
    const q = rig([T('a', 'button', 100, 100)]);
    q.at(175, 120, false, 30); q.at(130, 120, false, 2); q.at(130, 120, true, 12); q.at(130, 120, false);
    expect(q.clicks()).toEqual(['click right a']);
    const f = rig([T('a', 'button', 100, 100)]); f.opt.fast = 300;
    for (let x = 700; x > 150; x -= 15) f.at(x, 120); // 900 px/s
    f.at(135, 120, true, 2); for (let x = 120; x > -300; x -= 15) f.at(x, 120, true);
    expect(f.log).toEqual([]);
  });
  it('counts a flickering pinch once, and two real ones twice', () => {
    const r = rig([T('a', 'button', 100, 100)]), closed = { strength: 0.9 };
    r.at(130, 120, false, 20); r.at(130, 120, true, 10, 'right', closed); r.at(130, 120, false, 4, 'right', { strength: 0.6 }); r.at(130, 120, true, 10, 'right', closed);
    expect(r.clicks()).toHaveLength(1);
    r.at(130, 120, false, 15); r.at(130, 120, true, 5); expect(r.clicks()).toHaveLength(2);
  });
  it('needs a longer look when results come slowly', () => {
    const r = rig([T('a', 'button', 100, 100)]); r.opt.interval = 1 / 12;
    r.at(400, 300, false, 10); r.at(130, 120, false, 5); expect(r.p.right.hover).not.toBeNull(); expect(r.p.right.capture).toBe(false);
    r.at(130, 120, false, 10); expect(r.p.right.capture).toBe(true);
  });
  it('gives a control in the scene its own small reach, and everything between it and its screen edge', () => {
    const r = rig([{ ...T('a', 'button', 60, 100), slack: 14, edge: 'left' }]);
    r.at(140, 120, false, 10); expect(r.p.right.capture).toBe(false); // 20 px inside the scene
    r.at(130, 120, false, 10); expect(r.p.right.capture).toBe(true);
    r.at(5, 120, false, 10); r.at(5, 120, true, 3); expect(r.clicks()).toEqual(['click right a']);
  });
  it('does not let the hand that leaves after a tap turn it into a drag', () => {
    const r = rig([T('cell', 'drag', 100, 100)]);
    r.at(130, 120, false, 20); r.at(130, 120, true, 10);
    for (let i = 1; i < 15; i++) r.at(130 - 10 * i, 120, true, 1, 'right', { strength: 0.76, palmX: 190 - 10 * i });
    r.at(0, 120, false, 2); expect(r.log.at(-1)).toBe('end cell ok'); expect(r.log.filter(l => l.startsWith('move')).every(l => l === 'move cell 130')).toBe(true);
  });
  it('but follows a hand that merely holds more loosely', () => {
    const r = rig([T('cell', 'drag', 100, 100)]);
    r.at(130, 120, false, 20); r.at(130, 120, true, 10); r.at(130, 120, true, 30, 'right', { strength: 0.76 }); r.at(330, 120, true, 5, 'right', { strength: 0.76 });
    expect(r.log.at(-1)).toBe('move cell 330');
  });
  it('accepts a weak but clear closing on a highlighted control, once, and nowhere else', () => {
    const near = { palmX: 190, palmY: 190 }, r = rig([T('a', 'button', 100, 100)]);
    const weak = (x: number) => { r.at(x, 120, false, 40, 'right', { ...near, palmX: x + 60, strength: 0.1 }); for (let i = 0; i < 20; i++) r.at(x, 120, false, 1, 'right', { ...near, palmX: x + 60, strength: Math.min(0.65, 0.1 + i * 0.09) }); };
    weak(130); expect(r.clicks()).toHaveLength(1); expect(r.p.right.phase).toBe('held');
    r.at(130, 120, true, 5, 'right', near); r.at(130, 120, false, 10, 'right', near); expect(r.clicks()).toHaveLength(1); // the tracker agrees later: still one press
    weak(600); expect(r.clicks()).toHaveLength(1); expect(r.p.right.capture).toBe(false);
  });
  it('decides between sliding and scrolling for a slider in a list', () => {
    const list = T('list', 'scroll', 100, 100, 300, 300), bar = T('bar', 'drag', 120, 150, 200, 40, list.key);
    const a = rig([list, bar]); a.at(200, 170, false, 10); a.at(200, 170, true); a.at(203, 172, true, 5); expect(a.log).toEqual(['press right bar']);
    a.at(230, 174, true); a.at(230, 174, false); expect(a.log.slice(1)).toEqual(['start bar 200', 'move bar 230', 'end bar ok']);
    const b = rig([list, bar]); b.at(200, 170, false, 10); b.at(200, 170, true); b.at(204, 120, true); b.at(204, 110, true); b.at(204, 110, false);
    expect(b.log).toEqual(['press right bar', 'scroll list 10']);
  });
});
