/** A test log saved by the app (src/diag/format.ts) becomes a test: the recorded model output goes through today's
 *  recognition, and the guided tasks are judged again by the rules the app itself uses for them. */
import fs from 'node:fs';
import { effectiveEye } from '../../src/core/projection';
import { DEFAULT_SETTINGS, screenInfo } from '../../src/core/settings';
import type { Settings, Side } from '../../src/core/types';
import { readLog, type LogFile, type LogTask } from '../../src/diag/format';
import { TrackingCore } from '../../src/tracking/core';
import { pushRaw } from '../../src/tracking/replay';
import { CHECK_TASKS, PracticeCube, type CheckTask, type Judge } from '../../src/ui/checkTasks';

const SIDES: readonly Side[] = ['left', 'right'];
const two = (s: unknown): [number, number] => { const [w, h] = String(s ?? '').split('x').map(Number); return [w || 1440, h || 820]; };
export interface TaskResult { id: string; prompt: string; then: LogTask['result']; now: boolean; /** seconds until recognised */ after: number; best: number; /** share of the pictures with a hand in them */ seen: number; frames: number; rate: number; late: number; pinches: number; grabs: number; drops: number }
interface Running { t: LogTask; c: CheckTask; j: Judge; r: TaskResult }
export interface LogReport { file: string; summary: string[]; seconds: number; rate: number; slow: number; late: number; lateWorst: number; gaps: number; flips: number; lost: Record<Side, number>; short: number; tasks: TaskResult[] }
const at = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };

export function judge(log: LogFile, name: string): LogReport {
  const s = { ...DEFAULT_SETTINGS, ...(log.header.settings as Partial<Settings>) }, scr = (log.header.screen ?? {}) as Record<string, unknown>, ratio = Number(scr.ratio) || 1;
  const win = two(scr.window), all = two(scr.display), screen = screenInfo(s.screenInches, win[0], win[1], all[0] / ratio, all[1] / ratio);
  const { records, pictures } = log, core = new TrackingCore(false); core.configure(s, screen);
  const hands = records.filter((r) => r.m.type === 'hands'), first = records[0]?.now ?? 0, last = records.at(-1)?.now ?? 0;
  const gapsMs = hands.slice(1).map((r, i) => r.now - hands[i].now), late = hands.map((r) => r.now - r.m.ts);
  const rep: LogReport = { file: name, summary: log.summary, seconds: (last - first) / 1000, rate: 1000 / at(gapsMs.filter((g) => g < 2000), 0.5), slow: 1000 / at(gapsMs.filter((g) => g < 2000), 0.9), late: at(late, 0.5), lateWorst: at(late, 0.95), gaps: gapsMs.filter((g) => g > 400).length, flips: 0, lost: { left: 0, right: 0 }, short: 0, tasks: [] };
  // One hand whose name changes from one result to the next without having moved.
  let was: { l: string; x: number; y: number } | null = null;
  for (const r of hands) if (r.m.type === 'hands') { const h = r.m.hands.length === 1 ? r.m.hands[0] : null; if (h && was && h.label !== was.l && Math.hypot(h.image[27] - was.x, h.image[28] - was.y) < 0.08) rep.flips++; was = h && { l: h.label, x: h.image[27], y: h.image[28] }; }

  const down: Record<Side, number> = { left: -1, right: -1 }, cube = new PracticeCube(), eye = { x: 0, y: 0, z: 6 };
  let task = null as Running | null, i = 0, before = pictures[0]?.now ?? first;
  const frames = pictures.length ? pictures : Array.from({ length: Math.ceil((last - first) * 0.06) }, (_, k) => ({ now: first + (k * 1000) / 60, ar: s.arWorkspace, drawn: true, after: -1 }));
  for (const f of frames) {
    while (i < records.length && (f.after >= 0 ? i < f.after : records[i].now <= f.now)) { pushRaw(core, records[i].m, records[i].now); i++; }
    const dt = Math.min(0.1, Math.max(0, f.now - before) / 1000); before = f.now;
    core.view = f.ar ? 'ar' : 'room'; core.update(dt, f.now);
    const { frame } = core, t = log.tasks.find((x) => f.now >= x.start && f.now <= x.end);
    if (t !== task?.t) {
      const c: CheckTask | undefined = CHECK_TASKS.find((x) => x.id === t?.id); task = null; cube.home();
      if (t && c) {
        const mine = hands.filter((r) => r.now >= t.start && r.now <= t.end), secs = Math.max(0.1, (t.end - t.start) / 1000);
        rep.tasks.push({ id: t.id, prompt: t.prompt, then: t.result, now: false, after: NaN, best: 0, seen: 0, frames: 0, rate: mine.length / secs, late: at(mine.map((r) => r.now - r.m.ts), 0.5), pinches: 0, grabs: 0, drops: 0 });
        task = { t, c, j: c.judge(), r: rep.tasks.at(-1)! };
      }
    }
    for (const side of SIDES) {
      const h = frame.hands[side], p = h.pinch[0];
      if (h.vanished) rep.lost[side]++;
      if (p.pressed) { down[side] = f.now; if (task) task.r.pinches++; }
      if (p.released && down[side] > 0 && f.now - down[side] < 150) rep.short++;
    }
    if (!task) continue;
    effectiveEye(frame.head.eye, f.ar ? 0 : s.parallax, eye);
    if (task.c.cube) cube.update(frame.hands, eye, screen);
    const v = task.j({ frame, cube, eye, screen, dt, view: f.ar ? 'ar' : 'room' }), r = task.r;
    r.frames++; if (SIDES.some((d) => frame.hands[d].present)) r.seen++;
    r.best = Math.max(r.best, v); r.grabs = cube.grabs; r.drops = cube.drops;
    if (v >= 1 && !r.now) { r.now = true; r.after = (f.now - task.t.start) / 1000; }
  }
  for (const r of rep.tasks) r.seen /= Math.max(1, r.frames);
  return rep;
}
export function printReport(r: LogReport): string {
  const f = (v: number, d = 0) => (v === v && Number.isFinite(v) ? v.toFixed(d) : '-'), out = [r.file, ...r.summary.map((l) => `  ${l}`), ''];
  out.push(`Replayed ${f(r.seconds)} s of hands through this version of the recognition`);
  out.push(`  tracking ${f(r.rate)}/s, slowest tenth ${f(r.slow)}/s; ${f(r.late)} ms old on arrival, worst twentieth ${f(r.lateWorst)} ms; ${r.gaps} gaps over 0.4 s`);
  out.push(`  lost: left ${r.lost.left} times, right ${r.lost.right} times; left and right mixed up ${r.flips} times; ${r.short} pinches shorter than 0.15 s`);
  if (!r.tasks.length) { out.push('  No guided tasks in this log. Settings > Gesture check in the app records them.'); return out.join('\n'); }
  out.push('', `${'guided task'.padEnd(36)}then     now      after  got  hand seen  rate  ms old  pinches grabs drops`);
  for (const t of r.tasks) out.push(`${t.prompt.slice(0, 35).padEnd(36)}${t.then.padEnd(9)}${(t.now ? 'done' : 'missed').padEnd(9)}${(t.now ? `${f(t.after, 1)} s` : '').padEnd(7)}${`${f(t.best * 100)}%`.padEnd(5)}${`${f(t.seen * 100)}%`.padEnd(11)}${f(t.rate).padEnd(6)}${f(t.late).padEnd(8)}${String(t.pinches).padEnd(8)}${String(t.grabs).padEnd(6)}${t.drops}`);
  out.push(`${r.tasks.filter((t) => t.now).length} of ${r.tasks.length} recognised now, ${r.tasks.filter((t) => t.then === 'done').length} when it was recorded.`);
  return out.join('\n');
}
export async function replayFile(file: string): Promise<LogReport> { const r = judge(await readLog(fs.readFileSync(file, 'utf8')), file); console.log(printReport(r)); return r; }
