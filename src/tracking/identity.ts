/** Decides which detection is the user's left and right hand. Position continuity first, the model's label second. */
import type { Side } from '../core/types';

export interface Detection { x: number; y: number; size: number; label: Side; score: number; /** thumb to index finger, palm lengths */ gap?: number }
interface Slot { x: number; y: number; vx: number; vy: number; t: number; live: boolean; against: number; size: number; close: boolean; gap: number }

/** A hand that vanished next to the other one is most likely behind it and will come out again. */
const MEMORY_MS = 350, HIDDEN_MS = 3000;
const other = (s: Side): Side => (s === 'left' ? 'right' : 'left');
/** The label may overrule continuity after disagreeing this long (seconds): the hand was picked up wrongly. */
const RELABEL_AFTER = 0.7;

export class HandAssigner {
  private readonly slots: Record<Side, Slot> = {
    left: { x: 0, y: 0, vx: 0, vy: 0, t: -1e9, live: false, against: 0, size: 0, close: false, gap: 1 },
    right: { x: 0, y: 0, vx: 0, vy: 0, t: -1e9, live: false, against: 0, size: 0, close: false, gap: 1 },
  };
  reset() { this.slots.left.live = this.slots.right.live = false; }

  /** Coordinates are in raw image widths (y scaled by the same factor). Returns indices into `d`, -1 = none. */
  assign(d: readonly Detection[], t: number): Record<Side, number> {
    const out: Record<Side, number> = { left: -1, right: -1 };
    for (const s of ['left', 'right'] as const) if (t - this.slots[s].t > (this.slots[s].close ? HIDDEN_MS : MEMORY_MS)) this.slots[s].live = false;
    const L = this.slots.left, R = this.slots.right;
    const idx = dedupe(d, L.live && R.live);
    const dist = (s: Side, i: number) => {
      const k = this.slots[s], dt = Math.min(0.1, (t - k.t) / 1000);
      return Math.hypot(d[i].x - k.x - k.vx * dt, d[i].y - k.y - k.vy * dt);
    };
    // How far a hand can plausibly have moved since it was last seen.
    const gate = (s: Side) => 0.16 + 1.6 * Math.min(0.35, (t - this.slots[s].t) / 1000);
    // A closed pinch does not come back as an open hand somewhere else: that is the other one.
    const opened = (s: Side, i: number) => this.slots[s].gap < 0.35 && (d[i].gap ?? 0) > this.slots[s].gap + 0.3;
    // One that says it is the other hand has to be about where this one was. So has one that lay still when it was last
    // seen, while the other hand was about.
    const mine = (s: Side, i: number) => {
      const k = this.slots[s], still = t - this.slots[other(s)].t < 3000 && Math.hypot(k.vx, k.vy) < 0.15;
      return dist(s, i) < Math.min(gate(s), opened(s, i) && t - this.slots[other(s)].t < 3000 ? (d[i].label !== s ? 0.06 : 0.1) : d[i].label !== s ? 0.16 : still ? 0.2 : 9);
    };

    if (idx.length === 2) {
      const [a, b] = idx;
      if (L.live && R.live) {
        const straight = dist('left', a) + dist('right', b), crossed = dist('left', b) + dist('right', a);
        // Overlapping hands are ambiguous by position; let the labels tip a near-tie.
        const lean = 0.03 * ((d[a].label === 'left' ? 1 : -1) + (d[b].label === 'right' ? 1 : -1)) / 2;
        const keep = straight - lean <= crossed + lean;
        out.left = keep ? a : b; out.right = keep ? b : a;
      } else if (L.live || R.live) {
        const s: Side = L.live ? 'left' : 'right';
        const near = dist(s, a) <= dist(s, b) ? a : b, far = near === a ? b : a;
        const same = mine(s, near);
        out[same ? s : other(s)] = near;
        out[same ? other(s) : s] = far;
      } else if (d[a].label !== d[b].label) {
        out[d[a].label] = a; out[d[b].label] = b;
      } else {
        // Both labelled alike: the user's right hand is normally on the left of the raw image.
        const [l, r] = d[a].x > d[b].x ? [a, b] : [b, a];
        out.left = l; out.right = r;
      }
    } else if (idx.length === 1) {
      const a = idx[0];
      let side = d[a].label;
      if (L.live && R.live) {
        // One went behind the other. Place, size and label each point at the one in front; none is sure by itself.
        const cost = (s: Side) => dist(s, a) + 0.12 * Math.min(1, Math.abs(Math.log(d[a].size / (this.slots[s].size || d[a].size)))) + (d[a].label === s ? 0 : 0.08) + (opened(s, a) ? 0.15 : 0);
        side = cost('left') < cost('right') ? 'left' : 'right';
      } else if (L.live || R.live) {
        const s: Side = L.live ? 'left' : 'right';
        side = mine(s, a) ? s : d[a].label;
      }
      out[side] = a;
    }

    this.commit(out, d, t);
    return out;
  }

  private commit(out: Record<Side, number>, d: readonly Detection[], t: number) {
    let wrong = true, any = false;
    for (const s of ['left', 'right'] as const) {
      const k = this.slots[s], i = out[s];
      if (i < 0) continue;
      any = true;
      const dt = (t - k.t) / 1000;
      if (d[i].label === s || d[i].score < 0.8) k.against = Math.max(0, k.against - 2 * Math.min(0.1, dt));
      else k.against = k.live ? k.against + Math.min(0.1, dt) : 0;
      if (k.against < RELABEL_AFTER) wrong = false;
      if (k.live && dt > 0) {
        k.vx += ((d[i].x - k.x) / dt - k.vx) * 0.5; k.vy += ((d[i].y - k.y) / dt - k.vy) * 0.5;
      } else k.vx = k.vy = 0;
      k.size = k.live && k.size ? k.size + (d[i].size - k.size) * Math.min(1, dt * 6) : d[i].size;
      k.gap = k.live ? k.gap + ((d[i].gap ?? 1) - k.gap) * Math.min(1, dt * 8) : d[i].gap ?? 1;
      k.x = d[i].x; k.y = d[i].y; k.t = t; k.live = true;
    }
    const l = d[out.left], r = d[out.right];
    if (l && r) this.slots.left.close = this.slots.right.close = Math.hypot(l.x - r.x, l.y - r.y) < 0.75 * (l.size + r.size);
    if (!any || !wrong) return;
    // Every visible hand has contradicted its side for a while: exchange the sides.
    [out.left, out.right] = [out.right, out.left];
    [this.slots.left, this.slots.right] = [this.slots.right, this.slots.left];
    for (const s of ['left', 'right'] as const) { this.slots[s].against = 0; if (out[s] < 0) this.slots[s].live = false; }
  }
}

/** The detector sometimes reports one hand twice. Keep the better of two that sit on top of each other. */
function dedupe(d: readonly Detection[], bothKnown: boolean): number[] {
  const idx = d.map((_, i) => i).sort((a, b) => d[b].score - d[a].score).slice(0, 2);
  if (idx.length < 2) return idx;
  const [a, b] = idx;
  const near = Math.hypot(d[a].x - d[b].x, d[a].y - d[b].y);
  const ratio = d[a].size / (d[b].size || 1e-6);
  // Two hands already followed separately may really touch or cross. A newcomer on top of a hand is suspicious,
  // and an uncertain one is nearly always the same hand again.
  const overlap = bothKnown ? 0.2 : Math.min(d[a].score, d[b].score) < 0.85 ? 0.6 : 0.35;
  return near < overlap * Math.min(d[a].size, d[b].size) && ratio > 0.6 && ratio < 1.67 ? [a] : idx;
}
