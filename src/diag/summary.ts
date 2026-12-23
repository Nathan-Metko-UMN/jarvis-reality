import type { Flat, LogBody, LogHeader } from './format';
import type { Follow } from './head';

/** The part of the file a person reads. */
export function summarise(header: LogHeader, body: LogBody, follow: Follow | null = null): string[] {
  const { columns, seconds, events, tasks } = body, out: string[] = [];
  const group = (k: string) => (header[k] ?? {}) as Flat, app = group('app'), pc = group('computer'), scr = group('screen'), cam = group('camera');
  const col = (name: string) => columns.indexOf(name);
  const num = (rows: LogBody['seconds'], name: string) => rows.map(r => Number(r[col(name)])).filter(Number.isFinite).sort((a, b) => a - b);
  const at = (a: number[], p: number) => a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0;
  const r = Math.round, count = (e: string, f: (x: typeof events[number]) => boolean = () => true) => events.filter(x => x.e === e && f(x)).length;

  out.push(`Jarvis Reality ${app.version ?? '?'}, ${app.saved ?? ''}, ${seconds.length} seconds of numbers`);
  out.push(`Computer: ${pc.graphics ?? 'unknown graphics'}; ${pc.processor ?? `${pc.cores ?? '?'} threads`}; ${pc.memoryGB ?? '?'} GB${pc.battery === undefined ? '' : pc.battery ? '; on battery' : '; plugged in'}`);
  out.push(`Screen: ${scr.display ?? '?'} px at ${scr.ratio ?? '?'}x, ${scr.hz ?? '?'} Hz; window ${scr.window ?? '?'}`);
  out.push(cam.width ? `Camera: ${cam.width}x${cam.height} ${cam.format ?? ''} at ${r(Number(cam.fps ?? 0))}/s; tracking on ${cam.delegate || '?'}` : 'Camera: not used');

  // Starting, loading and a minimised window say nothing about how the app runs, nor does the second in which they end.
  const calm = (i: number) => i > 1 && [seconds[i - 1], seconds[i]].every(r => !r[col('loading')] && !r[col('away')]);
  const groups = new Map<string, LogBody['seconds']>();
  for (const [i, row] of seconds.entries()) if (calm(i)) {
    const k = `${row[col('mode')]}, ${row[col('view')]}, quality ${row[col('quality')]}`;
    groups.set(k, [...groups.get(k) ?? [], row]);
  }
  for (const [name, rows] of groups) {
    if (rows.length < 3) continue;
    const fps = num(rows, 'pictures'), hands = num(rows, 'results').filter(v => v > 0), late = num(rows, 'latency').filter(v => v > 0);
    const parts = ['tracker', 'audio', 'ui', 'mode', 'world'].map(p => [p, at(num(rows, `${p}P95`), .5)] as const).sort((a, b) => b[1] - a[1]);
    out.push(`${name} (${rows.length} s): ${r(at(fps, .5))} pictures/s, ${r(at(fps, .1))} in the slowest tenth, longest gap ${r(at(num(rows, 'gapMax'), 1))} ms; `
      + (hands.length ? `${r(at(hands, .5))} hand results/s, ${r(at(hands, .1))} in the slowest tenth, ${r(at(late, .5))} ms old; ` : 'no hand results; ')
      + `drawn at ${rows.at(-1)![col('width')]}x${rows.at(-1)![col('height')]} in ${at(num(rows, 'gpuMs'), .5).toFixed(1)} ms; slowest code: ${parts[0][0]} ${parts[0][1].toFixed(1)} ms`);
  }
  worst();
  head();
  for (const hand of ['left', 'right']) {
    const mine = (x: typeof events[number]) => x.hand === hand, held = events.filter(x => x.e === 'release' && mine(x)).map(x => Number(x.held));
    if (count('hand', mine)) out.push(`${hand[0].toUpperCase() + hand.slice(1)} hand: pinches ${count('press', mine)} (${held.filter(h => h < 0.15).length} shorter than 0.15 s), `
      + `lost ${count('hand', x => mine(x) && x.seen === false)} times, gesture changes ${count('gesture', mine)}, grabs ${count('grab', mine)}`);
  }
  for (const t of tasks) out.push(`Check "${t.id}": ${t.result}${t.result === 'open' ? '' : ` after ${((t.end - t.start) / 1000).toFixed(1)} s`}`);
  const steps = events.filter(x => x.e.startsWith('calib3d-')).map(({ t: _t, e, ...x }) => `${e.slice(8)}${Object.keys(x).length ? ` (${Object.entries(x).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`);
  if (steps.length) out.push(`3D calibration: ${steps.slice(-14).join('; ')}`);
  const bad = events.filter(x => x.e === 'error');
  out.push(bad.length ? `Errors: ${bad.slice(-5).map(x => `${x.text}${Number(x.times) > 1 ? ` (${x.times} times)` : ''}`).join(' | ')}` : 'No errors');
  if (app.ended) out.push(`This session ended unexpectedly (${app.ended}); points were not kept.`);
  return out;

  /** The second that felt worst, and what had just happened: usually the shortest way to the cause of a lag. */
  function worst() {
    let at = -1, most = 1.25;
    const v = (i: number, name: string) => Number(seconds[i][col(name)]) || 0;
    for (let i = 0; i < seconds.length; i++) if (calm(i)) {
      const results = v(i, 'results'), camera = v(i, 'camera');
      const bad = Math.max(55 / Math.max(1, v(i, 'pictures')), v(i, 'gapMax') / 60, camera > 4 && results > 0 ? (0.8 * Math.min(30, camera)) / results : 0, v(i, 'latency') / 90);
      if (bad > most) { most = bad; at = i; }
    }
    if (at < 0) { out.push('No slow moments'); return; }
    const t = v(at, 'time'), parts = ['tracker', 'audio', 'ui', 'mode', 'world'].map(p => [p, v(at, `${p}Max`)] as const).sort((a, b) => b[1] - a[1]);
    const before = events.filter(x => x.t <= t && x.t > t - 4000 && !['gesture', 'hand', 'press', 'release', 'saved'].includes(x.e)).slice(-5).map(x => `${x.e}${x.why ? ` (${x.why})` : x.key ? ` ${x.key}` : x.to ? ` ${x.to}` : ''}`);
    out.push(`Worst second, ${r((v(seconds.length - 1, 'time') - t) / 1000)} s before the end: ${r(v(at, 'pictures'))} pictures/s, longest gap ${r(v(at, 'gapMax'))} ms (our code at most ${r(v(at, 'workMax'))} ms, mostly ${parts[0][0]}); `
      + `${r(v(at, 'results'))} of ${r(v(at, 'camera'))} camera pictures/s looked at for hands, ${r(v(at, 'latency'))} ms old, model ${r(v(at, 'handsMs'))} ms; drawn in ${v(at, 'gpuMs').toFixed(1)} ms. Just before: ${before.join(', ') || 'nothing special'}`);
  }
  function head() {
    const rows = seconds.filter((x, i) => calm(i) && x[col('view')] === 'room'), faces = num(rows, 'faces').filter(v => v > 0);
    if (rows.length < 3 || !faces.length) return;
    const parallax = Number(rows.at(-1)![col('parallax')]), shown = num(rows, 'headShown'), hidden = shown.filter(v => v < 0.5).length / shown.length, s = group('settings');
    out.push(`Head effect in the room: ${r(at(faces, .5))} face results/s, ${r(at(faces, .1))} in the slowest tenth, ${r(at(num(rows, 'faceLatency').filter(v => v > 0), .5))} ms old; `
      + `strength ${parallax}${s.scaleLocked ? ', real scale locked' : ''}${s.headFlip ? ', reversed by the user' : ''}${s.cameraMirrored ? ', camera set as mirrored' : ''}; faded out ${r(100 * hidden)} % of the time because of the delay; `
      + (parallax === 0 ? 'switched off' : !follow ? 'the head hardly moved, so its delay is not known' : follow.sure < 0.5 ? 'the picture did not follow the head'
        : `the picture followed ${follow.lagMs} ms late and went ${follow.same ? (s.headFlip ? 'against the head, as set' : 'with the head') : 'the WRONG way'} (${follow.seconds} s of movement, ${r(100 * follow.sure)} % alike)`));
  }
}
