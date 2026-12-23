import * as THREE from 'three';
import { DRUM_LANES, type AudioEngine, type DrumName, type Vec3 } from '../../core/types';
import { damp } from '../../core/math';
import { projectToScreen } from '../../core/projection';
import { AMBER, AMBER_HEX, CYAN, CYAN_HEX, DIM, GLOW, GLSL, ICE, OUT, RED, type RGB, dataTex } from '../gfx';
import { type Instrument, type MusicFrame, copy3, v3 } from '../instrument';
import { GrooveHold, type HandInput, PinchSpeed } from '../machines';
import { fromStage, pinchVelocity, strikeVelocity } from '../mapping';

/** index..pinky */
export const FINGER_DRUMS: readonly (readonly DrumName[])[] = [['tom', 'rim', 'openHat', 'crash'], ['kick', 'snare', 'hat', 'clap']];
const FINGER_TAG = ['INDEX', 'MIDDLE', 'RING', 'PINKY'];
const NAME: Record<DrumName, string> = { kick: 'KICK', snare: 'SNARE', hat: 'HAT', openHat: 'OPEN HAT', clap: 'CLAP', tom: 'TOM', rim: 'RIM', crash: 'CRASH' };
interface Pad { drum: DrumName; lane: number; hand: number; finger: number; x: number; y: number; pos: Vec3; flash: number; sx: number; sy: number; r: number; inside: [boolean, boolean] }
const SPOTS = [[0.44, -0.24], [0.66, -0.02], [0.72, 0.36], [0.53, 0.66]] as const;
const RING = { x: 0, y: 0.17, z: -2.9 }, STEPS = 16, LANES = 8;
/** radii as fractions of the ring size: thin lanes inside, one big editable lane outside */
const R_IN = 0.34, R_LANES = 0.66, R_EDIT0 = 0.72, R_EDIT1 = 1;
const EDGE = 0.05;

export class BeatInstrument implements Instrument {
  readonly root = new THREE.Group();
  readonly title = 'BEAT'; readonly hint = 'PINCH OR TAP FINGERS TO DRUM  ·  SWEEP THROUGH PADS  ·  HOLD LEFT PALM STILL FOR A GROOVE';
  playing = false;
  private readonly pads: Pad[] = FINGER_DRUMS.flatMap((row, hand) => row.map((drum, finger) => ({
    drum, lane: DRUM_LANES.indexOf(drum), hand, finger, x: SPOTS[finger][0] * (hand ? 1 : -1), y: SPOTS[finger][1], pos: v3(), flash: 0, sx: 0, sy: 0, r: 0.05, inside: [false, false] as [boolean, boolean],
  })));
  private readonly speeds = [0, 1].map(() => [0, 1, 2, 3].map(() => new PinchSpeed()));
  private readonly cool = [new Float32Array(4), new Float32Array(4)];
  private readonly prevTip = [v3(), v3()]; private readonly tipSpeed = [0, 0]; private readonly hadTip = [false, false];
  private readonly groove = new GrooveHold();
  private readonly laneFlash = new Float32Array(LANES); private kick = 0; private lane = 0;
  private readonly pat = new Float32Array(STEPS * LANES); private readonly patTex = dataTex(STEPS, LANES, this.pat);
  private readonly mat: THREE.ShaderMaterial; private readonly ring: THREE.Mesh;
  private readonly padMat: THREE.ShaderMaterial; private readonly padMesh: THREE.InstancedMesh; private readonly padA: THREE.InstancedBufferAttribute; private readonly padC: THREE.InstancedBufferAttribute;
  private readonly centre = v3(); private size = 0.9; private hoverStep = -1; private last = ''; private lastT = 0; private styleName = ''; private stop: (() => void) | null;
  private readonly q = v3(); private pending: { name: DrumName; v: number }[] = []; private styles: readonly string[] = [];

  constructor(uTime: { value: number }, audio: AudioEngine) {
    this.patTex.minFilter = this.patTex.magFilter = THREE.NearestFilter;
    this.mat = new THREE.ShaderMaterial({
      ...GLOW,
      uniforms: { uTime, uPat: { value: this.patTex }, uStep: { value: -1 }, uPhase: { value: 0 }, uLane: { value: 0 }, uFlash: { value: this.laneFlash }, uKick: { value: 0 }, uHover: { value: -1 }, uFade: { value: 0 }, uOn: { value: 0 } },
      vertexShader: `varying vec2 vP; void main() { vP = position.xy * 1.35; gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 0., 1.); }`,
      fragmentShader: /* glsl */`
        ${GLSL}
        uniform sampler2D uPat; uniform float uTime, uStep, uPhase, uLane, uFlash[${LANES}], uKick, uHover, uFade, uOn; varying vec2 vP;
        void main() {
          float r = length(vP) * (1. - uKick * .05), a = fract(atan(vP.x, vP.y) / TAU + 1. + ${(0.5 / STEPS).toFixed(5)});
          if (r > 1.34) discard;
          float s = a * ${STEPS}., step_ = floor(s), f = fract(s) - .5, beat = step(mod(step_, 4.), .5);
          float now = 1. - step(.5, abs(step_ - uStep));
          float px = fwidth(r) + 1e-5, v = 0.; vec3 c = CYAN;
          // inner lanes: the whole pattern at a glance
          float lr = (r - ${R_IN}) / ${(R_LANES - R_IN).toFixed(2)} * ${LANES}.;
          if (lr > 0. && lr < ${LANES}.) {
            float lane = floor(lr), y = fract(lr) - .5;
            float on = texture2D(uPat, vec2((step_ + .5) / ${STEPS}., (lane + .5) / ${LANES}.)).r;
            float cell = smoothstep(.40, .34, abs(y)) * smoothstep(.40, .34, abs(f));
            float fl = uFlash[int(lane)], sel = 1. - step(.5, abs(lane - uLane));
            c = mix(CYAN, AMBER, max(sel, fl));
            v = cell * (.035 + on * (.55 + 1.6 * now + fl * .8) + now * .10 + sel * .05);
          }
          // outer lane: big cells for editing the selected drum
          float er = (r - ${R_EDIT0}) / ${(R_EDIT1 - R_EDIT0).toFixed(2)};
          if (er > 0. && er < 1.) {
            float on = texture2D(uPat, vec2((step_ + .5) / ${STEPS}., (uLane + .5) / ${LANES}.)).r, hov = 1. - step(.5, abs(step_ - uHover));
            float ax = .5 - abs(f), ex = min(er, 1. - er), box = min(ax * 2.6 * r, ex);
            float cell = smoothstep(.06, .10, box), rim = cell * (1. - smoothstep(.10, .16, box));
            c = mix(mix(CYAN, AMBER, on), ICE, now * .5);
            v = rim * (.35 + beat * .3 + hov * 1.4) + cell * (.03 + on * (.55 + .5 * uFlash[int(uLane)]) + now * (.22 + on * 1.1) + hov * .25);
          }
          v += stroke(r - 1.06, .004) * .7 + stroke(r - ${R_IN - 0.03}, .004) * .5;
          v += stroke(r - 1.12, .012) * step(abs(f), .06) * (.4 + beat * 1.2);
          // sweeping hand
          float da = fract(uPhase - a + ${(0.5 / STEPS).toFixed(5)}); v += exp(-da * 18.) * .16 * step(${R_IN}, r) * step(r, 1.06) * uOn;
          float kr = 1.08 + (1. - uKick) * .25; v += exp(-pow((r - kr) * 26., 2.)) * uKick * uKick * 1.3;
          v += exp(-r * r * 22.) * uKick * .5;
          gl_FragColor = vec4(c * v, uFade); ${OUT}
        }`,
    });
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat); this.ring.frustumCulled = false; this.ring.renderOrder = 12;
    // Pads: three stacked layers each, so they are drums with depth rather than stickers.
    const g = new THREE.PlaneGeometry(2, 2), n = this.pads.length * 3;
    this.padA = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); this.padC = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    this.padA.setUsage(THREE.DynamicDrawUsage); this.padC.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPos', this.padA); g.setAttribute('aCol', this.padC);
    this.padMat = new THREE.ShaderMaterial({
      ...GLOW, uniforms: { uTime, uFade: this.mat.uniforms.uFade },
      vertexShader: /* glsl */`
        attribute vec4 aPos, aCol; varying vec2 vP; varying vec4 vC; varying float vK;
        void main() {
          int layer = gl_InstanceID % 3; float k = aCol.w, L = float(layer); vP = position.xy * 1.5; vC = aCol; vK = L;
          float grow = 1. + k * (.12 + .28 * L);
          vec3 p = aPos.xyz + vec3(vP * aPos.w * grow, (1. - L) * .10 - L * k * .25);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
        }`,
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uTime, uFade; varying vec2 vP; varying vec4 vC; varying float vK;
        void main() {
          float a = atan(vP.x, vP.y), h = 6., hex = cos(floor(.5 + a / (TAU / h)) * (TAU / h) - a) * length(vP), r = length(vP), k = vC.w, v = 0.;
          if (vK < .5) {
            v = stroke(hex - .92, .02) * 1.1 + (1. - smoothstep(.90, .94, hex)) * (.045 + .10 * r * r + k * .9 * (1. - r * .5));
            v += stroke(hex - .74, .008) * .35;
            v += stroke(r - fract(k * 1.7) * .9, .02) * k * .8;
          } else if (vK < 1.5) v = stroke(hex - .92, .012) * (.38 + k) ;
          else v = stroke(hex - .92, .010) * (.16 + k * 1.1) + exp(-pow((hex - 1.) * 5., 2.)) * k * .35;
          vec3 c = mix(vC.rgb, ICE, k * .55);
          gl_FragColor = vec4(c * v, uFade); ${OUT}
        }`,
    });
    this.padMesh = new THREE.InstancedMesh(g, this.padMat, n); this.padMesh.frustumCulled = false; this.padMesh.renderOrder = 14;
    this.root.add(this.ring, this.padMesh);
    // Hits come back at the time they are heard; visuals hang on that, so they line up with the sound, not the hand.
    this.stop = audio.drums.onHit((name, v) => { if (this.pending.length < 24) this.pending.push({ name, v }); });
  }

  enter(): void { this.groove.reset(); this.pending.length = 0; }
  release(): void { this.groove.reset(); this.playing = false; this.hoverStep = -1; }
  readout(): string { return this.last; }

  update(f: MusicFrame): void {
    const { dt, s } = f;
    this.styles = f.audio.drums.styles;
    this.size = Math.min(s.width * 0.27, s.height * 0.5) * 0.92 * ((6 - RING.z) / 6);
    fromStage(RING.x, RING.y, RING.z, s, this.centre);
    for (const p of this.pads) {
      fromStage(p.x, p.y, -2.5, s, p.pos);
      const c = projectToScreen(p.pos, f.eye, s), k = f.eye.z / (f.eye.z - p.pos.z);
      p.sx = c.x * s.width; p.sy = c.y * s.height; p.r = this.padR(s.height) * k * 1.02;
    }
    this.control(f);
    this.hoverStep = -1;
    for (let i = 0; i < 2; i++) this.playHand(f, i);
    this.flushHits(f);
    this.playing = f.time - this.lastT < 4 || f.audio.drums.playing;
    this.draw(f, dt);
  }
  private padR(h: number): number { return h * 0.125; }

  /** Left palm held open and still = groove dial. */
  private control(f: MusicFrame): void {
    const h = f.L, g = h.raw.gesture, d = f.audio.drums;
    const ok = h.live && (g === 'open' || g === 'four') && !h.grip && h.openness > 0.6;
    if (this.groove.update(f.dt, ok, h.speed, h.y, h.roll, Math.max(1, d.styles.length))) {
      const dens = this.groove.density;
      if (dens < 0.04) { d.playing = false; this.last = 'groove off'; }
      else {
        d.generate(dens, this.groove.style); d.playing = true;
        this.styleName = (d.styles[this.groove.style] ?? '').toUpperCase();
        this.last = `${d.styles[this.groove.style] ?? 'groove'}  ·  density ${Math.round(dens * 100)}%`;
      }
      f.world.pulse(h.palm, 0.25 + dens * 0.3);
    }
    h.engaged = this.groove.active;
  }

  private playHand(f: MusicFrame, i: number): void {
    const h = f.hands[i], raw = h.raw, cool = this.cool[i], dt = f.dt, cut = i === 0 && this.groove.active;
    for (let k = 0; k < 4; k++) { this.speeds[i][k].update(dt, raw.pinch[k].strength); cool[k] -= dt; }
    if (!h.live) { this.hadTip[i] = false; for (const p of this.pads) p.inside[i] = false; return; }

    const cell = this.stepAt(f, h);
    if (cell >= 0) this.hoverStep = cell;
    for (let k = 0; k < 4; k++) {
      const pinched = raw.pinch[k].pressed;
      if (k === 0 && pinched && cell >= 0) { this.toggle(f, cell, h); cool[0] = 0.12; continue; }
      const v = pinched ? pinchVelocity(this.speeds[i][k].rate) : !cut && raw.tap[k + 1] > 0 ? 0.45 + 0.55 * raw.tap[k + 1] : 0;
      if (v > 0 && cool[k] <= 0) { cool[k] = 0.1; this.hit(f, this.pads[i * 4 + k], v); }
    }

    // Swinging the palm or index finger into a pad, as seen on the screen.
    const tip = h.tips[1], pt = this.prevTip[i];
    const sp = this.hadTip[i] && dt > 0 ? Math.hypot(tip.x - pt.x, tip.y - pt.y, tip.z - pt.z) / dt : 0;
    this.tipSpeed[i] = Math.max(sp, this.tipSpeed[i] * Math.exp(-dt * 25)); copy3(pt, tip); this.hadTip[i] = true;
    const speed = Math.max(h.speed, this.tipSpeed[i]);
    const a = projectToScreen(tip, f.eye, f.s), b = projectToScreen(h.palm, f.eye, f.s);
    for (const p of this.pads) {
      const da = Math.hypot(a.x * f.s.width - p.sx, a.y * f.s.height - p.sy) / p.r, db = Math.hypot(b.x * f.s.width - p.sx, b.y * f.s.height - p.sy) / p.r;
      const d = Math.min(da, db), was = p.inside[i];
      p.inside[i] = d < (was ? 1.25 : 0.95);
      if (p.inside[i] && !was && speed > 1.3 && !cut && raw.pinch[0].heldFor > 0.05) this.hit(f, p, strikeVelocity(speed));
    }
  }
  /** Step cell of the outer ring under the pinch point, or -1. */
  private stepAt(f: MusicFrame, h: HandInput): number {
    const a = projectToScreen(h.pinchPoint, f.eye, f.s), c = projectToScreen(this.centre, f.eye, f.s);
    const k = f.eye.z / (f.eye.z - this.centre.z), dx = (a.x - c.x) * f.s.width, dy = (c.y - a.y) * f.s.height, r = Math.hypot(dx, dy) / (this.size * k);
    if (r < R_EDIT0 - EDGE || r > R_EDIT1 + EDGE * 2) return -1;
    return Math.floor((((Math.atan2(dx, dy) / (2 * Math.PI)) * STEPS + 0.5) % STEPS + STEPS) % STEPS);
  }
  private toggle(f: MusicFrame, step: number, h: HandInput): void {
    const d = f.audio.drums, on = (d.pattern[this.lane]?.[step] ?? 0) > 0;
    d.setStep(this.lane, step, on ? 0 : 0.9);
    if (!on) d.playing = true;
    this.lastT = f.time; this.last = `${NAME[DRUM_LANES[this.lane]].toLowerCase()}  step ${step + 1} ${on ? 'off' : 'on'}`;
    f.paint.sparks.burst(h.pinchPoint, 18, 1.6, 0.4, 0.026, on ? CYAN : AMBER);
  }
  private hit(f: MusicFrame, p: Pad, v: number): void {
    f.audio.drums.hit(p.drum, v, true);
    this.lane = p.lane; this.lastT = f.time; p.flash = Math.max(p.flash, 0.35);
    this.last = `${NAME[p.drum].toLowerCase()}  ${Math.round(v * 127)}`;
  }
  private flushHits(f: MusicFrame): void {
    for (const { name, v } of this.pending) {
      const p = this.pads.find(x => x.drum === name); if (!p) continue;
      p.flash = Math.max(p.flash, 0.4 + 0.6 * v); this.laneFlash[p.lane] = v;
      const big = name === 'kick' || name === 'snare' || name === 'crash' || name === 'clap';
      if (name === 'kick') { this.kick = Math.max(this.kick, v); f.world.pulse(this.centre, 0.3 + 0.35 * v, CYAN_HEX); }
      else if (big) f.world.pulse(p.pos, 0.2 + 0.4 * v, p.hand ? CYAN_HEX : AMBER_HEX);
      f.paint.sparks.burst(p.pos, Math.round((big ? 22 : 9) * (0.4 + v)), 1.4 + 2 * v, 0.55, 0.03, p.hand ? CYAN : AMBER);
    }
    this.pending.length = 0;
  }

  private draw(f: MusicFrame, dt: number): void {
    const { paint, s, audio } = f, d = audio.drums, u = this.mat.uniforms, q = this.q;
    for (let l = 0; l < LANES; l++) for (let k = 0; k < STEPS; k++) this.pat[l * STEPS + k] = d.pattern[l]?.[k] ?? 0;
    this.patTex.needsUpdate = true;
    for (let l = 0; l < LANES; l++) this.laneFlash[l] *= Math.exp(-dt * 9);
    this.kick *= Math.exp(-dt * 7);
    u.uStep.value = d.playing ? d.step : -1; u.uPhase.value = f.ctx.audio.barPhase; u.uLane.value = this.lane; u.uKick.value = this.kick;
    u.uHover.value = this.hoverStep; u.uFade.value = f.fade; u.uOn.value += ((d.playing ? 1 : 0.25) - u.uOn.value) * damp(6, dt);
    this.ring.position.set(this.centre.x, this.centre.y, this.centre.z); this.ring.scale.setScalar(this.size);

    const pr = this.padR(s.height);
    this.pads.forEach((p, i) => {
      p.flash *= Math.exp(-dt * 7.5);
      const c: RGB = p.hand ? CYAN : AMBER, sel = p.lane === this.lane;
      for (let l = 0; l < 3; l++) { this.padA.setXYZW(i * 3 + l, p.pos.x, p.pos.y, p.pos.z, pr); this.padC.setXYZW(i * 3 + l, c[0], c[1], c[2], p.flash); }
      paint.text.write(NAME[p.drum], p.pos.x, p.pos.y + 0.02, p.pos.z + 0.12, p.drum === 'openHat' ? 0.085 : 0.105, sel ? ICE : c, f.fade, 0, 0.03);
      paint.text.write(FINGER_TAG[p.finger], p.pos.x, p.pos.y - 0.085, p.pos.z + 0.12, 0.052, c, 0.55 * f.fade, 0, 0.12);
    });
    this.padA.needsUpdate = this.padC.needsUpdate = true;

    const c = this.centre;
    paint.text.write(NAME[DRUM_LANES[this.lane]], c.x, c.y + 0.045, c.z, 0.15, AMBER, f.fade);
    paint.text.write(this.styleName && d.playing ? this.styleName : 'STEPS', c.x, c.y - 0.09, c.z, 0.065, CYAN, 0.75 * f.fade, 0, 0.15);

    if (this.hoverStep >= 0) for (const h of f.hands) if (h.live) paint.ret.add(h.pinchPoint, 0.08, ICE, 0.8 * f.fade, -1, 0, 0.8);
    // Groove dial beside the left hand.
    const g = this.groove, L = f.L;
    if (L.live && (g.active || g.progress > 0.15)) {
      copy3(q, L.palm); q.z += 0.1;
      paint.ret.add(q, 0.52, g.active ? AMBER : CYAN, f.fade * (g.active ? 1 : g.progress), g.active ? g.density : g.progress, 1, 0);
      if (g.active) {
        const x = q.x + 0.78, y0 = q.y - 0.4;
        for (let i = 0; i < 12; i++) {
          const on = g.density * 12 > i + 0.01;
          paint.line.add(x, y0 + i * 0.07, q.z, x + 0.1 + (i % 4 === 3 ? 0.05 : 0), y0 + i * 0.07, q.z, on ? 0.034 : 0.02, on ? (i > 8 ? RED : AMBER) : DIM, f.fade * (on ? 1 : 0.6));
        }
        const n = this.styles.length;
        for (let i = 0; i < n; i++) paint.text.write(this.styles[i].toUpperCase(), q.x, q.y + 0.95 - i * 0.1 + (n - 1) * 0.1, q.z, i === g.style ? 0.1 : 0.07, i === g.style ? AMBER : DIM, f.fade * (i === g.style ? 1 : 1.4), 0, 0.06);
      }
    }
  }
  dispose(): void {
    this.stop?.(); this.stop = null;
    this.ring.geometry.dispose(); this.mat.dispose(); this.padMesh.geometry.dispose(); this.padMat.dispose(); this.padMesh.dispose(); this.patTex.dispose();
  }
}
