import { clamp } from '../core/math';
export const BPM_MIN = 50, BPM_MAX = 200;

/** Tap tempo: median of the recent gaps, so one sloppy tap does not throw it off. */
export class TapTempo {
  private taps: number[] = [];
  /** Returns the new bpm once there are at least two taps. */
  tap(ms: number): number | null {
    const last = this.taps.at(-1);
    if (last !== undefined && ms - last > 2000) this.taps.length = 0;
    this.taps.push(ms);
    if (this.taps.length > 7) this.taps.shift();
    if (this.taps.length < 2) return null;
    const gaps = this.taps.slice(1).map((t, i) => t - this.taps[i]).sort((a, b) => a - b);
    const mid = gaps.length >> 1, gap = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
    return Math.round(clamp(60000 / gap, BPM_MIN, BPM_MAX));
  }
}
/** ISO/IEC 7810 ID-1: every bank card. */
export const CARD_MM = { w: 85.6, h: 53.98 };
/** Display diagonal in inches, given how many px a real card spans on it. */
export const inchesFromCard = (cardPx: number, dispW: number, dispH: number) =>
  (CARD_MM.w / 25.4 / cardPx) * Math.hypot(dispW, dispH);
export const cardPxFor = (inches: number, dispW: number, dispH: number) =>
  (CARD_MM.w / 25.4 / inches) * Math.hypot(dispW, dispH);

export function stampedName(d: Date, prefix = 'jarvis-reality', ext = 'wav') {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.${ext}`;
}
