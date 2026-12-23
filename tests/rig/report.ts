import type { Way } from './directions';
import { CONDITIONS } from './sensor';
import { median, type Row, type Scenario } from './score';

export interface Result { when: string; n: number; src: string; seconds: number; rows: Row[]; ways?: Way[] }
const pct = (r: Row | undefined) => (r ? `${Math.round((100 * r.ok) / r.n)}` : '-');
const num = (v: number, d = 0) => (v === v ? v.toFixed(d) : '-');

export function table(res: Result, catalogue: readonly Scenario[], by = false): string {
  const names = CONDITIONS.map((c) => c.name).filter((c) => res.rows.some((r) => r.cond === c)), out: string[] = [];
  out.push(`${'% that worked, by hand results per second'.padEnd(52)}${names.map((n) => n.padStart(6)).join('')}  react ms  error      extra  mostly fails because`);
  let group = '';
  for (const s of catalogue) for (const view of s.views) {
    const rows = names.map((c) => res.rows.find((r) => r.id === s.id && r.view === view && r.cond === c)); if (!rows.some(Boolean)) continue;
    const g = s.group ?? 'WORKSPACE'; if (g !== group) { group = g; out.push(`-- ${g}`); }
    const all = rows.filter((r): r is Row => !!r), why = new Map<string, number>(); for (const r of all) for (const k in r.why) why.set(k, (why.get(k) ?? 0) + r.why[k]);
    const top = [...why].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `${k} (${v})`).join(', ');
    // Reaction at the best and at the worst rate: the difference is what a slow computer costs.
    const re = all.map((r) => median(r.react)), re2 = re.length > 1 ? `${num(re[0] * 1000)}-${num(re[re.length - 1] * 1000)}` : num(re[0] * 1000);
    const err = median(all.flatMap((r) => r.err)), extra = all.reduce((n, r) => n + r.unwanted, 0) / all.reduce((n, r) => n + r.n, 0);
    out.push(`${s.label.slice(0, 46).padEnd(47)}${view.padEnd(5)}${rows.map((r) => pct(r).padStart(6)).join('')}  ${(re.some((x) => x === x) ? re2 : '').padEnd(9)} ${(err === err ? `${num(err, 1)} ${s.unit ?? ''}` : '').padEnd(10)} ${(extra ? extra.toFixed(1) : '').padEnd(6)} ${top}`);
    if (by) { const p = new Map<string, [number, number]>(); for (const r of all) for (const k in r.by) { const q = p.get(k) ?? [0, 0]; p.set(k, [q[0] + r.by[k][0], q[1] + r.by[k][1]]); } out.push(`     ${[...p].map(([k, v]) => `${k} ${Math.round((100 * v[0]) / v[1])}%`).join('   ')}`); }
  }
  const mean = (f: (r: Row) => boolean) => { const l = res.rows.filter((r) => f(r) && !r.id.startsWith('idle')); return l.length ? `${Math.round((100 * l.reduce((s, r) => s + r.ok / r.n, 0)) / l.length)}` : '-'; };
  out.push(`${'ALL GESTURES'.padEnd(52)}${names.map((n) => mean((r) => r.cond === n).padStart(6)).join('')}`);
  const crash = res.rows.flatMap((r) => r.crashes.map((c) => `${r.id}: ${c}`)); if (crash.length) out.push(`!! ${crash.length} attempts crashed, e.g. ${crash[0]}`);
  return out.join('\n');
}

/** Only differences larger than chance: two standard errors of both runs together. */
export function compare(old: Result, now: Result): string {
  const better: string[] = [], worse: string[] = [];
  for (const r of now.rows) {
    const o = old.rows.find((x) => x.id === r.id && x.view === r.view && x.cond === r.cond); if (!o) continue;
    const a = o.ok / o.n, b = r.ok / r.n, p = (o.ok + r.ok + 1) / (o.n + r.n + 2), se = Math.sqrt(p * (1 - p) * (1 / o.n + 1 / r.n)), name = `${r.id} ${r.view} ${r.cond}`;
    if (Math.abs(b - a) > 2 * se) (b > a ? better : worse).push(`${name}: ${Math.round(a * 100)} -> ${Math.round(b * 100)}%`);
    const x = median(o.react), y = median(r.react); if (Math.abs(y - x) > Math.max(0.04, 0.25 * x) && o.react.length > 5 && r.react.length > 5) (y < x ? better : worse).push(`${name}: reacts in ${Math.round(x * 1000)} -> ${Math.round(y * 1000)} ms`);
  }
  const sum = (x: Result) => { const l = x.rows.filter((r) => now.rows.some((q) => q.id === r.id && q.view === r.view && q.cond === r.cond) && !r.id.startsWith('idle')); return Math.round((1000 * l.reduce((s, r) => s + r.ok / r.n, 0)) / l.length) / 10; };
  return `Compared with ${old.when.slice(0, 16)} (${old.src}): all gestures ${sum(old)} -> ${sum(now)}%\nBETTER (${better.length})\n${better.map((l) => '  ' + l).join('\n')}\nWORSE (${worse.length})\n${worse.map((l) => '  ' + l).join('\n')}`;
}

/** Only what is wrong needs a line. */
export function compass(l: readonly Way[]): string {
  const bad = l.filter((w) => !w.ok); if (!bad.length) return `Directions: all ${l.length} right, in both views.`;
  return `Directions: ${bad.length} of ${l.length} WRONG\n${bad.map((w) => `  ${w.view.padEnd(5)}${w.what} (${w.got})`).join('\n')}`;
}
