import type { ModeName } from '../core/types';
import { button, segmented } from './controls';
import { h } from './dom';
import { PICTURES, type PictureName } from './hands';
import type { Shell } from './shell';

type Tab = 'workspace' | 'swipes' | 'instruments' | 'loops' | 'keys';
const CARDS: Record<Exclude<Tab, 'keys'>, [PictureName, string, string][]> = {
  workspace: [
    ['grab', 'Grab', 'Pinch or make a fist on a model, then move and turn your hand.'],
    ['scale2', 'Scale and rotate', 'Add your second hand. Pull apart to grow, twist to turn.'],
    ['moveScene', 'Move the scene', 'Pinch empty space with both hands to move everything.'],
    ['throw', 'Throw', 'Flick your hand quickly and let go on the way. Let go with a still hand and it stays.'],
    ['explode', 'Explode', 'Rest both open hands beside the selected model for a moment, then pull them apart.'],
    ['doublePinch', 'Change style', 'Pinch a model twice quickly: original, hologram, wireframe.'],
    ['remove', 'Delete', 'Hold a still thumbs down on a model until the ring is full.'],
    ['look', 'Look around', 'In the hologram room, move your head sideways, closer or back to see past a model. Close one eye for the deepest effect. Press C to set it up and lock the real scale.'],
  ],
  swipes: [
    ['swipeSide', 'Swipe one hand', 'Swing your open hand quickly to one side, about 12 inches. In Workspace that opens Music.'],
    ['swipeMusic', 'In Music', 'To the left: next instrument. To the right: the one before. Past the first or last one you are back in Workspace.'],
    ['swipeBoth', 'Swipe both hands', 'Swing both open hands the same way to go straight from Music to Workspace, or back.'],
    ['swipeUp', 'Swipe up', 'In Workspace, with only one hand in view: camera picture on or off.'],
  ],
  instruments: [
    ['stringMake', 'Strings: make one', 'Pinch with both hands and pull apart. Longer is lower.'],
    ['stringPluck', 'Strings: pluck', 'Point with one finger and brush it through a string.'],
    ['stringTune', 'Strings: re-tune', 'Pinch an end and stretch it.'],
    ['stringMove', 'Strings: move', 'Pinch the middle and carry it.'],
    ['stringDelete', 'Strings: delete', 'Hold a fist on it for a second. A pinch on its trace brings it back for five seconds.'],
    ['chords', 'Chords', 'Fingers up choose the chord, height is volume, a fist is silence.'],
    ['stretch', 'Stretch', 'Pinch with both hands and pull apart. Farther is higher, lifting makes it brighter.'],
    ['voice', 'Voice', 'Sing. Hands apart: echo. Left height: harmonies. Right height: pitch. Right fist: robot. Left fist: hold the note.'],
    ['time', 'Time', 'A fist grabs the last two bars. Pull your hands apart to slow them, height is pitch.'],
    ['beat', 'Beat', 'Touch thumb and finger to drum. An open, still left palm starts a beat, its height fills it.'],
    ['harmonics', 'Harmonics', 'Each finger is an overtone. Palms apart stretch them.'],
    ['sculpt', 'Sculpt', 'Pinch the line and pull it up or down. Clap to make it flat.'],
  ],
  loops: [
    ['loopTap', 'Record, play, mute', 'Pinch a cell. It starts at the next bar and loops by itself.'],
    ['loopHold', 'Clear', 'Keep the pinch for a second, until the ring is empty. Undo stays for five seconds.'],
    ['loopDub', 'Overdub', 'Pinch with your middle finger to add a layer.'],
    ['loopDrag', 'Volume', 'Pinch and drag sideways.'],
    ['drop', 'Build and drop', 'Raise both arms high for about a second, then drop them quickly. Your hands may leave the picture at the top.'],
    ['switchInst', 'Switch instrument', 'Hold a rock sign still for about a second for the next one, a phone sign for the previous one. Not in Chords.'],
  ],
};
const KEYS: [string, [string[], string][]][] = [
  ['Mouse mode', [[['Left button'], 'Pinch: grab and move'], [['Right button'], 'Fist'], [['Wheel'], 'Nearer or further'], [['Shift'], 'Both hands, mirrored: resize and turn'], [['Button + Ctrl'], 'Turn what you hold on the spot'], [['Alt'], 'Move your head']]],
  ['Everywhere', [[['Tab'], 'Switch between Workspace and Music'], [['V'], 'Camera picture on or off'], [['R'], 'I sit here now: for a camera on a monitor or beside the screen'], [['C'], '3D calibration: window effect and real scale'], [['H'], 'Show or hide this help'], [['F11', 'F'], 'Full screen'], [['Ctrl + O'], 'Open 3D files'], [['L'], 'Save the test log'], [['P'], 'Show or hide the speed line'], [['Esc'], 'Close panels']]],
  ['Music', [[['1', '8'], 'Pick an instrument'], [['Shift + 1', '6'], 'Record or mute a loop'], [['F1', 'F6'], 'The same loops'], [['Space'], 'Start or stop the beat'], [['T'], 'Tap the tempo']]],
  ['Workspace', [[['Ctrl + Z'], 'Undo'], [['Space'], 'Stop or continue the sound'], [['Del'], 'Delete the selected model']]],
];
const RANGE = new Set(['1', 'F1', 'Shift + 1']);

export function createHelp(sh: Shell) {
  const page = h('div', { class: 'help-page', 'data-air': 'scroll' });
  const tabs = segmented<Tab>('Help topic', [{ value: 'workspace', label: 'Workspace' }, { value: 'swipes', label: 'Big swipes' }, { value: 'instruments', label: 'Instruments' }, { value: 'loops', label: 'Loops and moves' }, { value: 'keys', label: 'Mouse and keyboard' }], t => show(t));
  const el = h('div', { class: 'screen help', role: 'dialog', 'aria-label': 'Gestures and shortcuts' }, h('div', { class: 'help-box panel' },
    h('header', {}, h('h2', {}, 'Help'), tabs.el, h('div', { class: 'tools' }, button({ label: '3D calibration', class: 'small', title: 'Set up the depth effect of your head, in about a minute (C)', onclick: () => sh.calibrate3d() }), button({ label: 'Gesture check', class: 'small', title: 'A guided test of the gestures, about a minute and a half', onclick: () => sh.check() }), button({ icon: 'close', title: 'Close (Esc)', onclick: () => sh.toggleHelp(false) }))), page));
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
  /** With the mouse, hand pictures are no help. */
  return { el, show: (m: ModeName, mouse = false) => show(mouse ? 'keys' : m === 'music' ? 'instruments' : 'workspace') };
}
