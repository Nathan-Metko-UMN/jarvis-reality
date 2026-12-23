import type { ModeName } from '../core/types';
import { button, segmented } from './controls';
import { h } from './dom';
import { PICTURES, type PictureName } from './hands';
import type { Shell } from './shell';

type Tab = 'workspace' | 'instruments' | 'loops' | 'keys';
const CARDS: Record<Exclude<Tab, 'keys'>, [PictureName, string, string][]> = {
  workspace: [
    ['grab', 'Grab', 'Pinch or make a fist on a model, then move and turn your hand.'],
    ['scale2', 'Scale and rotate', 'Add your second hand. Pull apart to grow, twist to turn.'],
    ['moveScene', 'Move the scene', 'Pinch empty space with both hands to move everything.'],
    ['throw', 'Throw', 'Let go while your hand is still moving.'],
    ['explode', 'Explode', 'Spread both open hands to pull a model into its parts.'],
    ['doublePinch', 'Change style', 'Pinch twice quickly: original, hologram, wireframe.'],
    ['remove', 'Delete', 'Hold a thumbs down over the selected model.'],
    ['look', 'Look around', 'In the hologram room, lean your head to see past a model.'],
  ],
  instruments: [
    ['stringMake', 'Strings: make one', 'Pinch with both hands and pull apart. Longer is lower.'],
    ['stringPluck', 'Strings: pluck', 'Swipe a finger through a string.'],
    ['stringTune', 'Strings: re-tune', 'Pinch an end and stretch it.'],
    ['stringMove', 'Strings: move', 'Pinch the middle and carry it.'],
    ['stringDelete', 'Strings: delete', 'Close a fist on it.'],
    ['chords', 'Chords', 'Fingers up choose the chord, height is volume, a fist is silence.'],
    ['stretch', 'Stretch', 'Pinch both hands and pull the wave. Height is brightness.'],
    ['voice', 'Voice', 'Sing. Hands apart: echo. Left height: harmonies. Right height: pitch. Open right hand: robot. Left fist: hold the note.'],
    ['time', 'Time', 'A fist grabs the last sound. Pull apart to slow time, height is pitch.'],
    ['beat', 'Beat', 'Touch thumb to fingers for drums. Left palm height sets how busy the groove is.'],
    ['harmonics', 'Harmonics', 'Each finger is an overtone. Palms apart stretch them.'],
    ['sculpt', 'Sculpt', 'Pinch the spectrum and pull it.'],
  ],
  loops: [
    ['loopTap', 'Record, play, mute', 'Pinch a cell. It starts at the next bar and loops by itself.'],
    ['loopHold', 'Clear', 'Keep the pinch until the ring is empty. Undo stays for five seconds.'],
    ['loopDub', 'Overdub', 'Pinch with your middle finger to add a layer.'],
    ['loopDrag', 'Volume', 'Pinch and drag sideways.'],
    ['drop', 'Build and drop', 'Raise both arms, then drop them.'],
    ['switchInst', 'Switch instrument', 'Hold a rock sign for the next one, a phone sign for the previous one. Not while playing Chords.'],
  ],
};
const KEYS: [string, [string[], string][]][] = [
  ['Everywhere', [[['Tab'], 'Switch between Workspace and Music'], [['V'], 'Camera picture on or off'], [['R'], 'Recenter the view'], [['H'], 'Show or hide this help'], [['F11', 'F'], 'Full screen'], [['Ctrl + O'], 'Open 3D files'], [['Esc'], 'Close panels']]],
  ['Music', [[['1', '8'], 'Pick an instrument'], [['Shift + 1', '6'], 'Record or mute a loop'], [['F1', 'F6'], 'The same loops'], [['Space'], 'Start or stop the beat'], [['T'], 'Tap the tempo']]],
  ['Workspace', [[['Ctrl + Z'], 'Undo'], [['Del'], 'Delete the selected model']]],
  ['Mouse mode', [[['Left button'], 'Pinch'], [['Right button'], 'Fist'], [['Wheel'], 'Nearer or further'], [['Shift'], 'Both hands, mirrored'], [['Alt'], 'Move your head']]],
];
const RANGE = new Set(['1', 'F1', 'Shift + 1']);

export function createHelp(sh: Shell) {
  const page = h('div', { class: 'help-page', 'data-air': 'scroll' });
  const tabs = segmented<Tab>('Help topic', [{ value: 'workspace', label: 'Workspace' }, { value: 'instruments', label: 'Instruments' }, { value: 'loops', label: 'Loops and moves' }, { value: 'keys', label: 'Keyboard' }], t => show(t));
  const el = h('div', { class: 'screen help', role: 'dialog', 'aria-label': 'Gestures and shortcuts' }, h('div', { class: 'help-box panel' },
    h('header', {}, h('h2', {}, 'Help'), tabs.el, button({ icon: 'close', title: 'Close (Esc)', onclick: () => sh.toggleHelp(false) })), page));
  function show(t: Tab) {
    tabs.set(t);
    page.className = `help-page t-${t}`;
    page.replaceChildren(...(t === 'keys'
      ? KEYS.map(([title, rows]) => h('section', {}, h('h3', {}, title), h('dl', {}, ...rows.flatMap(([keys, what]) => [
        h('dt', {}, ...keys.flatMap((k, i) => i ? [RANGE.has(keys[0]) ? ' to ' : ' or ', h('kbd', {}, k)] : [h('kbd', {}, k)])), h('dd', {}, what)]))))
      : CARDS[t].map(([pic, name, text]) => h('article', { html: PICTURES[pic] }, h('h4', {}, name), h('p', {}, text)))));
    page.scrollTop = 0;
    sh.layoutChanged();
  }
  return { el, show: (m: ModeName) => show(m === 'music' ? 'instruments' : 'workspace') };
}
