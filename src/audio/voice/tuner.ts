import { smoothK } from '../engine/dsp/common';
import { snapMidi } from '../../core/scales';
import type { ScaleName } from '../../core/types';

/** Pulls a sung note to the scale: full amount = a flat, stepped line; less keeps some of the singer's own movement. */
export class Tuner {
  private note = NaN; private glide = 0; private key = -1; private scale: ScaleName = 'chromatic';

  /** The next note starts afresh instead of gliding from the last one. */
  release() { this.note = NaN; }

  step(midi: number, key: number, scale: ScaleName, amount: number, dt: number): number {
    const near = snapMidi(midi, key, scale);
    if (Number.isNaN(this.note)) { this.note = near; this.glide = midi; }
    // A note is left only when the next one is clearly closer, or wavering between two would warble.
    else if (key !== this.key || scale !== this.scale || Math.abs(midi - this.note) - Math.abs(midi - near) > 0.25) this.note = near;
    this.key = key; this.scale = scale;
    this.glide += (this.note - this.glide) * smoothK(0.016 + 0.05 * (1 - amount), 1, dt);
    return midi + (this.glide - midi) * amount;
  }
}
