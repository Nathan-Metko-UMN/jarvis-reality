import type { TrackerStatus } from '../core/types';
import { button } from './controls';
import { h, setClass, setText, setVar } from './dom';
import { icon } from './icons';
import type { Shell } from './shell';

type ErrorCode = Extract<TrackerStatus, { kind: 'error' }>['code'];
const FIXES: Record<ErrorCode, { title: string; steps: string[] }> = {
  'no-camera': { title: 'No camera found', steps: [
    'Plug in a webcam, or slide open the privacy shutter above your laptop screen.',
    'Some laptops switch the camera off with a key. Look for a camera symbol on the F-keys.',
    'Then press Try again.'] },
  denied: { title: 'Windows is blocking the camera', steps: [
    'Open Windows Settings, then Privacy & security, then Camera.',
    'Turn on "Camera access" and "Let desktop apps access your camera".',
    'Come back here and press Try again.'] },
  busy: { title: 'Another app is using the camera', steps: [
    'Close Teams, Zoom, OBS, the Camera app and any browser tab with a video call.',
    'Wait a few seconds, then press Try again.'] },
  model: { title: 'The hand tracking files did not load', steps: [
    'Close Jarvis Reality and start it again.',
    'If it keeps happening, download the app again: the file may be incomplete.'] },
  unknown: { title: 'The camera did not start', steps: [
    'Unplug the camera and plug it back in, or restart the app.',
    'You can still try everything with the mouse.'] },
};

const EMBLEM = `<svg class="emblem" viewBox="-200 -200 400 400" aria-hidden="true">
<circle r="190" class="e1"/><g class="spin slow"><circle r="176" pathLength="360" stroke-dasharray="1 5" class="e2"/></g>
<g class="spin rev"><path d="M-150 0A150 150 0 0 1-75-130M150 0A150 150 0 0 1 75 130" class="e3"/><circle r="150" class="e1"/></g>
<g class="spin"><circle r="126" pathLength="360" stroke-dasharray="70 20 10 20" class="e4"/></g>
<path class="e1" d="M-200 0h26M174 0h26M0-200v26M0 174v26"/></svg>`;

export function createStart(sh: Shell, onEnter: (how: 'camera' | 'mouse') => void) {
  const { deps } = sh;
  let waiting = false, since = 0, lastError = '', stale: TrackerStatus | null = null;
  const go = button({ icon: 'camera', label: 'Start camera', class: 'primary big', onclick: () => start() });
  const mouse = button({ icon: 'mouse', label: 'Use mouse instead', class: 'big', onclick: () => { waiting = false; deps.startMouseMode(); onEnter('mouse'); } });
  const loadText = h('span'), loadBar = h('i', { class: 'load' }, h('b'));
  const loading = h('div', { class: 'loading', role: 'status' }, loadBar, loadText);
  const errTitle = h('h2'), errSteps = h('ol'), errCams = h('div', { class: 'cams' }), errDetail = h('small');
  const error = h('div', { class: 'error-card', role: 'alert' }, h('div', { class: 'err-ic', html: icon('warn') }), h('div', {}, errTitle, errSteps, errCams, errDetail));
  const el = h('div', { class: 'screen start' },
    h('div', { class: 'emblem-box', html: EMBLEM }),
    h('div', { class: 'start-body' },
      h('h1', {}, h('span', {}, 'JARVIS'), h('span', {}, 'REALITY')),
      h('p', { class: 'lead' }, 'Hold 3D models and shape sound with your hands.'),
      error, loading,
      h('div', { class: 'row' }, go, mouse),
      h('p', { class: 'privacy', html: icon('lock') }, 'Video never leaves this computer.')),
    h('div', { class: 'version' }, `v${deps.version}`));
  loading.hidden = error.hidden = true;

  function start(id?: string) {
    if (waiting) return;
    waiting = true; since = performance.now(); lastError = ''; stale = deps.tracker.status;
    error.hidden = true; loading.hidden = false; go.disabled = true;
    setText(loadText, 'Starting the camera'); setClass(loadBar, 'unknown', true);
    sh.layoutChanged();
    deps.startCamera(id).then(
      () => { stale = null; if (waiting) sync(deps.tracker.status); },
      (e: unknown) => {
        if (!waiting) return;
        const s = deps.tracker.status;
        fail(s.kind === 'error' ? s.code : 'unknown', s.kind === 'error' ? s.message : String((e as Error)?.message ?? e));
      });
  }

  function fail(code: ErrorCode, detail: string) {
    waiting = false; loading.hidden = true; go.disabled = false; error.hidden = false;
    setText(go.lastElementChild!, 'Try again');
    if (lastError === code + detail) return;
    lastError = code + detail;
    const f = FIXES[code] ?? FIXES.unknown;
    errTitle.textContent = f.title;
    errSteps.replaceChildren(...f.steps.map(s => h('li', {}, s)));
    errDetail.textContent = detail && code !== 'denied' ? `Details: ${detail}` : '';
    errCams.replaceChildren();
    if (code === 'busy' || code === 'unknown') deps.tracker.listCameras().then(list => {
      if (list.length > 1) errCams.replaceChildren(h('span', {}, 'Or use another camera:'),
        ...list.map(c => button({ label: c.label || 'Camera', class: 'small', onclick: () => { deps.settings.set({ cameraId: c.id }); start(c.id); } })));
      sh.layoutChanged();
    }, () => {});
    sh.layoutChanged();
  }

  function sync(s: TrackerStatus) {
    if (waiting && s === stale) return; // still the outcome of the previous attempt
    if (s.kind === 'error') { if (waiting || lastError === '') fail(s.code, s.message); return; }
    if (!waiting) return;
    if (s.kind === 'running') { waiting = false; loading.hidden = true; go.disabled = false; onEnter('camera'); return; }
    if (s.kind === 'loading') {
      const pct = /(\d{1,3})\s*%/.exec(s.message);
      const slow = performance.now() - since > 12000 ? '. The first start can take half a minute' : '';
      setText(loadText, (s.message || 'Loading hand and face tracking') + slow);
      setClass(loadBar, 'unknown', !pct);
      if (pct) setVar(loadBar, '--p', +pct[1] / 100);
    }
  }
  return { el, sync, confirm: () => start(), /** Fresh look when shown again after an error. */ show() { lastError = ''; } };
}
