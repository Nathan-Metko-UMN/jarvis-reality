import type { InstrumentName, ModeName, ViewName } from '../../src/core/types';
import { App, SIDES, openWorkspace, type Setup } from './app';
import { CONDITIONS } from './sensor';
import { PEOPLE } from './person';

/** One attempt. react: seconds from the moment the fingers did it to the moment the app did. */
export interface Outcome { ok: boolean; why?: string; react?: number; unwanted?: number; err?: number }
export interface Scenario {
  id: string; label: string; mode: ModeName; views: readonly ViewName[]; instrument?: InstrumentName;
  /** heading in the table, for music */
  group?: string;
  /** what `err` counts, e.g. 'cm' */
  unit?: string;
  /** relative number of attempts; idle minutes are long and need few */
  share?: number;
  /** Swipes are meant here; anywhere else one spoils the attempt. */
  swipes?: true;
  run(app: App): Promise<Outcome>;
}
export interface Job { id: string; view: ViewName; cond: number; from: number; to: number }
export interface Row { id: string; view: ViewName; cond: string; n: number; ok: number; react: number[]; unwanted: number; err: number[]; why: Record<string, number>; by: Record<string, [number, number]>; crashes: string[] }

export const median = (a: readonly number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
/** The same attempt again: same person, same movements, same camera mistakes, as long as the app asks for the same. */
export const setupOf = (s: Scenario, view: ViewName, cond: number, k: number): Setup => ({ mode: s.mode, view, instrument: s.instrument, cond: CONDITIONS[cond], who: PEOPLE[k % PEOPLE.length], seed: 1000 * (k + 1) + cond * 17 + hash(s.id) });
const hash = (s: string) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 99991; return h; };

export async function attempt(s: Scenario, setup: Setup, spy?: (app: App) => void): Promise<Outcome> {
  if (s.mode === 'workspace') await openWorkspace();
  const app = new App(setup);
  spy?.(app);
  try {
    const o = await s.run(app), n = s.swipes ? 0 : app.count('swipe');
    return n ? { ...o, ok: false, why: 'took it for a swipe', unwanted: (o.unwanted ?? 0) + n, err: s.id.startsWith('idle') ? (o.err ?? 0) + n : o.err } : o;
  } finally { app.end(); }
}
export async function runJob(s: Scenario, job: Job): Promise<Row> {
  const row: Row = { id: s.id, view: job.view, cond: CONDITIONS[job.cond].name, n: 0, ok: 0, react: [], unwanted: 0, err: [], why: {}, by: {}, crashes: [] };
  for (let k = job.from; k < job.to; k++) {
    const setup = setupOf(s, job.view, job.cond, k); let o: Outcome;
    try { o = await attempt(s, setup); } catch (e) { row.crashes.push(String((e as Error)?.stack ?? e).split('\n').slice(0, 3).join(' | ')); o = { ok: false, why: 'crashed' }; }
    const by = (row.by[setup.who.name] ??= [0, 0]);
    row.n++; by[1]++; if (o.ok) { row.ok++; by[0]++; } else { const w = o.why ?? 'failed'; row.why[w] = (row.why[w] ?? 0) + 1; }
    if (o.react !== undefined && o.react === o.react) row.react.push(o.react);
    if (o.err !== undefined && o.err === o.err) row.err.push(o.err);
    row.unwanted += o.unwanted ?? 0;
  }
  return row;
}

/** Prints one attempt step by step. Left of the bar what the person does, right of it what the app sees. */
export async function follow(s: Scenario, view: ViewName, cond: number, k: number, every: number) {
  const setup = setupOf(s, view, cond, k); let next = 0, n = 0; const say = (l: string) => console.log(l);
  say(`${s.label} | ${view} | ${CONDITIONS[cond].name} | ${setup.who.name}`);
  const o = await attempt(s, setup, (app) => app.watch.push(() => {
    for (; n < app.events.length; n++) { const { t, what, ...more } = app.events[n]; say(`${t.toFixed(2)} >>> ${what} ${JSON.stringify(more)}`); }
    if (app.t < next) return; next = app.t + every;
    const f = (x: number, d = 2) => x.toFixed(d), who = SIDES.map((side) => {
      const h = app.me[side], t = app.hand(side); if (!h.up && !t.present) return '';
      const p = app.px(t.pinchPoint), c = app.ring(side);
      return `${side[0].toUpperCase()} ${h.goal.map((x) => f(x)).join(' ')} touch ${h.shape().touch.map((x) => f(x, 1)).join('/')} | ${t.present ? `${t.gesture.padEnd(6)} pinch ${t.pinch.map((q) => f(q.strength, 1) + (q.down ? '*' : '')).join('/')} at ${f(p[0], 0)},${f(p[1], 0)} z ${f(t.pinchPoint.z, 1)} ring ${c.map((x) => f(x, 0)).join(',')} open ${f(t.openness, 1)}` : 'not seen'}`;
    });
    const m = app.item; say(`${f(app.t)} ${who.filter(Boolean).join('   ')}${m ? `   MODEL ${app.px(m.position).map((x) => f(x, 0)).join(',')} z ${f(m.position.z, 1)} size ${f(m.size)} hands ${m.held}${m.hovered ? ' lit' : ''}` : ''}`);
  }));
  say(JSON.stringify(o));
}
