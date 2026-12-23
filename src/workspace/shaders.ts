import { AdditiveBlending, Color, DoubleSide, type Material, MeshBasicMaterial, ShaderMaterial, type WebGLProgramParametersWithUniforms } from 'three';
import { EXPLODE_RANGE } from './build';

export const CYAN = new Color(0x35e0ff);
export const AMBER = new Color(0xffb347);

/** One set per model, shared by reference between all its materials. */
export interface ModelUniforms {
  jvTime: { value: number };
  jvExplode: { value: number };
  /** world scale of the model, to size explode offsets on scaled child nodes */
  jvScale: { value: number };
  /** world height of the materialise front; everything above is squashed onto it */
  jvReveal: { value: number };
  jvRevealOn: { value: number };
  /** 0 idle .. 1 hovered .. held */
  jvGlow: { value: number };
  jvPulse: { value: number };
  /** depth of the model centre and its radius, for fading far lines */
  jvDepth: { value: { x: number; y: number } };
}
export const createModelUniforms = (): ModelUniforms => ({
  jvTime: { value: 0 }, jvExplode: { value: 0 }, jvScale: { value: 1 }, jvReveal: { value: 1e5 }, jvRevealOn: { value: 0 },
  jvGlow: { value: 0 }, jvPulse: { value: 1 }, jvDepth: { value: { x: 0, y: 1 } },
});

const VERT_PARS = /* glsl */`
attribute vec3 aExplode;
uniform float jvExplode, jvScale, jvReveal;
varying vec3 vJvW;`;
// Vertices above the front are flattened onto it instead of being discarded: no holes, and early depth testing stays on.
const VERT_PROJECT = /* glsl */`
transformed += aExplode * (${EXPLODE_RANGE.toFixed(1)} * jvExplode * jvScale / max(1e-9, length(modelMatrix[0].xyz)));
vec4 jvWorld = modelMatrix * vec4(transformed, 1.);
jvWorld.y = min(jvWorld.y, jvReveal);
vJvW = jvWorld.xyz;
vec4 mvPosition = viewMatrix * jvWorld;
gl_Position = projectionMatrix * mvPosition;`;
const FRAG_PARS = /* glsl */`
uniform float jvTime, jvReveal, jvRevealOn, jvGlow, jvPulse;
varying vec3 vJvW;
#define JV_CYAN vec3(${CYAN.r.toFixed(4)}, ${CYAN.g.toFixed(4)}, ${CYAN.b.toFixed(4)})
vec3 jvFront(vec3 c) {
  float d = max(0., jvReveal - vJvW.y);
  float mesh = step(.72, fract((vJvW.x + vJvW.z) * 16.)) + step(.72, fract((vJvW.x - vJvW.z) * 16.));
  vec3 lid = JV_CYAN * (.35 + .9 * min(1., mesh)) * exp(-d * 70.);
  return mix(c, lid + JV_CYAN * exp(-d * 9.) * .7 + c * (1. - exp(-d * 70.)), jvRevealOn);
}`;

/** Teach a stock material to explode, materialise and glow. Compiled programs are shared between all models. */
export function patchMaterial<T extends Material>(m: T, u: ModelUniforms): T {
  const basic = (m as unknown as MeshBasicMaterial).isMeshBasicMaterial === true;
  const pulse = m.userData.pulse === true;
  m.onBeforeCompile = (s: WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', VERT_PROJECT);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${pulse ? '\ntotalEmissiveRadiance *= jvPulse;' : ''}`)
      .replace('#include <opaque_fragment>', basic ? /* glsl */`
#include <opaque_fragment>
gl_FragColor.rgb = jvFront(gl_FragColor.rgb * (1. + .35 * jvGlow));` : /* glsl */`
#include <opaque_fragment>
// Only things that glow may bloom: roll reflected light off below white, or every pale CAD part becomes a lamp.
vec3 jvLit = max(vec3(0.), outgoingLight - totalEmissiveRadiance);
float jvMax = max(jvLit.r, max(jvLit.g, jvLit.b));
if (jvMax > .5) gl_FragColor.rgb = jvLit * ((.5 + .42 * (1. - exp((.5 - jvMax) / .42))) / jvMax) + totalEmissiveRadiance;
float jvRim = pow(1. - saturate(abs(dot(normal, normalize(vViewPosition)))), 3.);
gl_FragColor.rgb = jvFront(gl_FragColor.rgb + JV_CYAN * jvRim * (.10 + .75 * jvGlow) + JV_CYAN * .02 * jvGlow);`);
  };
  m.customProgramCacheKey = () => `jv${basic ? 'b' : 's'}${pulse ? 'p' : ''}`;
  return m;
}

const HOLO_VERT = /* glsl */`
#include <common>
#include <uv_pars_vertex>
#include <color_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
${VERT_PARS}
varying vec3 vN, vV;
void main() {
  #include <morphinstance_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  ${VERT_PROJECT}
  vN = transformedNormal; vV = -mvPosition.xyz;
}`;

const HOLO_FRAG = /* glsl */`
#include <common>
${FRAG_PARS}
varying vec3 vN, vV;
void main() {
  vec3 n = normalize(vN), v = normalize(vV);
  if (!gl_FrontFacing) n = -n;
  float nv = saturate(dot(n, v));
  // enough shading to read the form, most of the light in the silhouette
  float form = saturate(dot(n, normalize(vec3(-.45, .75, .5))));
  float rim = pow(1. - nv, 2.4);
  float f = fwidth(vJvW.y) * 34.;
  float fine = mix(.5 + .5 * sin(vJvW.y * 34. * TAU_ + jvTime * 1.5), .5, smoothstep(.25, .6, f));
  float sweep = pow(fract(vJvW.y * .32 - jvTime * .16), 26.);
  float a = .035 + .17 * form * form + .95 * rim;
  a *= .62 + .38 * fine;
  a += sweep * (.10 + .30 * rim);
  a *= 1. + .55 * jvGlow;
  vec3 col = mix(JV_CYAN, vec3(.75, .97, 1.), rim * .35) * a;
  gl_FragColor = vec4(jvFront(col), 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`.replace(/TAU_/g, '6.2831853');

const LINE_VERT = /* glsl */`
#include <common>
${VERT_PARS}
uniform vec2 jvDepth;
varying float vFade;
void main() {
  vec3 transformed = position;
  ${VERT_PROJECT}
  // far side dimmer, so a see-through frame still reads as a solid
  vFade = mix(.22, 1., smoothstep(-1., .7, (vJvW.z - jvDepth.x) / jvDepth.y));
}`;
const LINE_FRAG = /* glsl */`
#include <common>
${FRAG_PARS}
uniform float uGain;
varying float vFade;
void main() {
  float sweep = pow(fract(vJvW.y * .32 - jvTime * .16), 26.);
  gl_FragColor = vec4(jvFront(JV_CYAN * uGain * vFade * (1. + .6 * jvGlow + 1.2 * sweep)), 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const additive = { transparent: true, depthWrite: false, blending: AdditiveBlending } as const;

export const hologramMaterial = (u: ModelUniforms) =>
  new ShaderMaterial({ uniforms: { ...u } as any, vertexShader: HOLO_VERT, fragmentShader: HOLO_FRAG, side: DoubleSide, ...additive });

export const lineMaterial = (u: ModelUniforms, gain: number) =>
  new ShaderMaterial({ uniforms: { ...u, uGain: { value: gain } } as any, vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, ...additive });

/**
 * Drawn before the additive hologram: its depth leaves only the nearest surface visible instead of a sum of all of them,
 * and its dark tint separates the hologram from whatever is behind it.
 */
export function depthMaterial(u: ModelUniforms): MeshBasicMaterial {
  const m = patchMaterial(new MeshBasicMaterial({ color: 0x010a12, transparent: true, opacity: 0.6, depthWrite: true, side: DoubleSide, fog: false, toneMapped: false }), u);
  m.forceSinglePass = true; // back and front faces in two draws would only transform every vertex twice: the depth decides
  m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1;
  return m;
}
