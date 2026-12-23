import type { TrackingLoad } from '../core/types';
import { clamp } from '../core/math';

export type Chip = 'integrated' | 'discrete' | 'software';

/** What kind of graphics chip draws, from its driver name. Anything unknown counts as integrated: it starts cheap and works its way up. */
export function chipKind(renderer: string): Chip {
  if (/swiftshader|llvmpipe|basic render|software/i.test(renderer)) return 'software';
  if (/nvidia|geforce|quadro|\b[rg]tx\b|radeon\s*(\(tm\)\s*)?(rx|pro)\b|arc(\(tm\))?\s*(pro\s*)?[ab]\d{2,3}m?\b/i.test(renderer)) return 'discrete';
  return 'integrated';
}

export interface Limits {
  /** pixels at share 1 */
  pixels: number;
  /** the picture never gets smaller than this */
  floor: number;
  /** share to begin with */
  start: number;
  /** multisampling may be used at all / is on from the beginning */
  msaa: boolean; startMsaa: boolean;
  /** GPU milliseconds per picture that leave enough of the chip for hand tracking */
  budget: number;
  /** Trust `budget` alone, before anything has gone wrong. Off for a quality the user picked: that gives way to real trouble only. */
  eager: boolean;
}

export interface Reading {
  /** ms since the previous drawn picture */
  dt: number;
  /** GPU ms of one finished picture, 0 = not measured this time */
  gpuMs: number;
  /** TrackingFrame.frameId */
  frameId: number;
  load: Readonly<TrackingLoad> | null;
}

const ROOM = 'room to spare';
const WINDOW = 750, SETTLE = 350, RETRY = 30_000, MAX_RETRY = 300_000;
/** No hand tracking: only the picture itself needs the chip. */
const FREE_BUDGET = 9;
/** 4x multisampling costs about this much more, measured on an Intel UHD 770 */
const MSAA_COST = 1.75;

const median = (a: number[]) => (a.length ? a.sort((x, y) => x - y)[a.length >> 1] : 0);
/** Mean without the slowest tenth: a single hitch does not count, every fourth picture arriving late does. */
const typical = (a: number[]) => { const b = [...a].sort((x, y) => x - y).slice(0, a.length < 10 ? undefined : -Math.ceil(a.length / 10)); return b.reduce((x, y) => x + y, 0) / b.length; };

/**
 * Decides how many pixels are drawn. Hand tracking runs on the same chip and suffers long before the picture stutters,
 * so three things are watched: hand results per camera picture, the time between pictures, and GPU time per picture.
 * It gives way within one or two windows, takes several good ones to come back, and remembers what did not work.
 */
export class ResolutionGovernor {
  /** share of the allowed pixels, 0..1 */
  share = 1;
  msaa = false;
  /** last settled GPU time per picture, ms */
  gpuMs = 0;
  /** why the last change happened */
  reason = '';

  private now = 0; private from = 0; private quietUntil = 0;
  private frames: number[] = []; private gpu: number[] = [];
  private firstId = -1; private lastId = -1; private half = 0; private halfId = 0;
  private bad = 0; private good = 0;
  /** Last step down, to be judged by the next window. */
  private step: { trouble: number; share: number; msaa: boolean; deep: boolean } | null = null;
  /** Load at which things went wrong, in shares (multisampling counted in), and what a full share cost then. */
  private ceiling = Infinity; private ceilingCost = 0; private ceilingUntil = 0;
  private wait = RETRY;
  /** what worked before the last step up */
  private safe = Infinity;
  /** multisampling was on before it was not wanted for a while */
  private parked = false;
  /** Rendering turned out not to be the problem: leave the resolution alone until then. */
  private restUntil = 0; private rest = RETRY;

  constructor(private limits: Limits) { this.configure(limits); }

  /** Start over with other limits. */
  configure(l: Limits): void {
    this.limits = l;
    this.share = clamp(l.start, this.least(), 1); this.msaa = l.msaa && l.startMsaa; this.parked = l.startMsaa;
    this.reason = ''; this.gpuMs = 0; this.forget();
  }
  /** The window changed size. Keeps the number of pixels, which is what the chip feels, unless a fresh start would be bolder. */
  resize(l: Limits): void {
    if (l.pixels === this.limits.pixels) return;
    const drawn = this.share * this.limits.pixels, proven = this.reason !== '' && this.reason !== ROOM;
    this.limits = l;
    this.share = clamp(Math.max(drawn / l.pixels, proven ? 0 : l.start), this.least(), 1);
    this.ceiling = this.safe = Infinity; this.settle();
  }
  /** Old experience does not count any more, but do not jump either. */
  forget(): void {
    this.ceiling = this.safe = Infinity; this.wait = this.rest = RETRY; this.restUntil = 0; this.step = null; this.bad = this.good = 0;
    this.settle();
  }

  /** Something else is on screen now, which may or may not need multisampling. */
  allow(msaa: boolean): void {
    if (msaa !== this.limits.msaa) {
      this.limits = { ...this.limits, msaa };
      if (msaa) this.msaa = this.parked; else { this.parked = this.msaa; this.msaa = false; }
    }
    this.forget();
  }

  private settle(): void { this.quietUntil = this.now + SETTLE; this.clear(); }
  private clear(): void { this.frames.length = this.gpu.length = 0; this.firstId = -1; this.half = 0; this.from = this.now; }

  /** Call once per drawn picture. True when `share` or `msaa` changed. */
  sample(r: Reading): boolean {
    this.now += Math.min(r.dt, 1000);
    // Models being prepared, a hidden window or a sleeping laptop say nothing about the picture.
    if (r.dt <= 0 || r.dt > 1000 || r.load?.loading) { this.settle(); return false; }
    if (this.now < this.quietUntil) { this.clear(); return false; }
    this.frames.push(r.dt);
    if (r.gpuMs > 0) this.gpu.push(r.gpuMs);
    if (this.firstId < 0 || r.frameId < this.firstId) this.firstId = r.frameId;
    if (this.half === 0 && this.now - this.from >= WINDOW / 2) { this.half = this.frames.length; this.halfId = r.frameId; }
    this.lastId = r.frameId;
    const span = this.now - this.from;
    if (span < WINDOW || this.frames.length < 5) return false;
    // Trouble that began in the middle of this window has not shown its full size yet; a step measured against it would seem useless.
    const growing = typical(this.frames.slice(this.half)) > typical(this.frames.slice(0, this.half)) * 1.25
      || (this.lastId - this.halfId) * 1.5 + 2 < this.halfId - this.firstId;
    const frame = typical(this.frames), gpu = median(this.gpu), results = ((this.lastId - this.firstId) * 1000) / span;
    this.clear();
    if (growing) { this.bad = 1; this.good = 0; return false; }
    return this.judge(frame, gpu, results, r.load);
  }

  private judge(frame: number, gpu: number, results: number, load: Readonly<TrackingLoad> | null): boolean {
    const l = this.limits, tracking = load !== null && load.cameraFps > 4, budget = tracking ? l.budget : FREE_BUDGET;
    this.gpuMs = gpu;
    // 1 = exactly on the edge of trouble. A window catches one result more or less, hence no finer than 0.8.
    const behind = tracking ? (0.8 * Math.min(30, load.cameraFps)) / Math.max(0.5, results) : 0;
    const late = tracking && behind > 0.85 ? load.latencyMs / 90 : 0; // smoothed by the tracker, so on its own it only shows the past
    const slow = frame / 20.5;
    const over = l.eager && gpu > 0 ? gpu / (budget * 1.5) : 0;
    const trouble = Math.max(behind, late, slow, over);

    // Cheaper content (a model was removed, another mode) makes old limits meaningless.
    if (this.ceiling < Infinity && (this.now > this.ceilingUntil || (gpu > 0 && this.ceilingCost > 0 && gpu / this.load() < this.ceilingCost * 0.7))) this.ceiling = Infinity;

    if (trouble > 1) {
      this.good = 0;
      // Did the last step help? If not, the chip was not busy drawing: a slow processor, other programs, a camera in the dark.
      const s = this.step;
      if (s && over <= 1 && trouble > s.trouble * 0.93) {
        // Tracking collapses at an edge rather than bit by bit: one step can end just short of it, so try a bold one before giving up.
        if (!s.deep && trouble !== slow && this.share > this.least() * 1.1) {
          s.deep = true; this.bad = 0;
          return this.change(Math.max(this.least(), this.share / 1.7), false, 'tracking starved');
        }
        this.step = null; this.bad = 0;
        this.restUntil = this.now + this.rest; this.rest = Math.min(MAX_RETRY, this.rest * 2);
        return this.change(s.share, s.msaa, 'no gain');
      }
      if (this.now < this.restUntil) return false;
      // Nothing to gain: the pictures are cheap already, or late although the chip is done early.
      if (gpu > 0 && (gpu < 1.2 || (trouble === slow && gpu < budget * 0.8))) { this.bad = 0; return false; }
      if (++this.bad < 2 && trouble < 1.45) return false;
      this.bad = 0;
      const tried = this.reason === ROOM && this.safe < this.load();
      this.ceiling = tried ? this.safe : this.load() * 0.94; this.ceilingCost = gpu / this.load();
      this.ceilingUntil = this.now + this.wait; this.wait = tried ? Math.min(MAX_RETRY, this.wait * 2) : RETRY;
      const why = trouble === over ? 'gpu time' : trouble === slow ? 'slow picture' : 'tracking starved';
      const before = { trouble, share: this.share, msaa: this.msaa, deep: false };
      // A picture that just misses the display's next frame looks no faster until it fits: aim well below.
      let target = tried ? this.safe : this.load() / clamp(why === 'slow picture' ? trouble * 1.35 : trouble, 1.25, 2.6);
      if (gpu > budget) target = Math.min(target, (this.load() * budget * 0.9) / gpu);
      const change = this.change(clamp(target, Math.min(this.share, this.least()), this.share), false, why); // multisampling goes first
      this.step = change ? before : null;
      return change;
    }

    this.bad = 0; this.step = null;
    // (a 50 Hz panel sits just below the edge all the time)
    if (Math.max(behind, late, over) > 0.93 || slow > 0.985 || (tracking && load.latencyMs > 60)) { this.good = 0; return false; }
    if (this.now > this.restUntil) this.rest = RETRY;
    if (++this.good < (this.reason === '' ? 3 : this.reason === ROOM ? 4 : 8)) return false;
    this.good = 0;
    // Room for more? Straight to what fits, in few visible steps.
    let next = Math.min(this.load() * (gpu > 0 ? 2.5 : 1.4), this.ceiling);
    if (gpu > 0) next = Math.min(next, (this.load() * budget * 0.92) / gpu);
    if (this.ceiling < Infinity) next = Math.min(next, Math.sqrt(this.load() * this.ceiling)); // halfway to what failed: the edge lies in between
    this.safe = this.load();
    if (this.share < 1) return next > this.share * 1.12 && this.change(Math.min(1, next), this.msaa, ROOM);
    return l.msaa && !this.msaa && next >= MSAA_COST && this.change(1, true, ROOM);
  }

  private least(): number { return Math.min(1, this.limits.floor / this.limits.pixels); }
  /** what is drawn now, in shares without multisampling */
  private load(): number { return this.share * (this.msaa ? MSAA_COST : 1); }

  private change(share: number, msaa: boolean, reason: string): boolean {
    if (Math.abs(share - this.share) < 0.005 && msaa === this.msaa) return false;
    this.share = share; this.msaa = msaa; this.reason = reason;
    this.settle();
    return true;
  }
}
