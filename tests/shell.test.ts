import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSettings, DEFAULT_SETTINGS } from '../src/core/settings';
import type { FrameContext, Settings } from '../src/core/types';
import { COLUMNS, createDiag } from '../src/diag';
import { LOG_FORMAT, MoveWriter, readLog, writeLog } from '../src/diag/format';
import { measureFollow } from '../src/diag/head';
import { scrub } from '../src/diag/privacy';
import { controlName, harmless } from '../src/diag/watch';
import { createSimTracker } from '../src/tracking';
import type { RawMessage } from '../src/tracking/protocol';

const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m };
};
const KEY = 'jarvis-reality.settings.v1';
const load = (saved: object | string) => createSettings(store({ [KEY]: typeof saved === 'string' ? saved : JSON.stringify(saved) })).value;

describe('settings from older versions', () => {
  const { cameraMirrored: _m, ...now } = DEFAULT_SETTINGS, preview2 = { ...now, quality: 'high' as const };
  const { arMusic: _a, arWorkspace: _w, cameraDim: _c, effects: _e, micId: _i, ...rest } = preview2, preview1 = { ...rest, bloom: 0.6 };
  it('drops defaults of the first previews but keeps real choices', () => {
    expect(load(preview1)).toEqual(DEFAULT_SETTINGS);
    expect(load({ ...preview1, bpm: 133, cameraId: 'x' })).toEqual({ ...DEFAULT_SETTINGS, bpm: 133, cameraId: 'x' });
    expect(load(preview2).quality).toBe('auto');
    expect(load({ ...preview2, bloom: 0.8 }).bloom).toBe(0.8); // 'effects' exists: the glow was chosen in preview 2
  });
  it('keeps what this version saved', () => {
    const mine: Settings = { ...DEFAULT_SETTINGS, quality: 'high', bloom: 0.6, cameraMirrored: true };
    expect(load(mine)).toEqual(mine);
    const s = store(), a = createSettings(s); a.set({ quality: 'low' });
    expect(createSettings(s).value.quality).toBe('low');
  });
  it('survives damaged files', () => {
    expect(load('{nope')).toEqual(DEFAULT_SETTINGS); expect(load('null')).toEqual(DEFAULT_SETTINGS);
    expect(load({ ...DEFAULT_SETTINGS, bpm: 'fast', extra: 1 })).toEqual(DEFAULT_SETTINGS);
  });
  it('starts in the hologram room and with the camera picture in music', () => {
    expect(DEFAULT_SETTINGS.arWorkspace).toBe(false); expect(DEFAULT_SETTINGS.arMusic).toBe(true);
  });
});

const points = (n: number, f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i));
const samples: [RawMessage, number][] = [
  [{ type: 'hands', ts: 1000.12, ms: 9.4, width: 1280, height: 720, hands: [
    { label: 'right', score: 0.97, image: points(63, i => 0.5 + Math.sin(i) * 0.3), world: points(63, i => Math.cos(i) * 0.1) },
    { label: 'left', score: 0.61, image: points(63, i => -0.2 + i / 50), world: points(63, i => -i / 900) }] }, 1041.5],
  [{ type: 'pose', ts: 1000.12, ms: 14, width: 1280, height: 720, pose: { image: points(18, i => i / 18), world: points(18, i => 0.7 - i / 9) } }, 1050],
  [{ type: 'face', ts: 1000.12, ms: 5, width: 1280, height: 720, face: { image: points(28, i => i / 40), matrix: points(16, i => (i < 12 ? Math.sin(i) : i === 15 ? 1 : -61.37)), jawOpen: 0.25, smile: 1, browRaise: 0, blinkLeft: 0.5, blinkRight: 0.125 } }, 1060],
  [{ type: 'hands', ts: 1033.4, ms: 9, width: 1280, height: 720, hands: [{ label: 'right', score: 0.9, image: points(63, i => 0.51 + Math.sin(i) * 0.3), world: points(63, i => Math.cos(i) * 0.1) }] }, 1070],
  [{ type: 'hands', ts: 1066, ms: 9, width: 640, height: 480, hands: [] }, 1100],
  [{ type: 'face', ts: 1066, ms: 5, width: 640, height: 480, face: null }, 1101], [{ type: 'pose', ts: 1066, ms: 5, width: 640, height: 480, pose: null }, 1102],
];
const close = (a: ArrayLike<number>, b: ArrayLike<number>, d: number) => { expect(a.length).toBe(b.length); for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(d); };

describe('test log file', () => {
  it('brings back every point, time and picture', async () => {
    const w = new MoveWriter(64), blocks: Uint8Array[] = []; // small buffer: it has to grow
    for (const [m, now] of samples) { w.record(m, now); w.picture(now + 2, now > 1050, now > 1100 ? null : { x: now > 1055 ? 0.25 : 0, y: -0.1, z: 6 }); }
    blocks.push(w.bytes().slice()); w.reset();
    for (const [m, now] of samples) w.record(m, now + 500);
    blocks.push(w.bytes().slice());
    const text = await writeLog(['hello'], { app: { version: '1' } }, { columns: ['a'], seconds: [[1]], events: [{ t: 1, e: 'x' }], tasks: [] }, blocks);
    expect(JSON.parse(text)).toMatchObject({ format: LOG_FORMAT, summary: ['hello'] });
    expect(text.indexOf('hello')).toBeLessThan(400);
    const log = await readLog(text);
    expect(log.records.length).toBe(samples.length * 2); expect(log.pictures.length).toBe(samples.length);
    expect(log.pictures[2]).toEqual({ now: 1062, ar: true, drawn: true, after: 3, eye: { x: 0.25, y: expect.closeTo(-0.1, 5), z: 6 } });
    expect(log.pictures.at(-1)).toMatchObject({ drawn: false, eye: { x: 0.25 } }); // still what is on screen
    log.records.forEach(({ m, now }, i) => {
      const [was, at] = samples[i % samples.length];
      expect(now).toBeCloseTo(at + (i >= samples.length ? 500 : 0), 1); expect(m.type).toBe(was.type); expect(m.ts).toBeCloseTo(was.ts, 1); expect(m.width).toBe(was.width);
      if (m.type === 'hands' && was.type === 'hands') m.hands.forEach((h, k) => { expect(h.label).toBe(was.hands[k].label); expect(h.score).toBeCloseTo(was.hands[k].score, 3); close(h.image, was.hands[k].image, 7e-5); close(h.world, was.hands[k].world, 3e-5); });
      if (m.type === 'pose' && was.type === 'pose') { if (!was.pose) expect(m.pose).toBeNull(); else { close(m.pose!.image, was.pose.image, 7e-5); close(m.pose!.world, was.pose.world, 6e-5); } }
      if (m.type === 'face' && was.type === 'face') { if (!was.face) expect(m.face).toBeNull(); else { close(m.face!.image, was.face.image, 7e-5); close(m.face!.matrix, was.face.matrix, 6e-3); expect(m.face!.jawOpen).toBeCloseTo(0.25, 3); } }
    });
  });
  it('refuses other files', async () => { await expect(readLog('{}')).rejects.toThrow(/not a Jarvis/); });
});

describe('what a log must not contain', () => {
  it('removes paths, file names and ids', () => {
    for (const [text, bad] of [
      ['at C:\\Users\\jane doe\\Desktop\\x.txt failed', 'jane'], ['ENOENT /Users/jane/Music/a', 'jane'], ['file:///C:/Users/jane/app/x.js:3:4', 'jane'],
      ['"secret bracket v2.step" could not be loaded', 'secret'], ['my secret part.GLB is broken', 'secret'], ['blob:app://jarvis/1234-55', '1234'],
      ['device 0123456789abcdef0123456789abcdef gone', '0123456789abcdef'],
    ]) expect(scrub(text).toLowerCase()).not.toContain(bad);
    expect(scrub('TypeError: x is not a function at f (app://jarvis/assets/index-abc.js:10:20)')).toBe('TypeError: x is not a function at f (index-abc.js:10:20)');
  });
  it('keeps names out of workspace events and controls', () => {
    expect(harmless({ id: 'm1', name: 'secret', side: 'left', thrown: true, hands: 2, position: { x: 1 }, reason: 'move', message: 'secret' })).toEqual({ hand: 'left', thrown: true, hands: 2, reason: 'move' });
    const el = (inside: string) => ({ closest: (s: string) => (s === inside ? {} : null), getAttribute: () => 'secret' }) as unknown as Element;
    expect(controlName(el('.items'))).toBe('a model in the list'); expect(controlName(el('.devices'))).toBe('a device');
  });
});

describe('recording', () => {
  const setup = (storage = store()) => {
    const settings = createSettings(store()), files: { name: string; text: () => Promise<string> }[] = [];
    const diag = createDiag({ version: 'test', settings, storage, describe: () => ({ app: { lastExit: 'crashed' }, computer: { graphics: 'Test GPU' } }),
      probe: () => ({ drawing: { width: 100, height: 50, samples: 4, gpuMs: 2, reason: '', parallax: 1 }, mode: 'workspace', instrument: 'strings', away: false, delegate: 'GPU', head: { lagMs: 80, strength: 1 } }), save: async (b, name) => { files.push({ name, text: () => b.text() }); return `D/${name}`; } });
    const sim = createSimTracker(); sim.configure(DEFAULT_SETTINGS, { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 });
    const ctx = { tracking: sim.frame, uiCapture: { left: false, right: false }, view: 'room' } as unknown as FrameContext;
    let now = 1000;
    const eye = (t: number) => ({ x: head.x(t - head.lag), y: 0, z: 6 }), head = { x: (_: number) => 0, lag: 0 };
    const run = (s: number, each?: (now: number) => void) => { for (const end = now + s * 1000; now < end;) { now += 1000 / 60; sim.update(1 / 60, now); each?.(now); diag.cost('tracker', 0.2); diag.cost('world', 3); diag.frame(now, ctx, eye(now), { loading: false, resultFps: 30, cameraFps: 30, latencyMs: 40 }); } };
    return { settings, diag, sim, run, files, storage, head };
  };
  it('notes pinches, settings, tasks, errors and seconds', async () => {
    const { diag, sim, run, settings, files } = setup(), hand = (pinch: 0 | 1) => sim.setHand('right', { palm: { x: 1, y: 0, z: -2.5 }, pinch });
    hand(0); run(1, t => diag.record(samples[0][0], t)); diag.beginTask('pinch', 'Pinch once'); hand(1); run(0.5); hand(0); run(0.5); diag.endTask('done');
    settings.set({ bpm: 120 }); settings.set({ bpm: 125 }); settings.set({ cameraId: 'abc-secret' });
    diag.error(new Error('boom')); diag.error('again'); diag.error('again'); run(1.2);
    expect(await diag.save()).toMatch(/^D\/jarvis-log_\d{4}-/);
    const log = await readLog(await files[0].text()), of = (e: string) => log.events.filter(x => x.e === e);
    expect(log.columns).toEqual([...COLUMNS]); expect(log.seconds.length).toBe(3); expect(log.seconds[0].length).toBe(COLUMNS.length);
    const row = Object.fromEntries(COLUMNS.map((c, i) => [c, log.seconds[0][i]]));
    expect(row.pictures).toBeGreaterThan(58); expect(row.results).toBeGreaterThan(55); expect(row.worldP50).toBe(3); expect(row.workP50).toBeCloseTo(3.2, 1); expect(row.gapP50).toBeCloseTo(16.67, 1);
    expect(of('press').length).toBe(1); expect(of('press')[0]).toMatchObject({ hand: 'right', finger: 'index', ui: false }); expect(of('release')[0].held).toBeGreaterThan(0.4);
    expect(of('setting')).toMatchObject([{ key: 'bpm', from: 100, to: 125 }, { key: 'cameraId', to: 'chosen' }]);
    expect(of('error').find(x => x.text === 'again')?.times).toBe(2);
    expect(log.tasks).toMatchObject([{ id: 'pinch', result: 'done' }]);
    expect(log.records.length).toBeGreaterThan(55); expect(log.summary.join('\n')).toMatch(/Test GPU[\s\S]*Check "pinch": done/);
    expect(await files[0].text()).not.toContain('abc-secret'); expect(JSON.stringify(log)).not.toContain('abc-secret');
  });
  it('drops points after five minutes and stays below 5 MB', async () => {
    const { diag, run, files } = setup();
    let i = 0, noisy = (t: number) => { if (i++ % 2) return; diag.record({ type: 'hands', ts: t - 40, ms: 9, width: 1280, height: 720, hands: (['left', 'right'] as const).map(label => ({ label, score: 1, image: points(63, () => Math.random()), world: points(63, () => Math.random()) })) }, t); };
    run(330, noisy); await diag.save();
    const text = await files[0].text(), log = await readLog(text), span = log.records.at(-1)!.now - log.records[0].now;
    expect(text.length).toBeLessThan(5e6); expect(span).toBeGreaterThan(60e3); expect(span).toBeLessThan(311e3); expect(log.seconds.length).toBeGreaterThan(300);
  }, 30000);
  it('offers the last session only when it was not closed', async () => {
    const a = setup(); a.run(8); await new Promise(r => setTimeout(r, 20));
    expect(a.storage.m.size).toBe(1);
    const b = setup(a.storage); expect(b.diag.saveLast).toBeTruthy();
    await b.diag.saveLast!();
    const log = await readLog(await b.files[0].text());
    expect(log.seconds.length).toBeGreaterThan(3); expect(log.records.length).toBe(0); expect(log.summary.join()).toContain('ended unexpectedly (crashed)');
    expect(b.diag.saveLast).toBeNull();
    b.run(8); await new Promise(r => setTimeout(r, 20)); b.diag.close();
    expect(setup(a.storage).diag.saveLast).toBeNull();
  });
});

it('the reader needs nothing but Node: type imports only', () => {
  for (const line of readFileSync('src/diag/format.ts', 'utf8').match(/^import .*$/gm)!) expect(line).toMatch(/^import type /);
});

describe('the head effect in the log', () => {
  const sway = (hz: number, size: number) => (t: number) => size * Math.sin((t / 1000) * 2 * Math.PI * hz) + size * 0.4 * Math.sin((t / 1000) * 2 * Math.PI * hz * 0.37);
  const series = (move: (t: number) => number, rate: number, lag: number, sign = 1) => {
    const headT: number[] = [], headX: number[] = [], eyeT: number[] = [], eyeX: number[] = [];
    for (let t = 1000; t < 21000; t += 1000 / rate) { headT.push(t); headX.push(0.5 + move(t)); }
    for (let t = 1000; t < 21000; t += 1000 / 60) { eyeT.push(t); eyeX.push(sign * 8 * move(t - lag)); }
    return measureFollow(headT, headX, eyeT, eyeX);
  };
  it.each([[30, 60, 1], [15, 140, 1], [5, 380, 1], [30, 90, -1], [8, 200, -1]])('finds the lag and the direction at %i/s, %i ms, %i', (rate, lag, sign) => {
    const f = series(sway(0.6, 0.05), rate, lag, sign)!;
    expect(f.same).toBe(sign > 0); expect(Math.abs(f.lagMs - lag)).toBeLessThan(25); expect(f.sure).toBeGreaterThan(0.9);
  });
  it('says nothing about a still head or a scene that does not follow', () => {
    expect(series(() => 0, 30, 60)).toBeNull();
    const f = measureFollow([...Array(300).keys()].map(i => i * 33), [...Array(300).keys()].map(i => 0.5 + sway(0.6, 0.05)(i * 33)), [...Array(600).keys()].map(i => i * 16.6), Array(600).fill(0));
    expect(f?.sure ?? 0).toBeLessThan(0.1);
  });
});
