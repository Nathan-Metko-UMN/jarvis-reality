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
});
