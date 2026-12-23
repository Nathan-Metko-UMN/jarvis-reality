/** Shows exactly what the rest of the app receives: hands, cursors, head and arms seen through the off-axis camera. */
import { effectiveEye, projectToScreen } from '../src/core/projection';
import { DEFAULT_SETTINGS, screenInfo } from '../src/core/settings';
import type { Side, Vec3 } from '../src/core/types';
import { createSimTracker, createTracker } from '../src/tracking';

const simulated = location.search.includes('sim');
const canvas = document.getElementById('c') as HTMLCanvasElement, text = document.getElementById('t')!, g = canvas.getContext('2d')!;
const sim = simulated ? createSimTracker() : null, tracker = sim ?? createTracker();
const LINKS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [0, 17]];
let screen = screenInfo(15, innerWidth, innerHeight, innerWidth, innerHeight);
const layout = () => {
  canvas.width = innerWidth; canvas.height = innerHeight;
  screen = screenInfo(15, innerWidth, innerHeight, innerWidth, innerHeight);
  tracker.configure(DEFAULT_SETTINGS, screen);
};
addEventListener('resize', layout); layout();
addEventListener('keydown', (e) => { if (e.key === 'r') tracker.recenter(); });
const statuses: string[] = [], events: { at: number; what: string }[] = [], trace: any[] = [], spans: number[] = [];
tracker.onStatus((s) => statuses.push(JSON.stringify(s)));
sim?.attachMouse(canvas);
void tracker.start();

let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const t0 = performance.now();
  tracker.update(dt, performance.now());
  spans.push(performance.now() - t0); if (spans.length > 600) spans.shift();
  const f = tracker.frame, eye = effectiveEye(f.head.eye, tracker.view === 'ar' ? 0 : DEFAULT_SETTINGS.parallax), W = canvas.width, H = canvas.height;
  g.fillStyle = '#02060c'; g.fillRect(0, 0, W, H);
  const v = tracker.video;
  if (v && v.readyState > 1) { g.save(); g.globalAlpha = 0.45; g.translate(W, 0); g.scale(-1, 1); g.drawImage(v, 0, 0, W, H); g.restore(); }
  const at = (p: Vec3) => { const s = projectToScreen(p, eye, screen); return [s.x * W, s.y * H] as const; };
  // Room outline: moves against the head.
  g.strokeStyle = '#0d5d78'; g.lineWidth = 1;
  for (const z of [-3, -6, -9, -12]) { const a = at({ x: -screen.width / 2, y: screen.height / 2, z }), b = at({ x: screen.width / 2, y: -screen.height / 2, z }); g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); }
  const lines = [JSON.stringify(tracker.status), 'diagnostics' in tracker ? JSON.stringify(tracker.diagnostics) : ''];
  for (const side of ['left', 'right'] as Side[]) {
    const h = f.hands[side], colour = side === 'right' ? '#35e0ff' : '#ffb347';
    if (h.appeared) events.push({ at: now, what: `${side} appeared` });
    if (h.vanished) events.push({ at: now, what: `${side} vanished` });
    h.pinch.forEach((p, i) => { if (p.pressed) events.push({ at: now, what: `${side} pinch${i + 1} down` }); if (p.released) events.push({ at: now, what: `${side} pinch${i + 1} up` }); });
    h.tap.forEach((x, i) => { if (x) events.push({ at: now, what: `${side} tap${i} ${x.toFixed(2)}` }); });
    if (h.present) {
      g.strokeStyle = g.fillStyle = colour; g.lineWidth = 3; g.shadowColor = colour; g.shadowBlur = 10;
      for (const l of LINKS) { g.beginPath(); l.forEach((i, k) => { const p = at(h.points[i]); if (k) g.lineTo(...p); else g.moveTo(...p); }); g.stroke(); }
      for (const p of h.points) { const q = at(p); g.beginPath(); g.arc(q[0], q[1], 4, 0, 7); g.fill(); }
      g.shadowBlur = 0; g.lineWidth = 2; g.strokeStyle = h.pinch.some((p) => p.down) ? '#fff' : colour;
      g.beginPath(); g.arc(h.cursor.x * W, h.cursor.y * H, h.pinch.some((p) => p.down) ? 8 : 16, 0, 7); g.stroke();
    }
    const n = (x: number) => x.toFixed(2);
    lines.push(`${side.padEnd(5)} ${h.present ? 'ON ' : '-- '} ${h.gesture.padEnd(10)} curl ${h.curl.map(n).join(' ')} ext ${h.extended.map(Number).join('')} spread ${n(h.spread)} open ${n(h.openness)} pinch ${h.pinch.map((p) => n(p.strength) + (p.down ? '*' : ' ')).join(' ')} roll ${n(h.roll)} palm ${n(h.palm.x)} ${n(h.palm.y)} ${n(h.palm.z)} v ${n(Math.hypot(h.velocity.x, h.velocity.y, h.velocity.z))}`);
    const a = f.arms[side];
    lines.push(`      arm ${a.present ? 'ON ' : '-- '} ext ${n(a.extension)} raise ${n(a.raise)} elbow ${n(a.elbow)}`);
    if (a.present) { g.strokeStyle = '#7dff9a'; g.beginPath(); a.joints.forEach((j, i) => (i ? g.lineTo(j.x * W, j.y * H) : g.moveTo(j.x * W, j.y * H))); g.stroke(); }
  }
  const e = f.head, r = (x: number) => x.toFixed(2);
  if (e.blink) events.push({ at: now, what: 'blink' });
  lines.push(`head  ${e.present ? 'ON ' : '-- '} eye ${r(e.eye.x)} ${r(e.eye.y)} ${r(e.eye.z)} yaw ${r(e.yaw)} pitch ${r(e.pitch)} roll ${r(e.roll)} mouth ${r(e.mouthOpen)} smile ${r(e.smile)} brow ${r(e.browRaise)}`);
  lines.push(...events.slice(-6).map((x) => `${(x.at / 1000).toFixed(2)} ${x.what}`));
  if (tracker.view === 'ar') lines.length = 1;
  text.textContent = lines.join('\n');
  if (trace.length < 4000) trace.push({ now, id: f.frameId, head: [e.present, e.eye.x, e.eye.y, e.eye.z], ...Object.fromEntries((['left', 'right'] as Side[]).map((s) => { const h = f.hands[s]; return [s, [h.present, h.gesture, h.palm.x, h.palm.y, h.palm.z, h.cursor.x, h.cursor.y, h.pinch.findIndex((p) => p.down) + 1]]; })) });
}
requestAnimationFrame(frame);
Object.assign(window, { tracker, statuses, events, trace, spans });
