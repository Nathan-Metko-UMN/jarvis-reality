import './style.css';
import { INSTRUMENTS, type FrameContext, type ModeName, type Settings } from '../core/types';
import { AirLayer } from './airdom';
import { createCalibration3d, createOffer3d } from './calibrate3d';
import { createCheck } from './check';
import { createDock, pickInstrument } from './dock';
import { h, setAttr, setClass, setText } from './dom';
import { Fader } from './fade';
import { ACCEPT, collectDrop, sortFiles } from './files';
import { markerDefs } from './hands';
import { createHelp } from './help';
import { createHint } from './hint';
import { icon } from './icons';
import { createIntro } from './intro';
import { mapKey } from './keys';
import { Meter } from './meter';
import { createLoopBox } from './loopbox';
import { createPages } from './pages';
import { createPreview } from './preview';
import { createCalibration, createSettingsPanel } from './settingsPanel';
import { arKey, type Shell, type ToastKind, type UIDeps } from './shell';
import { createSoundPanel } from './soundPanel';
import { createStart } from './start';
import { createToasts } from './toasts';
import { createTopbar } from './topbar';
import { createTransportBar } from './transport';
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
  const { settings, music, audio } = deps;
  const app = h('div', { class: 'jr' });
  app.insertAdjacentHTML('beforeend', markerDefs);
  deps.root.append(app);
  const abort = new AbortController(), on = { signal: abort.signal };
  const capture = { left: false, right: false };
  let air: AirLayer | undefined; // created last: panels may report layout changes while being built
  let view: View = 'start', helpOpen = false, calibOpen = false, calib3Open = false, checkOpen = false, perfOn = false;
  let open: { panel: HTMLElement; opener: HTMLElement } | null = null;

  const toasts = createToasts();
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
      if (!navigator.userActivation?.isActive) { sh.toast('Click "Open" with the mouse, or press Ctrl+O, to choose files. You can also drop them on the window.'); return; }
      picker.click();
    },
    loadFiles(files) {
      const { usable, models, skipped } = sortFiles(files);
      if (!files.length) return;
      if (models && skipped) sh.toast(`${skipped} other ${skipped === 1 ? 'file was' : 'files were'} skipped.`);
      if (deps.getMode() !== 'workspace') sh.setMode('workspace');
      // Without a model in it the workspace gets everything: it knows what to say about each kind of file.
      deps.workspace.loadFiles(models ? usable : files).catch(e => sh.toast(String(e?.message ?? e), 'error')).finally(toasts.clearProgress);
    },
    recenter() {
      const r = deps.tracker.recenter();
      if (r === 'nobody') sh.toast('No face in view. Look at the camera and try again.', 'error');
      else sh.toast(r === 'same' ? 'The view already follows where you really are. Press C if it looks wrong.' : 'The view is set for where you sit now.', r === 'same' ? undefined : 'success');
    },
    toggleHelp(v = !helpOpen) { sh.closePanel(); helpOpen = v; if (v) toasts.hush(); if (v) help.show(deps.getMode(), deps.tracker.status.kind === 'simulated'); layout(); },
    togglePanel(panel, opener) {
      const same = open?.panel === panel;
      sh.closePanel();
      if (!same) { open = { panel, opener }; panel.hidden = false; setAttr(opener, 'aria-expanded', 'true'); panel.dispatchEvent(new Event('open')); layout(); }
    },
    closePanel() {
      if (!open) return;
      open.panel.hidden = true; setAttr(open.opener, 'aria-expanded', 'false');
      open = null; layout();
    },
    calibrate() { sh.closePanel(); calibOpen = true; layout(); calib.open(); },
    calibrate3d() {
      if (view !== 'hud') { sh.toast('Start the camera first, then open the 3D calibration from the settings.'); return; }
      sh.closePanel(); helpOpen = false; calib3Open = true; toasts.hush(); offer.stop(); calib3.open(); layout();
    },
    check() {
      if (view !== 'hud') { sh.toast('Start the camera first, then open the gesture check from the help.'); return; }
      sh.closePanel(); helpOpen = false; checkOpen = true; toasts.hush(); check.open(); layout();
    },
    async saveLog(quiet) {
      try { const path = await deps.log.save(); if (!quiet) sh.toast(`Log saved to ${path}`, 'success'); return path; }
      catch (e) { sh.toast(`The log could not be saved. ${(e as Error)?.message ?? ''}`, 'error'); return ''; }
    },
    setMode(m) { if (m !== deps.getMode()) deps.setMode(m); layout(); },
    layoutChanged() { air?.invalidate(); },
  };

  const meter = new Meter(), perf = h('div', { class: 'perf' });
  const topbar = createTopbar(sh, () => sh.togglePanel(prefs.el, topbar.gear), () => pill.el.querySelector<HTMLElement>('.rec')?.click());
  const preview = createPreview(sh), models = createWorkspacePanel(sh), prefs = createSettingsPanel(sh), help = createHelp(sh);
  const dock = createDock(sh, music), loops = createLoopBox(sh, audio.looper), hint = createHint(music, audio);
  const sound = createSoundPanel(sh, () => loops.clearAll());
  const pill = createTransportBar(sh, () => sound.startGroove(), () => sh.togglePanel(sound.el, pill.sound));
  const pages = createPages(sh, () => topbar.toggleAr());
  const calib = createCalibration(sh, () => { calibOpen = false; layout(); });
  const calib3 = createCalibration3d(sh, () => { calib3Open = false; layout(); }), offer = createOffer3d(sh);
  const check = createCheck(sh, meter, () => { checkOpen = false; layout(); });
  const start = createStart(sh, how => {
    deps.resume();
    view = how === 'camera' && !settings.value.seenIntro ? 'intro' : 'hud';
    if (view === 'intro') intro.start();
    else if (how === 'mouse') sh.toast('Drag a model with the left button. Wheel: nearer or further. Shift: two hands. H: all controls.');
    layout();
  });
  const intro = createIntro(sh, m => { settings.set({ seenIntro: true }); view = 'hud'; sh.setMode(m); });
  const drop = h('div', { class: 'screen drop' }, h('div', { html: icon('file') }, h('h2', {}, 'Drop to load'), h('p', {}, 'Files or whole folders. GLB, GLTF, OBJ, STL, STEP, IGES')));
  const base = h('div', { class: 'base', 'data-edge': 'bottom' }, sound.el, pill.el, hint.el, offer.el, models.empty);
  for (const el of [dock.el, loops.el, hint.el, pill.el]) el.classList.add('for-music');
  for (const el of [models.empty, models.list, models.tools]) el.classList.add('for-workspace');
  const hud = h('div', { class: 'hud' }, preview.el, topbar.el, dock.el, loops.el, models.list, models.tools, base, prefs.el);
  app.prepend(hud, start.el, intro.el, help.el, calib.el, calib3.el, check.el, pages.el, perf, drop, picker);
  drop.hidden = perf.hidden = sound.el.hidden = prefs.el.hidden = true;

  const scope = () => checkOpen ? check.el : calib3Open ? calib3.el : calibOpen ? calib.el : helpOpen ? help.el : view === 'start' ? start.el : view === 'intro' ? intro.el : hud;
  const modal = () => checkOpen || calib3Open || calibOpen || helpOpen || view !== 'hud';
  const layer = air = new AirLayer(app, scope, (x, y, p) => {
    // For the log: pinches that came close to a control without working it show what a tester could not press.
    if (p.phase === 'blocked' && p.nearest < innerHeight * 0.06) deps.log.event('ui-miss', { hand: p.side, px: Math.round(p.nearest) });
    closeUnlessInside(x, y);
  });
  const fader = new Fader([topbar.el, dock.el, loops.el, models.list, models.tools, pill.el], el => !!open && el.contains(open.opener));

  /** A click or pinch anywhere but on the open panel or the button that opened it closes the panel. */
  function closeUnlessInside(x: number, y: number) {
    if (!open || modal()) return;
    for (const el of [open.panel, open.opener]) {
      const r = el.getBoundingClientRect(), slack = innerHeight * 0.045; // as far as a pinch snaps
      if (x > r.left - slack && x < r.right + slack && y > r.top - slack && y < r.bottom + slack) return;
    }
    sh.closePanel();
  }

  function layout() {
    const mode = deps.getMode(), s = settings.value, inAr = s[arKey(mode)];
    app.dataset.mode = mode; app.dataset.view = view; setClass(app, 'ar', inAr);
    hud.hidden = modal(); start.el.hidden = view !== 'start'; intro.el.hidden = view !== 'intro';
    help.el.hidden = !helpOpen; calib.el.hidden = !calibOpen; calib3.el.hidden = !calib3Open; check.el.hidden = !checkOpen;
    setClass(hud, 'drawer-open', open?.panel === prefs.el);
    preview.el.hidden = inAr || !s.showCamera;
    if (preview.el.hidden || view !== 'hud') preview.pause();
    // Messages stack above whatever sits at the bottom of the current view.
    const host = modal() ? app : base;
    if (toasts.el.parentElement !== host) host.prepend(toasts.el);
    topbar.sync(mode, inAr);
    layer.invalidate();
  }
  let shownMode: ModeName | null = null, slow = 0, perfClock = 0;
  const unsub = settings.subscribe((s, changed) => {
    prefs.sync(s); sound.sync(s); pill.sync(s);
    if ('showCamera' in changed || 'arMusic' in changed || 'arWorkspace' in changed) layout();
  });

  // ── keyboard
  window.addEventListener('keydown', e => {
    const t = e.target as HTMLElement;
    const typing = !!t?.closest?.('input:not([type=file]),textarea,select,[contenteditable=true]');
    if (checkOpen && !typing && e.code === 'Space') { e.preventDefault(); if (!e.repeat) check.confirm(); return; }
    if (calib3Open && !typing && calib3.key(e)) { e.preventDefault(); return; }
    if (calibOpen && !e.defaultPrevented && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); calib.nudge(e.key === 'ArrowLeft' ? -1 : 1); return; }
    const a = mapKey(e, { mode: deps.getMode(), typing, modal: modal() });
    if (!a) return;
    if (a.do !== 'close') e.preventDefault();
    switch (a.do) {
      case 'instrument': pickInstrument(music, INSTRUMENTS[a.index]); break;
      case 'loop': audio.looper.toggle(a.index); break;
      case 'playStop': if (deps.getMode() === 'music') pill.playStop(); else topbar.toggleSound(); break;
      case 'tap': pill.tapTempo(); break;
      case 'switchMode': sh.setMode(deps.getMode() === 'music' ? 'workspace' : 'music'); break;
      case 'recenter': sh.recenter(); break;
      case 'camera': topbar.toggleAr(); break;
      case 'help': if (!checkOpen && !calib3Open) sh.toggleHelp(); break;
      case 'calibrate3d': sh.calibrate3d(); break;
      case 'log': void sh.saveLog(); break;
      case 'perf': perfOn = !perfOn; perf.hidden = !perfOn; if (perfOn) showPerf(); break;
      case 'fullscreen': deps.toggleFullscreen(); break;
      case 'open': sh.openFiles(); break;
      case 'undo': deps.workspace.undo(); break;
      case 'delete': deps.workspace.removeSelected(); break;
      case 'close':
        if (checkOpen) check.stop(); else if (calib3Open) calib3.cancel(); else if (calibOpen) { calibOpen = false; layout(); } else if (helpOpen) sh.toggleHelp(false);
        else if (view === 'intro') intro.skip(); else sh.closePanel();
        break;
      case 'confirm':
        if (checkOpen) check.confirm(); else if (calibOpen) calib.save(); else if (helpOpen) sh.toggleHelp(false);
        else if (view === 'start') start.confirm(); else intro.confirm();
    }
  }, on);
  window.addEventListener('fullscreenchange', layout, on);
  window.addEventListener('resize', loops.redraw, on);
  window.addEventListener('pointerdown', e => {
    if (open && !open.panel.contains(e.target as Node) && !open.opener.contains(e.target as Node)) sh.closePanel();
  }, { ...on, capture: true });

  function showPerf() {
    const st = deps.tracker.status, delay = st.kind === 'running' && st.latencyMs > 0 ? `, ${Math.round(st.latencyMs)} ms behind` : '';
    setText(perf, `${Math.round(deps.pictureFps?.() ?? meter.picture)} fps, tracking ${Math.round(meter.results)}/s${delay}`);
  }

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
      meter.update(ctx);
      if (perfOn && (perfClock -= ctx.dt) <= 0) { perfClock = 0.5; showPerf(); }
      if (deps.getMode() !== shownMode) { shownMode = deps.getMode(); sh.closePanel(); layout(); fader.wake(); }
      if (view !== 'start' && st.kind === 'error') {
        if (checkOpen) check.stop();
        if (calib3Open) calib3.cancel();
        sh.closePanel(); view = 'start'; helpOpen = calibOpen = false;
        deps.suspend(); start.show(); layout();
      }
      if (view === 'start') start.sync(st);
      else if (view === 'intro') intro.update(ctx);
      else if (checkOpen) check.update(ctx);
      else if (calib3Open) calib3.update(ctx);
      else {
        topbar.update(ctx, st);
        if (shownMode === 'music') {
          dock.update(); hint.update(ctx); pill.update(ctx);
          if ((slow -= ctx.dt) <= 0) { slow = 1 / 30; loops.update(ctx.audio, audio.transport.running); if (!sound.el.hidden) sound.update(ctx); }
        }
        offer.update(ctx.dt, st.kind === 'running' && shownMode === 'workspace' && ctx.view === 'room' && !open && !modal());
        if (!preview.el.hidden) preview.update(ctx);
        fader.update(ctx);
      }
      pages.update(ctx, st, !open && !modal(), layer.capture);
      layer.update(ctx, st);
      // A dialog covers the scene completely: nothing behind it may react.
      const all = modal();
      capture.left = all || layer.capture.left; capture.right = all || layer.capture.right;
    },
    dispose() {
      abort.abort(); unsub(); clearTimeout(liveTimer);
      layer.dispose(); fader.dispose(); intro.dispose(); preview.dispose(); models.dispose(); toasts.dispose();
      app.remove();
    },
  };
}
