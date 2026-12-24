import type { FrameContext, HandState, Side, Vec3 } from '../core/types';
import { fitCanvas, h, setClass, setText } from './dom';
import type { Shell } from './shell';

const BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [0, 17]];
const CYAN = '#35e0ff';

/** Hologram room only: small mirrored camera picture with the tracked arms and hands drawn over it. */
export function createPreview(sh: Shell) {
  const video = h('video', { muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
  video.muted = true;
  video.addEventListener('resize', () => { if (video.videoWidth) el.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`; });
  const canvas = h('canvas'), note = h('span');
  const el = h('div', { class: 'preview', 'aria-label': 'Camera preview' }, video, canvas, note);
  const g = canvas.getContext('2d')!;
  let src: MediaStream | null = null, clock = 0, w = 0, hgt = 0;
  const size = new ResizeObserver(([e]) => { w = e.contentRect.width; hgt = e.contentRect.height; });
  size.observe(el);

  function sync() {
    // The tracker may be swapped at any time, so follow whatever video it has now.
    const next = (sh.deps.tracker.video?.srcObject as MediaStream | null) ?? null;
    if (next !== src) { src = next; video.srcObject = next; if (next) void video.play().catch(() => {}); }
    setClass(el, 'has-video', !!next);
  }

  function limb(pts: readonly Vec3[]) {
    g.strokeStyle = '#ffffff'; g.lineWidth = 1;
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p.x * w, p.y * hgt) : g.moveTo(p.x * w, p.y * hgt)));
    g.stroke();
  }

  /** Landmarks arrive in world space; the wrist and shoulder width in the picture put them back over the camera image. */
  function drawHand(hand: HandState, wrist: Vec3 | null, unit: number) {
    const { u, v } = hand.seen, o = wrist || u === undefined ? hand.points[0] : hand.palm;
    if (!o) return;
    const ox = (wrist ? wrist.x : u ?? 0.12 + hand.cursor.x * 0.76) * w, oy = (wrist ? wrist.y : v ?? 0.2 + hand.cursor.y * 0.7) * hgt;
    g.strokeStyle = hand.pinch.some(p => p.down) ? '#ffffff' : CYAN; g.lineWidth = Math.max(1, w / 130);
    g.beginPath();
    for (const chain of BONES) chain.forEach((id, i) => {
      const p = hand.points[id], x = ox + (p.x - o.x) * unit, y = oy - (p.y - o.y) * unit;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    });
    g.stroke();
  }

  return {
    el,
    update(ctx: FrameContext) {
      if ((clock -= ctx.dt) > 0 || !w) return;
      clock = 1 / 25;
      sync();
      if (!fitCanvas(canvas, w, hgt)) return;
      g.setTransform(canvas.width / w, 0, 0, canvas.height / hgt, 0, 0);
      g.clearRect(0, 0, w, hgt);
      g.lineJoin = g.lineCap = 'round';
      const { hands, arms, head } = ctx.tracking;
      const both = arms.left.present && arms.right.present;
      // Shoulders are roughly 3.6 world units (36 cm) apart.
      const span = both ? Math.hypot((arms.left.joints[0].x - arms.right.joints[0].x) * w, (arms.left.joints[0].y - arms.right.joints[0].y) * hgt) : 0;
      const unit = Math.max(w * 0.045, Math.min(w * 0.16, span ? span / 3.6 * 1.15 : w * 0.08));
      g.globalAlpha = 0.5;
      for (const s of ['left', 'right'] as Side[]) if (arms[s].present) limb(arms[s].joints);
      g.globalAlpha = 1;
      for (const s of ['left', 'right'] as Side[]) if (hands[s].present) drawHand(hands[s], arms[s].present ? arms[s].joints[2] : null, unit);
      setText(note, sh.deps.tracker.status.kind !== 'running' || hands.left.present || hands.right.present || head.present ? '' : 'Nobody in view');
    },
    /** Hidden: let go of the stream so nothing is decoded for it. */
    pause() { if (src) { src = null; video.srcObject = null; } },
    dispose() { size.disconnect(); video.srcObject = null; src = null; },
  };
}
