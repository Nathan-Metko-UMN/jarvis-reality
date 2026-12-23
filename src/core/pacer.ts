/** Decides which animation frames draw the 3D scene. Tracking, sound, UI and gestures still run on every one. */
export interface Pacer {
  /** Call once per requestAnimationFrame. loading: tracking models are being prepared and need the graphics chip. */
  shouldDraw(nowMs: number, loading: boolean): boolean;
}

/** Enough to see that the app is alive, while the models compile their shaders on the same chip. */
const LOADING_MS = 100;
const SAMPLES = 48;

/**
 * Panels up to 109 Hz get every frame; faster ones every 2nd, 3rd ... so that at least 55 pictures a second remain
 * (120 -> 60, 144 -> 72, 165 -> 55, 240 -> 60). Whole display frames only: anything else would judder.
 */
export function createPacer(): Pacer {
  const gaps: number[] = [];
  let last = -1, drawn = -Infinity, period = 0, fresh = 0;
  return {
    shouldDraw(nowMs, loading) {
      const gap = nowMs - last;
      if (last >= 0 && gap > 2 && gap < 100) {
        gaps[fresh % SAMPLES] = gap;
        // A low percentile, not the median: busy frames only ever make the panel look slower than it is.
        if (++fresh % 16 === 0) period = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 5)];
      }
      last = nowMs;
      const every = period > 0 ? Math.max(1, Math.floor(1000 / period / 54.5)) : 1;
      // By the clock, not by counting: if the browser drops a frame, the next one is drawn instead of waiting for its turn.
      const due = loading ? LOADING_MS : every * period;
      if (nowMs - drawn < due - period / 2) return false;
      drawn = nowMs;
      return true;
    },
  };
}
