import { describe, expect, it } from 'vitest';
import { HeadMove, judge, MOVE_LIMIT, STILL_FOR, Stillness, type Move, type Way } from '../src/ui/headTrial';

const DT = 1 / 60;
type Path = (t: number) => number;
/** A head that is asked to lean this way and that, seen `late` seconds later, `rate` times a second, with the jitter of a real face. */
function ask(way: Way, moves: Move[], person: { x: number; goal: number }, o: { sign?: number; late?: number; rate?: number; how?: (way: Way) => number }): Move {
  const { sign = 1, late = 0.08, rate = 30 } = o, m = new HeadMove(way, 0.3 * sign, moves.at(-1)?.seen ?? ''), from = person.x, to = 0.3 + (o.how?.(way) ?? (way === 'left' ? -0.9 : 0.9));
  // 0.4 s to understand, 0.7 s to move
  const x: Path = t => { const u = Math.min(1, Math.max(0, (t - 0.4) / 0.7)); return from + (to - from) * (1 - Math.cos(Math.PI * u)) / 2; };
  let r: Move | null = null, t = 0;
  for (; !r; t += DT) { const s = Math.floor((t - late) * rate) / rate; r = m.update(DT, { present: true, x: sign * (x(s) + 0.03 * Math.sin(s * 40)), y: 0 }); }
  person.x = to; moves.push(r);
  return r;
}

describe('3D calibration', () => {
  it('waits until the head rests', () => {
    const s = new Stillness(); let t = 0;
    for (; t < 2; t += DT) expect(s.update(DT, { present: true, x: t * 0.8, y: 0 })).toBeLessThan(1);
    for (t = 0; t < STILL_FOR + 0.1; t += DT) s.update(DT, { present: true, x: 1.6 + 0.05 * Math.sin(t * 3), y: 0.04 });
    expect(s.update(DT, { present: true, x: 1.6, y: 0 })).toBe(1);
    expect(s.update(DT, { present: false, x: 1.6, y: 0 })).toBe(0);
  });
  for (const [name, o] of Object.entries({ 'a normal camera': {}, 'a slow computer': { late: 0.5, rate: 4 } })) {
    it(`tells left from right with ${name}`, () => {
      const moves: Move[] = [], me = { x: 0.3, goal: 0 };
      ask('left', moves, me, o); expect(judge(moves)).toBe('more');
      const r = ask('right', moves, me, o); expect(judge(moves)).toBe('straight'); expect(r.seconds).toBeLessThan(2.5);
    });
    it(`finds a mirrored picture with ${name}, after a third look`, () => {
      const moves: Move[] = [], me = { x: 0.3, goal: 0 }, m = { ...o, sign: -1 };
      ask('left', moves, me, m); ask('right', moves, me, m); expect(judge(moves)).toBe('again');
      ask('left', moves, me, m); expect(moves.map(x => x.seen)).toEqual(['right', 'left', 'right']); expect(judge(moves)).toBe('mirrored');
    });
  }
  it('changes nothing when unsure', () => {
    const still: Move[] = []; const r = ask('left', still, { x: 0.3, goal: 0 }, { how: () => 0 });
    expect(r.seen).toBe(''); expect(r.seconds).toBeLessThan(MOVE_LIMIT + 0.1); expect(judge(still)).toBe('unclear');
    // Went left, stayed there when asked to go right.
    const lazy: Move[] = [], me = { x: 0.3, goal: 0 }; ask('left', lazy, me, {}); ask('right', lazy, me, { how: () => -1.2 }); expect(judge(lazy)).toBe('unclear');
    // Mixed up left and right twice, then noticed.
    const mixed: Move[] = [], you = { x: 0.3, goal: 0 }, other = (w: Way) => (w === 'left' ? 0.9 : -0.9); ask('left', mixed, you, { how: other }); ask('right', mixed, you, { how: other }); expect(judge(mixed)).toBe('again');
    ask('left', mixed, you, {}); expect(judge(mixed)).toBe('unclear');
  });
});
