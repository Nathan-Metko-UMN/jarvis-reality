import * as THREE from 'three';
import { ROOM_DEPTH } from '../core/projection';

export const CYAN = new THREE.Color(0x35e0ff);
export const AMBER = new THREE.Color(0xffb347);
export const MAGENTA = new THREE.Color(0xff2fb4);
export const BANDS = 64;
export const SCOPE = 256;

function dataTexture(n: number): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(n), n, 1, THREE.RedFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** One uniform set shared by reference between all room materials: written once per frame. */
export function createUniforms() {
  return {
    uTime: { value: 0 },
    /** 0 workspace .. 1 music; shaders turn it into a sweep from the back wall to the glass */
    uMusic: { value: 0 },
    uHalf: { value: new THREE.Vector2(1.66, 0.93) },
    uEye: { value: new THREE.Vector3(0, 0, 6) },
    uBass: { value: 0 }, uMid: { value: 0 }, uTreble: { value: 0 }, uLevel: { value: 0 },
    /** jumps to 1 on a beat and decays */
    uBeat: { value: 0 },
    /** depth (0..ROOM_DEPTH) and strength of four pulses travelling toward the glass */
    uWaveD: { value: new THREE.Vector4(-9, -9, -9, -9) },
    uWaveA: { value: new THREE.Vector4(0, 0, 0, 0) },
    uBands: { value: dataTexture(BANDS) },
    uScope: { value: dataTexture(SCOPE) },
    /** device pixels per world unit on the glass */
    uPx: { value: 578 },
    uFlow: { value: 0 },
  };
}
export type Uniforms = ReturnType<typeof createUniforms>;

/** The tone mapper pulls saturated light toward white, so shaders emit a deeper hue than the colour that should show up. */
const deep = (c: THREE.Color, k: number) => {
  const l = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722, d = c.clone();
  d.r = Math.max(0, l + (c.r - l) * k); d.g = Math.max(0, l + (c.g - l) * k); d.b = Math.max(0, l + (c.b - l) * k);
  return d;
};
export const CYAN_LIGHT = deep(CYAN, 1.5), AMBER_LIGHT = deep(AMBER, 1.35), MAGENTA_LIGHT = deep(MAGENTA, 1.2);

const v3 = (c: THREE.Color) => `vec3(${c.r.toFixed(4)},${c.g.toFixed(4)},${c.b.toFixed(4)})`;

export const COMMON = /* glsl */`
#define DEPTH ${ROOM_DEPTH.toFixed(1)}
#define CYAN ${v3(CYAN_LIGHT)}
#define AMBER ${v3(AMBER_LIGHT)}
#define MAGENTA ${v3(MAGENTA_LIGHT)}
#define TAU 6.2831853
uniform float uTime, uMusic, uBass, uMid, uTreble, uLevel, uBeat, uPx, uFlow;
uniform vec2 uHalf;
uniform vec3 uEye;
uniform vec4 uWaveD, uWaveA;
uniform sampler2D uBands, uScope;
float sat(float x) { return clamp(x, 0., 1.); }
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float hash2(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
/** music amount at depth d: the change sweeps from the back wall toward the viewer */
float morph(float d) { return smoothstep(0., 1., uMusic * 2. - (1. - sat(d / DEPTH))); }
float band(float x) { return texture2D(uBands, vec2(x, .5)).r; }
/** beat pulses: a crisp leading edge and a tail behind it (deeper in the room) */
float waves(float d) {
  vec4 b = vec4(d) - uWaveD;
  vec4 w = step(0., b) * exp(-b * 1.7) + exp(-b * b * 40.);
  return dot(w, uWaveA);
}
vec3 hot(float d) { return mix(MAGENTA, AMBER, .5 + .5 * sin(d * .55 - uTime * .35)); }
`;

/** COMMON plus anti-aliased line helpers, which need derivatives and so only exist in fragment shaders. */
export const FRAG_COMMON = COMMON + /* glsl */`
/** Line at distance 0. w = half width, f = size of a pixel, same unit as d; never thinner than a pixel. */
float strokeF(float d, float w, float f) {
  float ww = max(w, f * .55);
  return (1. - smoothstep(ww - f * .5, ww + f * .5, d)) * min(1., w / ww * 1.35);
}
/** repeating grid line at every integer of x; fades to its average once cells get smaller than ~3 px */
float gridLine(float x, float w) {
  float f = fwidth(x) + 1e-6;
  float l = strokeF(abs(fract(x - .5) - .5), w, f);
  return mix(l, 0., smoothstep(.2, .55, f));
}
`;

/** Premultiplied-alpha "hologram" blending: adds light, alpha > 0 also hides a little of what is behind. */
export const HOLO_BLEND: Partial<THREE.ShaderMaterialParameters> = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
};
