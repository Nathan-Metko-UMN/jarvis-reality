import * as THREE from 'three';
import type { FrameContext, HandState } from '../core/types';
import { NOTE_NAMES } from '../core/scales';
import { COMMON, FRAG_COMMON, HOLO_BLEND, type Uniforms } from './shared';

const TW = 512, TH = 288, COLS = 2, ROWS = 2;
/** x sign, y (fraction of half height), depth, scale; order = atlas tile */
const PLACES = [[-1, 0.60, 3.3, 0.9], [1, 0.60, 3.3, 0.9], [-1, -0.22, 7.2, 1.1], [1, -0.22, 7.2, 1.1]];

const VERT = /* glsl */`
${COMMON}
attribute vec4 aPlace; attribute float aTile;
varying vec2 vUv, vAt; varying float vD;
void main() {
  float d = aPlace.z, S = min(uHalf.x, uHalf.y) * .60 * aPlace.w;
  vec3 c = vec3(aPlace.x * (uHalf.x - S * .62), aPlace.y * uHalf.y + sin(uTime * .5 + aTile * 1.9) * .015, -d);
  float a = -aPlace.x * .60;                      // turned toward the middle of the room
  vec2 q = position.xy * vec2(S, S * ${(TH / TW).toFixed(4)});
  vec3 p = c + vec3(q.x * cos(a), q.y, -q.x * sin(a));
  vUv = position.xy + .5; vD = d;
  vAt = (vec2(mod(aTile, ${COLS}.), ${ROWS - 1}. - floor(aTile / ${COLS}.)) + vUv) / vec2(${COLS}., ${ROWS}.);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const FRAG = /* glsl */`
${FRAG_COMMON}
uniform sampler2D uAtlas;
varying vec2 vUv, vAt; varying float vD;
void main() {
  vec2 t = texture2D(uAtlas, vAt).rg;             // r = main ink, g = accent ink
  float m = morph(vD);
  vec3 c = mix(CYAN, vec3(.22, .16, 1.), m * .6), w = mix(AMBER, hot(vD), m);
  vec2 e = min(vUv, 1. - vUv) * vec2(1., ${(TH / TW).toFixed(4)});
  float sweep = pow(fract(vUv.y + uTime * .11), 24.) * .05;
  float body = .030 + sweep + .02 * exp(-min(e.x, e.y) * 40.);
  gl_FragColor = vec4(c * (body + t.r * .95) + w * t.g * 1.15, .30 * (1. - t.r));
}`;

const pad = (v: number, d = 1) => (v < 0 ? '-' : '+') + Math.abs(v).toFixed(d).padStart(d + 3, ' ');

/** Four small floating read-outs showing live values. One tile is redrawn at a time, a few times per second. */
export class DataPanels {
  readonly mesh: THREE.Mesh;
  private readonly g: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private next = 0;
  private wait = 0;
  private fps = 60;

  constructor(u: Uniforms) {
    const canvas = document.createElement('canvas');
    canvas.width = TW * COLS; canvas.height = TH * ROWS;
    this.g = canvas.getContext('2d', { alpha: false })!;
    this.g.fillRect(0, 0, canvas.width, canvas.height);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.anisotropy = 4;
    const quad = new THREE.PlaneGeometry(1, 1), geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index; geo.setAttribute('position', quad.getAttribute('position'));
    geo.setAttribute('aPlace', new THREE.InstancedBufferAttribute(new Float32Array(PLACES.flat()), 4));
    geo.setAttribute('aTile', new THREE.InstancedBufferAttribute(new Float32Array([0, 1, 2, 3]), 1));
    geo.instanceCount = PLACES.length;
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      ...HOLO_BLEND, uniforms: { ...u, uAtlas: { value: this.texture } }, vertexShader: VERT, fragmentShader: FRAG,
    }));
  }

  update(ctx: FrameContext, info: THREE.WebGLRenderer['info'], music: boolean): void {
    if (ctx.dt > 0) this.fps += (1 / ctx.dt - this.fps) * Math.min(1, ctx.dt * 2);
    this.wait -= ctx.dt;
    if (this.wait > 0) return;
    this.wait = 0.11;
    const tile = this.next; this.next = (tile + 1) % 4;
    const { head, hands } = ctx.tracking;
    if (tile === 0) this.draw(0, 'VIEWPOINT', head.present ? 'LOCK' : 'IDLE', [
      ['X', pad(head.eye.x * 10) + ' cm'], ['Y', pad(head.eye.y * 10) + ' cm'], ['Z', pad(head.eye.z * 10) + ' cm']], head.present);
    else if (tile === 1) this.draw(1, 'HANDS', String(+hands.left.present + +hands.right.present) + '/2', [
      ['L', this.hand(hands.left)], ['R', this.hand(hands.right)],
      ['SPAN', hands.left.present && hands.right.present
        ? (Math.hypot(hands.left.palm.x - hands.right.palm.x, hands.left.palm.y - hands.right.palm.y, hands.left.palm.z - hands.right.palm.z) * 10).toFixed(0) + ' cm' : '--']],
      hands.left.present || hands.right.present);
    else if (tile === 2) this.draw(2, 'RENDER', this.fps.toFixed(0) + ' FPS', [
      ['CALLS', String(info.render.calls)], ['TRIS', info.render.triangles.toLocaleString('en-US')], ['TEX', String(info.memory.textures)]], true);
    else if (music) this.draw(3, 'AUDIO', ctx.audio.level > 0.02 ? 'LIVE' : 'IDLE', [
      ['BPM', String(Math.round(ctx.settings.bpm))], ['KEY', NOTE_NAMES[ctx.settings.key % 12]], ['LEVEL', (ctx.audio.level * 100).toFixed(0) + ' %']], ctx.audio.level > 0.02);
    else this.draw(3, 'SPACE', 'READY', [
      ['W', (ctx.screen.width * 10).toFixed(1) + ' cm'], ['H', (ctx.screen.height * 10).toFixed(1) + ' cm'], ['PARALLAX', ctx.settings.parallax.toFixed(2)]], true);
  }

  private hand(h: HandState): string {
    return h.present ? `${pad(h.palm.z * 10, 0)}  ${h.gesture}` : '--';
  }

  private draw(tile: number, title: string, status: string, rows: [string, string][], active: boolean): void {
    const g = this.g, x = (tile % COLS) * TW, y = Math.floor(tile / COLS) * TH;
    const MAIN = '#f00', WARM = '#0f0', DIM = '#700';
    g.save();
    g.beginPath(); g.rect(x, y, TW, TH); g.clip();
    g.fillStyle = '#000'; g.fillRect(x, y, TW, TH);
    g.translate(x, y);
    // corner brackets
    g.strokeStyle = MAIN; g.lineWidth = 5; g.beginPath();
    for (const [cx, cy, sx, sy] of [[6, 6, 1, 1], [TW - 6, 6, -1, 1], [6, TH - 6, 1, -1], [TW - 6, TH - 6, -1, -1]]) {
      g.moveTo(cx + 34 * sx, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + 34 * sy);
    }
    g.stroke();
    g.textBaseline = 'middle';
    g.font = '600 34px "Bahnschrift", "Segoe UI", sans-serif';
    g.fillStyle = MAIN; g.textAlign = 'left'; g.fillText(title, 34, 46);
    g.fillStyle = active ? WARM : DIM; g.textAlign = 'right'; g.fillText(status, TW - 34, 46);
    g.fillStyle = DIM; g.fillRect(34, 76, TW - 68, 3);
    g.font = '400 40px "Bahnschrift", "Segoe UI", sans-serif';
    rows.forEach(([k, v], i) => {
      const ry = 118 + i * 58;
      g.fillStyle = '#a00'; g.textAlign = 'left'; g.fillText(k, 34, ry);
      g.fillStyle = MAIN; g.textAlign = 'right'; g.fillText(v, TW - 34, ry);
    });
    g.restore();
    this.texture.needsUpdate = true;
  }

  dispose(): void { this.texture.dispose(); }
}
