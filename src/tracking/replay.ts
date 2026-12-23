/**
 * Recorded model output, back through the real filters and gestures.
 *
 * Record:  const lines: string[] = [];
 *          const off = tracker.onRaw((m, now) => lines.push(JSON.stringify(packRaw(m, now))));
 * Replay:  const core = new TrackingCore(false);
 *          core.view = 'ar'; core.configure(settings, screen);      // as they were while recording, cameraMirrored included
 *          replay(core, lines.map((l) => unpackRaw(JSON.parse(l))), (now) => { ...read core.frame... });
 *
 * The tap sits before everything the app does to the data (mirroring, identity, filters), so a recording stays useful
 * when those change. `m.ts` is the capture time, `now` the arrival time, both performance.now() ms.
 */
import type { TrackingCore } from './core';
import type { RawMessage } from './protocol';

export interface RawRecord { now: number; m: RawMessage }

const round = (a: ArrayLike<number>, digits: number) => Array.from(a, (v) => +v.toFixed(digits));
const floats = (a: ArrayLike<number>) => Float32Array.from(Object.values(a));

/** Plain JSON: 5 digits are a hundredth of a pixel in the picture and a hundredth of a millimetre in space. */
export function packRaw(m: RawMessage, now: number): object {
  const o = { now: +now.toFixed(2), m: { ...m, ts: +m.ts.toFixed(2), ms: +m.ms.toFixed(1) } as any };
  if (m.type === 'hands') o.m.hands = m.hands.map((h) => ({ ...h, score: +h.score.toFixed(3), image: round(h.image, 5), world: round(h.world, 5) }));
  else if (m.type === 'pose') o.m.pose = m.pose && { image: round(m.pose.image, 5), world: round(m.pose.world, 5) };
  else if (m.face) {
    o.m.face = { ...m.face, image: round(m.face.image, 5), matrix: round(m.face.matrix, 5) };
    for (const k of ['jawOpen', 'smile', 'browRaise', 'blinkLeft', 'blinkRight'] as const) o.m.face[k] = +m.face[k].toFixed(3);
  }
  return o;
}
/** Also reads a record that went through JSON.stringify without packRaw. */
export function unpackRaw(o: any): RawRecord {
  const m = { ...o.m }, points = (p: any) => p && { ...p, image: floats(p.image), ...(p.world ? { world: floats(p.world) } : { matrix: floats(p.matrix) }) };
  if (m.type === 'hands') m.hands = m.hands.map(points); else m[m.type] = points(m[m.type]);
  return { now: o.now, m };
}

export function pushRaw(core: TrackingCore, m: RawMessage, now: number) {
  if (m.type === 'hands') core.pushHands(m.hands, m.width, m.height, m.ts, now);
  else if (m.type === 'face') core.pushFace(m.face, m.width, m.height, m.ts);
  else core.pushPose(m.pose, m.width, m.height, m.ts);
}

/** Feeds the records in order and updates the core `hz` times a second in between, like the app does. `onFrame` runs after
 *  every update; `tail` ms of updates follow the last record. Returns the time of the last update. */
export function replay(core: TrackingCore, records: readonly RawRecord[], onFrame: (now: number) => void = () => {}, { hz = 60, tail = 300 } = {}): number {
  if (!records.length) return 0;
  const step = 1000 / hz, end = records[records.length - 1].now + tail;
  let now = records[0].now, i = 0;
  for (; now <= end; now += step) {
    while (i < records.length && records[i].now <= now) { pushRaw(core, records[i].m, records[i].now); i++; }
    core.update(step / 1000, now);
    onFrame(now);
  }
  return now - step;
}
