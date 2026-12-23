import { INSTRUMENTS, LOOP_TRACKS, type ModeName } from '../core/types';

export type KeyAction =
  | { do: 'instrument' | 'loop'; index: number }
  | { do: 'playStop' | 'tap' | 'switchMode' | 'recenter' | 'camera' | 'help' | 'fullscreen' | 'open' | 'undo' | 'delete' | 'close' | 'confirm' | 'log' | 'perf' | 'calibrate3d' }
  /** Swallow the key: its default would do something surprising (scroll, reload, move focus). */
  | { do: 'nothing' };

export interface KeyLike { key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; repeat: boolean }
export interface KeyContext {
  mode: ModeName;
  /** Focus is in a field that takes text. */
  typing: boolean;
  /** Start screen, intro, help or a dialog covers the HUD. */
  modal: boolean;
}

const NOTHING: KeyAction = { do: 'nothing' };

/** Which action a key press means, or null to leave it alone. */
export function mapKey(e: KeyLike, c: KeyContext): KeyAction | null {
  if (e.key === 'F11') return e.repeat ? NOTHING : { do: 'fullscreen' };
  if (e.key === 'Escape') return { do: 'close' };
  if (c.typing || e.altKey || e.metaKey) return null;
  if (e.ctrlKey) {
    if (c.modal || e.shiftKey) return null;
    const k = e.key.toLowerCase();
    if (k === 'o') return e.repeat ? NOTHING : { do: 'open' };
    if (k === 'z') return c.mode === 'workspace' ? { do: 'undo' } : null;
    return null;
  }
  const fKey = /^F([1-6])$/.exec(e.key), digit = /^Digit([1-9])$/.exec(e.code);
  if (c.modal) {
    if (e.key === 'Enter') return { do: 'confirm' };
    if (e.code === 'KeyH' && !e.repeat) return { do: 'help' };
    if (e.code === 'KeyF' && !e.repeat) return { do: 'fullscreen' };
    if (e.code === 'KeyR' && !e.repeat) return { do: 'recenter' };
    if (e.code === 'KeyL' && !e.repeat) return { do: 'log' };
    if (e.code === 'KeyP' && !e.repeat) return { do: 'perf' };
    return fKey || e.key === 'Tab' ? NOTHING : null;
  }
  if (e.key === 'Tab') return e.repeat ? NOTHING : { do: 'switchMode' };
  if (fKey || (digit && e.shiftKey)) {
    const n = Number(fKey?.[1] ?? digit![1]);
    return c.mode === 'music' && !e.repeat && n <= LOOP_TRACKS ? { do: 'loop', index: n - 1 } : NOTHING;
  }
  if (digit) return c.mode === 'music' && +digit[1] <= INSTRUMENTS.length ? { do: 'instrument', index: +digit[1] - 1 } : null;
  if (e.repeat) return e.code === 'Space' ? NOTHING : null;
  switch (e.code) {
    case 'Space': return { do: 'playStop' }; // outside music mode: silences or brings back what still sounds
    case 'KeyT': return c.mode === 'music' ? { do: 'tap' } : null;
    case 'KeyR': return { do: 'recenter' };
    case 'KeyV': return { do: 'camera' };
    case 'KeyH': return { do: 'help' };
    case 'KeyF': return { do: 'fullscreen' };
    case 'KeyL': return { do: 'log' };
    case 'KeyP': return { do: 'perf' };
    case 'KeyC': return { do: 'calibrate3d' };
    case 'Delete': case 'Backspace': return c.mode === 'workspace' ? { do: 'delete' } : null;
  }
  return null;
}
