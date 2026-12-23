import * as THREE from 'three';
import type { AudioEngine, GrainParams } from '../../core/types';
import { clamp, damp, lerp, smoothstep } from '../../core/math';
import { AMBER, CYAN, DIM, GLOW, GLSL, ICE, OUT, dataTex, VERT } from '../gfx';
import { type Instrument, type MusicFrame, copy3, lerp3, rnd, v3 } from '../instrument';
import { TimeHold } from '../machines';
import { deadzone, fromStage, grainSize, timePitch, timeSpeed } from '../mapping';

const PEAKS = 128, REST = [{ x: -0.62, y: 0.12 }, { x: 0.62, y: 0.12 }] as const;
const BARS = 2;

export class TimeInstrument implements Instrument {
  readonly root = new THREE.Group();
  readonly title = 'TIME'; readonly hint = 'CLOSE A FIST TO FREEZE THE LAST BARS  ·  PULL APART TO SLOW TIME';
  playing = false;
  private readonly hold = new TimeHold();
  private readonly p: GrainParams = { position: 0.5, speed: 1, pitch: 0, size: 0.12, spray: 0, level: 0 };
  private readonly peaks = new Float32Array(PEAKS); private readonly target = new Float32Array(PEAKS);
  /** rolling loudness of what is playing now: the river that a fist freezes */
  private readonly river = new Float32Array(PEAKS); private riverT = 0;
  private readonly tex: THREE.DataTexture; private readonly mat: THREE.ShaderMaterial; private readonly mesh: THREE.Mesh;
  private readonly a = v3(); private readonly b = v3(); private readonly q = v3(); private placed = false;
  private token = 0; private ready = false; private seconds = 4; private offset = 0; private lastPos = 0.5; private head = 0.5;
  private captured = 0; private spark = 0; private alpha = 0; private speedText = ''; private pitchText = ''; private textKey = '';

  constructor(uTime: { value: number }) {
    this.tex = dataTex(PEAKS, 1, this.peaks);
    this.mat = new THREE.ShaderMaterial({
      ...GLOW,
      uniforms: {
        uTime, uPeaks: { value: this.tex }, uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() }, uHead: { value: 0.5 }, uCap: { value: 0 },
        uFade: { value: 0 }, uThin: { value: 1 }, uFrozen: { value: 0 }, uSpray: { value: 0 }, uLevel: { value: 0 }, uFlash: { value: 0 },
      },
      vertexShader: /* glsl */`
        ${VERT}
        uniform vec3 uA, uB; uniform sampler2D uPeaks; uniform float uTime, uThin, uCap, uHead, uSpray, uLevel; varying vec2 vP; varying float vPeak, vFace;
        void main() {
          float t = position.x, a = position.y * TAU;
          vec3 ax = normalize(uB - uA + vec3(1e-4, 0., 0.)), n = normalize(cross(vec3(0., 0., 1.), ax)), m = cross(ax, n);
          float pk = texture2D(uPeaks, vec2(t, .5)).r;
          float ends = smoothstep(0., .05, t) * smoothstep(1., .95, t);
          float twist = uTime * (.25 + .5 * uCap) + t * 2.;
          float near = exp(-pow((t - uHead) * 22., 2.)) * uCap;
          float r = (.022 + pk * .40 * uThin * (1. + near * .35 * uLevel)) * mix(.12, 1., ends);
          r *= 1. + uSpray * .28 * sin(a * 5. + uTime * 13.) * sin(t * 90. + uTime * 9.);
          vec3 d = n * cos(a + twist) + m * sin(a + twist);
          vec3 p = mix(uA, uB, t) + d * r;
          vec4 v = viewMatrix * vec4(p, 1.);
          vP = vec2(t, position.y); vPeak = pk; vFace = dot(normalize((viewMatrix * vec4(d, 0.)).xyz), normalize(-v.xyz));
          gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: /* glsl */`
        ${GLSL}
        uniform float uTime, uHead, uCap, uFade, uFrozen, uLevel, uFlash; varying vec2 vP; varying float vPeak, vFace;
        float grid(float x, float w) { float f = fwidth(x); return stroke(abs(fract(x - .5) - .5), w) * (1. - smoothstep(.3, .7, f)); }
        void main() {
          float rim = 1. - abs(vFace), back = step(vFace, 0.);
          float rings = grid(vP.x * ${PEAKS}., .16), rails = grid(vP.y * 24., .05);
          float bar = grid(vP.x * ${BARS * 4}., .02);
          float d = vP.x - uHead, played = exp(-max(-d, 0.) * 14.) * step(d, 0.);
          float head = exp(-d * d * 26000.) + exp(-d * d * 900.) * .35;
          vec3 base = mix(CYAN, BLUE, .35 * (1. - vPeak));
          vec3 cap = mix(base, AMBER, smoothstep(.0, 1., played * .9 + uFlash));
          vec3 ice = mix(cap, ICE, uFrozen * .7);
          float body = rings * (.30 + .9 * vPeak) + rails * .16 + rim * rim * rim * .5 * (.25 + vPeak) + .02;
          float v = body * mix(.45, .8 + 1.1 * played, uCap) * mix(1., .35, back) + bar * .25 * uCap + head * uCap * (.9 + 1.2 * uLevel) + uFlash * .5;
          gl_FragColor = vec4(mix(ice, ICE, min(1., head * uCap)) * v, uFade); ${OUT}
        }`,
    });
    const g = new THREE.PlaneGeometry(1, 1, 256, 30); g.translate(0.5, 0.5, 0);
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 15;
    this.root.add(this.mesh);
  }

  enter(): void { this.placed = false; }
  release(audio: AudioEngine): void { this.playing = false; this.ready = false; this.token++; this.hold.reset(); audio.grain(null); }
  readout(): string { return this.playing ? `${this.speedText}  ·  ${this.pitchText}  ·  grain ${Math.round(this.p.size * 1000)} ms` : ''; }

  update(f: MusicFrame): void {
    const { L, R, dt, audio } = f, h = this.hold, p = this.p, set = f.ctx.settings;
    if (!this.placed) { fromStage(REST[0].x, REST[0].y, -2.8, f.s, this.a); fromStage(REST[1].x, REST[1].y, -2.8, f.s, this.b); this.placed = true; }
    const e = h.update(dt, L, R, REST, f.s);
    if (e === 'grab') this.grab(f);
    else if (e === 'release') this.letGo(f);
    if (h.active) {
      const free = L.fist ? (R.fist ? null : R) : L;
      p.speed = timeSpeed(h.dist, h.ref);
      p.pitch = timePitch(h.dy, set.key, set.scale, set.pitchSnap);
      p.size = grainSize(h.roll);
      p.spray = free?.usable ? smoothstep(0.3, 0.9, free.spread) * smoothstep(0.5, 0.8, free.openness) : 0;
      p.position = clamp(0.5 + deadzone(h.dx, 0.05, 0.75) * 0.5);
      p.level = this.ready ? 0.9 : 0;
      if (this.ready) audio.grain(p);
      // The engine keeps playing on from the hand position and is pulled back by scrubbing: mirror that for the eye.
      this.offset = (this.offset * Math.exp(-14 * Math.abs(p.position - this.lastPos))) + (p.speed * dt) / this.seconds;
      this.offset -= Math.round(this.offset); this.lastPos = p.position;
      this.head = (((p.position + this.offset) % 1) + 1) % 1;
    }
    L.engaged = h.active && L.fist; R.engaged = h.active && R.fist;
    this.draw(f);
  }

  private grab(f: MusicFrame): void {
    this.playing = true; this.ready = false; this.offset = 0; this.lastPos = 0.5;
    this.seconds = (BARS * 240) / f.audio.transport.bpm;
    const token = ++this.token;
    this.target.set(this.river);
    // The sound starts when the copy is ready (a few ms); the frozen picture is there at once.
    f.audio.captureGrain(this.seconds).then(pk => {
      if (token !== this.token) return;
      let max = 0.05;
      for (let i = 0; i < PEAKS; i++) max = Math.max(max, pk[Math.floor((i * pk.length) / PEAKS)] ?? 0);
      for (let i = 0; i < PEAKS; i++) this.target[i] = ((pk[Math.floor((i * pk.length) / PEAKS)] ?? 0) / max) ** 0.8;
      this.ready = true;
    }, err => { console.error('captureGrain', err); if (token === this.token) this.release(f.audio); });
    const h = f.hands[this.hold.main];
    this.mat.uniforms.uFlash.value = 1;
    f.world.pulse(h.palm, 0.55);
    for (let i = 0; i < 90; i++) {
      const u = Math.random(), x = lerp(this.a.x, this.b.x, u), y = lerp(this.a.y, this.b.y, u), z = lerp(this.a.z, this.b.z, u);
      f.paint.sparks.emit(x + rnd(0.2), y + rnd(0.4), z, (h.palm.x - x) * 1.3, (h.palm.y - y) * 1.3 + rnd(0.6), rnd(0.6), 0.5 + Math.random() * 0.4, 0.028, i % 3 ? CYAN : ICE);
    }
  }
  private letGo(f: MusicFrame): void {
    for (let i = 0; i < 120; i++) {
      const u = Math.random(), k = this.peaks[Math.floor(u * PEAKS)] * 0.4;
      f.paint.sparks.emit(lerp(this.a.x, this.b.x, u), lerp(this.a.y, this.b.y, u) + rnd(k), lerp(this.a.z, this.b.z, u), rnd(1.2), rnd(1.6) + 0.4, rnd(1.2), 0.6 + Math.random() * 0.7, 0.028, Math.random() < 0.3 ? AMBER : CYAN);
    }
    this.release(f.audio);
  }

  private draw(f: MusicFrame): void {
    const { dt, paint, audio, s } = f, u = this.mat.uniforms, held = this.playing, a = f.ctx.audio, h = this.hold;
    this.riverT += dt;
    const step = (BARS * 240) / audio.transport.bpm / PEAKS;
    while (this.riverT > step) { this.riverT -= step; this.river.copyWithin(0, 1); this.river[PEAKS - 1] = clamp(a.level * 0.8 + a.bass * 0.4); }
    for (let i = 0; i < 2; i++) {
      const hand = f.hands[i], pos = i ? this.b : this.a;
      if (held && hand.usable) lerp3(pos, hand.palm, damp(hand.live ? 40 : 14, dt));
      else { fromStage(REST[i].x, REST[i].y, -2.8, s, this.q); lerp3(pos, this.q, damp(5, dt)); }
    }
    const src = held ? this.target : this.river, k = damp(held ? 24 : 9, dt);
    for (let i = 0; i < PEAKS; i++) this.peaks[i] += ((held ? src[i] : 0.05 + src[i] * 0.75) - this.peaks[i]) * k;
    this.tex.needsUpdate = true;
    this.captured += ((held ? 1 : 0) - this.captured) * damp(held ? 16 : 4, dt);
    this.alpha += ((held ? 1 : 0.6) - this.alpha) * damp(6, dt);
    const ratio = held ? h.dist / h.ref : 1, frozen = held && this.p.speed < 0.02 ? 1 : 0;
    (u.uA.value as THREE.Vector3).copy(this.a as THREE.Vector3); (u.uB.value as THREE.Vector3).copy(this.b as THREE.Vector3);
    u.uHead.value = this.head; u.uCap.value = this.captured; u.uFade.value = f.fade * this.alpha;
    u.uThin.value += (clamp(1 / Math.sqrt(ratio), 0.55, 1.35) - u.uThin.value) * damp(12, dt); // pulled material gets thinner
    u.uFrozen.value += (frozen - u.uFrozen.value) * damp(8, dt);
    u.uSpray.value += ((held ? this.p.spray : 0) - u.uSpray.value) * damp(10, dt);
    u.uLevel.value = a.level; u.uFlash.value *= Math.exp(-dt * 5);
    if (!held) return;

    // Grains tear off at the playhead and land where the spray scatters them.
    this.spark += dt * Math.min(110, 9 / this.p.size) * (0.4 + a.level);
    for (; this.spark > 1; this.spark--) {
      const t = clamp(this.head + rnd(0.02 + this.p.spray * 0.35)), ang = Math.random() * 6.283, r = 0.05 + this.peaks[Math.floor(t * (PEAKS - 1))] * 0.38;
      paint.sparks.emit(lerp(this.a.x, this.b.x, t), lerp(this.a.y, this.b.y, t) + Math.sin(ang) * r, lerp(this.a.z, this.b.z, t) + Math.cos(ang) * r,
        rnd(0.4) + 0.5 * this.p.speed, Math.sin(ang) * (0.7 + this.p.spray), Math.cos(ang) * (0.7 + this.p.spray), 0.7, 0.02 + this.p.size * 0.12, this.p.pitch > 1 ? ICE : this.p.pitch < -1 ? AMBER : CYAN);
    }
    this.captions(f, ratio);
  }

  private captions(f: MusicFrame, ratio: number): void {
    const { paint, s } = f, p = this.p, q = this.q, a = f.fade * this.captured, key = `${p.speed.toFixed(2)}|${p.pitch.toFixed(1)}`;
    if (key !== this.textKey) {
      this.textKey = key;
      const st = Math.round(p.pitch * 10) / 10;
      this.speedText = p.speed < 0.02 ? 'FROZEN' : p.speed === 1 ? 'REAL TIME' : `×${p.speed.toFixed(2)}`;
      this.pitchText = st === 0 ? '0 st' : `${st > 0 ? '+' : ''}${st} st`;
    }
    q.x = (this.a.x + this.b.x) / 2; q.y = Math.max(this.a.y, this.b.y) + 0.62; q.z = (this.a.z + this.b.z) / 2;
    q.y = Math.min(q.y, (s.height / 2) * 1.12);
    paint.text.write(this.speedText, q.x, q.y, q.z, 0.27, p.speed < 0.02 ? ICE : p.speed === 1 ? CYAN : AMBER, a, 0, 0.04);
    paint.text.write(this.pitchText, q.x, q.y - 0.18, q.z, 0.1, p.pitch ? AMBER : CYAN, a * 0.8, 0, 0.1);
    // Time ruler: original length against the stretched one.
    const y = Math.min(this.a.y, this.b.y) - 0.55, w = (this.b.x - this.a.x) / 2, o = w / ratio;
    paint.line.add(q.x - w, y, q.z, q.x + w, y, q.z, 0.02, AMBER, 0.55 * a);
    paint.line.add(q.x - o, y - 0.05, q.z, q.x + o, y - 0.05, q.z, 0.016, DIM, 0.8 * a);
    for (let i = 0; i <= BARS * 4; i++) {
      const t = (i / (BARS * 4)) * 2 - 1, big = i % 4 === 0 ? 0.075 : 0.035;
      paint.line.add(q.x + t * w, y, q.z, q.x + t * w, y + big, q.z, 0.016, AMBER, 0.7 * a);
      paint.line.add(q.x + t * o, y - 0.05, q.z, q.x + t * o, y - 0.05 - big * 0.6, q.z, 0.014, DIM, 0.8 * a);
    }
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i];
      copy3(q, i ? this.b : this.a);
      paint.ret.add(q, h.fist ? 0.2 : 0.17, h.fist ? AMBER : CYAN, a * (h.usable ? 1 : 0.5), -1, 1, h.fist ? 0.8 : 0.3);
    }
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mat.dispose(); this.tex.dispose(); }
}
