import * as THREE from 'three';
import type { AudioEngine } from '../../core/types';
import { clamp, damp, lerp, remap, smoothstep } from '../../core/math';
import { midiToHz, noteName } from '../../core/scales';
import { AMBER, CYAN, DIM, GLOW, GLSL, ICE, OUT, VERT, heat } from '../gfx';
import { type Instrument, type MusicFrame, copy3, stripGeometry, v3 } from '../instrument';
import { deadzone, fingerOpen, fromStage, harmonicRoot, partialSlot, partialStretch, pushAmount, stageDistance } from '../mapping';

const N = 10, TILT = 0.5;

export class HarmonicsInstrument implements Instrument {
  readonly root = new THREE.Group();
  readonly title = 'HARMONICS'; readonly hint = 'OPEN FINGERS TO RAISE PARTIALS  ·  PALMS APART STRETCH THE SERIES';
  playing = false;
  /** what the ear gets, and a slower copy for the eye */
  private readonly partials = new Float32Array(N); private readonly shown = new Float32Array(N);
  private readonly p = { root: 110, partials: this.partials, stretch: 1, level: 0, shimmer: 0, pan: 0 };
  private readonly ys = [0, 0]; private readonly freqs = Array<string>(N).fill(''); private freqKey = '';
  private midi = 45; private label = ''; private series = 1; private detent = 0; private presence = 0;
  private readonly tips = Array.from({ length: N }, () => new THREE.Vector3());
  private readonly ringPos = Array.from({ length: N }, () => new THREE.Vector3());
  private readonly radii = new Float32Array(N);
  private readonly centre = new THREE.Vector3(); private readonly src = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly q = v3(); private readonly mix: [number, number, number] = [0, 0, 0];
  private readonly mats: THREE.ShaderMaterial[];
  private spark = 0;

  constructor(uTime: { value: number }, uWave: { value: THREE.Texture }) {
    const shared = {
      uTime, uWave, uC: { value: this.centre }, uR: { value: this.radii }, uL: { value: this.shown }, uFade: { value: 0 }, uShimmer: { value: 0 }, uSeries: { value: 1 },
    };
    const PLANE = /* glsl */`
      ${VERT}
      uniform vec3 uC; uniform float uTime, uShimmer, uSeries, uFade, uR[${N}], uL[${N}];
      vec3 place(vec3 p) { float c = ${Math.cos(TILT).toFixed(5)}, s = ${Math.sin(TILT).toFixed(5)}; return uC + vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c); }`;
    const ring = new THREE.ShaderMaterial({
      ...GLOW, uniforms: shared,
      vertexShader: /* glsl */`
        ${PLANE} attribute float aI; uniform sampler2D uWave; varying float vA, vX, vL, vI;
        vec3 orbit(float t) {
          int i = int(aI); float a = t * TAU, l = uL[i], n = aI + 1.;
          float w = texture2D(uWave, vec2(fract(t * 2.), .5)).r;
          float y = l * (.13 * cos(n * a) * cos(uTime * (1.5 + n * .45)) / (1. + n * .10) + w * .05);
          float r = uR[i] * (1. + uShimmer * .035 * sin(a * 9. + uTime * 7. + n));
          float wob = .05 * sin(uTime * .6 + n * .8);
          return place(vec3(cos(a) * r, y + l * .12 + wob * cos(a), sin(a) * r));
        }
        void main() {
          vA = position.x; vX = position.y; vI = aI; vL = uL[int(aI)];
          vec3 p = (viewMatrix * vec4(orbit(vA), 1.)).xyz, q = (viewMatrix * vec4(orbit(vA + .003), 1.)).xyz;
          gl_Position = projectionMatrix * vec4(expand(p, q - p, vX * (.030 + .028 * vL)), 1.);
        }`,
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uTime, uFade; varying float vA, vX, vL, vI;
        void main() {
          float r2 = vX * vX, core = exp(-r2 * 30.), halo = exp(-r2 * 5.) - .0067;
          vec3 c = heat(vI / 9.);
          float dash = mix(step(.5, fract(vA * (vI + 3.) * 8. + uTime * .2)) * .5 + .2, 1., smoothstep(.05, .3, vL));
          float comet = pow(fract(vA - uTime * (.05 + .02 * vI)), 10.);
          float v = core * (.16 + .50 * vL) * dash + halo * (.015 + .09 * vL) + comet * core * (.25 + .7 * vL);
          gl_FragColor = vec4(mix(c, ICE, core * comet * .7) * v, uFade); ${OUT}
        }`,
    });
    const field = new THREE.ShaderMaterial({
      ...GLOW, uniforms: { ...shared, uS0: { value: this.src[0] }, uS1: { value: this.src[1] } },
      vertexShader: /* glsl */`${PLANE} varying vec2 vP; void main() { vP = position.xy * 2.1; gl_Position = projectionMatrix * viewMatrix * vec4(place(vec3(vP.x, 0., vP.y)), 1.); }`,
      // Waves of the real partial spacing leave both palms and meet: the moire IS the inharmonicity.
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uTime, uFade, uSeries, uL[${N}]; uniform vec3 uS0, uS1; varying vec2 vP;
        void main() {
          float a = length(vP - uS0.xy), b = length(vP - uS1.xy), v = 0., s = .3;
          for (int i = 0; i < ${N}; i++) {
            float l = uL[i], k = pow(float(i + 1), uSeries);
            v += l * (sin(a * k * 5. - uTime * (1.6 + k * .5)) * uS0.z + sin(b * k * 5. - uTime * (1.6 + k * .5)) * uS1.z);
            s += l;
          }
          v /= s;
          float r = length(vP), edge = smoothstep(2.1, .7, r), e = smoothstep(.15, 1.5, abs(v));
          vec3 c = mix(BLUE * 1.4, CYAN, e); c = mix(c, AMBER, smoothstep(.9, 1.8, v));
          gl_FragColor = vec4(c * e * edge * min(1., s) * .16, uFade); ${OUT}
        }`,
    });
    const beam = new THREE.ShaderMaterial({
      ...GLOW, uniforms: { ...shared, uTip: { value: this.tips }, uTo: { value: this.ringPos } },
      vertexShader: /* glsl */`
        ${VERT} attribute float aI; uniform vec3 uTip[${N}], uTo[${N}], uC; uniform float uL[${N}]; varying float vT, vX, vL, vI;
        vec3 bez(float t) { vec3 a = uTip[int(aI)], b = uTo[int(aI)]; vec3 m = mix(a, b, .5) + vec3(0., .28, .35); return mix(mix(a, m, t), mix(m, b, t), t); }
        void main() {
          vT = position.x; vX = position.y; vI = aI; vL = uL[int(aI)];
          vec3 p = (viewMatrix * vec4(bez(vT), 1.)).xyz, q = (viewMatrix * vec4(bez(vT + .01), 1.)).xyz;
          gl_Position = projectionMatrix * vec4(expand(p, q - p, vX * (.015 + .03 * vL)), 1.);
        }`,
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uTime, uFade; varying float vT, vX, vL, vI;
        void main() {
          float core = exp(-vX * vX * 14.), p = pow(.5 + .5 * sin(vT * 22. - uTime * 14. + vI), 6.);
          vec3 c = heat(vI / 9.);
          gl_FragColor = vec4(c * core * smoothstep(.02, .3, vL) * (.22 + .9 * p) * (.35 + .65 * vL), uFade); ${OUT}
        }`,
    });
    this.mats = [field, ring, beam];
    const meshes = [new THREE.Mesh(new THREE.PlaneGeometry(2, 2), field), new THREE.Mesh(stripGeometry(THREE, 220, N), ring), new THREE.Mesh(stripGeometry(THREE, 36, N), beam)];
    meshes.forEach((m, i) => { m.frustumCulled = false; m.renderOrder = 10 + i; this.root.add(m); });
  }

  enter(): void { this.shown.fill(0); this.presence = 0; }
  release(audio: AudioEngine): void {
    this.playing = false; this.partials.fill(0); this.p.level = 0;
    audio.harmonics(null);
  }
  readout(): string {
    return this.playing ? `${this.label}  ·  ${Math.round(this.p.root)} Hz  ·  ${this.p.stretch === 1 ? 'natural series' : `partials ×${this.p.stretch.toFixed(2)}`}` : '';
  }

  update(f: MusicFrame): void {
    const { hands: [L, R], dt, paint } = f, p = this.p, set = f.ctx.settings;
    let sum = 0, y = 0, n = 0, roll = 0, z = 0, pan = 0;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i];
      h.engaged = false;
      for (let k = 0; k < 5; k++) {
        const s = partialSlot(i === 1, k), t = h.usable ? fingerOpen(h.curl[k]) : 0;
        this.partials[s] += (t - this.partials[s]) * damp(t > this.partials[s] ? 45 : 22, dt);
        sum += this.partials[s];
      }
      if (h.usable) { y += h.y; z += h.z; pan += h.x; roll += Math.abs(h.roll); n++; }
    }
    // Fists (or no hands) are silence; anything else sings.
    const loud = smoothstep(0.15, 1.1, sum);
    if (n && (loud > 0.02 || this.playing)) {
      y /= n;
      this.midi = harmonicRoot(y, set.key, set.scale, set.pitchSnap);
      p.root = midiToHz(this.midi);
      const target = n === 2 ? partialStretch(stageDistance(L.x, L.y, R.x, R.y, f.s)) : 1;
      this.series += (target - this.series) * damp(26, dt);
      if (Math.abs(this.series - target) < 0.002) this.series = target;
      if (this.series === 1 && this.detent < 0) { this.detent = 1; paint.sparks.burst(this.centre, 24, 1.6, 0.5, 0.025, ICE); }
      if (Math.abs(this.series - 1) > 0.05) this.detent = -1;
      p.stretch = this.series;
      p.shimmer = deadzone(roll / n, 0.22, 0.95);
      p.level = loud * (0.4 + 0.6 * pushAmount(z / n));
      p.pan = clamp((pan / n) * 0.6, -1, 1);
      this.playing = loud > 0.02;
      // Keep the pitch grounded when the pinky that owns the fundamental is curled.
      const own = this.partials[0]; this.partials[0] = Math.max(own, 0.22 * loud);
      f.audio.harmonics(p);
      this.partials[0] = own;
    } else if (this.playing) this.release(f.audio);
    this.detent = this.detent > 0 ? Math.max(0, this.detent - dt * 2) : this.detent;
    this.draw(f, n);
  }

  private draw(f: MusicFrame, present: number): void {
    const { dt, paint, s } = f, u = this.mats[1].uniforms;
    fromStage(0, 0.2, -3.6, s, this.centre as unknown as typeof this.q);
    this.presence += ((present ? 1 : 0.35) - this.presence) * damp(4, dt);
    const unit = s.height / 1.87, span = Math.log2(10 ** 1.6);
    for (let i = 0; i < N; i++) {
      const t = this.partials[i];
      this.shown[i] += (t - this.shown[i]) * damp(t > this.shown[i] ? 40 : 9, dt);
      // Radius is log-frequency, so stretching the series visibly spreads or packs the orbits.
      this.radii[i] = (0.34 + 1.35 * (Math.log2((i + 1) ** this.series) / span)) * unit;
    }
    u.uFade.value = f.fade * this.presence; u.uShimmer.value = this.playing ? this.p.shimmer : 0; u.uSeries.value = this.series;
    const c = Math.cos(TILT), sn = Math.sin(TILT);
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i];
      // source of this palm's waves on the disc: x, z in disc space; third component = strength
      this.src[i].lerp(h.usable ? this.tmp(clamp((h.palm.x - this.centre.x) / 1.2, -1.6, 1.6), clamp(-h.y * 0.7, -1, 1), 1) : this.tmp(i ? 0.9 : -0.9, 0, present ? 0 : 0.6), damp(9, dt));
      for (let k = 0; k < 5; k++) {
        const j = partialSlot(i === 1, k), r = this.radii[j], a = (i ? 0 : Math.PI) + (k - 2) * 0.32 * (i ? -1 : 1);
        if (h.usable) copy3(this.tips[j], h.tips[k]);
        this.ringPos[j].set(this.centre.x + Math.cos(a) * r, this.centre.y - Math.sin(a) * r * sn + this.shown[j] * 0.1, this.centre.z + Math.sin(a) * r * c);
        if (!h.usable) this.tips[j].lerp(this.ringPos[j], damp(10, dt));
        else if (this.shown[j] > 0.08) paint.ret.add(h.tips[k], 0.045 + 0.05 * this.shown[j], heat(j / 9, this.mix), this.shown[j] * f.fade, -1, 0, 1);
      }
    }
    this.captions(f, unit);
    this.spark += dt * this.p.level * (this.playing ? 90 : 0);
    for (; this.spark > 1; this.spark--) {
      const j = Math.floor(Math.random() * N); if (Math.random() > this.shown[j]) continue;
      const a = Math.random() * 6.283, r = this.radii[j];
      paint.sparks.emit(this.centre.x + Math.cos(a) * r, this.centre.y - Math.sin(a) * r * sn, this.centre.z + Math.sin(a) * r * c, -Math.sin(a) * 0.5, 0.5 + Math.random() * 0.7, Math.cos(a) * 0.5, 0.9, 0.024, heat(j / 9, this.mix));
    }
  }
  private readonly t3 = new THREE.Vector3();
  private tmp(x: number, y: number, z: number): THREE.Vector3 { return this.t3.set(x, y, z); }

  private captions(f: MusicFrame, unit: number): void {
    const { paint } = f, q = this.q, a = f.fade * this.presence, key = `${Math.round(this.p.root)}/${this.series.toFixed(2)}`;
    if (key !== this.freqKey) {
      this.freqKey = key; this.label = noteName(this.midi);
      for (let i = 0; i < N; i++) { const hz = this.p.root * (i + 1) ** this.series; this.freqs[i] = hz >= 1000 ? `${(hz / 1000).toFixed(2)}K` : `${Math.round(hz)}`; }
    }
    // Frequency axis along the front of the disc: tick spacing is the true partial spacing.
    fromStage(0, -0.36, -2.6, f.s, q);
    const zc = q.z, y = q.y, w = 1.5 * unit;
    paint.line.add(-w, y, zc, w, y, zc, 0.016, DIM, 0.7 * a);
    const hi = Math.log2(10 ** 1.6);
    for (let i = 0; i < N; i++) {
      const x = lerp(-w, w, 0.03 + 0.94 * (Math.log2((i + 1) ** this.series) / hi)), l = this.shown[i];
      const nat = lerp(-w, w, 0.03 + 0.94 * (Math.log2(i + 1) / hi));
      paint.line.add(nat, y - 0.045, zc, nat, y, zc, 0.014, ICE, 0.35 * a);
      const col = heat(i / 9, this.mix);
      paint.line.add(x, y, zc, x, y + 0.04 + 0.26 * l, zc, 0.02 + 0.035 * l, col, (0.3 + 0.7 * l) * a);
      const crowded = i > 4 && i % 2 === 1 && this.series < 1.15;
      if (!crowded) paint.text.write(this.freqs[i], x, y - 0.12, zc, 0.085, col, (0.3 + 0.7 * l) * a);
    }
    q.x = this.centre.x; q.y = this.centre.y + 0.14; q.z = this.centre.z + 0.3;
    paint.ret.add(q, 0.2 + 0.02 * paint.beat, CYAN, a * remap(this.p.level, 0, 1, 0.25, 0.8), -1, 0.7, 0.5);
    if (this.playing) {
      paint.text.write(this.label, q.x, q.y, q.z + 0.05, 0.22, ICE, a);
      const d = Math.abs(this.series - 1);
      paint.text.write(this.series === 1 ? 'NATURAL' : this.series > 1 ? 'STRETCHED' : 'COMPRESSED', q.x, y - 0.25, zc, 0.075, d ? AMBER : CYAN, a * 0.85, 0, 0.2);
      if (this.detent > 0) paint.ret.add(q, 0.25 + (1 - this.detent) * 0.9, ICE, this.detent * a, -1, 0, 0, 1);
    }
  }
  dispose(): void { this.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.mats.forEach(m => m.dispose()); }
}
