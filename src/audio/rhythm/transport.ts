import type { Transport } from '../../core/types';
import { BeatMap } from './beatMap';

export const MIN_BPM = 50, MAX_BPM = 220;
/** Steps are announced this many seconds early, which hides main-thread stalls of the same length. */
export const LOOKAHEAD = 0.14;
const TICK_MS = 25;
const START_DELAY = 0.06;
/** Time for a tempo change to reach the audio thread before it takes effect. */
const TEMPO_LEAD = 0.03;
/** A step this late (after a long stall) is dropped instead of being played in a burst. */
const MAX_LATE = 0.04;

export type TransportEvent = 'start' | 'stop' | 'tempo';
export interface RhythmTransport extends Transport {
  /** Beat position in context seconds. Read only. */
  readonly map: BeatMap;
  /** Fired after start, stop and every tempo change (the change is the last segment of `map`). */
  onChange(cb: (e: TransportEvent) => void): () => void;
  /** Runs one scheduler pass; called by the internal timer. */
  tick(): void;
  dispose(): void;
}

/** Interval timer in a worker, or a plain interval where workers do not exist (tests). */
function createTicker(cb: () => void): { set(on: boolean): void; dispose(): void } {
  let worker: Worker | null = null, id: ReturnType<typeof setInterval> | undefined, on = false;
  const local = () => { clearInterval(id); id = on ? setInterval(cb, TICK_MS) : undefined; };
  if (typeof Worker !== 'undefined') {
    worker = new Worker(new URL('./clock.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = cb;
    worker.onerror = () => { worker?.terminate(); worker = null; local(); };
  }
  return {
    set(v) { on = v; if (worker) worker.postMessage(v ? TICK_MS : 0); else local(); },
    dispose() { on = false; clearInterval(id); worker?.terminate(); worker = null; },
  };
}

/**
 * Sample-accurate musical clock. All positions derive from `ctx.currentTime` through a BeatMap, never from
 * counting ticks. A new tempo starts at the last step already announced, so nothing scheduled is ever retimed.
 */
export function createTransport(ctx: BaseAudioContext): RhythmTransport {
  const map = new BeatMap();
  const steps = new Set<(step: number, when: number) => void>();
  const subs = new Set<(e: TransportEvent) => void>();
  let bpm = 100, running = false, nextStep = 0, lastWhen = 0;
  map.reset(0, 0, bpm / 60);

  const change = (e: TransportEvent) => { for (const s of subs) s(e); };
  const boundary = (beats: number): number => {
    const now = ctx.currentTime;
    if (!running) return now + 0.005;
    let k = Math.floor(map.beatAt(now) / beats) + 1, t = map.timeAt(k * beats);
    while (t <= now) t = map.timeAt(++k * beats);
    return t;
  };
  const tick = () => {
    if (!running) return;
    const now = ctx.currentTime;
    // One second of history keeps positionBars() exact for slightly past times.
    map.prune(now - 1);
    const late = Math.ceil(map.beatAt(now - MAX_LATE) * 4);
    if (late > nextStep) nextStep = late;
    for (;;) {
      const when = map.timeAt(nextStep / 4);
      if (when >= now + LOOKAHEAD) return;
      const s = nextStep++;
      lastWhen = when;
      for (const cb of steps) cb(s, when);
      if (!running) return;
    }
  };
  const ticker = createTicker(tick);

  return {
    map, tick,
    get running() { return running; },
    get bpm() { return bpm; },
    set bpm(v) {
      if (!Number.isFinite(v)) return;
      v = Math.min(MAX_BPM, Math.max(MIN_BPM, v));
      if (v === bpm) return;
      bpm = v;
      if (running) map.setRate(Math.max(ctx.currentTime + TEMPO_LEAD, lastWhen), bpm / 60);
      else map.reset(0, 0, bpm / 60);
      change('tempo');
    },
    nextBeat: () => boundary(1),
    nextBar: () => boundary(4),
    nextSixteenth: () => boundary(0.25),
    positionBars: (at = ctx.currentTime) => (running ? Math.max(0, map.beatAt(at) / 4) : 0),
    start() {
      if (running) return;
      running = true; nextStep = 0;
      lastWhen = ctx.currentTime + START_DELAY;
      map.reset(lastWhen, 0, bpm / 60);
      change('start');
      tick();
      ticker.set(true);
    },
    stop() {
      if (!running) return;
      running = false;
      ticker.set(false);
      change('stop');
    },
    onStep(cb) { steps.add(cb); return () => { steps.delete(cb); }; },
    onChange(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    dispose() { running = false; ticker.dispose(); steps.clear(); subs.clear(); },
  };
}
