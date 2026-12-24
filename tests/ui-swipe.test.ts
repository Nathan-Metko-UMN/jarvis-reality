import { describe, expect, it } from 'vitest';
import type { HandState, Side } from '../src/core/types';
import { Swipes, type Swipe } from '../src/ui/swipe';

type Way = (t: number) => [number, number] | null;
const hand = () => ({ present: false, openness: 1, gesture: 'open', pinch: [{ down: false }, { down: false }, { down: false }, { down: false }], seen: { at: -1, x: 0, y: 0, distance: 0.5 } }) as unknown as HandState;
/** Hands that take these ways, in metres, seen `rate` times a second. */
function play(ways: Partial<Record<Side, Way>>, o: { seconds?: number; rate?: number; up?: boolean; change?: (h: Record<Side, HandState>, t: number) => void } = {}): Swipe[] {
  const s = new Swipes(), hands = { left: hand(), right: hand() }, out: Swipe[] = [], { seconds = 3, rate = 30, up = true } = o;
  for (let i = 0, last = -1; i < seconds * 60; i++) {
    const t = i / 60, n = Math.floor(t * rate);
    if (n !== last) { last = n; for (const side of ['left', 'right'] as const) { const p = ways[side]?.(n / rate); hands[side].present = !!p; if (p) Object.assign(hands[side].seen, { at: n / rate * 1000, x: p[0], y: p[1] }); } }
    o.change?.(hands, t); const r = s.update(hands, 1 / 60, up); if (r) out.push(r);
  }
  return out;
}
const move = (from: number, to: number, at: number, took: number) => (t: number) => { const u = Math.min(1, Math.max(0, (t - at) / took)); return from + (to - from) * (1 - Math.cos(Math.PI * u)) / 2; };
const x = (f: (t: number) => number): Way => t => [f(t), 0];

describe('big swipes', () => {
  for (const rate of [30, 12]) it(`sees a quick swing in either direction at ${rate}/s, and not the way back`, () => {
    for (const dir of [-1, 1] as const) {
      const there = move(-0.16 * dir, 0.2 * dir, 1, 0.3), back = move(0, -0.36 * dir, 1.7, 0.6);
      expect(play({ right: x(t => there(t) + back(t)) }, { rate }).map(s => [s.what, s.dir])).toEqual([['side', dir]]);
    }
  });
  it('sees both hands as one swipe', () => {
    expect(play({ left: x(move(-0.2, 0.05, 1, 0.28)), right: x(move(0, 0.26, 1.03, 0.28)) }).map(s => [s.what, s.dir])).toEqual([['both', 1]]);
  });
  it('counts up only for a lone hand, and only where it is asked for', () => {
    const up: Way = t => [0.1, move(-0.1, 0.14, 1, 0.25)(t)];
    expect(play({ right: up }).map(s => s.what)).toEqual(['up']);
    expect(play({ right: up }, { up: false })).toEqual([]); expect(play({ right: up, left: () => [-0.1, 0] })).toEqual([]);
  });
  it('leaves slow, short, holding and parting hands alone', () => {
    expect(play({ right: x(move(-0.2, 0.2, 1, 1.2)) })).toEqual([]); expect(play({ right: x(move(0, 0.15, 1, 0.2)) })).toEqual([]);
    expect(play({ left: x(move(-0.05, -0.35, 1, 0.3)), right: x(move(0.05, 0.35, 1, 0.3)) })).toEqual([]);
    expect(play({ right: x(move(-0.2, 0.2, 1, 0.3)) }, { change: (h) => { (h.right.pinch[0] as { down: boolean }).down = true; } })).toEqual([]);
    expect(play({ right: x(move(-0.2, 0.2, 1, 0.3)) }, { change: (h) => { (h.right as { openness: number }).openness = 0.2; } })).toEqual([]);
  });
  it('does not take a slow way for a swipe because no picture came meanwhile', () => {
    for (const took of [0.65, 0.72]) { const way = move(-0.1, 0.2, 1, took); expect(play({ right: t => t > 1.03 && t < 0.97 + took ? null : [way(t), 0] })).toEqual([]); }
  });
  // A hand that is taken down leaves the picture on its way, faster than a hand at rest.
  const lowered = (at: number, out = 0, took = 0.5): Way => t => { const y = move(0, -0.45, at, took)(t); return y < -0.2 ? null : [-0.1 - move(0, out, at, took)(t), y]; };
  const again = (dir: 1 | -1, times: number[]) => x(t => times.reduce((s, at) => s + move(0, 0.36 * dir, at, 0.3)(t) - move(0, 0.36 * dir, at + 0.7, 0.8)(t), -0.18 * dir));
  it('goes on after the other hand was taken down, in both directions', () => {
    for (const rate of [30, 12]) for (const out of [0, 0.2, 0.3]) for (const dir of [1, -1] as const)
      expect(play({ left: lowered(0.3, out), right: again(dir, [2.5, 4.5, 6.5, 8.5]) }, { rate, seconds: 10 }).map(s => [s.what, s.dir])).toEqual(Array(4).fill(['side', dir]));
  });
  it('is no swipe of both hands when the other one was just taken down', () => {
    for (const before of [0.1, 0.3, 0.6]) expect(play({ left: lowered(1.5 - before - 0.5), right: x(move(0.18, -0.2, 1.5, 0.3)) }).filter(s => s.what === 'both')).toEqual([]);
  });
  it('takes hands that were only just raised for both', () => {
    for (const pause of [0.15, 0.2, 0.3]) { const up = move(-0.4, 0, 0.5, 0.5), seen = (f: Way, till: number): Way => t => (t < 0.6 || t > till ? null : f(t)), at = 1 + pause;
      expect(play({ left: seen(t => [move(-0.3, 0.06, at, 0.3)(t), up(t)], 9), right: seen(t => [move(0, 0.36, at, 0.3)(t), up(t)], at + 0.07) }).map(s => s.what)).toEqual(['both']); }
  });
  it('lets the other hand go on at once when the first one swung out of the picture', () => {
    for (const gap of [1, 1.2, 1.4]) expect(play({ right: t => (t > 1.25 ? null : [move(-0.1, 0.4, 1, 0.3)(t), 0]), left: x(move(-0.3, 0.1, 1 + gap, 0.3)) }, { seconds: 4 }).map(s => s.hand)).toEqual(['right', 'left']);
  });
  /** To a control on the left, there for `stay` seconds, pinching for a moment after `press` seconds, and back again. */
  const visit = (stay: number, press: number, reach: number, rate: number) => {
    const s = new Swipes(), hands = { left: hand(), right: hand() }, out: Swipe[] = [], there = 1 + reach, at = (t: number) => move(0.18, -0.2, 1, reach)(t) + move(0, 0.38, there + stay, 0.5)(t);
    for (let i = 0, last = -1; i < (there + stay + 2) * 60; i++) {
      const t = i / 60, n = Math.floor(t * rate); if (n !== last) { last = n; hands.right.present = true; Object.assign(hands.right.seen, { at: n / rate * 1000, x: at(n / rate), y: 0 }); }
      (hands.right.pinch[0] as { down: boolean }).down = t > there + press && t < there + press + 0.15;
      const r = s.update(hands, 1 / 60, false, { left: false, right: at(t) < -0.12 }); if (r) out.push(r);
    }
    return out;
  };
  it('does not take the way back from a button for a swipe', () => {
    for (const rate of [30, 12, 7]) { for (const stay of [1.1, 2, 4]) expect(visit(stay, 99, 0.3, rate)).toEqual([]);
      for (const reach of [0.3, 0.9]) for (const press of [0.2, 0.4, 0.7]) for (const wait of [0.4, 0.8, 1.2]) expect(visit(press + wait, press, reach, rate)).toEqual([]); }
  });
});
