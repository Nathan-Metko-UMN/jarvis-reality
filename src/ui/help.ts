import type { ModeName } from '../core/types';
import { button, segmented } from './controls';
import { h } from './dom';
import { PICTURES, type PictureName } from './hands';
import type { Shell } from './shell';

type Tab = ModeName | 'keys';
const CARDS: Record<ModeName, [string, [PictureName, string, string][]][]> = {
  workspace: [['', [
    ['grab', 'Grab', 'Pinch or make a fist on an object, then move and turn your hand.'],
    ['scale2', 'Scale and rotate', 'Add your second hand. Pull apart to grow, twist to turn.'],
    ['moveScene', 'Move the scene', 'Pinch empty space with both hands to move everything.'],
    ['throw', 'Throw', 'Let go while your hand is still moving.'],
    ['explode', 'Explode', 'Spread both open hands to pull a model into its parts.'],
    ['doublePinch', 'Change style', 'Pinch twice quickly: original, hologram, wireframe.'],
    ['remove', 'Delete', 'Hold a thumbs down over the selected object.'],
    ['look', 'Look around', 'Lean your head to see past an object. Press R to recenter.'],
  ]]],
  music: [['Instruments', [
    ['stretch', '1  Stretch', 'Pinch both hands and pull the string. Height is brightness, twist adds metal, extra fingers add width.'],
    ['harmonics', '2  Harmonics', 'Each finger is an overtone. Palms apart stretch them, height sets the root note.'],
    ['time', '3  Time', 'A fist grabs the last sound. Pull apart to slow time, height is pitch.'],
    ['sculpt', '4  Sculpt', 'Pinch the spectrum and pull it. Twist two hands to shift every frequency.'],
    ['beat', '5  Beat', 'Touch thumb to fingers for drums. Left palm height sets how busy the groove is.'],
  ]], ['Loop box and moves', [
    ['loopTap', 'Record or mute', 'Pinch a loop cell.'],
    ['loopHold', 'Clear', 'Keep the pinch held.'],
    ['loopDrag', 'Loop volume', 'Pinch and drag up or down.'],
    ['loopDub', 'Overdub', 'Pinch the cell with your middle finger.'],
    ['drop', 'Build and drop', 'Raise both arms, then drop them.'],
    ['switchInst', 'Switch instrument', 'Rock sign is next, phone sign is previous.'],
  ]]],
};
const KEYS: [string, [string[], string][]][] = [
  ['Everywhere', [[['Tab'], 'Switch between Workspace and Music'], [['R'], 'Recenter the view'], [['H'], 'Show or hide this help'], [['F11', 'F'], 'Full screen'], [['Ctrl + O'], 'Open 3D files'], [['Esc'], 'Close panels']]],
  ['Workspace', [[['Ctrl + Z'], 'Undo'], [['Del'], 'Delete the selected object']]],
  ['Mouse mode', [[['Left button'], 'Pinch'], [['Right button'], 'Fist'], [['Wheel'], 'Nearer or further'], [['Shift'], 'Both hands, mirrored'], [['Alt'], 'Move your head']]],
  ['Music', [[['1', '5'], 'Pick an instrument'], [['F1', 'F6'], 'Record or mute loops 1 to 6'], [['Shift + 1', '6'], 'The same loops, for laptops without F-keys'], [['Space'], 'Start or stop the beat'], [['T'], 'Tap the tempo']]],
];
const RANGE = new Set(['1', 'F1', 'Shift + 1']);

export function createHelp(sh: Shell) {
  const page = h('div', { class: 'help-page', 'data-air': 'scroll' });
  const tabs = segmented<Tab>('Help topic', [{ value: 'workspace', label: 'Workspace' }, { value: 'music', label: 'Music' }, { value: 'keys', label: 'Keyboard' }], t => show(t));
  const el = h('div', { class: 'screen help', role: 'dialog', 'aria-label': 'Gestures and shortcuts' }, h('div', { class: 'help-box panel-look' },
    h('header', {}, h('h2', {}, 'Help'), tabs.el, button({ icon: 'close', title: 'Close (Esc)', onclick: () => sh.toggleHelp(false) })), page));
  function show(t: Tab) {
    tabs.set(t);
    page.className = `help-page ${t}`;
    page.replaceChildren(...(t === 'keys'
      ? KEYS.map(([title, rows]) => h('section', {}, h('h3', {}, title), h('dl', {}, ...rows.flatMap(([keys, what]) => [
        h('dt', {}, ...keys.flatMap((k, i) => i ? [RANGE.has(keys[0]) ? ' to ' : ' or ', h('kbd', {}, k)] : [h('kbd', {}, k)])), h('dd', {}, what)]))))
      : CARDS[t].map(([title, cards]) => h('section', {}, title ? h('h3', {}, title) : null, h('div', { class: 'cards' },
        ...cards.map(([pic, name, text]) => h('article', { html: PICTURES[pic] }, h('h4', {}, name), h('p', {}, text))))))));
    page.scrollTop = 0;
    sh.layoutChanged();
  }
  return { el, show };
}
