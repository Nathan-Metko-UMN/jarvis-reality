// How dependable is every gesture? Virtual people use the real tracking, workspace, music and button code (tests/rig).
//   node scripts/gestures.mjs                      score table, JSON in tests/out/rig/
//     --only grab,ui        scenarios whose name starts so       --n 40       attempts per cell (default 40)
//     --rate 30,7           only these tracking rates            --view ar    only this view
//     --compare <json>      what got better or worse since       --out <json> where to write
//     --cameras             other webcams instead of other speeds: lens, shape, tilt, light
//     --ideal               perfect camera: what fails now is a rule, not the tracking
//     --trace grab-pinch,ar,7,3                  one attempt step by step: gesture, view, rate (or ideal), number
//     --src <folder>        another copy of src/                 --workers 8  --list  --by (per person)  --directions  --head  --smooth [names]  --help
//   node scripts/gestures.mjs --log <file>         replays a test log saved by the app
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), OUT = path.join(ROOT, 'tests/out/rig');

if (!isMainThread) {
  const { run } = await import(workerData.entry);
  parentPort.on('message', async (job) => { try { parentPort.postMessage({ job, row: await run(job) }); } catch (e) { parentPort.postMessage({ job, error: String(e?.stack ?? e) }); } });
  parentPort.postMessage({ ready: true });
} else await main().catch((e) => { console.error(e?.message ?? e); process.exitCode = 1; });

/** TypeScript -> one JavaScript file per run, so that parallel runs and edits in src/ do not disturb each other. */
async function build(src, file = 'worker') {
  const { rolldown } = await import('rolldown'), dir = path.join(OUT, `build-${process.pid}`), from = path.join(ROOT, 'src') + path.sep, to = path.resolve(src ?? from) + path.sep;
  const plugin = {
    name: 'rig',
    async resolveId(id, importer, o) {
      if (/\?(worker|url|raw)/.test(id)) return `\0empty:${id}`;
      // Another copy of the source may have its buttons elsewhere.
      if (from !== to && id === './layout.json' && fs.existsSync(to + 'rig-layout.json')) return to + 'rig-layout.json';
      if (from === to || o.isEntry || !importer) return null;
      const r = await this.resolve(id, importer, { ...o, skipSelf: true });
      return r?.id.startsWith(from) ? { id: to + r.id.slice(from.length) } : r;
    },
    load: (id) => (id.startsWith('\0empty:') ? 'export default ""' : null),
  };
  const b = await rolldown({ input: path.join(ROOT, `tests/rig/${file}.ts`), platform: 'node', external: (id) => id.startsWith('three') && !id.includes('?'), logLevel: 'silent', transform: { define: { __APP_VERSION__: '"rig"' } }, plugins: [plugin] });
  await b.write({ dir, format: 'esm', entryFileNames: 'worker.mjs', chunkFileNames: '[name]-[hash].mjs' });
  await b.close();
  return { dir, entry: pathToFileURL(path.join(dir, 'worker.mjs')).href };
}

async function main() {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf(`--${k}`); return i < 0 ? undefined : a[i + 1] ?? ''; }, has = (k) => a.includes(`--${k}`);
  if (has('help')) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 12).join('\n')); return; }
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now(), { dir, entry } = await build(opt('src'), has('log') ? 'replayLog' : 'worker');
  try {
    if (has('log')) { const { replayFile } = await import(entry); await replayFile(path.resolve(opt('log'))); return; }
    const { catalogue, table, compare, compass, trace, ways, heads, headTable, smooth, smoothTable, CONDITIONS } = await import(entry);
    if (has('trace')) { const [id, v, rate, k] = opt('trace').split(','); await trace(id, v, CONDITIONS.findIndex((c) => (rate === 'ideal' ? c.ideal : c.lens ? c.name === rate : c.rate === +rate && !c.ideal)), +(k ?? 0), +(opt('every') ?? 0.1)); return; }
    if (has('directions')) { console.log(compass(await ways())); return; }
    if (has('smooth')) { console.log(smoothTable(await smooth((opt('smooth') || '').startsWith('--') || !opt('smooth') ? CONDITIONS.filter((c) => !c.ideal).map((c) => c.name) : opt('smooth').split(',')))); return; }
    if (has('head')) { console.log(headTable(heads())); return; }
    if (has('list')) { for (const s of catalogue()) console.log(s.id.padEnd(20), s.views.join('+').padEnd(9), s.label); return; }
    const only = opt('only')?.split(','), n = +(opt('n') ?? 40), rates = opt('rate')?.split(',').map(Number), view = opt('view');
    const conds = CONDITIONS.map((c, i) => [c, i]).filter(([c]) => (has('cameras') ? c.lens && (!opt('cameras') || opt('cameras').startsWith('--') || opt('cameras').split(',').includes(c.name)) : c.lens ? false : has('ideal') ? c.ideal : !c.ideal && (!rates || rates.includes(c.rate)))).map(([, i]) => i);
    const jobs = [];
    for (const s of catalogue()) if (!only || only.some((o) => s.id.startsWith(o))) for (const v of s.views) if (!view || v === view) for (const cond of conds) {
      const total = Math.max(1, Math.round(n * (s.share ?? 1))), step = s.share && s.share < 1 ? 1 : 6;
      for (let from = 0; from < total; from += step) jobs.push({ id: s.id, view: v, cond, from, to: Math.min(total, from + step), heavy: s.share ? 1 : 0 });
    }
    if (!jobs.length) throw new Error('Nothing to do. --list shows the names.');
    jobs.sort((x, y) => y.heavy - x.heavy);
    const rows = await spread(jobs, entry, Math.min(jobs.length, +(opt('workers') ?? Math.max(2, Math.min(14, os.cpus().length - 4)))));
    const result = { when: new Date().toISOString(), n, src: opt('src') ?? 'src', seconds: (Date.now() - t0) / 1000, rows, ways: only ? undefined : await ways(), heads: only ? undefined : heads() };
    const file = path.resolve(opt('out') ?? path.join(OUT, `scores-${result.when.slice(0, 19).replace(/[:T]/g, '-')}.json`));
    fs.writeFileSync(file, JSON.stringify(result)); fs.writeFileSync(path.join(OUT, 'last.json'), JSON.stringify(result));
    console.log(table(result, has('by')));
    if (result.ways) console.log('\n' + compass(result.ways));
    if (result.heads) console.log('\n' + headTable(result.heads));
    if (has('compare')) console.log('\n' + compare(JSON.parse(fs.readFileSync(path.resolve(opt('compare')), 'utf8')), result));
    console.log(`\n${rows.reduce((s, r) => s + r.n, 0)} attempts in ${((Date.now() - t0) / 1000).toFixed(0)} s. Saved: ${path.relative(ROOT, file)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Runs the jobs on several threads and adds up what belongs together. */
function spread(jobs, entry, count) {
  const sum = new Map(), todo = [...jobs]; let open = 0;
  return new Promise((ok, fail) => {
    const pool = Array.from({ length: count }, () => new Worker(fileURLToPath(import.meta.url), { workerData: { entry } }));
    const stop = (f, v) => { for (const w of pool) void w.terminate(); f(v); };
    for (const w of pool) {
      const next = () => { const j = todo.shift(); if (j) { open++; w.postMessage(j); } else if (!open) stop(ok, [...sum.values()]); };
      w.on('error', (e) => stop(fail, e));
      w.on('message', (m) => {
        if (m.ready) { next(); return; }
        open--;
        if (m.error) { stop(fail, new Error(m.error)); return; }
        const k = `${m.row.id}|${m.row.view}|${m.row.cond}`, r = sum.get(k);
        if (!r) sum.set(k, m.row);
        else {
          r.n += m.row.n; r.ok += m.row.ok; r.unwanted += m.row.unwanted; r.react.push(...m.row.react); r.err.push(...m.row.err); r.crashes.push(...m.row.crashes);
          for (const x in m.row.why) r.why[x] = (r.why[x] ?? 0) + m.row.why[x];
          for (const x in m.row.by) { const b = (r.by[x] ??= [0, 0]); b[0] += m.row.by[x][0]; b[1] += m.row.by[x][1]; }
        }
        next();
      });
    }
  });
}
