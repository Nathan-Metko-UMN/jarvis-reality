import { LOOP_TRACKS, type AudioAnalysis, type Looper, type LoopState, type LoopTrackInfo } from '../core/types';
import { clamp } from '../core/math';
import { bindGesture } from './airdom';
import { button } from './controls';
import { fitCanvas, h, setAttr, setClass, setText } from './dom';
import type { Shell } from './shell';

/** Longer than anyone's tap: clearing by accident is the worst thing this box can do. */
const HOLD_MS = 1000;
/** The ring starts to drain only after this long, so a plain tap does not flash it. */
const HOLD_SHOW_MS = 300;
const UNDO_MS = 5000;
/** Sideways travel that turns a tap into a volume drag, px: with the mouse, and with a hand, which is never quite still. */
const DRAG_MOUSE = 18, DRAG_HAND = 45;
const CYAN = '#35e0ff', AMBER = '#ffb347', WHITE = '#ffffff', TAU = Math.PI * 2, BARS = 21;
const LABEL: Record<LoopState, string> = {
  empty: 'empty, tap to record', armed: 'about to record', recording: 'recording', playing: 'playing, tap to mute', overdub: 'overdubbing', muted: 'muted, tap to play',
};

/** Right edge in music mode: six round cells. Tap = record / play / mute, hold = clear, middle pinch = overdub, drag sideways = volume. */
export function createLoopBox(sh: Shell, looper: Looper) {
  const cells = Array.from({ length: LOOP_TRACKS }, (_, i) => cell(i));
  const el = h('section', { class: 'column right loops', 'data-edge': 'right', 'aria-label': 'Loop box' }, h('span', { class: 'cap' }, 'Loops'), ...cells.map(c => c.el));

  function cell(i: number) {
    const canvas = h('canvas'), text = h('b');
    const face = h('div', { class: 'face', role: 'button', tabindex: 0,
      title: `Loop ${i + 1}. Tap: record, play or mute. Hold: clear. Shift-click: overdub. Drag sideways: volume.` }, canvas, text);
    const undo = button({ icon: 'undo', label: 'Undo', title: `Undo the last change to loop ${i + 1}`, class: 'undo', onclick: () => { looper.undo(i); offer(false); } });
    const el = h('div', { class: 'cell' }, undo, face);
    undo.hidden = true;
    const g = canvas.getContext('2d')!;
    let hold = 0, still = false, moved = false, was = 0, undoAt = 0, x0 = 0, y0 = 0, v0 = 0, slop = DRAG_MOUSE, mode: 'idle' | 'tap' | 'volume' = 'idle', last: LoopState | '' = '', seen = -1;

    const offer = (on: boolean) => { undoAt = on ? performance.now() : 0; if (undo.hidden === on) { undo.hidden = !on; sh.layoutChanged(); } };
    const clear = () => {
      const { state } = looper.tracks[i];
      if (state === 'empty') return; // and keep a still valid Undo
      looper.clear(i);
      offer(state === 'playing' || state === 'muted' || state === 'overdub'); // a take that never finished is gone
    };
    const dub = () => { offer(false); looper.overdub(i); };
    const tap = () => { offer(false); looper.toggle(i); };
    bindGesture(face, {
      start(x, y, extra, air) {
        const t = looper.tracks[i];
        mode = 'idle';
        if (extra) { dub(); return; }
        // Nothing to hold or drag on an empty cell, so it reacts at once.
        if (t.state === 'empty') { tap(); return; }
        mode = 'tap'; x0 = x; y0 = y; v0 = t.volume; slop = air ? DRAG_HAND : DRAG_MOUSE; hold = performance.now(); still = air; moved = true;
      },
      move(x, y) {
        moved = true;
        if (mode === 'tap' && Math.abs(x - x0) > slop && Math.abs(x - x0) > 1.5 * Math.abs(y - y0)) { mode = 'volume'; hold = 0; x0 = x; }
        if (mode === 'volume') looper.setVolume(i, clamp(v0 + (x - x0) / (innerWidth * 0.18)));
      },
      end(cancelled) {
        // A hand that leaves the camera picture right after the pinch has tapped all the same.
        const left = cancelled && still && hold > 0 && performance.now() - hold < 600;
        hold = 0; if (mode === 'tap' && (!cancelled || left)) tap(); mode = 'idle';
      },
      middle: dub,
    });
    face.addEventListener('keydown', e => {
      if (e.key === 'Enter') tap(); else if (e.key === 'Delete') clear(); else return;
      e.preventDefault(); e.stopPropagation();
    });

    return {
      el, clear, offer,
      update(audio: AudioAnalysis, counting: boolean, now: number) {
        const t = looper.tracks[i], { state } = t;
        // A hand reports every frame, except while its fingers seem to open: that time does not count.
        if (hold && still && !moved) hold += now - was;
        moved = false; was = now;
        if (hold && now - hold >= HOLD_MS) { hold = 0; mode = 'idle'; clear(); }
        if (undoAt && now - undoAt > UNDO_MS) offer(false);
        if (state !== last) {
          if (last === 'overdub' && state === 'playing') offer(true);
          setClass(el, 'live', state === 'armed' || state === 'recording' || state === 'overdub');
          setAttr(face, 'data-state', state);
          setAttr(face, 'aria-label', `Loop ${i + 1}, ${LABEL[state]}`);
          last = state;
        }
        setText(text, mode === 'volume' ? `${Math.round(t.volume * 100)}%` : state === 'armed' && counting ? String(4 - (Math.floor(audio.barPhase * 4) & 3)) : String(i + 1));
        const drain = hold && now - hold > HOLD_SHOW_MS ? 1 - (now - hold) / HOLD_MS : -1;
        const blink = state === 'armed' && audio.beatPhase > 0.5;
        // A resting cell is drawn once; only what moves is drawn again.
        const stamp = drain >= 0 ? 2 + drain : mode === 'volume' ? 4 + t.volume : (blink ? 1 : 0) + t.progress * 0.99 + 10 * STATE_ID[state] + Math.round(t.volume * 20) * 100;
        const size = face.clientWidth;
        if (Math.abs(stamp - seen) < 0.003 && canvas.width) return;
        if (!fitCanvas(canvas, size, size)) return;
        seen = stamp;
        draw(g, canvas.width, t, mode === 'volume', drain, blink);
      },
    };
  }

  return {
    el,
    /** Resized: every canvas needs a new backing store. */
    redraw() { for (const c of cells) { const v = c.el.querySelector('canvas')!; v.width = 0; } },
    clearAll() { looper.tracks.forEach((t, i) => { if (t.state !== 'empty') cells[i].clear(); }); },
    update(audio: AudioAnalysis, counting: boolean) { const now = performance.now(); for (const c of cells) c.update(audio, counting, now); },
  };
}
const STATE_ID: Record<LoopState, number> = { empty: 1, armed: 2, recording: 3, playing: 4, overdub: 5, muted: 6 };

function draw(g: CanvasRenderingContext2D, S: number, t: LoopTrackInfo, volume: boolean, drain: number, blink: boolean) {
  const u = S / 64, c = S / 2, R = c - 2 * u, { state, progress, peaks } = t;
  const arc = (to: number, colour: string, width: number, alpha: number) => {
    g.globalAlpha = alpha; g.strokeStyle = colour; g.lineWidth = width * u;
    g.beginPath(); g.arc(c, c, R, -TAU / 4, -TAU / 4 + TAU * to); g.stroke();
  };
  g.clearRect(0, 0, S, S);
  const active = state === 'armed' || state === 'recording' || state === 'overdub';

  if (state !== 'empty' && state !== 'armed') {
    // The loop as 21 thin bars; the part already played (or recorded) is brighter.
    const w = 32 * u, x0 = c - w / 2, gain = 0.35 + 0.65 * Math.min(1, t.volume), n = peaks.length;
    g.fillStyle = state === 'recording' ? AMBER : WHITE;
    for (let b = 0; b < BARS; b++) {
      let p = 0;
      for (let k = Math.floor(b * n / BARS); k < (b + 1) * n / BARS; k++) p = Math.max(p, peaks[k]);
      const done = b / BARS <= progress;
      if (state === 'recording' && !done) p = 0;
      const a = Math.max(0.6 * u, Math.min(1, p) * 11 * u * gain);
      g.globalAlpha = state === 'muted' ? 0.3 : done ? 0.95 : 0.4;
      g.fillRect(x0 + (b + 0.25) * w / BARS, c - 4 * u - a, w / BARS * 0.55, a * 2);
    }
  }
  if (drain >= 0) { arc(1, WHITE, 1, 0.2); arc(drain, AMBER, 2, 1); }
  else if (volume) { arc(1, WHITE, 1, 0.2); arc(Math.min(1, t.volume), CYAN, 2, 1); }
  else if (state === 'empty') arc(1, WHITE, 1, 0.5);
  else if (state === 'muted') arc(1, WHITE, 1, 0.25);
  else if (state === 'armed') arc(1, AMBER, 1.6, blink ? 0.25 : 1);
  else if (state === 'recording') { arc(1, AMBER, 1.2, 0.3); arc(progress, AMBER, 2, 1); }
  else arc(1, active ? AMBER : CYAN, 1.4, 0.85);
  if (drain < 0 && !volume && (state === 'playing' || state === 'overdub')) {
    const a = progress * TAU - TAU / 4;
    g.globalAlpha = 1; g.fillStyle = WHITE;
    g.beginPath(); g.arc(c + Math.cos(a) * R, c + Math.sin(a) * R, 2 * u, 0, TAU); g.fill();
  }
  g.globalAlpha = 1;
}
