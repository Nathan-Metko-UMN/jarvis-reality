// Measures the real app: picture rate, hand tracking rate and graphics cost, one fresh start per scene.
//   node scripts/speed.mjs [--scenes room,ar,music,heavy,ar-heavy,many] [--gpu igpu|dgpu|any] [--size 2880x1800] [--quality auto|low|medium|high]
//                          [--settle 6] [--seconds 8] [--clip hands.mjpeg] [--dist dir] [--json file] [--shots dir] [--trace] [--threads 8] [--hz 120]
// heavy: one model of a million triangles; many: four models in hologram style; --threads: let the app use only so many processor threads;
// --hz: pretend that the panel asks for so many pictures a second (animation frames only, the real panel stays as it is)
// Needs a build (npm run build) and a clip of moving hands for the fake camera. Never opens the real camera, plays no sound.
import { _electron } from 'playwright-core';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: opt } = parseArgs({ options: {
  scenes: { type: 'string', default: 'room,ar,music' }, gpu: { type: 'string', default: 'igpu' }, size: { type: 'string', default: '2880x1800' },
  quality: { type: 'string', default: 'auto' }, settle: { type: 'string', default: '6' }, seconds: { type: 'string', default: '8' },
  clip: { type: 'string', default: process.env.CLIP ?? join(ROOT, 'tests/out/tracking/fake.mjpeg') },
  dist: { type: 'string', default: process.env.JARVIS_DIST ?? join(ROOT, 'dist') },
  json: { type: 'string', default: join(ROOT, 'tests/out/speed/speed.json') }, shots: { type: 'string' }, trace: { type: 'boolean', default: false }, threads: { type: 'string' }, hz: { type: 'string' },
} });
const SCENES = { room: { mode: 'workspace', ar: false }, ar: { mode: 'workspace', ar: true }, music: { mode: 'music', ar: true },
  heavy: { mode: 'workspace', ar: false, load: 'heavy' }, 'ar-heavy': { mode: 'workspace', ar: true, load: 'heavy' }, many: { mode: 'workspace', ar: false, load: 'many' } };
const [W, H] = opt.size.split('x').map(Number), DPR = 2, scenes = opt.scenes.split(',');
const die = (m) => { console.error(m); process.exit(2); };
if (!(W > 0 && H > 0)) die(`Bad --size ${opt.size}`);
for (const s of scenes) if (!SCENES[s]) die(`Unknown scene "${s}". Known: ${Object.keys(SCENES).join(', ')}`);
if (!existsSync(join(opt.dist, 'index.html'))) die(`No build in ${opt.dist}. Run "npm run build" first.`);
if (!existsSync(opt.clip)) die(`No camera clip at ${opt.clip}. Give one with --clip (.mjpeg or .y4m with moving hands).`);

/** Windows knows every adapter by a number that changes with each boot; Chromium can be pinned to it. */
function adapter(kind) {
  if (kind === 'any' || process.platform !== 'win32') return null;
  const list = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `ConvertTo-Json @(Get-ChildItem 'HKLM:/SOFTWARE/Microsoft/DirectX' | Get-ItemProperty | Where-Object AdapterLuid | Select-Object Description,AdapterLuid,VendorId)`], { encoding: 'utf8' }));
  const wanted = list.find((a) => (kind === 'igpu' ? a.VendorId === 0x8086 : a.VendorId === 0x10de || a.VendorId === 0x1002));
  if (!wanted) die(`No ${kind} here. Adapters: ${list.map((a) => a.Description).join(', ')}`);
  const luid = BigInt(wanted.AdapterLuid);
  return { name: wanted.Description, luid: `${luid >> 32n},${luid & 0xffffffffn}`, counter: `luid_0x${(luid >> 32n).toString(16).padStart(8, '0')}_0x${(luid & 0xffffffffn).toString(16).padStart(8, '0')}`.toLowerCase() };
}
/** How busy other programs keep the tested chip meanwhile, in percent: above about 10 the numbers are not worth much. NaN = unknown. */
const othersBusy = (mine, seconds) => !gpu ? Promise.resolve(NaN) : new Promise((done) => {
  execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -SampleInterval ${seconds}).CounterSamples | ForEach-Object { $_.InstanceName + ' ' + $_.CookedValue }`], { timeout: (seconds + 8) * 1000 }, (err, out) => {
    if (err) return done(NaN);
    let sum = 0;
    for (const line of out.toLowerCase().split(/\r?\n/)) { const m = /^pid_(\d+)_(luid_\w+?)_phys\S* (\S+)$/.exec(line); if (m && m[2] === gpu.counter && Number(m[1]) !== mine) sum += Number(m[3].replace(',', '.')); }
    done(sum);
  });
});
for (const s of scenes) if (!SCENES[s]) die(`No scene ${s}. There are ${Object.keys(SCENES).join(', ')}.`);
// Programs started from here inherit it.
if (opt.threads && process.platform === 'win32') execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).ProcessorAffinity = ${2 ** Number(opt.threads) - 1}`]);
const gpu = adapter(opt.gpu), work = mkdtempSync(join(tmpdir(), 'jarvis-speed-'));
// The real main process, minus its wish for the fast graphics card when another one is to be tested.
writeFileSync(join(work, 'package.json'), '{"main":"main.cjs"}');
writeFileSync(join(work, 'main.cjs'), `const { app } = require('electron'), add = app.commandLine.appendSwitch.bind(app.commandLine);
${gpu ? `app.commandLine.appendSwitch = (k, ...v) => { if (k !== 'force_high_performance_gpu') add(k, ...v); };
add('use-adapter-luid', '${gpu.luid}');${opt.gpu === 'igpu' ? ` add('force_low_power_gpu');` : ''}` : ''}
require(${JSON.stringify(join(ROOT, 'electron/main.cjs'))});`);

/** Runs in the page: counts what the user gets, every second. */
function probe() {
  const J = window.__jarvis, S = window.__speed = { frames: [], gpu: [], draws: 0, on: false }, world = J.world, update = world.update.bind(world);
  // Builds that time themselves report it; only one timer query can run at a time.
  const gl = world.diagnostics ? null : world.renderer.getContext(), ext = gl?.getExtension('EXT_disjoint_timer_query_webgl2'), open = [];
  world.update = (c) => {
    let q = null;
    if (S.on && ext && open.length < 6) gl.beginQuery(ext.TIME_ELAPSED_EXT, q = gl.createQuery());
    update(c);
    if (q) { gl.endQuery(ext.TIME_ELAPSED_EXT); open.push(q); }
    while (open.length && gl.getQueryParameter(open[0], gl.QUERY_RESULT_AVAILABLE)) { const d = open.shift(); S.gpu.push(gl.getQueryParameter(d, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(d); }
    if (!S.on) return;
    const now = performance.now();
    if (S.last) S.frames.push(now - S.last);
    S.last = now; S.draws++;
    if (world.diagnostics?.gpuMs) S.gpu.push(world.diagnostics.gpuMs);
  };
  // The hands in the clip must not carry the model away: every run has to draw the same scene.
  const both = { left: true, right: true }, work = J.workspace.update.bind(J.workspace);
  J.workspace.update = (c) => { const own = c.uiCapture; c.uiCapture = both; try { work(c); } finally { c.uiCapture = own; } };
  S.scene = { add: J.workspace.addSample.bind(J.workspace), style: J.workspace.cycleStyle.bind(J.workspace), select: J.workspace.select.bind(J.workspace) };
  for (const k of ['removeSelected', 'duplicateSelected', 'resetSelected', 'cycleStyle', 'setExplode', 'undo', 'addSample']) J.workspace[k] = () => {}; // nor press its buttons
  S.sample = () => {
    const c = world.renderer.domElement, st = J.camera.status, s = J.camera.diagnostics;
    return { t: performance.now(), id: J.camera.frame.frameId, width: c.width, height: c.height, latency: st.latencyMs ?? 0, camera: s?.cameraFps ?? 0, hands: s?.handsMs ?? 0, delegate: s?.delegate || '?', faces: s?.faceFps ?? 0, faceMs: s?.faceMs ?? 0, headLag: J.camera.head?.lagMs ?? 0, headShown: J.camera.head?.strength ?? 0, calls: world.renderer.info.render.calls, world: { ...world.diagnostics } };
  };
}

/** Runs in the page: fills the workspace like a demanding user would. */
async function fill(kind) {
  const W = window.__jarvis.workspace, { add, style, select } = window.__speed.scene;
  if (kind === 'many') {
    for (const k of ['gear', 'drone', 'cube']) add(k);
    await new Promise((r) => setTimeout(r, 800));
    for (const i of W.items()) { select(i.id); style(); }
    return;
  }
  const N = 700, n = N * N * 2, b = new ArrayBuffer(84 + n * 50), v = new DataView(b);
  v.setUint32(80, n, true);
  const p = (i, j) => { const a = (i / N) * 2 * Math.PI, c = (j / N) * 2 * Math.PI, r = 10 + (3 + 0.4 * Math.sin(a * 24) * Math.sin(c * 12)) * Math.cos(c); return [r * Math.cos(a), r * Math.sin(a), 3 * Math.sin(c)]; };
  let o = 84;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (const t of [[p(i, j), p(i + 1, j), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i, j + 1)]]) { o += 12; for (const q of t) for (const c of q) { v.setFloat32(o, c, true); o += 4; } o += 2; }
  await W.loadFiles([new File([b], 'big.stl')]);
}

const at = (a, p) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : NaN; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/** Share of all processor cores in use since the last call, in percent: this program, the app and everybody else. */
let cores = [0, 0];
const cpuLoad = () => {
  const [idle, all] = cpus().reduce(([i, a], { times: t }) => [i + t.idle, a + t.user + t.nice + t.sys + t.irq + t.idle], [0, 0]), was = cores;
  cores = [idle, all];
  return 100 * (1 - (idle - was[0]) / Math.max(1, all - was[1]));
};

async function run(name) {
  const scene = SCENES[name], problems = new Set();
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), cwd: ROOT, env: { ...process.env, JARVIS_DIST: resolve(opt.dist) },
    args: [work, '--mute-audio', '--disable-features=CalculateNativeWinOcclusion', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${resolve(opt.clip)}`, `--user-data-dir=${join(work, name)}`] });
  try {
    const page = await app.firstWindow(), wait = (ms) => page.waitForTimeout(ms);
    page.on('console', (m) => { if (/error|warn/.test(m.type()) && !/XNNPACK/.test(m.text())) problems.add(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => problems.add(String(e.message).slice(0, 200)));
    if (opt.hz) {
      await page.addInitScript((hz) => {
        const step = 1000 / hz; let id = 0, next = 0, queue = new Map();
        const run = () => { const now = performance.now(), due = queue; queue = new Map(); next = Math.max(next + step, now); for (const f of due.values()) f(now); };
        window.requestAnimationFrame = (f) => { if (!queue.size) setTimeout(run, Math.max(0, next - performance.now())); queue.set(++id, f); return id; };
        window.cancelAnimationFrame = (i) => { queue.delete(i); };
      }, Number(opt.hz));
      await page.reload();
    }
    await page.waitForFunction(() => window.__jarvis, null, { timeout: 20000 });
    await (await page.context().newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width: Math.round(W / DPR), height: Math.round(H / DPR), deviceScaleFactor: DPR, mobile: false });
    await page.evaluate(probe);
    await page.evaluate(([s, quality]) => {
      const J = window.__jarvis;
      J.settings.set({ seenIntro: true, quality, arWorkspace: s.ar, arMusic: s.ar });
      J.setMode(s.mode);
      void J.startCamera();
    }, [scene, opt.quality]);
    const began = Date.now();
    await page.waitForFunction(() => window.__jarvis.camera.status.kind === 'running', null, { timeout: 30000 });
    const start = Date.now() - began, trace = [];
    if (scene.load) await page.evaluate(fill, scene.load);
    cpuLoad();
    let last = await page.evaluate(() => { window.__speed.on = true; return window.__speed.sample(); });
    const second = async (keep) => {
      await wait(1000);
      const r = await page.evaluate(() => { const S = window.__speed, d = { frames: S.frames, gpu: S.gpu, now: S.sample() }; S.frames = []; S.gpu = []; return d; });
      const s = (r.now.t - last.t) / 1000;
      const row = { fps: r.frames.length / s, results: (r.now.id - last.id) / s, latency: r.now.latency, gpu: at(r.gpu, 0.5), width: r.now.width, height: r.now.height, camera: r.now.camera, hands: r.now.hands, calls: r.now.calls, world: r.now.world, delegate: r.now.delegate, faces: r.now.faces, faceMs: r.now.faceMs, headLag: r.now.headLag, headShown: r.now.headShown, cpu: cpuLoad(), frames: r.frames };
      last = r.now; keep.push(row);
      if (opt.trace) console.log(`  ${name} fps ${row.fps.toFixed(0)}  hands/s ${row.results.toFixed(1)}  latency ${row.latency.toFixed(0)}  gpu ${row.gpu.toFixed(1)}  hand model ${row.hands.toFixed(0)} ms ${row.delegate}  faces/s ${row.faces.toFixed(0)} (${row.faceMs.toFixed(0)} ms) head late ${row.headLag.toFixed(0)}  cpu ${row.cpu.toFixed(0)} %  calls ${row.calls}  ${row.width}x${row.height}${row.world.samples ? ` ${row.world.samples}x` : ''}  ${row.world.reason ?? ''}`);
    };
    for (let i = 0; i < Number(opt.settle); i++) await second(trace);
    const chipPid = await app.evaluate(({ app }) => app.getAppMetrics().find((p) => p.type === 'GPU')?.pid);
    const rows = [], busy = othersBusy(chipPid, Math.max(1, Math.round(Number(opt.seconds)) - 1));
    for (let i = 0; i < Number(opt.seconds); i++) await second(rows);
    if (opt.shots) { mkdirSync(opt.shots, { recursive: true }); await page.screenshot({ path: join(opt.shots, `${name}.png`) }); }
    if (!rows.some((r) => r.frames.length)) {
      const state = await page.evaluate(() => ({ hidden: document.hidden, paused: window.__jarvis.paused }));
      const win = await app.evaluate(({ BrowserWindow: B }) => { const w = B.getAllWindows()[0]; return { minimised: w.isMinimized(), visible: w.isVisible(), focused: w.isFocused() }; });
      throw new Error(`the window stopped drawing: ${JSON.stringify({ ...state, ...win })}`);
    }
    const chip = await page.evaluate(() => { const g = window.__jarvis.world.renderer.getContext(), e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : ''; });
    const frames = rows.flatMap((r) => r.frames), end = rows[rows.length - 1];
    for (const r of [...trace, ...rows]) delete r.frames;
    return { scene: name, fps: 1000 / mean(frames), p95: at(frames, 0.95), results: mean(rows.map((r) => r.results)), camera: end.camera, latency: mean(rows.map((r) => r.latency)),
      handsMs: mean(rows.map((r) => r.hands)), faces: mean(rows.map((r) => r.faces)), headLag: mean(rows.map((r) => r.headLag)), gpuMs: at(rows.map((r) => r.gpu), 0.5), width: end.width, height: end.height, scale: end.width / W, calls: end.calls, startMs: start, others: await busy, cpu: mean(rows.map((r) => r.cpu)), delegate: end.delegate,
      sizes: new Set(rows.map((r) => r.width)).size, world: end.world, chip, problems: [...problems], trace: [...trace, ...rows] };
  } finally { await app.close(); }
}

const results = [];
try {
  for (const s of scenes) {
    try { results.push(await run(s)); } catch (e) { console.error(`${s} failed: ${e.message}`); process.exitCode = 1; }
  }
} finally { try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Chromium may still hold its cache for a moment */ } }
const f = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '-');
console.log(`\n${results[0]?.chip ?? ''}\nwindow ${W}x${H}, quality ${opt.quality}`);
console.table(Object.fromEntries(results.map((r) => [r.scene, { 'picture fps': f(r.fps, 1), 'frame p95 ms': f(r.p95, 1), 'hands/s': f(r.results, 1), 'camera fps': f(r.camera, 1), 'latency ms': f(r.latency), 'faces/s': f(r.faces), 'head late ms': f(r.headLag),
  'gpu ms': f(r.gpuMs, 1), drawn: `${r.width}x${r.height}`, scale: f(r.scale, 2), 'draw calls': r.calls, 'start s': f(r.startMs / 1000, 1), 'cpu %': f(r.cpu), 'others %': f(r.others) }])));
for (const r of results) for (const p of r.problems) console.log(`${r.scene}: ${p}`);
mkdirSync(dirname(resolve(opt.json)), { recursive: true });
writeFileSync(opt.json, JSON.stringify({ when: new Date().toISOString(), gpu: gpu?.name ?? 'any', size: opt.size, quality: opt.quality, results }, null, 1));
