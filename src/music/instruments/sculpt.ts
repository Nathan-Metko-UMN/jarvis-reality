import * as THREE from 'three';
import type { AudioEngine } from '../../core/types';
import { clamp, damp, lerp } from '../../core/math';
import { AMBER, CYAN, DIM, GLOW, GLSL, ICE, MAGENTA, OUT, RED, dataTex, VERT } from '../gfx';
import { type Instrument, type MusicFrame, stripGeometry, v3 } from '../instrument';
import { ClapDetector } from '../machines';
import { DB_MAX, DB_MIN, EQ_NAMES, axisBand, bandAxis, deadzone, fromStage, pullWeight, shiftHz, stageDistance, wrapAngle } from '../mapping';

const COLS = 64, ROWS = 48;
/** stage height of 0 dB at the front edge, and stage units per dB: a pull follows the hand 1:1 */
const Y0 = -0.16, DB = 0.0155, HALF = 0.84, Z_FRONT = -3.1, Z_BACK = -10.5;

interface Pull { on: boolean; centre: number; y0: number; from: Float32Array; db: number }

export class SculptInstrument implements Instrument {
  readonly root = new THREE.Group();
  readonly title = 'SCULPT'; readonly hint = 'PINCH THE LANDSCAPE AND PULL  ·  OPEN PALM PRESSES DOWN  ·  CLAP TO FLATTEN';
  playing = false;
  private readonly db = new Float32Array(8); private readonly sent = new Float32Array(8).fill(NaN);
  private readonly pulls: [Pull, Pull] = [this.pull(), this.pull()];
  private readonly clap = new ClapDetector();
  private twoHand = false; private x0 = 0; private a0 = 0; private shift = 0; private sentShift = 0; private fists = 0;
  private readonly press = [0, 0];
  private readonly hist = new Float32Array(COLS * ROWS); private readonly histTex = dataTex(COLS, ROWS, this.hist);
  private readonly eq = new Float32Array(COLS); private readonly eqTex = dataTex(COLS, 1, this.eq);
  private row = 0; private rowT = 0; private ripple = 99; private rippleAt = 0.5;
  private readonly labels = Array<string>(8).fill(''); private readonly labelDb = new Float32Array(8).fill(NaN);
  private shiftText = ''; private shiftKey = NaN; private last = ''; private readonly q = v3(); private readonly q2 = v3();
  private readonly mats: THREE.ShaderMaterial[];

  constructor(uTime: { value: number }) {
    const shared = {
      uTime, uHist: { value: this.histTex }, uEq: { value: this.eqTex }, uRow: { value: 0 }, uHalfW: { value: 1.9 }, uBase: { value: -0.2 }, uDb: { value: 0.02 },
      uShift: { value: 0 }, uRipple: { value: 99 }, uRippleAt: { value: 0.5 }, uFade: { value: 0 }, uAmp: { value: 0.8 }, uTouch: { value: new THREE.Vector4(0.5, 0, 0.5, 0) },
    };
    const LAND = /* glsl */`
      ${VERT}
      uniform sampler2D uHist, uEq; uniform float uTime, uRow, uHalfW, uBase, uDb, uShift, uRipple, uRippleAt, uAmp;
      float live(float u, float v) { return texture2D(uHist, vec2(u * ${(COLS - 1) / COLS} + ${0.5 / COLS}, fract((uRow - v * ${ROWS - 2}.) / ${ROWS}.))).r; }
      float eqDb(float u) { return texture2D(uEq, vec2(u * ${(COLS - 1) / COLS} + ${0.5 / COLS}, .5)).r; }
      vec3 land(float u, float v, out float h) {
        float l = live(u, v);
        h = l;
        float d = distance(vec2(u, v * 1.6), vec2(uRippleAt, 0.)), r = uRipple * 1.1;
        float rip = sin((d - r) * 34.) * exp(-pow((d - r) * 7., 2.)) * .26 * exp(-uRipple * 1.6);
        float y = uBase + eqDb(u) * uDb * (1. - v * .75) + l * uAmp * (1. - v * .35) + rip;
        return vec3((u * 2. - 1.) * uHalfW * (1. + v * .55) + uShift * (1. - v) * .5 * (.4 + l), y, mix(${Z_FRONT.toFixed(2)}, ${Z_BACK.toFixed(2)}, v));
      }`;
    const terrain = new THREE.ShaderMaterial({
      side: THREE.DoubleSide, transparent: true, depthWrite: true, depthTest: true, uniforms: shared,
      vertexShader: /* glsl */`
        ${LAND} varying vec2 vP; varying float vH, vDb;
        void main() { vP = position.xy; vec3 p = land(position.x, position.y, vH); vDb = eqDb(position.x); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uFade, uTime, uRow, uShift; uniform vec4 uTouch; varying vec2 vP; varying float vH, vDb;
        float grid(float x, float w) { float f = fwidth(x); return stroke(abs(fract(x - .5) - .5), w) * (1. - smoothstep(.25, .6, f)); }
        void main() {
          float z = vP.y, rows = grid(z * ${ROWS - 2}. - fract(uRow), .045), cols = grid(vP.x * 32., .03);
          vec3 c = mix(BLUE * .8, CYAN, smoothstep(.02, .35, vH));
          c = mix(c, AMBER, smoothstep(.42, .8, vH)); c = mix(c, ICE, smoothstep(.8, 1., vH));
          c = mix(c, vDb > 0. ? AMBER : BLUE, min(.65, abs(vDb) * .035) * (1. - z));
          float fog = pow(1. - z, 1.5);
          float touch = exp(-pow((vP.x - uTouch.x) * 13., 2.)) * uTouch.y + exp(-pow((vP.x - uTouch.z) * 13., 2.)) * uTouch.w;
          float v = rows * (.38 + 1.5 * vH) + cols * (.12 + .5 * vH) + .03 + .28 * vH * vH + touch * (1. - z) * (.12 + rows * .6);
          vec3 col = c * v * fog + vec3(.002, .006, .012);
          gl_FragColor = vec4(col, uFade * .94 * smoothstep(1., .85, z)); ${OUT}
        }`,
    });
    const curve = new THREE.ShaderMaterial({
      ...GLOW, uniforms: shared,
      vertexShader: /* glsl */`
        ${LAND} varying float vX, vDb;
        void main() {
          float h, u = position.x; vec3 a = land(u, 0., h), b = land(u + .006, 0., h); float e = eqDb(u);
          a.y = uBase + e * uDb; b.y = uBase + eqDb(u + .006) * uDb; a.z += .02; b.z += .02;
          vec3 p = (viewMatrix * vec4(a, 1.)).xyz, q = (viewMatrix * vec4(b, 1.)).xyz; vX = position.y; vDb = e;
          gl_Position = projectionMatrix * vec4(expand(p, q - p, vX * .05), 1.);
        }`,
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uFade; varying float vX, vDb;
        void main() { float r = vX * vX, v = exp(-r * 40.) * 1.6 + (exp(-r * 5.) - .0067) * .28;
          gl_FragColor = vec4(mix(mix(ICE, CYAN, .5), vDb > 0. ? AMBER : BLUE * 2., sat(abs(vDb) * .12)) * v, uFade); ${OUT} }`,
    });
    this.histTex.wrapT = THREE.RepeatWrapping;
    this.mats = [terrain, curve];
    const g = new THREE.PlaneGeometry(1, 1, 150, 92); g.translate(0.5, 0.5, 0);
    const a = new THREE.Mesh(g, terrain), b = new THREE.Mesh(stripGeometry(THREE, 160, 1), curve);
    a.renderOrder = 5; b.renderOrder = 25;
    for (const m of [a, b]) { m.frustumCulled = false; this.root.add(m); }
  }
  private pull(): Pull { return { on: false, centre: 0, y0: 0, from: new Float32Array(8), db: 0 }; }

  enter(): void { this.ripple = 0; this.rippleAt = 0.5; this.sent.fill(NaN); this.clap.reset(); }
  release(audio: AudioEngine): void {
    this.playing = false; this.twoHand = false; this.pulls[0].on = this.pulls[1].on = false; this.shift = this.sentShift = 0;
    audio.setFrequencyShift(0);
  }
  readout(): string { return this.last; }

  update(f: MusicFrame): void {
    const { L, R, dt, audio } = f;
    // The UI may change the EQ too: start from what is really set.
    if (!this.playing) for (let i = 0; i < 8; i++) this.db[i] = audio.bandGains[i] ?? this.db[i];
    this.gestures(f);
    let changed = false;
    for (let i = 0; i < 8; i++) if (Math.abs(this.db[i] - (audio.bandGains[i] ?? 0)) > 0.05) { audio.setBand(i, this.db[i]); changed = true; }
    this.shift += ((this.twoHand ? shiftHz(this.dx(f), this.twist(f)) : 0) - this.shift) * damp(this.twoHand ? 30 : 9, dt);
    if (Math.abs(this.shift) < 0.5 && !this.twoHand) this.shift = 0;
    if (Math.abs(this.shift - this.sentShift) > 0.3 || (this.shift === 0 && this.sentShift !== 0)) { this.sentShift = this.shift; audio.setFrequencyShift(this.shift); }
    if (!changed && !L.engaged && !R.engaged && this.shift === 0) this.playing = false;
    this.draw(f);
  }
  private dx(f: MusicFrame): number { return (f.L.px + f.R.px) / 2 - this.x0; }
  private angle(f: MusicFrame): number { return Math.atan2((f.R.py - f.L.py) * f.s.height, (f.R.px - f.L.px) * f.s.width); }
  private twist(f: MusicFrame): number { return wrapAngle(this.angle(f) - this.a0); }

  private gestures(f: MusicFrame): void {
    const { hands, dt, L, R } = f;
    for (let i = 0; i < 2; i++) {
      const h = hands[i], p = this.pulls[i];
      if (h.gripStart && h.py > -0.75) {
        p.on = true; p.centre = axisBand(clamp((h.px / HALF + 1) / 2)); p.y0 = h.py; p.from.set(this.db); this.playing = true;
        f.paint.sparks.burst(h.pinchPoint, 24, 1.8, 0.5, 0.03, AMBER);
      } else if (p.on && !h.grip) p.on = false;
      h.engaged = p.on;
    }
    const both = this.pulls[0].on && this.pulls[1].on;
    if (both && !this.twoHand) { this.twoHand = true; this.x0 = (L.px + R.px) / 2; this.a0 = this.angle(f); }
    else if (!both && this.twoHand) {
      // One hand let go: the other must not yank its band by the distance travelled meanwhile.
      this.twoHand = false;
      for (let i = 0; i < 2; i++) { this.pulls[i].on = false; hands[i].engaged = false; }
    }
    for (let i = 0; i < 2 && !this.twoHand; i++) {
      const h = hands[i], p = this.pulls[i];
      if (p.on) {
        p.db = deadzone(h.py - p.y0, 0.012, 1.012) / DB;
        for (let b = 0; b < 8; b++) {
          const w = pullWeight(b, p.centre);
          if (w > 0.03) this.db[b] += (clamp(p.from[b] + p.db * w, DB_MIN, DB_MAX) - this.db[b]) * damp(45, dt);
        }
        this.press[i] = 0;
        continue;
      }
      // A flat palm lowers whatever part of the landscape it touches, never raises it.
      const flat = h.live && !h.grip && h.openness > 0.72 && Math.abs(h.x) < HALF + 0.1 && h.y > -0.62;
      const c = axisBand(clamp((h.x / HALF + 1) / 2)), under = (h.y - 0.10 - Y0) / DB;
      const touching = flat && under < this.at(c) - 0.3;
      this.press[i] = touching ? Math.min(1, this.press[i] + dt / 0.14) : 0;
      if (this.press[i] < 1) continue;
      this.playing = true;
      for (let b = 0; b < 8; b++) {
        const goal = Math.max(DB_MIN, under) * pullWeight(b, c);
        if (pullWeight(b, c) > 0.05 && goal < this.db[b]) this.db[b] += (goal - this.db[b]) * damp(10, dt);
      }
    }
    const usable = L.live && R.live;
    const clap = this.clap.update(dt, usable, usable ? stageDistance(L.x, L.y, R.x, R.y, f.s) : 0);
    this.fists = L.live && R.live && L.fist && R.fist ? this.fists + dt : 0;
    if (clap || (this.fists > 0.14 && this.fists - dt <= 0.14)) this.flatten(f);
  }
  private at(c: number): number { const i = Math.min(6, Math.floor(c)); return lerp(this.db[i], this.db[i + 1], c - i); }

  flatten(f: MusicFrame): void {
    this.db.fill(0); this.pulls[0].on = this.pulls[1].on = false; this.twoHand = false; this.playing = true;
    this.ripple = 0; this.rippleAt = clamp(((f.L.x + f.R.x) / 2 / HALF + 1) / 2);
    fromStage((f.L.x + f.R.x) / 2, Y0, Z_FRONT, f.s, this.q);
    f.world.pulse(this.q, 0.8); f.paint.sparks.burst(this.q, 110, 4, 0.9, 0.035, CYAN);
  }

  private draw(f: MusicFrame): void {
    const { dt, paint, s } = f, a = f.ctx.audio, u = this.mats[0].uniforms, q = this.q, q2 = this.q2;
    // New history rows arrive at a fixed rate, so the landscape flows at the same speed on any machine.
    this.rowT += dt * 24;
    while (this.rowT >= 1) { this.rowT -= 1; this.row = (this.row + 1) % ROWS; }
    const o = this.row * COLS, o2 = ((this.row + 1) % ROWS) * COLS;
    for (let i = 0; i < COLS; i++) {
      const v = a.bands[i] ?? 0, t = Math.max(v, 0.012 + 0.012 * Math.sin(i * 0.7 + f.time * 1.7));
      this.hist[o + i] = t; this.hist[o2 + i] = t;
      const c = axisBand(i / (COLS - 1)), k = Math.min(6, Math.floor(c)), x = c - k, w = x * x * (3 - 2 * x);
      this.eq[i] = lerp(this.db[k], this.db[k + 1], w);
    }
    this.histTex.needsUpdate = this.eqTex.needsUpdate = true;
    this.ripple += dt;
    fromStage(HALF, Y0, Z_FRONT, s, q);
    const perDb = (DB * q.y) / Y0;
    u.uRow.value = this.row + 0.5 + this.rowT; u.uHalfW.value = q.x; u.uBase.value = q.y; u.uDb.value = perDb; u.uAmp.value = s.height * 0.42;
    u.uShift.value += (this.shift / 900 - u.uShift.value) * damp(20, dt); u.uRipple.value = this.ripple; u.uRippleAt.value = this.rippleAt; u.uFade.value = f.fade;
    const touch = u.uTouch.value as THREE.Vector4, [P0, P1] = this.pulls;
    const halfW = q.x, base = q.y;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], p = this.pulls[i];
      const x = clamp(((p.on ? h.px : h.x) / HALF + 1) / 2);
      if (i) touch.z = x; else touch.x = x;
    }
    touch.y += ((P0.on ? 1 : this.press[0]) - touch.y) * damp(14, dt); touch.w += ((P1.on ? 1 : this.press[1]) - touch.w) * damp(14, dt);

    let main = -1, big = 0.4;
    for (let i = 0; i < 8; i++) {
      const x = (bandAxis(i) * 2 - 1) * halfW, y = base + this.db[i] * perDb, v = this.db[i];
      const w = this.twoHand ? 0 : Math.max(P0.on ? pullWeight(i, P0.centre) : 0, P1.on ? pullWeight(i, P1.centre) : 0);
      const r = Math.round(v * 2) / 2;
      if (r !== this.labelDb[i]) { this.labelDb[i] = r; this.labels[i] = r === 0 ? '0' : `${r > 0 ? '+' : ''}${r.toFixed(Math.abs(r) < 10 ? 1 : 0)}`; }
      const c = w > 0.3 ? AMBER : Math.abs(v) < 0.5 ? CYAN : v > 0 ? AMBER : ICE;
      q.x = x; q.y = y; q.z = Z_FRONT + 0.06;
      paint.ret.add(q, 0.06 + 0.05 * w, c, (0.75 + 0.25 * w) * f.fade, -1, 0, 0.5 + w);
      if (Math.abs(v) > 0.5) paint.line.add(x, base, q.z, x, y, q.z, 0.016, c, 0.5 * f.fade);
      paint.text.write(this.labels[i], x, y + 0.17 + 0.05 * w, q.z, 0.1 + 0.07 * w, c, (Math.abs(v) < 0.5 ? 0.45 : 1) * f.fade);
      paint.text.write(EQ_NAMES[i], x, base - 0.46, q.z, 0.08, DIM, 1.6 * f.fade);
      if (Math.abs(v) > big) { big = Math.abs(v); main = i; }
    }
    paint.line.add(-halfW, base, Z_FRONT, halfW, base, Z_FRONT, 0.014, DIM, 0.7 * f.fade);
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], p = this.pulls[i];
      if (p.on) {
        paint.ret.add(h.pinchPoint, 0.12, this.twoHand ? MAGENTA : AMBER, f.fade, -1, 0.8, 1);
        fromStage(h.px, Y0 + this.at(axisBand(clamp((h.px / HALF + 1) / 2))) * DB, Z_FRONT, s, q2);
        if (!this.twoHand) paint.line.add(h.pinchPoint.x, h.pinchPoint.y, h.pinchPoint.z, q2.x, q2.y, q2.z, 0.03, AMBER, 0.8 * f.fade);
        if (Math.random() < dt * 40) paint.sparks.emit(h.pinchPoint.x, h.pinchPoint.y, h.pinchPoint.z, (Math.random() - 0.5) * 0.8, -0.6, (Math.random() - 0.5) * 0.8, 0.5, 0.025, AMBER);
      } else if (this.press[i] > 0) {
        paint.ret.add(h.palm, 0.34, RED, 0.7 * this.press[i] * f.fade, this.press[i], 0, 0.2);
      }
    }
    if (this.shift !== 0) {
      const k = Math.round(this.shift);
      if (k !== this.shiftKey) { this.shiftKey = k; this.shiftText = `${k > 0 ? '+' : ''}${k} HZ`; }
      fromStage(0, 0.62, -2.4, s, q);
      paint.text.write(this.shiftText, q.x, q.y, q.z, 0.3, MAGENTA, f.fade);
      paint.text.write('FREQUENCY SHIFT', q.x, q.y - 0.2, q.z, 0.08, ICE, 0.7 * f.fade, 0, 0.25);
      if (this.twoHand) paint.line.add(f.L.pinchPoint.x, f.L.pinchPoint.y, f.L.pinchPoint.z, f.R.pinchPoint.x, f.R.pinchPoint.y, f.R.pinchPoint.z, 0.05, MAGENTA, 0.9 * f.fade);
      this.last = `frequency shift ${this.shiftText.toLowerCase().replace('hz', 'Hz')}`;
    } else this.last = main >= 0 ? `${EQ_NAMES[main]} Hz  ${this.labels[main]} dB` : 'EQ flat';
  }
  dispose(): void { this.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.mats.forEach(m => m.dispose()); this.histTex.dispose(); this.eqTex.dispose(); }
}
