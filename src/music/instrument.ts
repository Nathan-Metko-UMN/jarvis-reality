import type { AudioEngine, FrameContext, InstrumentName, ScreenInfo, Vec3 } from '../core/types';
import type { HandInput } from './machines';
import type { Painter } from './paint';

/** Everything an instrument needs for one frame. One mutable instance, reused. */
export interface MusicFrame {
  ctx: FrameContext; dt: number; time: number; s: ScreenInfo;
  L: HandInput; R: HandInput; hands: readonly [HandInput, HandInput];
  /** effective (parallax-scaled) eye: what the user actually sees things from */
  eye: Vec3;
  paint: Painter; audio: AudioEngine;
  /** 0..1 fade-in after an instrument switch */
  fade: number;
  /** seconds between two results of the hand tracker, smoothed: 1/30 on a fast machine, 1/12 on a slow one */
  gap: number;
}
export interface Instrument {
  /** One plain sentence: how to start. */
  readonly hint: string;
  /** The instrument was just opened (or the mode entered with it). */
  enter(audio: AudioEngine): void;
  /** Let go of every held voice and gesture. Called on switch and exit. */
  release(audio: AudioEngine): void;
  update(f: MusicFrame): void;
  readout(): string;
  /** Raised arms may start the build-up now: nothing here depends on the height of the hands. */
  readonly armsFree: boolean;
  /** Something the instrument needs was missing and may be there now. */
  retry?(): void;
  dispose?(): void;
}
export const TITLE: Record<InstrumentName, string> = {
  strings: 'Strings', chords: 'Chords', stretch: 'Stretch', voice: 'Voice', time: 'Time', beat: 'Beat', harmonics: 'Harmonics', sculpt: 'Sculpt',
};
/** Space (fraction of the window height) at the lower edge that belongs to the host's controls. */
export const LOWER_EDGE = 0.17;
/** the same for its columns at the left and the right (fraction of the width) */
export const SIDE_EDGE = 0.09;
/** Formats a number only when it changed, so labels cost nothing per frame. */
export class Label {
  text = '';
  private key = NaN;
  constructor(private readonly format: (v: number) => string) {}
  set(v: number): string { if (v !== this.key) { this.key = v; this.text = this.format(v); } return this.text; }
}
export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
