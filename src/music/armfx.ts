import type { AudioEngine } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { type MusicFrame, Label } from './instrument';
import { ArmFxMachine, TopExit, readArms } from './machines';
import { toStage } from './mapping';
import { AMBER, CYAN, WHITE } from './paint';

/** Arms up = riser, high-pass and reverb build; arms dropped = impact. Arms wide = width and space. */
export class ArmFx {
  readonly machine = new ArmFxMachine();
  private readonly exits = [new TopExit(), new TopExit()] as const; private readonly at = { x: 0, y: 0 };
  private readonly arms = { left: null as number | null, right: null as number | null, spread: 0 };
  /** FX values to go back to; captured when the first arm effect starts */
  private readonly base = { filter: 0.5, reverb: 0.2, width: 0.5, riser: 0 };
  private readonly patch = { filter: 0.5, reverb: 0.2, width: 0.5, riser: 0 };
  private on = false; private amount = 0; private shown = 0;
  private readonly text = new Label(v => `Build-up ${v}%: drop your arms`);

  /** True while arms own the hands (a build-up is running): instruments keep their last values. */
  get building(): boolean { return this.machine.state === 'build'; }

  release(audio: AudioEngine): void {
    this.machine.reset(); this.exits[0].reset(); this.exits[1].reset(); this.amount = this.shown = 0;
    if (this.on) { this.on = false; audio.setFx(this.base); }
  }

  /** `skip`: that hand works a control. */
  update(f: MusicFrame, busy: boolean, skipL: boolean, skipR: boolean): void {
    const { audio, dt } = f, m = this.machine;
    if (f.ctx.settings.armFx) {
      readArms(f.ctx, skipL, skipR, this.arms);
      if (this.leftThroughTop(f, 0, skipL)) this.arms.left = 1;
      if (this.leftThroughTop(f, 1, skipR)) this.arms.right = 1;
      if (m.update(dt, this.arms.left, this.arms.right, this.arms.spread, busy) === 'drop') {
        this.amount = 0; // snap open rather than ease
        audio.setFx(this.base); audio.drop(clamp(0.45 + m.build * 1.1));
        for (let i = 0; i < 3; i++) f.paint.ripple(f.paint.w * (0.25 + 0.25 * i), f.paint.h * 0.5, 1);
      }
    } else if (m.state !== 'idle' || m.wide > 0) m.reset();

    const target = m.state === 'build' ? m.build : 0;
    this.amount += (target - this.amount) * damp(target > this.amount ? 14 : 7, dt);
    if (this.amount < 0.003) this.amount = 0;
    const active = this.amount > 0 || m.wide > 0;
    if (active && !this.on) { const x = audio.fx, b = this.base; b.filter = x.filter; b.reverb = x.reverb; b.width = x.width; b.riser = x.riser; this.on = true; }
    if (this.on) {
      const b = this.base, p = this.patch, a = this.amount;
      p.filter = lerp(b.filter, 0.86, a ** 0.8); p.riser = Math.max(b.riser, a);
      p.reverb = clamp(b.reverb + a * 0.55 + m.wide * 0.4); p.width = clamp(b.width + m.wide * 0.6);
      audio.setFx(active ? p : b);
      if (!active) this.on = false;
    }
    this.draw(f);
  }

  private leftThroughTop(f: MusicFrame, i: 0 | 1, skip: boolean): boolean {
    const { hands, arms } = f.ctx.tracking, h = i ? hands.right : hands.left, e = this.exits[i];
    if (skip) { e.reset(); return false; }
    toStage(h.palm, f.s, this.at);
    return e.update(f.dt, h.present, this.at.y, (i ? arms.right : arms.left).present ? (i ? this.arms.right : this.arms.left) : null);
  }

  /** One thin gauge near the top while the tension builds. */
  private draw(f: MusicFrame): void {
    const { paint } = f, u = paint.u, a = this.shown += ((this.building ? 1 : 0) - this.shown) * damp(10, f.dt);
    if (a < 0.02) return;
    const x = paint.w / 2 - 110 * u, y = paint.h * 0.15, w = 220 * u;
    paint.line(x, y, x + w, y, 1, WHITE, a * 0.4);
    paint.line(x, y, x + w * this.amount, y, 3, this.amount > 0.6 ? AMBER : CYAN, a);
    paint.text(this.text.set(Math.round(this.machine.build * 20) * 5), paint.w / 2, y + 20 * u, WHITE, a);
  }
}
