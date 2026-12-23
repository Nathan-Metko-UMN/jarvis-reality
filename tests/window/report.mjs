// What a real window would have shown, next to what the app drew: node tests/window/report.mjs [hidden=0] <name> [other name]
// The clock starts when a picture of the head reaches the app and stops when the app draws. The camera before that and the screen after
// it are not measured, and the app draws ahead to make up for part of them; hidden=75 adds 75 ms for them.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MOVES } from './paths.mjs';
const out = path.resolve(import.meta.dirname, '../out/window');
/** Depths behind and in front of the glass, metres: where models float, the middle of the room, its far end, just in front. */
const DEPTHS = { 'model 25 cm behind': -0.25, 'middle 60 cm': -0.6, 'far wall 80 cm': -0.8, '5 cm in front': 0.05 };
/** Nine points at each depth: straight behind the middle a wrong distance or size would not show. */
const GRID = [-0.12, 0, 0.12].flatMap(x => [-0.08, 0, 0.08].map(y => [x, y]));
/** where on the glass a point is seen, metres from the middle */
const hit = (e, p, z) => [0, 1].map(a => e[a] + (p[a] - e[a]) * e[2] / (e[2] - z));
const rms = l => Math.sqrt(l.reduce((s, v) => s + v * v, 0) / l.length);
export function measure(name, hidden = 0) {
  const { rows, film: from = 'head' } = JSON.parse(readFileSync(path.join(out, `${name}.json`))), film = JSON.parse(readFileSync(path.join(out, `${from}.json`))), { laptop: L, frames, parts, fps } = film; let lastN = -1;
  // One pass, on one clock: seconds of film. What the picture shows is known to the frame; pictures in between are counted on.
  const list = []; let shown = 0;
  for (const r of rows) { if (r[1] !== lastN) { if (r[1] < lastN - 100) break; lastN = r[1]; shown = r[0]; } if (r[1] >= frames.length) continue; const s = L.width / r[11];
    // Drawn eye in real metres: the app thinks the screen is r[11] units wide, it really is L.width.
    list.push({ s: s * 10, n: r[1], t: r[1] / fps + Math.min(0.05, (r[0] - shown) / 1000), eye: [r[2] * s, r[3] * s, r[4] * s], raw: [r[5] / 10, r[6] / 10, r[7] / 10], strength: r[8], lag: r[9], fps: r[10] }); }
  const eyeAt = t => { const i = Math.max(0, Math.min(frames.length - 1.001, t * fps)), a = Math.floor(i), u = i - a; return frames[a].eye.map((v, j) => v + (frames[a + 1].eye[j] - v) * u); };
  const res = { places: [], moves: [], strength: Math.min(...list.map(o => o.strength)) };
  for (const p of parts.filter(p => /^place/.test(p.name))) {
    const o = list.filter(o => o.n > p.from + 1.4 * fps && o.n < p.to - 2), m = f => [0, 1, 2].map(a => o.reduce((s, x) => s + f(x)[a], 0) / o.length), eye = m(x => x.eye), raw = m(x => x.raw), real = frames[p.to - 3].eye;
    // The app's point is the same number of its own units away, and those have the size it believes the screen to have.
    const drawn = (e, k, z) => GRID.map(g => hit(e, g.map(v => v * k), z * k)), true_ = z => GRID.map(g => hit(real, g, z)), k = o[0].s, flat = drawn(eye, k, -0.6)[4];
    const jitter = rms(o.map(x => { const h = drawn(x.eye, k, -0.6)[4]; return Math.hypot(h[0] - flat[0], h[1] - flat[1]); }));
    res.places.push({ name: p.name, real, eye, raw, jitter, off: Object.fromEntries(Object.entries(DEPTHS).map(([n, z]) => { const t = true_(z), d = drawn(eye, k, z).map((h, i) => Math.hypot(h[0] - t[i][0], h[1] - t[i][1])); return [n, [rms(d), Math.max(...d)]]; })) });
  }
  const home = res.places[0];
  for (const name of Object.keys(MOVES)) {
    const p = parts.find(p => p.name === name), o = list.filter(o => o.n >= p.from + 6 && o.n < p.to), axis = name === 'lean in and out' ? 2 : /up|nod/.test(name) ? 1 : 0;
    const a = o.map(x => x.eye[axis] - home.eye[axis]); let best = null;
    for (let late = -0.1; late <= 0.4; late += 0.005) {
      const b = o.map(x => eyeAt(x.t - late)[axis] - home.real[axis]), ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length; let ab = 0, bb = 0, aa = 0;
      for (let i = 0; i < a.length; i++) { ab += (a[i] - ma) * (b[i] - mb); bb += (b[i] - mb) ** 2; aa += (a[i] - ma) ** 2; }
      const c = ab / Math.sqrt(aa * bb || 1); if (!best || c > best.c) best = { c, late, gain: ab / (bb || 1) };
    }
    // How far off each point is while the head moves, once its own lasting shift at rest is taken away: that is what swims.
    const swim = z => rms(GRID.flatMap(g => {
      const at = x => hit(x.eye, g.map(v => v * x.s), z * x.s), a0 = at({ eye: home.eye, s: o[0].s }), r0 = hit(home.real, g, z);
      return o.map(x => { const a = at(x), r = hit(eyeAt(x.t + hidden), g, z); return Math.hypot(a[0] - r[0] - a0[0] + r0[0], a[1] - r[1] - a0[1] + r0[1]); });
    }));
    res.moves.push({ name, late: (best.late + hidden) * 1000, gain: best.gain, fit: best.c, swim: Object.fromEntries(Object.entries(DEPTHS).map(([k, z]) => [k, swim(z)])) });
  }
  return res;
}
const cm = v => (v * 100).toFixed(1).padStart(6), mm = v => (v * 1000).toFixed(1).padStart(6);
export function table(name, hidden) {
  const r = measure(name, hidden); console.log(`\n== ${name}   (weakest effect ${(r.strength * 100).toFixed(0)} %; ${hidden ? `with ${hidden * 1000} ms for camera and screen` : 'without the delay of camera and screen'})\nHead at rest: real eye | drawn eye | measured eye, cm        picture off by, cm on the glass: typical and worst: ${Object.keys(DEPTHS).join(' | ')}   jitter mm`);
  for (const p of r.places) console.log(p.name.padEnd(9), p.real.map(cm).join(''), ' |', p.eye.map(cm).join(''), ' |', p.raw.map(cm).join(''), '   ', Object.values(p.off).map(v => v.map(cm).join('')).join(' |'), '  ', mm(p.jitter));
  console.log('Head moving:              late ms   size   likeness     swims by, mm: same points');
  for (const m of r.moves) console.log(m.name.padEnd(24), m.late.toFixed(0).padStart(6), m.gain.toFixed(2).padStart(8), m.fit.toFixed(3).padStart(9), '     ', Object.values(m.swim).map(mm).join(' |'));
  return r;
}
if (process.argv[1]?.endsWith('report.mjs')) { const a = process.argv.slice(2), h = Number(a.find(x => x.startsWith('hidden='))?.slice(7) ?? 0) / 1000; for (const n of a) if (!n.includes('=')) table(n, h); }
