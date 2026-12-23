/**
 * The test log file, and everything needed to write and read it. Runs in the app and directly in Node (type imports only).
 *
 * One JSON object, saved as text so that it can be opened, checked and mailed:
 *   what, format      what this file is; format = LOG_FORMAT
 *   privacy           says that it holds points and numbers only
 *   summary           readable lines, enough for a first look without any tool
 *   header            machine, screen, camera and settings, see LogHeader
 *   data              base64( gzip( u32le length of J | J as UTF-8 JSON | moves ) )
 *     J               { columns, seconds, events, tasks }: one row per second in the order of `columns`; times are performance.now() ms
 *     moves           what the models delivered and when each picture was drawn, for an exact replay:
 *                     blocks of ( u32le length | bytes ), each about 10 s long and readable on its own.
 *
 * Inside a block every number is a zigzag varint and most are differences to the previous one of the same kind, which start at 0:
 *   kind 0  picture    now, view (0 room, 1 ar) + 2 if the 3D scene was drawn
 *   kind 1  hands      ts, now - ts, ms, width, height, count, per hand: side (0 left, 1 right), score, 63 image and 63 world numbers
 *   kind 2  face       ts, now - ts, ms, width, height, found, 28 image numbers, 16 matrix numbers, 5 expression numbers
 *   kind 3  pose       ts, now - ts, ms, width, height, found, 18 image numbers, 18 world numbers
 *   kind 4  eye        x, y, z of the eye the last picture was drawn from, after head parallax; only when it has changed
 * Times are in 0.1 ms, `now` and `ts` as differences; points in Q units, as differences to the last hand of that side, face or pose.
 *
 * Read it with `const log = await readLog(text)`. log.records fits replay() in tracking/replay.ts as it is; log.pictures has
 * the time of every tracker.update() and how many records had arrived before it.
 */
import type { RawFace, RawHand, RawMessage, RawPose } from '../tracking/protocol';

export const LOG_FORMAT = 1;
export const LOG_WHAT = 'Jarvis Reality test log';
/** Steps per unit: a sixth of a camera pixel, 0.05 mm, 0.1 mm. */
export const Q = { image: 8192, world: 20000, body: 10000, rotation: 16384, shift: 100, amount: 1000, time: 10, eye: 1000 } as const;

type Timed = Pick<RawMessage, 'ts' | 'ms' | 'width' | 'height'>;
/** now: arrival on the main thread */
export interface LogRecord { now: number; m: RawMessage }
export interface LogPicture { now: number; ar: boolean; drawn: boolean; /** records[0..after) had arrived */ after: number;
  /** where the scene was drawn from, world units. Undefined in logs from before this was kept. */ eye?: { x: number; y: number; z: number } }

export type Flat = Record<string, string | number | boolean>;
export interface LogHeader { [group: string]: string | number | boolean | Flat | null }
export interface LogEvent { t: number; e: string; [field: string]: string | number | boolean }
export interface LogTask { id: string; prompt: string; start: number; end: number; result: 'done' | 'missed' | 'skipped' | 'open' }
export interface LogBody { columns: readonly string[]; seconds: (number | string)[][]; events: LogEvent[]; tasks: LogTask[] }
export interface LogFile extends LogBody { summary: string[]; header: LogHeader; records: LogRecord[]; pictures: LogPicture[] }

// ───────── moves ─────────
/** Appends numbers to a byte buffer that grows as needed. */
export class MoveWriter {
  private b: Uint8Array; private n = 0;
  private lastAt = 0; private lastTs = 0; private w = 0; private h = 0;
  private hand = [new Int32Array(126), new Int32Array(126)]; private face = new Int32Array(49); private pose = new Int32Array(36); private eye = new Int32Array(3);
  constructor(size = 1 << 16) { this.b = new Uint8Array(size); }
  get length() { return this.n; }
  bytes() { return this.b.subarray(0, this.n); }
  /** Starts a new block in the same memory. */
  reset() { this.n = this.lastAt = this.lastTs = this.w = this.h = 0; for (const a of [...this.hand, this.face, this.pose, this.eye]) a.fill(0); }

  private int(v: number) {
    v |= 0; // NaN and Infinity become 0
    let z = ((v << 1) ^ (v >> 31)) >>> 0;
    while (z > 127) { this.b[this.n++] = (z & 127) | 128; z >>>= 7; }
    this.b[this.n++] = z;
  }
  private room(bytes: number) {
    if (this.n + bytes <= this.b.length) return;
    const b = new Uint8Array(Math.max(this.b.length, bytes) * 2); b.set(this.b); this.b = b;
  }
  private points(a: ArrayLike<number>, from: number, count: number, scale: number, last: Int32Array, at: number) {
    for (let i = 0; i < count; i++) { const v = Math.round(a[from + i] * scale) | 0; this.int(v - last[at + i]); last[at + i] = v; }
  }
  private head(kind: number, m: Timed, now: number) {
    this.room(1024);
    const ts = Math.round(m.ts * Q.time), at = Math.round(now * Q.time);
    this.int(kind); this.int(ts - this.lastTs); this.int(at - ts); this.int(Math.round(m.ms * Q.time));
    this.int(m.width - this.w); this.int(m.height - this.h);
    this.lastTs = ts; this.w = m.width | 0; this.h = m.height | 0;
  }
  picture(at: number, ar: boolean, eye: { x: number; y: number; z: number } | null) {
    this.room(48);
    const v = Math.round(at * Q.time);
    this.int(0); this.int(v - this.lastAt); this.int((ar ? 1 : 0) + (eye ? 2 : 0)); this.lastAt = v;
    if (!eye) return;
    const e = [eye.x, eye.y, eye.z], a = this.eye;
    if (e.some((c, i) => (Math.round(c * Q.eye) | 0) !== a[i])) { this.int(4); this.points(e, 0, 3, Q.eye, a, 0); }
  }
  record(m: RawMessage, now: number) { if (m.type === 'hands') this.hands(m, m.hands, now); else if (m.type === 'face') this.faces(m, m.face, now); else this.poses(m, m.pose, now); }
  private hands(m: Timed, hands: readonly RawHand[], now: number) {
    this.head(1, m, now); this.int(hands.length);
    for (const h of hands) {
      this.room(1024);
      const side = h.label === 'left' ? 0 : 1, last = this.hand[side];
      this.int(side); this.int(Math.round(h.score * Q.amount));
      this.points(h.image, 0, 63, Q.image, last, 0); this.points(h.world, 0, 63, Q.world, last, 63);
    }
  }
  private faces(m: Timed, f: RawFace | null, now: number) {
    const a = this.face;
    this.head(2, m, now); this.int(f ? 1 : 0);
    if (!f) return;
    this.points(f.image, 0, 28, Q.image, a, 0);
    this.points(f.matrix, 0, 12, Q.rotation, a, 28); this.points(f.matrix, 12, 4, Q.shift, a, 40);
    this.points([f.jawOpen, f.smile, f.browRaise, f.blinkLeft, f.blinkRight], 0, 5, Q.amount, a, 44);
  }
  private poses(m: Timed, p: RawPose | null, now: number) {
    this.head(3, m, now); this.int(p ? 1 : 0);
    if (!p) return;
    this.points(p.image, 0, 18, Q.image, this.pose, 0); this.points(p.world, 0, 18, Q.body, this.pose, 18);
  }
}

export function readMoves(block: Uint8Array, records: LogRecord[], pictures: LogPicture[]) {
  let n = 0, lastAt = 0, lastTs = 0, width = 0, height = 0;
  const hand = [new Int32Array(126), new Int32Array(126)], face = new Int32Array(49), pose = new Int32Array(36), lastEye = new Int32Array(3);
  let eye: LogPicture['eye'];
  const int = () => {
    let z = 0, shift = 0, c: number;
    do { c = block[n++]; z |= (c & 127) << shift; shift += 7; } while (c & 128);
    return (z >>> 1) ^ -(z & 1);
  };
  const points = (last: Int32Array, at: number, count: number, scale: number) => {
    const a = new Float32Array(count);
    for (let i = 0; i < count; i++) a[i] = (last[at + i] = (last[at + i] + int()) | 0) / scale;
    return a;
  };
  while (n < block.length) {
    const kind = int();
    if (kind === 0) { const now = (lastAt += int()) / Q.time, v = int(); pictures.push({ now, ar: !!(v & 1), drawn: !!(v & 2), after: records.length, ...(eye && { eye }) }); continue; }
    if (kind === 4) { const [x, y, z] = points(lastEye, 0, 3, Q.eye); eye = { x, y, z }; if (pictures.length) pictures[pictures.length - 1].eye = eye; continue; }
    const ts = (lastTs += int()), now = (ts + int()) / Q.time, ms = int() / Q.time;
    const t: Timed = { ts: ts / Q.time, ms, width: (width += int()), height: (height += int()) }, count = int();
    if (kind === 1) {
      const hands: RawHand[] = [];
      for (let i = 0; i < count; i++) {
        const side = int(), score = int() / Q.amount;
        hands.push({ label: side ? 'right' : 'left', score, image: points(hand[side], 0, 63, Q.image), world: points(hand[side], 63, 63, Q.world) });
      }
      records.push({ now, m: { type: 'hands', ...t, hands } });
    } else if (kind === 2) {
      if (!count) { records.push({ now, m: { type: 'face', ...t, face: null } }); continue; }
      const image = points(face, 0, 28, Q.image), matrix = new Float32Array(16);
      matrix.set(points(face, 28, 12, Q.rotation)); matrix.set(points(face, 40, 4, Q.shift), 12);
      const [jawOpen, smile, browRaise, blinkLeft, blinkRight] = points(face, 44, 5, Q.amount);
      records.push({ now, m: { type: 'face', ...t, face: { image, matrix, jawOpen, smile, browRaise, blinkLeft, blinkRight } } });
    } else if (kind === 3) records.push({ now, m: { type: 'pose', ...t, pose: count ? { image: points(pose, 0, 18, Q.image), world: points(pose, 18, 18, Q.body) } : null } });
    else throw new Error(`Damaged log: unknown record ${kind}`);
  }
}

// ───────── file ─────────
const through = async (bytes: Uint8Array, s: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(s)).arrayBuffer());
function toBase64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x6000) s += btoa(String.fromCharCode(...b.subarray(i, i + 0x6000))); // a multiple of 3: no padding inside
  return s;
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export async function writeLog(summary: string[], header: LogHeader, body: LogBody, blocks: readonly Uint8Array[]): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(body));
  const all = new Uint8Array(4 + json.length + blocks.reduce((n, b) => n + 4 + b.length, 0)), view = new DataView(all.buffer);
  view.setUint32(0, json.length, true); all.set(json, 4);
  let n = 4 + json.length;
  for (const b of blocks) { view.setUint32(n, b.length, true); all.set(b, n + 4); n += 4 + b.length; }
  return JSON.stringify({
    what: LOG_WHAT, format: LOG_FORMAT,
    privacy: 'Hand, face and arm points and speed numbers only. No pictures, no sound, no names.',
    summary, header, data: toBase64(await through(all, new CompressionStream('gzip'))),
  }, null, 1);
}
export async function readLog(text: string): Promise<LogFile> {
  const f = JSON.parse(text);
  if (f?.what !== LOG_WHAT) throw new Error('This is not a Jarvis Reality test log.');
  if (f.format !== LOG_FORMAT) throw new Error(`Test log format ${f.format}; this reader knows ${LOG_FORMAT}.`);
  const all = await through(fromBase64(f.data), new DecompressionStream('gzip')), view = new DataView(all.buffer);
  const size = view.getUint32(0, true), body: LogBody = JSON.parse(new TextDecoder().decode(all.subarray(4, 4 + size)));
  const records: LogRecord[] = [], pictures: LogPicture[] = [];
  for (let n = 4 + size; n < all.length;) { const len = view.getUint32(n, true); readMoves(all.subarray(n + 4, n + 4 + len), records, pictures); n += 4 + len; }
  return { summary: f.summary, header: f.header, ...body, records, pictures };
}
