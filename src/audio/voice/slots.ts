import { smoothK } from '../engine/dsp/common';

/**
 * A few voices following a changing list of notes: notes that stay keep their voice, new ones glide over from a
 * voice that is no longer needed or fade in on a free one, the rest fade out.
 */
export class NoteSlots {
  readonly note: Float32Array; readonly gain: Float32Array;
  /** Audible or wanted voices. */
  wanted = 0;
  private readonly target: Float32Array; private readonly on: Uint8Array; private readonly placed: Uint8Array;
  constructor(readonly size: number) {
    this.note = new Float32Array(size); this.gain = new Float32Array(size); this.target = new Float32Array(size);
    this.on = new Uint8Array(size); this.placed = new Uint8Array(size);
  }

  set(notes: ArrayLike<number>, count: number) {
    const { on, target, placed, size } = this; count = Math.min(count, size); this.wanted = count;
    placed.fill(0);
    for (let s = 0; s < size; s++) {
      if (!on[s]) continue;
      let hit = -1; for (let i = 0; i < count; i++) if (!placed[i] && Math.abs(notes[i] - target[s]) < 0.01) { hit = i; break; }
      if (hit >= 0) placed[hit] = 1; else on[s] = 2; // 2 = sounding but no longer wanted
    }
    for (let i = 0; i < count; i++) {
      if (placed[i]) continue;
      let pick = -1, best = Infinity;
      for (let s = 0; s < size; s++) {
        if (on[s] === 1) continue;
        const d = on[s] === 2 ? Math.abs(target[s] - notes[i]) : 500 + 100 * this.gain[s];
        if (d < best) { best = d; pick = s; }
      }
      if (on[pick] === 0 && this.gain[pick] < 0.01) this.note[pick] = notes[i];
      on[pick] = 1; target[pick] = notes[i];
    }
    for (let s = 0; s < size; s++) if (on[s] === 2) on[s] = 0;
  }

  /** Advances glides and fades by dt seconds. */
  step(dt: number, glide: number, fade: number) {
    const kn = smoothK(glide, 1, dt), kg = smoothK(fade, 1, dt), level = 1 / Math.sqrt(Math.max(1, this.wanted));
    for (let s = 0; s < this.size; s++) {
      this.note[s] += (this.target[s] - this.note[s]) * kn;
      this.gain[s] += ((this.on[s] ? level : 0) - this.gain[s]) * kg;
      if (!this.on[s] && this.gain[s] < 1e-4) this.gain[s] = 0;
    }
  }
}
