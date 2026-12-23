import * as THREE from 'three';
import type { AudioEngine } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { AMBER, AMBER_HEX, CYAN, GLOW, GLSL, ICE, OUT, mixRGB } from './gfx';
import { type MusicFrame, v3 } from './instrument';
import { ArmFxMachine, readArms } from './machines';

/** Arms up = riser, high-pass and reverb build; arms dropped = impact. Arms wide = width and space. */
export class ArmFx {
  readonly root = new THREE.Group();
  readonly machine = new ArmFxMachine();
  private readonly arms = { left: null as number | null, right: null as number | null, spread: 0 };
  /** FX values to go back to; captured when the first arm effect starts */
  private readonly base = { filter: 0.5, reverb: 0.2, width: 0.5, riser: 0 };
  private on = false; private amount = 0; private shock = 9; private power = 0; private pct = ''; private pctKey = -1; private spark = 0;
  private readonly mat: THREE.ShaderMaterial; private readonly mesh: THREE.Mesh;
  private readonly q = v3(); private readonly mix: [number, number, number] = [0, 0, 0];
  private readonly patch = { filter: 0.5, reverb: 0.2, width: 0.5, riser: 0 };

  constructor(uTime: { value: number }) {
    this.mat = new THREE.ShaderMaterial({
      ...GLOW, uniforms: { uTime, uBuild: { value: 0 }, uShock: { value: 9 }, uPower: { value: 0 }, uWide: { value: 0 }, uAspect: { value: 1.78 } },
      vertexShader: `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uTime, uBuild, uShock, uPower, uWide, uAspect; varying vec2 vP;
        void main() {
          vec2 p = vec2(vP.x * uAspect, vP.y); float r = length(p), a = atan(p.y, p.x), v = 0.; vec3 c = mix(CYAN, AMBER, uBuild);
          if (uBuild > .001) {
            // rings fall inward, faster and denser as the tension grows
            float k = fract(r * 2.2 + uTime * (.5 + 2.6 * uBuild));
            v += pow(k, 14.) * .55 * uBuild * smoothstep(.35, 1.4, r);
            float ray = pow(hash(floor(a * 30.) + floor(uTime * 12.) * 7.), 18.);
            v += ray * uBuild * uBuild * smoothstep(.6, 1.8, r) * .8;
            v += smoothstep(1.0, 2.0, r) * uBuild * .35;
          }
          v += smoothstep(1.35, 1.85, abs(p.x)) * uWide * .30;
          if (uShock < 2.) {
            float R = uShock * 3.2, d = r - R, e = exp(-uShock * 2.2) * uPower;
            v += (exp(-d * d * 180.) * 2.6 + exp(-abs(d) * 5.) * step(d, 0.) * .5) * e;
            v += exp(-pow(r - R * .72, 2.) * 260.) * e * 1.3;
            v += exp(-uShock * 11.) * uPower * .55;
            c = mix(ICE, AMBER, sat(uShock * 2.4));
          }
          gl_FragColor = vec4(c * v, 1.); ${OUT}
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 55; this.mesh.visible = false;
    this.root.add(this.mesh);
  }

  /** True while arms own the hands (a build-up is running): instruments keep their last values. */
  get building(): boolean { return this.machine.state === 'build'; }

  release(audio: AudioEngine): void {
    this.machine.reset(); this.amount = 0;
    if (this.on) { this.on = false; audio.setFx(this.base); }
  }

  update(f: MusicFrame, busy: boolean, skip: readonly boolean[]): void {
    const { audio, dt } = f, m = this.machine;
    if (f.ctx.settings.armFx) {
      readArms(f.ctx, skip[0], skip[1], this.arms);
      const e = m.update(dt, this.arms.left, this.arms.right, this.arms.spread, busy);
      if (e === 'drop') this.drop(f);
    } else if (m.state !== 'idle' || m.wide > 0) m.reset();

    const target = m.state === 'build' ? m.build : 0;
    this.amount += (target - this.amount) * damp(target > this.amount ? 14 : 7, dt);
    if (this.amount < 0.003) this.amount = 0;
    const active = this.amount > 0 || m.wide > 0;
    if (active && !this.on) { const x = audio.fx; this.base.filter = x.filter; this.base.reverb = x.reverb; this.base.width = x.width; this.base.riser = x.riser; this.on = true; }
    if (this.on) {
      const b = this.base, p = this.patch, a = this.amount;
      p.filter = lerp(b.filter, 0.86, a ** 0.8); p.riser = Math.max(b.riser, a);
      p.reverb = clamp(b.reverb + a * 0.55 + m.wide * 0.4); p.width = clamp(b.width + m.wide * 0.6);
      audio.setFx(active ? p : b);
      if (!active) this.on = false;
    }
    this.draw(f);
  }

  private drop(f: MusicFrame): void {
    const power = clamp(0.45 + this.machine.build * 1.1);
    this.amount = 0; // snap open rather than ease
    f.audio.setFx(this.base); f.audio.drop(power);
    this.shock = 0; this.power = power;
    this.q.x = 0; this.q.y = 0; this.q.z = -2;
    f.world.pulse(this.q, 1, AMBER_HEX);
    f.paint.sparks.burst(this.q, 420, 9, 1.4, 0.05, AMBER); f.paint.sparks.burst(this.q, 240, 6, 1.6, 0.04, ICE);
  }

  private draw(f: MusicFrame): void {
    const { paint, s, dt } = f, u = this.mat.uniforms, a = this.amount;
    this.shock += dt;
    u.uBuild.value = a; u.uShock.value = this.shock; u.uPower.value = this.power; u.uWide.value = this.machine.wide; u.uAspect.value = s.width / s.height;
    this.mesh.visible = a > 0 || this.machine.wide > 0 || this.shock < 2;
    this.mesh.position.set(0, 0, -1); this.mesh.scale.set(s.width * 0.75, s.height * 0.75, 1);
    if (a <= 0.01) return;
    const c = mixRGB(CYAN, AMBER, a, this.mix), k = Math.round(a * 100);
    if (k !== this.pctKey) { this.pctKey = k; this.pct = `${k}%`; }
    paint.text.write('BUILD', 0, s.height * 0.33, -0.8, 0.10, c, a * 3, 0, 0.5);
    paint.text.write(this.pct, 0, s.height * 0.22, -0.8, 0.26 + 0.12 * a, c, a * 3);
    this.spark += dt * 260 * a;
    for (; this.spark > 1; this.spark--) {
      const x = (Math.random() - 0.5) * s.width * 1.5, z = -Math.random() * 4;
      paint.sparks.emit(x, -s.height * 0.65, z, -x * 0.35, 2 + 5 * a, 0, 0.9, 0.03, c);
    }
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mat.dispose(); }
}
