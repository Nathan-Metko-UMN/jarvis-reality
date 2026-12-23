import './style.css';
import type { FrameContext, ModeName, Settings } from '../core/types';
import { AirLayer } from './airdom';
import { h, setClass } from './dom';
import { ACCEPT, collectDrop, sortFiles } from './files';
import { markerDefs } from './hands';
import { createHelp } from './help';
import { icon } from './icons';
import { createIntro } from './intro';
import { mapKey } from './keys';
import { createMusicPanel } from './musicPanel';
import { createPreview } from './preview';
import { createCalibration, createSettingsPanel } from './settingsPanel';
import type { Shell, ToastKind, UIDeps } from './shell';
import { createStart } from './start';
import { createToasts } from './toasts';
import { createTopbar } from './topbar';
import { createWorkspacePanel } from './workspacePanel';

export type { UIDeps } from './shell';
export interface UI {
  capture: { left: boolean; right: boolean };
  update(ctx: FrameContext): void;
  toast(message: string, kind?: ToastKind): void;
  dispose(): void;
}
type View = 'start' | 'intro' | 'hud';

export function createUI(deps: UIDeps): UI {
  const { settings } = deps;
  const app = h('div', { class: 'jr' });
  app.insertAdjacentHTML('beforeend', markerDefs);
  deps.root.append(app);
  const abort = new AbortController(), on = { signal: abort.signal };
  const capture = { left: false, right: false };
  let air: AirLayer | undefined; // created last: panels may report layout changes while being built
  let view: View = 'start', helpOpen = false, settingsOpen = false, calibOpen = false;

  const toasts = createToasts(app);
  const picker = h('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true, onchange: () => {
    const files = [...picker.files ?? []];
    picker.value = '';
    if (files.length) sh.loadFiles(files);
  } });

  let pending: Partial<Settings> = {}, liveTimer = 0;
  const flush = () => { clearTimeout(liveTimer); liveTimer = 0; const p = pending; pending = {}; settings.set(p); };

  const sh: Shell = {
    deps, toast: toasts.toast, progress: toasts.progress,
    live(patch) { Object.assign(pending, patch); liveTimer ||= window.setTimeout(flush, 60); },
    openFiles() {
      if (deps.pickFiles) { deps.pickFiles().then(f => { if (f?.length) sh.loadFiles(f); }, () => sh.toast('The file window could not open.', 'error')); return; }
      // Chromium only opens the file window for a real click or key press; a pinch is neither.
      if (!navigator.userActivation?.isActive) { sh.toast('Click "Open files" with the mouse, or press Ctrl+O, to choose files. You can also drop them on the window.'); return; }
      picker.click();
    },
    loadFiles(files) {
      const { usable, models, skipped } = sortFiles(files);
      if (!usable.length) { sh.toast('No 3D files there. GLB, GLTF, OBJ, STL, STEP and IGES work.', 'error'); return; }
      if (!models) { sh.toast('These files belong to a model. Add the GLTF or OBJ file together with them.', 'error'); return; }
      if (skipped) sh.toast(`${skipped} other ${skipped === 1 ? 'file was' : 'files were'} skipped.`);
      if (deps.getMode() !== 'workspace') sh.setMode('workspace');
      deps.workspace.loadFiles(usable).catch(e => sh.toast(String(e?.message ?? e), 'error')).finally(toasts.clearProgress);
    },
    recenter() { deps.tracker.recenter(); sh.toast('Centred on where you are now.', 'success'); },
    toggleHelp(v = !helpOpen) { helpOpen = v; if (v) help.show(deps.getMode()); layout(); },
    toggleSettings(v = !settingsOpen) { settingsOpen = v; layout(); if (v) prefs.opened(); },
    calibrate() { calibOpen = true; layout(); calib.open(); },
    setMode(m) { if (m !== deps.getMode()) deps.setMode(m); layout(); },
    layoutChanged() { air?.invalidate(); },
  };

  const topbar = createTopbar(sh), preview = createPreview(sh), wsPanel = createWorkspacePanel(sh), mu = createMusicPanel(sh);
  const prefs = createSettingsPanel(sh), help = createHelp(sh);
  const calib = createCalibration(sh, () => { calibOpen = false; layout(); });
  const start = createStart(sh, how => {
    view = how === 'camera' && !settings.value.seenIntro ? 'intro' : 'hud';
    if (view === 'intro') intro.start();
    else if (how === 'mouse') sh.toast('Mouse mode. Press H for the gestures and keys.');
    layout();
  });
  const intro = createIntro(sh, m => { settings.set({ seenIntro: true }); view = 'hud'; sh.setMode(m); });
  const drop = h('div', { class: 'screen drop' }, h('div', { html: icon('file') }, h('h2', {}, 'Drop to load'), h('p', {}, 'Files or whole folders. GLB, GLTF, OBJ, STL, STEP, IGES')));
  const hud = h('div', { class: 'hud' }, topbar.el, mu.dock, mu.readout, wsPanel.el, mu.side, mu.bottom, preview.el, prefs.el);
  app.prepend(hud, start.el, intro.el, help.el, calib.el, drop, picker);
  drop.hidden = true;

  const scope = () => calibOpen ? calib.el : helpOpen ? help.el : view === 'start' ? start.el : view === 'intro' ? intro.el : hud;
  const modal = () => calibOpen || helpOpen || view !== 'hud';
  const layer = air = new AirLayer(app, scope);

  function layout() {
    const mode = deps.getMode(), s = settings.value;
    app.dataset.mode = mode; app.dataset.view = view;
    hud.hidden = view !== 'hud'; start.el.hidden = view !== 'start'; intro.el.hidden = view !== 'intro';
    help.el.hidden = !helpOpen; calib.el.hidden = !calibOpen; prefs.el.hidden = !settingsOpen;
    const music = mode === 'music';
    mu.dock.hidden = mu.readout.hidden = mu.bottom.hidden = !music;
    mu.side.hidden = !music || settingsOpen; wsPanel.el.hidden = music || settingsOpen;
    preview.el.hidden = !s.showCamera;
    if (preview.el.hidden || view !== 'hud') preview.pause();
    topbar.sync({ mode, showCamera: s.showCamera, settingsOpen });
    layer.invalidate();
  }
  let shownMode: ModeName | null = null;
  const unsub = settings.subscribe((s, changed) => {
    prefs.sync(s); mu.sync(s);
    if ('showCamera' in changed) layout();
  });

  // ── keyboard
  window.addEventListener('keydown', e => {
    const t = e.target as HTMLElement;
    const typing = !!t?.closest?.('input:not([type=file]),textarea,select,[contenteditable=true]');
    const a = mapKey(e, { mode: deps.getMode(), typing, modal: modal() });
    if (!a) return;
    if (a.do !== 'close') e.preventDefault();
    switch (a.do) {
      case 'instrument': mu.instrument(a.index); break;
      case 'loop': mu.toggleLoop(a.index); break;
      case 'playStop': mu.playStop(); break;
      case 'tap': mu.tapTempo(); break;
      case 'switchMode': sh.setMode(deps.getMode() === 'music' ? 'workspace' : 'music'); break;
      case 'recenter': sh.recenter(); break;
      case 'help': sh.toggleHelp(); break;
      case 'fullscreen': deps.toggleFullscreen(); break;
      case 'open': sh.openFiles(); break;
      case 'undo': deps.workspace.undo(); break;
      case 'delete': deps.workspace.removeSelected(); break;
      case 'close':
        if (calibOpen) { calibOpen = false; layout(); } else if (helpOpen) sh.toggleHelp(false);
        else if (view === 'intro') intro.skip(); else if (settingsOpen) sh.toggleSettings(false);
        break;
      case 'confirm':
        if (calibOpen) calib.save(); else if (helpOpen) sh.toggleHelp(false);
        else if (view === 'start') start.confirm(); else intro.confirm();
    }
  }, on);
  window.addEventListener('fullscreenchange', layout, on);

  // ── drag and drop, anywhere in the window
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  const showDrop = (v: boolean) => { if (drop.hidden === v) drop.hidden = !v; };
  window.addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); showDrop(true); } }, on);
  window.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; showDrop(true); } }, on);
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) showDrop(false); }, on);
  window.addEventListener('drop', e => {
    showDrop(false);
    if (!hasFiles(e)) return;
    e.preventDefault();
    void collectDrop(e.dataTransfer!).then(f => { if (f.length) sh.loadFiles(f); else sh.toast('That folder is empty.', 'error'); });
  }, on);

  layout();
  return {
    capture, toast: toasts.toast,
    update(ctx) {
      const st = deps.tracker.status;
      if (deps.getMode() !== shownMode) { shownMode = deps.getMode(); layout(); }
      if (view !== 'start' && st.kind === 'error') { view = 'start'; helpOpen = calibOpen = false; start.show(); layout(); }
      if (view === 'start') start.sync(st);
      else if (view === 'intro') intro.update(ctx);
      else {
        topbar.update(ctx, st);
        if (shownMode === 'music') mu.update(ctx);
        if (!preview.el.hidden) preview.update(ctx);
      }
      layer.update(ctx, st);
      // A dialog covers the scene completely: nothing behind it may react.
      const all = modal();
      capture.left = all || layer.capture.left; capture.right = all || layer.capture.right;
      setClass(app, 'hands-on', layer.capture.left || layer.capture.right);
    },
    dispose() {
      abort.abort(); unsub(); clearTimeout(liveTimer);
      layer.dispose(); intro.dispose(); preview.dispose(); wsPanel.dispose(); mu.dispose(); toasts.dispose();
      app.remove();
    },
  };
}
