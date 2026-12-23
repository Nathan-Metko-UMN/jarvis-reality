import { SCALES } from '../../core/scales';
import type { ScaleName } from '../../core/types';

export const HARMONIES = 4, CARRIERS = 6;
/** Shared by the audio thread and the main thread. */
export interface VoiceStatus { level: number; midi: number; howling: boolean }
export const SCALE_NAMES = Object.keys(SCALES) as ScaleName[];
/** An unused harmony or carrier entry. */
export const OFF = -999;

const p = (name: string, defaultValue: number, minValue: number, maxValue: number) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' as const });
export const VOICE_PARAMS = [
  p('dry', 1, 0, 1), p('pitch', 0, -24, 24), p('formant', 0, -1, 1), p('harmonyLevel', 0, 0, 1), p('tune', 0, 0, 1),
  p('key', 0, 0, 11), p('scale', 0, 0, SCALE_NAMES.length - 1), p('vocoder', 0, 0, 1), p('freeze', 0, 0, 1),
  ...Array.from({ length: HARMONIES }, (_, i) => p('h' + i, OFF, OFF, 36)),
  ...Array.from({ length: CARRIERS }, (_, i) => p('c' + i, OFF, OFF, 127)),
];
