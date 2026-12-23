import type { DiagLog, FrameContext, ModeName, Settings, SettingsStore, Side, TrackingLoad, Vec3 } from '../core/types';
import type { RawMessage } from '../tracking/protocol';
import { type Flat, type LogBody, type LogEvent, type LogHeader, type LogTask, MoveWriter, writeLog } from './format';
import { measureFollow } from './head';
import { scrub } from './privacy';
import { summarise } from './summary';

export const PARTS = ['tracker', 'audio', 'ui', 'mode', 'world'] as const;
export type Part = typeof PARTS[number];
const TRIPLE = ['P50', 'P95', 'Max'] as const;
const NUMBERS = ['gap', 'work', ...PARTS] as const;
/** pictures, drawn, camera: per second. gap: between pictures, work: all our code in one, the rest: its parts; in ms.
 *  results, faces, arms: model results per second. latency: age of a hand result on arrival, handsMs: time its model took; ms. left, right: % of pictures with that hand. width, height, samples: size
 *  and edge smoothing of what is really drawn, gpuMs: time the graphics chip needs for it.
 *  faceLatency, faceMs: the same for the face. face: % of pictures with a face. eyeX, eyeY, eyeZ: where the scene was drawn from (10 cm units from the middle of the picture: right, up, distance),
 *  after parallax: the strength of the head effect that was really applied, 0 with the camera picture behind the scene.
 *  headLag: ms the tracker thinks the picture is behind the head, headShown: 0..1, how much of the effect it lets through at that lag.
 *  away: the window is minimised or the start screen interrupts the mode; pictures are rare then on purpose. */
export const COLUMNS = ['time', 'pictures', 'drawn', ...NUMBERS.flatMap(n => TRIPLE.map(t => n + t)), 'results', 'latency', 'handsMs', 'faces', 'faceLatency', 'faceMs', 'arms', 'camera', 'left', 'right', 'face', 'eyeX', 'eyeY', 'eyeZ', 'parallax', 'headLag', 'headShown',
  'width', 'height', 'samples', 'gpuMs', 'mode', 'view', 'instrument', 'quality', 'loading', 'away', 'memoryMB'] as const;

/** Points are big: five minutes. Numbers and events are small: half an hour. */
const MOVES_MS = 5 * 60e3, BLOCK_MS = 10e3, SECONDS = 1800, EVENTS = 6000;
const MAX_FILE = 5e6;
const LIVE = 'jarvis-reality.session', LEFT = 'jarvis-reality.session.unfinished';
const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const, SIDES: readonly Side[] = ['left', 'right'];

export interface DiagDeps {
  version: string; settings: SettingsStore;
  save(file: Blob, name: string): Promise<string>;
  /** Slow facts about the machine; asked for when a file is written. */
  describe(): LogHeader;
  /** Asked once a second. */
  probe(): { drawing: Readonly<{ width: number; height: number; samples: number; gpuMs: number; reason: string; parallax: number }>; mode: ModeName; instrument: string; away: boolean; delegate: string; head: Readonly<{ lagMs: number; strength: number }> };
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}
export interface Diag extends DiagLog {
  /** Every model result, straight from the tracker. */
  record(m: RawMessage, now: number): void;
  /** Time one part of the current picture took. */
  cost(part: Part, ms: number): void;
  /** Last call of every animation frame. eye: where the scene was drawn from, null if this frame did not draw it. */
  frame(now: number, ctx: FrameContext, eye: Readonly<Vec3> | null, load: Readonly<TrackingLoad> | null): void;
  error(what: unknown): void;
  /** The app is closing as it should: nothing to offer next time. */
  close(): void;
  /** The whole file as text, for tests. */
  text(): Promise<string>;
}

class Samples {
  private a = new Float32Array(512); n = 0;
  add(v: number) { if (this.n < 512) this.a[this.n++] = v; }
  into(row: (number | string)[]) {
    const s = this.a.subarray(0, this.n).sort(), q = (p: number) => this.n ? round(s[Math.min(this.n - 1, Math.floor(p * this.n))], 2) : 0;
    row.push(q(.5), q(.95), q(1)); this.n = 0;
  }
}
const round = (v: number, digits = 1) => { const k = 10 ** digits; return Math.round(v * k) / k; };

export function createDiag(deps: DiagDeps): Diag {
  const { settings } = deps, storage = deps.storage === undefined ? globalThis.localStorage ?? null : deps.storage;
  const seconds: LogBody['seconds'] = [], events: LogEvent[] = [], tasks: LogTask[] = [];
  const samples = Object.fromEntries(NUMBERS.map(n => [n, new Samples()])) as Record<typeof NUMBERS[number], Samples>;
  const clock = () => performance.now();

  // ───────── points
  const old: { from: number; bytes: Uint8Array }[] = [];
  let writer = new MoveWriter(), blockAt = 0;
  const room = (now: number) => {
    if (!blockAt) blockAt = now;
    if (now - blockAt < BLOCK_MS) return;
    old.push({ from: blockAt, bytes: writer.bytes().slice() }); writer.reset(); blockAt = now;
    while (old.length && old[0].from < now - MOVES_MS) old.shift();
  };

  // ───────── how well the picture follows the head
  let headT: number[] = [], headX: number[] = [], eyeT: number[] = [], eyeX: number[] = [];
  const trim = (t: number[], x: number[], now: number) => { if (t.length < 20000) return; const n = t.findIndex(v => v > now - MOVES_MS); t.splice(0, n); x.splice(0, n); };
  const follow = () => measureFollow(headT, headX, eyeT, eyeX);

  // ───────── events
  function event(e: string, data: Flat = {}) {
    if (events.length >= EVENTS * 1.2) events.splice(0, events.length - EVENTS);
    const o: LogEvent = { t: round(clock()), e };
    for (const k in data) { const v = data[k]; o[k] = typeof v === 'number' ? round(v, 3) : typeof v === 'string' ? scrub(v) : v; }
    events.push(o);
    return o;
  }
  const errors = new Map<string, LogEvent>();
  function error(what: unknown) {
    const text = scrub(what instanceof Error ? `${what.name}: ${what.message} ${(what.stack ?? '').split('\n').slice(1, 4).map(s => s.trim()).join(' ')}` : String(what));
    const seen = errors.get(text);
    if (seen) { seen.times = Number(seen.times) + 1; seen.last = round(clock()); if (!events.includes(seen)) events.push(seen); return; }
    if (errors.size < 100) errors.set(text, event('error', { text, times: 1 }));
  }
  // A slider writes many times a second: one line per move of the hand is enough.
  let lastSetting: LogEvent | null = null, known: Readonly<Settings> = settings.value;
  settings.subscribe((s, changed) => {
    for (const k of Object.keys(changed) as (keyof Settings)[]) {
      if (s[k] === known[k]) continue;
      const id = k === 'cameraId' || k === 'micId' || k === 'scaleCamera', show = (v: Settings[keyof Settings]) => (id ? (v ? 'chosen' : 'default') : v) as string | number | boolean;
      if (k === 'cameraAngles') continue; // holds device ids
      const now = clock();
      if (lastSetting?.key === k && now - lastSetting.t < 1000) { lastSetting.to = show(s[k]); lastSetting.t = round(now); }
      else lastSetting = event('setting', { key: k, from: show(known[k]), to: show(s[k]) });
    }
    known = s;
  });

  const pressedAt: Record<Side, number[]> = { left: [0, 0, 0, 0], right: [0, 0, 0, 0] };
  const gesture: Record<Side, { name: string; since: number }> = { left: { name: 'none', since: 0 }, right: { name: 'none', since: 0 } };
  function watchHands(now: number, ctx: FrameContext) {
    for (const hand of SIDES) {
      const h = ctx.tracking.hands[hand], g = gesture[hand];
      if (h.appeared) event('hand', { hand, seen: true });
      if (h.vanished) event('hand', { hand, seen: false });
      for (let f = 0; f < 4; f++) {
        const p = h.pinch[f];
        if (p.pressed) { pressedAt[hand][f] = now; event('press', { hand, finger: FINGERS[f], x: h.cursor.x, y: h.cursor.y, ui: ctx.uiCapture[hand] }); }
        if (p.released) event('release', { hand, finger: FINGERS[f], held: (now - pressedAt[hand][f]) / 1000 });
      }
      if (h.gesture !== g.name) { event('gesture', { hand, from: g.name, to: h.gesture, after: (now - g.since) / 1000 }); g.name = h.gesture; g.since = now; }
    }
  }

  // ───────── numbers
  let delegate = '', size = '', last = 0, since = 0, pictures = 0, drawn = 0, left = 0, right = 0, results = 0, age = 0, model = 0, faces = 0, faceAge = 0, faceModel = 0, arms = 0, work = 0, face = 0;
  let eye: Readonly<Vec3> = { x: 0, y: 0, z: 0 };
  function closeSecond(now: number, ctx: FrameContext, load: Readonly<TrackingLoad> | null) {
    const s = (now - since) / 1000, p = deps.probe(), d = p.drawing, row: (number | string)[] = [round(now), round(pictures / s), round(drawn / s)];
    for (const n of NUMBERS) samples[n].into(row);
    row.push(round(results / s), results ? round(age / results) : 0, results ? round(model / results) : 0, round(faces / s), faces ? round(faceAge / faces) : 0, faces ? round(faceModel / faces) : 0, round(arms / s), round(load?.cameraFps ?? 0),
      ...[left, right, face].map(n => Math.round(100 * n / pictures)), round(eye.x, 2), round(eye.y, 2), round(eye.z, 2), round(d.parallax, 2), round(p.head.lagMs), round(p.head.strength, 2),
      d.width, d.height, d.samples, round(d.gpuMs, 2), p.mode, ctx.view, p.mode === 'music' ? p.instrument : '', settings.value.quality, load?.loading ? 1 : 0, p.away ? 1 : 0,
      Math.round(((performance as any).memory?.usedJSHeapSize ?? 0) / 1048576));
    if (p.delegate !== delegate) event('delegate', { from: delegate, to: delegate = p.delegate });
    const now3d = `${d.width}x${d.height}, ${d.samples} samples`;
    if (now3d !== size) event('drawing', { size: size = now3d, why: d.reason });
    seconds.push(row);
    if (seconds.length > SECONDS) seconds.shift();
    since = now; pictures = drawn = left = right = face = results = age = model = faces = faceAge = faceModel = arms = 0;
  }

  // ───────── files
  const header = (extra: Flat = {}): LogHeader => {
    const { cameraId, micId, scaleCamera: _, cameraAngles: _a, ...rest } = settings.value, d = deps.describe();
    return { ...d, app: { version: deps.version, saved: new Date().toISOString(), now: round(clock()), ...d.app as Flat, ...extra },
      settings: { ...rest, camera: cameraId ? 'chosen' : 'default', microphone: micId ? 'chosen' : 'default' } };
  };
  const body = (rows = SECONDS, lines = EVENTS): LogBody => ({ columns: COLUMNS, seconds: seconds.slice(-rows), events: events.slice(-lines), tasks });
  async function text() {
    let blocks = [...old.map(b => b.bytes), writer.bytes().slice()];
    const h = header(), b = body(), lines = summarise(h, b, follow());
    for (;;) {
      const out = await writeLog(lines, h, b, blocks);
      if (out.length <= MAX_FILE || blocks.length < 2) return out;
      blocks = blocks.slice(Math.ceil(blocks.length * Math.min(0.5, 1.05 - MAX_FILE / out.length))); // the oldest points go first
    }
  }
  const stamp = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`; };
  const put = (s: string, name: string) => deps.save(new Blob([s], { type: 'application/json' }), name);

  // ───────── what survives a crash: the last two minutes without the points
  let kept = 0, closed = false;
  const keep = () => { if (!closed) try { storage?.setItem(LIVE, JSON.stringify({ header: header(), body: body(120, 300) })); } catch { /* full or blocked */ } };
  const idle: (cb: () => void) => void = 'requestIdleCallback' in globalThis ? cb => requestIdleCallback(cb, { timeout: 1000 }) : cb => { setTimeout(cb, 0); };
  let unfinished: string | null = null;
  try {
    const live = storage?.getItem(LIVE);
    if (live) { storage!.setItem(LEFT, live); storage!.removeItem(LIVE); }
    unfinished = storage?.getItem(LEFT) ?? null;
  } catch { /* blocked */ }
  const diag: Diag = {
    event(name, data) { event(name, data); }, error,
    beginTask(id, prompt) { diag.endTask('skipped'); tasks.push({ id, prompt, start: round(clock()), end: 0, result: 'open' }); if (tasks.length > 200) tasks.shift(); event('task', { id }); },
    endTask(result) {
      const t = tasks.at(-1);
      if (t?.result === 'open') { t.result = result; t.end = round(clock()); event('task', { id: t.id, result }); }
    },
    record(m, now) {
      room(now); writer.record(m, now);
      if (m.type === 'hands') { results++; age += now - m.ts; model += m.ms; } else if (m.type === 'face') {
        faces++; faceAge += now - m.ts; faceModel += m.ms;
        const im = m.face?.image, u = im ? (im[0] + im[2] + im[4] + im[6]) / 4 : NaN;
        headT.push(m.ts);
        // The way the picture is meant to go, so that a change of these settings does not blur the measurement.
        headX.push(settings.value.cameraMirrored !== settings.value.headFlip ? u : 1 - u); trim(headT, headX, now);
      } else arms++;
    },
    cost(part, ms) { samples[part].add(ms); work += ms; },
    frame(now, ctx, from, load) {
      room(now); writer.picture(now, ctx.view === 'ar', from);
      if (from) { eye = from; drawn++; eyeT.push(now); eyeX.push(ctx.view === 'room' ? from.x : NaN); trim(eyeT, eyeX, now); }
      if (last) samples.gap.add(now - last); else since = now;
      last = now; samples.work.add(work); work = 0;
      pictures++;
      if (ctx.tracking.head.present) face++;
      if (ctx.tracking.hands.left.present) left++;
      if (ctx.tracking.hands.right.present) right++;
      watchHands(now, ctx);
      if (now - since >= 1000) { closeSecond(now, ctx, load); if (now - kept > 5000) { kept = now; idle(keep); } }
    },
    text,
    async save() { const s = await text(), path = await put(s, `jarvis-log_${stamp()}.json`); event('saved', { kb: s.length / 1000 }); return path; },
    saveLast: unfinished === null ? null : async () => {
      const { header: h, body: b } = JSON.parse(unfinished!) as { header: LogHeader; body: LogBody };
      (h.app as Flat).ended = String((deps.describe().app as Flat | undefined)?.lastExit ?? 'stopped or shut off');
      const path = await put(await writeLog(summarise(h, b), h, b, []), `jarvis-log_${stamp()}_last-session.json`);
      storage?.removeItem(LEFT); diag.saveLast = null;
      return path;
    },
    close() { closed = true; try { storage?.removeItem(LIVE); } catch { /* blocked */ } },
  };
  return diag;
}
