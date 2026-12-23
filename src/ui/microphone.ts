import type { VoiceInput } from '../core/types';
import { deviceList } from './controls';
import type { Shell } from './shell';

export const HEADPHONES = 'Use headphones, or the speakers will feed back.';

export function createMicList(sh: Shell) {
  const { settings, audio } = sh.deps;
  return deviceList({
    icon: 'voice', none: 'No microphone found.', fallback: 'Microphone',
    list: () => audio.voice.listInputs(), current: () => settings.value.micId, changed: () => sh.layoutChanged(),
    pick: id => settings.set({ micId: id }), // the voice instrument reopens the microphone when this changes
  });
}

/** What stands between the user and a working microphone, or ''. */
export function micProblem(state: VoiceInput['state']): string {
  return state === 'denied' ? 'Windows is blocking the microphone. Allow it in Settings, Privacy & security, Microphone.'
    : state === 'no-mic' ? 'No microphone found. Plug one in, then pick Voice again.'
    : state === 'error' ? 'The microphone did not start. Another app may be using it.' : '';
}
