import * as THREE from 'three';
import { LOOP_TRACKS, type LoopState } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { projectToScreen } from '../core/projection';
import { AMBER, CYAN, DIM, GLOW, GLSL, ICE, MAGENTA, OUT, RED, type RGB, dataTex } from './gfx';
import { type MusicFrame, v3 } from './instrument';
import { CellPress } from './machines';

const N = LOOP_TRACKS, Z = -0.42, DEPTH = 0.34;
const STATE_COLOR: Record<LoopState, RGB> = { empty: DIM, armed: AMBER, recording: RED, playing: CYAN, overdub: MAGENTA, muted: DIM };
const STATE_WORD: Record<LoopState, string> = { empty: 'EMPTY', armed: 'ARMED', recording: 'REC', playing: 'PLAY', overdub: 'DUB', muted: 'MUTE' };
const NUM = ['1', '2', '3', '4', '5', '6', '7', '8'];

/** Six holographic cells along the bottom edge. Works on what the user SEES: hit tests are done on the projected image. */
export class LoopBox {
  readonly root = new THREE.Group();
  /** true while that hand belongs to the box; the instrument sees it frozen */
  readonly captured: [boolean, boolean] = [false, false];
  readonly presses = [new CellPress(), new CellPress()] as const;
  private readonly hover = [-1, -1];
  private readonly centres = Array.from({ length: N }, () => new THREE.Vector3());
  private readonly screen = Array.from({ length: N }, () => ({ x: 0, y: 0 }));
  private readonly dragVol = [0, 0]; private readonly dragging = [false, false];
  /** time since a cell was cleared (hold again on it = undo) */
  private readonly cleared = new Float32Array(N).fill(1e9);
  private readonly pop = new Float32Array(N); private readonly glow = new Float32Array(N);
  private readonly peaks = new Float32Array(64 * N); private readonly tex: THREE.DataTexture; private peakT = 0;
  private readonly uA: THREE.Vector4[]; private readonly uC: THREE.Vector4[];
  private readonly mat: THREE.ShaderMaterial; private readonly mesh: THREE.Mesh;
  private cell = 0.36; private readonly q = v3();

  /** Layout hook for the host: hide the box, or lift it (fraction of the window height) above other on-screen controls. */
  readonly layout = { visible: true, inset: 0 };

  constructor(uTime: { value: number }) {
    this.tex = dataTex(64, N, this.peaks); this.tex.magFilter = this.tex.minFilter = THREE.NearestFilter;
    this.uA = Array.from({ length: N }, () => new THREE.Vector4()); this.uC = Array.from({ length: N }, () => new THREE.Vector4());
    this.mat = new THREE.ShaderMaterial({
      ...GLOW, uniforms: { uTime, uPeaks: { value: this.tex }, uA: { value: this.uA }, uC: { value: this.uC }, uPos: { value: this.centres }, uCell: { value: 0.36 }, uFade: { value: 0 }, uBeat: { value: 0 } },
      vertexShader: /* glsl */`
        uniform vec3 uPos[${N}]; uniform vec4 uA[${N}], uC[${N}]; uniform float uCell; varying vec2 vP; varying float vI;
        void main() { vP = position.xy; vI = float(gl_InstanceID); float k = uC[gl_InstanceID].w;
          vec3 p = uPos[gl_InstanceID] + vec3(vP * uCell * .5, k * .06);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
      // uA: progress, level, volume, activity 0..1   uC: colour, hover/press
      fragmentShader: /* glsl */`
        ${GLSL} uniform vec4 uA[${N}], uC[${N}]; uniform sampler2D uPeaks; uniform float uTime, uFade, uBeat; varying vec2 vP; varying float vI;
        void main() {
          int i = int(vI + .5); vec4 A = uA[i], C = uC[i];
          vec2 p = vP / .92; p.y -= .05; float r = length(p), t = fract(atan(p.x, p.y) / TAU + 1.);
          float v = 0., act = A.w; vec3 c = C.rgb;
          // waveform wrapped round the core, bright where it has been played
          float bin = floor(t * 64.), f = abs(fract(t * 64.) - .5), pk = texture2D(uPeaks, vec2((bin + .5) / 64., (float(i) + .5) / ${N}.)).r;
          float h = .02 + pk * .26 * (.35 + .65 * A.z);
          float bar = (1. - smoothstep(.26, .40, f)) * smoothstep(h + .02, h - .01, abs(r - .52));
          float played = step(t, A.x);
          v += bar * act * (.32 + .95 * played);
          // progress ring + playhead
          v += stroke(r - .88, .022) * (.10 + played * act * 1.1) + stroke(r - .88, .006) * .35;
          float a = A.x * TAU; vec2 tip = vec2(sin(a), cos(a)) * .88;
          v += exp(-dot(p - tip, p - tip) * 160.) * act * 1.8;
          // core: level
          v += exp(-r * r * mix(30., 9., A.y)) * (.05 + A.y * 1.0) * act;
          v += (1. - smoothstep(.86, .90, r)) * (.035 + .10 * C.w + .05 * act);
          float edge = max(abs(vP.x), abs(vP.y));
          v += smoothstep(.80, 1., edge) * .06 + stroke(edge - .985, .012) * (.25 + .8 * C.w);
          gl_FragColor = vec4(mix(c, ICE, C.w * .25) * v, uFade); ${OUT}
        }`,
    });
    const g = new THREE.InstancedBufferGeometry(); const base = new THREE.PlaneGeometry(2, 2);
    g.setIndex(base.index); g.setAttribute('position', base.getAttribute('position')); g.instanceCount = N;
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 35;
    this.root.add(this.mesh);
  }

  reset(): void { for (const p of this.presses) p.cancel(); this.captured[0] = this.captured[1] = false; this.hover.fill(-1); this.dragging[0] = this.dragging[1] = false; }

  /** Runs BEFORE the instruments see the hands: decides which hands belong to the box, and works the cells. */
  interact(f: MusicFrame, engaged: readonly boolean[], blocked: { left: boolean; right: boolean }): void {
    const { s } = f, { looper } = f.audio, { hands } = f.ctx.tracking;
    if (!this.layout.visible) { this.reset(); return; }
    this.cell = Math.min((s.width * 0.68) / N, s.height * 0.215);
    const y = -s.height / 2 + this.cell * 0.5 + s.height * (0.028 + this.layout.inset);
    for (let i = 0; i < N; i++) {
      const c = this.centres[i]; c.x = (i - (N - 1) / 2) * this.cell; c.y = y; c.z = Z;
      const p = projectToScreen(c, f.eye, s); this.screen[i].x = p.x; this.screen[i].y = p.y;
      this.cleared[i] += f.dt; this.pop[i] *= Math.exp(-f.dt * 7);
    }
    const k = f.eye.z / (f.eye.z - Z), hw = (this.cell * k) / 2 / s.width, hh = (this.cell * k) / 2 / s.height;
    for (let i = 0; i < 2; i++) {
      const h = i ? hands.right : hands.left, press = this.presses[i];
      const p = projectToScreen(h.pinchPoint, f.eye, s);
      let over = -1;
      // Generous edges, more so once inside, and nothing below the cells: hands dip under the frame there.
      const mx = this.hover[i] >= 0 ? hw * 0.35 : 0, my = this.hover[i] >= 0 ? hh * 0.45 : hh * 0.12;
      if (h.present && !engaged[i] && !(i ? blocked.right : blocked.left)) {
        for (let c = 0; c < N; c++) if (Math.abs(p.x - this.screen[c].x) <= hw + (c === this.hover[i] ? mx : 0)) { over = c; if (c === this.hover[i]) break; }
        if (p.x < this.screen[0].x - hw - mx || p.x > this.screen[N - 1].x + hw + mx || p.y < this.screen[0].y - hh - my || p.y > this.screen[0].y + hh * 2.2) over = -1;
      }
      this.hover[i] = over;
      const e = press.update(f.dt, h.present, h.pinch[0], h.pinch[1], p.x, p.y, over), c = press.cell;
      if (e === 'tap') { looper.toggle(over >= 0 ? over : this.lastCell[i]); this.pop[this.lastCell[i]] = 1; }
      else if (e === 'overdub') { looper.overdub(c); this.pop[c] = 1; }
      else if (e === 'hold') this.wipe(f, c);
      else if (e === 'volume') {
        if (!this.dragging[i]) { this.dragging[i] = true; this.dragVol[i] = looper.tracks[c].volume; }
        looper.setVolume(c, clamp(this.dragVol[i] + press.drag * 4));
      }
      if (press.mode !== 'dragging') this.dragging[i] = false;
      if (press.cell >= 0) this.lastCell[i] = press.cell;
      this.captured[i] = press.busy || over >= 0;
    }
  }
  private readonly lastCell = [0, 0];
  private wipe(f: MusicFrame, c: number): void {
    const { looper } = f.audio, empty = looper.tracks[c].state === 'empty';
    if (empty) { if (this.cleared[c] < 30) { looper.undo(c); this.cleared[c] = 1e9; } }
    else { looper.clear(c); this.cleared[c] = 0; }
    this.pop[c] = 1; f.paint.sparks.burst(this.centres[c], 46, 1.6, 0.6, 0.02, empty ? CYAN : RED);
    f.world.pulse(this.centres[c], 0.3, empty ? undefined : 0xff4538);
  }

  draw(f: MusicFrame): void {
    this.root.visible = this.layout.visible;
    if (!this.layout.visible) return;
    const { paint, dt } = f, tracks = f.audio.looper.tracks, a = f.ctx.audio, u = this.mat.uniforms;
    let live = 0; // 1 armed, 2 recording
    this.peakT += dt; const refresh = this.peakT > 0.1; if (refresh) this.peakT = 0;
    const h = this.cell / 2;
    for (let i = 0; i < N; i++) {
      const t = tracks[i], c = this.centres[i], col = STATE_COLOR[t.state], on = t.state !== 'empty';
      const hov = this.hover[0] === i || this.hover[1] === i || this.presses[0].cell === i || this.presses[1].cell === i ? 1 : 0;
      this.glow[i] += (hov - this.glow[i]) * damp(16, dt);
      const act = t.state === 'empty' ? 0 : t.state === 'muted' ? 0.3 : t.state === 'armed' ? 0.4 + 0.6 * paint.beat : 1;
      this.uA[i].set(t.progress, t.state === 'muted' ? 0 : clamp(t.level * 1.3), t.volume, act);
      this.uC[i].set(col[0], col[1], col[2], clamp(this.glow[i] * 0.6 + this.pop[i]));
      if (refresh) for (let k = 0; k < 64; k++) this.peaks[i * 64 + k] = on ? t.peaks[k] ?? 0 : 0;
      if (t.state === 'armed') live = Math.max(live, 1); else if (t.state === 'recording' || t.state === 'overdub') live = 2;

      const z = c.z + 0.05, fade = f.fade2;
      paint.text.write(NUM[i], c.x - h * 0.78, c.y + h * 0.76, z, h * 0.34, on ? col : CYAN, fade * (on ? 1 : 0.6));
      const word = t.state === 'empty' && this.cleared[i] < 30 ? 'UNDO' : STATE_WORD[t.state];
      paint.text.write(word, c.x, c.y - h * 0.80, z, h * 0.27, on ? col : DIM, fade * (on ? 1 : 1.5), 0, 0.1);
      if (on && t.state !== 'armed') paint.text.write(NUM[clamp(t.bars, 1, 8) - 1], c.x + h * 0.78, c.y + h * 0.76, z, h * 0.28, DIM, fade * 1.5);
      if (t.state === 'armed') {
        const left = 4 - (Math.floor(a.barPhase * 4) % 4);
        paint.text.write(NUM[left - 1], c.x, c.y + h * 0.05, z + 0.03, h * (0.72 + 0.3 * paint.beat), AMBER, fade * (0.55 + 0.45 * paint.beat));
      } else if (!on && hov) paint.text.write('+', c.x, c.y + h * 0.05, z, h * 0.7, CYAN, fade * 0.9);
      // volume fader on the right edge
      const x = c.x + h * 0.93, y0 = c.y - h * 0.55, len = h * 1.15;
      if (on) { paint.line.add(x, y0, z, x, y0 + len, z, 0.010, DIM, 0.6 * fade); paint.line.add(x, y0, z, x, y0 + len * t.volume, z, 0.022, col, 0.9 * fade); }
      for (let p = 0; p < 2; p++) {
        const pr = this.presses[p]; if (pr.cell !== i) continue;
        this.q.x = c.x; this.q.y = c.y + h * 0.05; this.q.z = z + 0.06;
        if (pr.holdProgress > 0) {
          paint.ret.add(this.q, h * (1.05 - 0.1 * pr.holdProgress), on ? RED : AMBER, fade, 1 - pr.holdProgress, 0, 0.6 * pr.holdProgress, 0);
          paint.text.write(on ? 'CLEAR' : this.cleared[i] < 30 ? 'UNDO' : '', c.x, c.y + h * 1.25, z, h * 0.34, on ? RED : AMBER, fade, 0, 0.1);
        } else if (pr.mode === 'dragging') {
          const v = Math.round(t.volume * 10);
          paint.line.add(x, y0, z + 0.05, x, y0 + len * t.volume, z + 0.05, 0.05, ICE, fade);
          paint.text.write('VOL', c.x - h * 0.2, c.y + h * 1.25, z, h * 0.3, ICE, fade, 0, 0.1);
          paint.text.write(v >= 10 ? '10' : DIGIT[v], c.x + h * 0.5, c.y + h * 1.25, z, h * 0.42, AMBER, fade);
        }
      }
    }
    if (refresh) this.tex.needsUpdate = true;
    u.uCell.value = this.cell * 0.94; u.uFade.value = f.fade2; u.uBeat.value = paint.beat;
    this.frame(f, live);
  }

  /** The glass box itself: front and back frames, so head movement shows its depth. */
  private frame(f: MusicFrame, live: number): void {
    const { line } = f.paint, h = this.cell / 2, x0 = this.centres[0].x - h, x1 = this.centres[N - 1].x + h, y0 = this.centres[0].y - h, y1 = y0 + this.cell;
    const zf = Z + DEPTH * 0.4, zb = Z - DEPTH * 0.6, b = f.paint.beat;
    const c = live === 2 ? RED : live === 1 ? AMBER : CYAN, a = f.fade2 * (live ? 0.45 + 0.55 * b : 0.42);
    for (const z of BOX_Z) {
      const zz = z ? zf : zb, k = z ? 1 : 0.45;
      line.add(x0, y0, zz, x1, y0, zz, 0.018, c, a * k); line.add(x0, y1, zz, x1, y1, zz, 0.018, c, a * k);
      for (let i = 0; i <= N; i++) { const x = lerp(x0, x1, i / N), e = i === 0 || i === N; line.add(x, y0, zz, x, y1, zz, e ? 0.018 : 0.010, c, a * k * (e ? 1 : 0.6)); }
    }
    for (let i = 0; i <= N; i++) { const x = lerp(x0, x1, i / N); line.add(x, y1, zb, x, y1, zf, 0.012, c, a * 0.6); line.add(x, y0, zb, x, y0, zf, 0.012, c, a * 0.6); }
    // four beat lamps on the top edge
    const w = (x1 - x0) / 4;
    for (let i = 0; i < 4; i++) {
      const on = f.audio.transport.running && Math.floor(f.ctx.audio.barPhase * 4) === i, m = x0 + w * (i + 0.5);
      line.add(m - w * 0.42, y1 + 0.03, zf, m + w * 0.42, y1 + 0.03, zf, on ? 0.030 : 0.012, on ? c : DIM, f.fade2 * (on ? 0.5 + 0.5 * b : 0.6));
    }
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mat.dispose(); this.tex.dispose(); }
}
const BOX_Z = [0, 1];
const DIGIT = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
