import * as THREE from 'three';
import type { AudioEngine, StretchParams } from '../../core/types';
import { clamp, damp, invLerp, lerp } from '../../core/math';
import { midiToHz, noteName, softSnap } from '../../core/scales';
import { AMBER, AMBER_HEX, CYAN, DIM, GLOW, GLSL, ICE, OUT, VERT, heat } from '../gfx';
import { type Instrument, type MusicFrame, copy3, lerp3, rnd, stripGeometry, v3 } from '../instrument';
import {
  STRETCH_MAX, STRETCH_MIN, deadzone, fingerOpen, fromStage, pushAmount, scaleNotes, stageDistance, stretchBase, stretchDistance,
  stretchMidi, tiltBend, wrapAngle,
} from '../mapping';

const REST = [{ x: -0.5, y: 0.16 }, { x: 0.5, y: 0.16 }] as const;
const REST_Z = -2.5, GHOSTS = 12, STRANDS = 8;

/** One end of the string: resting on its node, held by a hand, or pinned where a hand left it. */
class End {
  mode: 'rest' | 'hand' | 'anchor' = 'rest';
  /** where the ear hears it (stage coordinates) */
  readonly s = { x: 0, y: 0 };
  /** where the eye sees it, with its spring velocity */
  readonly pos = v3(); readonly vel = v3();
  readonly rest = v3();
  ease = 1;
}

export class StretchInstrument implements Instrument {
  readonly root = new THREE.Group();
  readonly title = 'STRETCH'; readonly hint = 'PINCH BOTH HANDS TO GRAB THE STRING  ·  PULL APART FOR HIGHER';
  playing = false;
  private readonly ends = [new End(), new End()] as const;
  private readonly p: StretchParams = { freq: 220, level: 0, tension: 0, brightness: 0.5, fm: 0, vibrato: 0, unison: 0, pan: 0 };
  private readonly notes = new Float32Array(48);
  private midi = 57; private shown = 0; private bend = 0; private twist0 = 0; private twist = 0; private both = false;
  private amp = 0.02; private glow = 0; private modes = 2; private histT = 0; private sparkT = 0; private flash = 0;
  /** note names by midi number, so nothing is formatted per frame */
  private readonly names = Array.from({ length: 128 }, (_, m) => noteName(m));
  private placed = false; private label = ''; private hzLabel = ''; private hzKey = -1;
  private readonly q = v3(); private readonly mix: [number, number, number] = [0, 0, 0];
  private readonly mat: THREE.ShaderMaterial;
  private readonly histA = Array.from({ length: GHOSTS }, () => new THREE.Vector3());
  private readonly histB = Array.from({ length: GHOSTS }, () => new THREE.Vector3());

  constructor(uTime: { value: number }, uWave: { value: THREE.Texture }) {
    this.mat = new THREE.ShaderMaterial({
      ...GLOW,
      uniforms: {
        uTime, uWave, uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() }, uHA: { value: this.histA }, uHB: { value: this.histB },
        uAmp: { value: 0 }, uWaveAmp: { value: 0 }, uModes: { value: 2 }, uTension: { value: 0 }, uGlow: { value: 0 }, uFm: { value: 0 },
        uUnison: { value: 0 }, uSag: { value: 0 }, uBright: { value: 0 }, uFade: { value: 0 },
      },
      vertexShader: /* glsl */`
        ${VERT}
        attribute float aI;
        uniform vec3 uA, uB, uHA[${GHOSTS}], uHB[${GHOSTS}];
        uniform float uTime, uAmp, uWaveAmp, uModes, uTension, uUnison, uSag, uFm;
        uniform sampler2D uWave;
        varying float vT, vX, vS, vFast;
        /** offset from the straight line, in the plane across the string */
        vec2 swing(float t, float s, float scale) {
          float m = floor(uModes), f = smoothstep(.25, .75, fract(uModes));
          float sw = mix(sin(3.14159 * m * t), sin(3.14159 * (m + 1.) * t), f);
          float ph = uTime * (9. + uModes * 1.5) + s * 1.2566;
          float pin = smoothstep(0., .10, t) * smoothstep(1., .90, t);
          float w = texture2D(uWave, vec2(t, .5)).r;
          float buzz = uFm * sin(t * 90. + uTime * 60. + s * 2.) * .014 * pin;
          float d = (uAmp * sw * cos(ph) + w * uWaveAmp * pin * (s < .5 ? .4 : 1. - .11 * s) + buzz) * scale;
          float a = s < 1.5 ? 0. : (s - 1.) * .55 + uTime * .7, b = a + t * 5.;
          return vec2(cos(a), sin(a)) * d + vec2(cos(b), sin(b)) * uUnison * .05 * pin * step(1.5, s) * scale - vec2(uSag * 4. * t * (1. - t), 0.);
        }
        void main() {
          bool ghost = aI > ${STRANDS - 1}.5;
          int g = int(aI) - ${STRANDS};
          vec3 A = uA, B = uB; float s = aI, scale = 1.; vFast = 1.;
          if (ghost) { A = uHA[g]; B = uHB[g]; s = 1.; scale = 1. - float(g) / ${GHOSTS}.; vFast = sat((distance(A, uA) + distance(B, uB)) * 1.6); }
          float t = position.x;
          vec3 ax = B - A; float len = length(ax) + 1e-4; vec3 n = normalize(vec3(-ax.y, ax.x, 1e-4)); n *= n.y < 0. ? -1. : 1.;
          vec2 o = swing(t, s, scale), o2 = swing(t + .004, s, scale);
          vec3 p = mix(A, B, t) + n * o.x + vec3(0., 0., o.y);
          // Widen across the string's axis (mitred), not across the local slope: a steep wave would fold the strip.
          float slope = (o2.x - o.x) / (.004 * len);
          float w = (aI < .5 ? .24 : ghost ? .05 : .042) * mix(1.25, .7, uTension) * min(3., sqrt(1. + slope * slope));
          vT = t; vX = position.y; vS = aI;
          gl_Position = projectionMatrix * viewMatrix * vec4(p + n * position.y * w, 1.);
        }`,
      fragmentShader: /* glsl */`
        ${GLSL}
        uniform float uTime, uTension, uGlow, uFm, uFade, uBright;
        varying float vT, vX, vS, vFast;
        void main() {
          float r = abs(vX);
          vec3 hot = heat(uTension), col = mix(hot, ICE, uFm * .4);
          float flow = pow(.5 + .5 * sin((abs(vT - .5) * 26. - uTime * 9.)), 8.);
          float ends = exp(-min(vT, 1. - vT) * 16.);
          float v;
          if (vS < .5) v = (exp(-r * r * 5.) - .0067) * (.08 + .26 * uGlow) * (.7 + .6 * flow * uGlow);
          else if (vS > ${STRANDS - 1}.5) {
            float g = (vS - ${STRANDS}.) / ${GHOSTS}.;
            v = exp(-r * r * 9.) * .22 * (1. - g) * (1. - g) * uGlow * vFast; col = mix(col, BLUE, g);
          } else {
            float core = exp(-r * r * 26.);
            v = core * (vS < 1.5 ? 1.3 : .5) * (.3 + .7 * uGlow) + exp(-r * r * 5.) * .07;
            v *= .8 + .7 * flow * uGlow;
            v += ends * core * uGlow * .5;
            col = mix(col, ICE, core * (vS < 1.5 ? .35 + .25 * uGlow : .08));
          }
          v *= .75 + uBright * .5;
          gl_FragColor = vec4(col * v, uFade); ${OUT}
        }`,
    });
    const mesh = new THREE.Mesh(stripGeometry(THREE, 200, STRANDS + GHOSTS), this.mat);
    mesh.frustumCulled = false; mesh.renderOrder = 20;
    this.root.add(mesh);
  }

  enter(): void { this.placed = false; }
  release(audio: AudioEngine): void {
    if (this.playing) this.amp = 0.05 + 0.16 * this.p.tension;
    for (const e of this.ends) e.mode = 'rest';
    this.playing = false; this.bend = 0; this.twist = 0;
    audio.stretch(null);
  }
  readout(): string { return this.playing ? `${this.label}  ·  ${Math.round(this.p.freq)} Hz  ·  tension ${Math.round(this.p.tension * 100)}%` : ''; }

  update(f: MusicFrame): void {
    this.place(f);
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], e = this.ends[i], o = this.ends[1 - i];
      if (h.gripStart) {
        // Joining a note that already sounds glides over; a fresh note starts exactly at the hand.
        e.ease = this.playing ? 0 : 1; e.mode = 'hand';
        if (o.mode === 'rest') { o.mode = 'anchor'; o.s.x = REST[1 - i].x; o.s.y = REST[1 - i].y; }
        this.playing = true;
        f.paint.sparks.burst(h.pinchPoint, 26, 2.2, 0.6, 0.035, CYAN);
      } else if (e.mode === 'hand' && !h.grip) {
        if (o.mode === 'hand') e.mode = 'anchor';
        else { this.twang(f); this.release(f.audio); }
      }
      h.engaged = e.mode === 'hand';
    }
    if (this.playing) this.play(f);
    this.animate(f);
  }
  private place(f: MusicFrame): void {
    for (let i = 0; i < 2; i++) {
      const e = this.ends[i];
      fromStage(REST[i].x, REST[i].y, REST_Z, f.s, e.rest);
      if (!this.placed) { copy3(e.pos, e.rest); e.vel.x = e.vel.y = e.vel.z = 0; }
    }
    if (!this.placed) for (let i = 0; i < GHOSTS; i++) { this.histA[i].copy(this.ends[0].pos as THREE.Vector3); this.histB[i].copy(this.ends[1].pos as THREE.Vector3); }
    this.placed = true;
  }

  private play(f: MusicFrame): void {
    const { ends: [a, b], p } = this, { key, scale, pitchSnap } = f.ctx.settings;
    let z = 0, held = 0, uni = 0, vib = 0;
    for (let i = 0; i < 2; i++) {
      const e = this.ends[i], h = f.hands[i];
      if (e.mode !== 'hand') continue;
      e.ease = Math.min(1, e.ease + f.dt / 0.18);
      const k = e.ease >= 1 ? 1 : damp(lerp(10, 70, e.ease), f.dt);
      e.s.x += (h.px - e.s.x) * k; e.s.y += (h.py - e.s.y) * k;
      z += h.z; held++;
      uni += (fingerOpen(h.curl[2]) + fingerOpen(h.curl[3])) / 2; vib += fingerOpen(h.curl[4]);
    }
    if (!held) return;
    const two = held === 2, dist = stageDistance(a.s.x, a.s.y, b.s.x, b.s.y, f.s);
    // Roll is measured from where it was at the grab, and re-zeroed without a jump when a hand joins or leaves.
    const rel = two ? wrapAngle(f.R.roll - f.L.roll) : (a.mode === 'hand' ? f.L : f.R).roll;
    if (two !== this.both || p.level === 0) { this.twist0 = rel - this.twist; this.both = two; }
    this.twist = wrapAngle(rel - this.twist0);
    const tilt = two ? Math.atan2((b.s.y - a.s.y) * f.s.height, Math.abs(b.s.x - a.s.x) * f.s.width) : 0;
    this.bend += (tiltBend(tilt) - this.bend) * damp(18, f.dt);

    const before = this.shown;
    this.midi = softSnap(stretchMidi(dist, key), key, scale, pitchSnap);
    this.shown = Math.round(this.midi);
    p.freq = midiToHz(this.midi + this.bend);
    p.tension = invLerp(STRETCH_MIN, STRETCH_MAX, dist);
    p.level = 0.38 + 0.62 * pushAmount(z / held);
    p.brightness = invLerp(-0.55, 0.75, (a.s.y + b.s.y) / 2);
    p.fm = deadzone(Math.abs(this.twist), 0.22, 1.15);
    p.unison = uni / held; p.vibrato = (vib / held) * 0.9;
    p.pan = clamp(((a.s.x + b.s.x) / 2) * 0.9 + deadzone(tilt, 0.3, 1.2) * 0.35, -1, 1);
    f.audio.stretch(p);
    if (this.shown !== before) {
      this.label = noteName(this.shown); this.flash = 1;
      const e = b.mode === 'hand' ? b : a;
      f.paint.sparks.burst(e.pos, 12, 1.5, 0.45, 0.026, heat(p.tension, this.mix));
    }
  }

  /** Let go under tension: the energy flies off the string. */
  private twang(f: MusicFrame): void {
    const [a, b] = this.ends, t = this.p.tension;
    this.q.x = (a.pos.x + b.pos.x) / 2; this.q.y = (a.pos.y + b.pos.y) / 2; this.q.z = (a.pos.z + b.pos.z) / 2;
    for (let i = 0; i < 70; i++) {
      const u = Math.random(), x = lerp(a.pos.x, b.pos.x, u), y = lerp(a.pos.y, b.pos.y, u), z = lerp(a.pos.z, b.pos.z, u);
      f.paint.sparks.emit(x, y, z, (this.q.x - x) * 1.6 + rnd(0.5), rnd(1 + 2.4 * t), rnd(0.8), 0.5 + Math.random() * 0.6, 0.03, i % 3 ? CYAN : AMBER);
    }
    f.world.pulse(this.q, 0.25 + 0.45 * t, t > 0.6 ? AMBER_HEX : undefined);
  }

  private animate(f: MusicFrame): void {
    const { dt, paint } = f, [a, b] = this.ends, p = this.p, u = this.mat.uniforms;
    for (let i = 0; i < 2; i++) {
      const e = this.ends[i], h = f.hands[i];
      if (e.mode === 'hand') { lerp3(e.pos, h.pinchPoint, damp(e.ease >= 1 ? 70 : 30, dt)); e.vel.x = e.vel.y = e.vel.z = 0; continue; }
      if (e.mode === 'anchor') { e.vel.x = e.vel.y = e.vel.z = 0; fromStage(e.s.x, e.s.y, e.pos.z, f.s, this.q); lerp3(e.pos, this.q, damp(14, dt)); continue; }
      // Released: an under-damped spring pulls the end back to its node (substepped so low frame rates stay stable).
      for (let n = Math.ceil(dt / 0.008), s = dt / Math.max(1, n); n > 0; n--) for (const c of ['x', 'y', 'z'] as const) {
        e.vel[c] += ((e.rest[c] - e.pos[c]) * 420 - e.vel[c] * 8) * s; e.pos[c] += e.vel[c] * s;
      }
    }
    const level = f.ctx.audio.level;
    this.amp += ((this.playing ? (0.08 + 0.10 * p.level + 0.2 * level) / (1 + p.tension * 2.2) : 0.012) - this.amp) * damp(this.playing ? 12 : 2.4, dt);
    this.glow += ((this.playing ? 0.55 + 0.45 * p.level : 0.12) - this.glow) * damp(this.playing ? 18 : 3, dt);
    this.modes += ((this.playing ? 1 + p.tension * 9 : 2) - this.modes) * damp(10, dt);
    this.flash *= Math.exp(-dt * 6);
    (u.uA.value as THREE.Vector3).copy(a.pos as THREE.Vector3); (u.uB.value as THREE.Vector3).copy(b.pos as THREE.Vector3);
    u.uAmp.value = this.amp; u.uModes.value = this.modes; u.uGlow.value = this.glow; u.uFade.value = f.fade;
    u.uWaveAmp.value = this.playing ? (0.26 + 0.14 * p.level) / (1 + p.tension * 1.6) : 0.05;
    u.uTension.value += ((this.playing ? p.tension : 0.2) - u.uTension.value) * damp(12, dt);
    u.uFm.value = this.playing ? p.fm : u.uFm.value * Math.exp(-dt * 4);
    u.uUnison.value += ((this.playing ? p.unison : 0.2) - u.uUnison.value) * damp(8, dt);
    u.uBright.value = p.brightness; u.uSag.value += ((this.playing ? 0.1 * (1 - p.tension) ** 3 : 0.03) - u.uSag.value) * damp(9, dt);
    this.histT += dt;
    if (this.histT > 0.028) {
      this.histT = 0;
      const la = this.histA.pop()!, lb = this.histB.pop()!;
      la.copy(a.pos as THREE.Vector3); lb.copy(b.pos as THREE.Vector3); this.histA.unshift(la); this.histB.unshift(lb);
    }
    if (this.playing) {
      this.sparkT += dt * (10 + 60 * p.level * (0.25 + p.tension));
      for (; this.sparkT > 1; this.sparkT--) {
        const i = Math.random() < 0.5 ? 0 : 1, e = this.ends[i], o = this.ends[1 - i];
        if (e.mode === 'hand') paint.sparks.emit(e.pos.x, e.pos.y, e.pos.z, (o.pos.x - e.pos.x) * 0.35 + rnd(0.7), rnd(0.8), rnd(0.7), 0.35 + Math.random() * 0.35, 0.022, heat(p.tension, this.mix));
      }
      this.ruler(f);
    }
    for (let i = 0; i < 2; i++) {
      const e = this.ends[i];
      if (e.mode === 'hand') paint.ret.add(e.pos, 0.15 + 0.02 * this.flash, heat(p.tension, this.mix), f.fade, p.tension, 0.6, 0.45);
      else paint.ret.add(e.mode === 'rest' ? e.rest : e.pos, 0.13 + 0.012 * Math.sin(f.time * 3), e.mode === 'anchor' ? AMBER : CYAN, 0.75 * f.fade, -1, 1, e.mode === 'anchor' ? 0.7 : 0.35);
    }
  }

  /** Every note of the scale as a tick on the stretch axis, so the hand can see where to go. */
  private ruler(f: MusicFrame): void {
    const [a, b] = this.ends, q = this.q, paint = f.paint, { key, scale } = f.ctx.settings;
    const flip = a.mode === 'anchor' || b.mode === 'hand';
    const from = flip ? a : b, to = flip ? b : a;
    let dx = to.s.x - from.s.x, dy = to.s.y - from.s.y;
    const dist = Math.max(1e-3, stageDistance(a.s.x, a.s.y, b.s.x, b.s.y, f.s));
    dx /= dist; dy /= dist;
    const wx = dx * f.s.width, wy = dy * f.s.height, wl = Math.hypot(wx, wy) || 1;
    let nx = -wy / wl, ny = wx / wl; if (ny < 0 || (Math.abs(ny) < 0.2 && nx > 0)) { nx = -nx; ny = -ny; }
    const alpha = f.fade * clamp(this.p.level * 1.4), n = scaleNotes(key, scale, this.notes), base = stretchBase(key);
    const at = (d: number) => {
      const z = from.pos.z + (to.pos.z - from.pos.z) * clamp(d / dist);
      return fromStage(from.s.x + dx * d, from.s.y + dy * d, z, f.s, q);
    };
    const off = 0.24; // the ruler floats beside the string, out of its glare
    at(STRETCH_MIN); const x0 = q.x + nx * off, y0 = q.y + ny * off, z0 = q.z;
    at(STRETCH_MAX); paint.line.add(x0, y0, z0, q.x + nx * off, q.y + ny * off, q.z, 0.018, DIM, 0.8 * alpha);
    const dense = n > 24;
    for (let i = 0; i < n; i++) {
      const m = this.notes[i], d = stretchDistance(m, key), on = Math.abs(m - this.midi) < 0.5, root = (m - base) % 12 === 0;
      at(d);
      if (Math.abs(q.x) > f.s.width * 0.98) continue;
      const near = Math.exp(-((d - dist) ** 2) / 0.012), len = on ? 0.09 + 0.05 * this.flash : root ? 0.07 : 0.035 + 0.02 * near;
      const c = on ? AMBER : root ? ICE : CYAN, al = alpha * (on ? 1 : (root ? 0.8 : 0.5) + 0.35 * near), bx = q.x + nx * off, by = q.y + ny * off;
      paint.line.add(bx - (on ? nx * off * 0.7 : 0), by - (on ? ny * off * 0.7 : 0), q.z, bx + nx * len, by + ny * len, q.z, on ? 0.034 : 0.018, c, al);
      if (!dense || root || on) paint.text.write(this.names[m], bx + nx * 0.15, by + ny * 0.15, q.z, (dense ? 0.08 : 0.095) * (on ? 1.5 : 1), c, al);
    }
    // The current note, large, above the middle of the string.
    at(dist / 2);
    const hz = Math.round(this.p.freq);
    if (hz !== this.hzKey) { this.hzKey = hz; this.hzLabel = `${hz} HZ`; }
    const y = q.y + 0.72;
    paint.text.write(this.label, q.x, y, q.z, 0.36 + 0.05 * this.flash, heat(this.p.tension, this.mix), alpha);
    paint.text.write(this.hzLabel, q.x, y - 0.2, q.z, 0.09, ICE, alpha * 0.7, 0, 0.12);
  }
  dispose(): void { this.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.mat.dispose(); }
}
