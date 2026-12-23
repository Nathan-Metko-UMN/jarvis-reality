import {
  type BufferGeometry, BoxGeometry, BufferAttribute, CapsuleGeometry, Color, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, IcosahedronGeometry, LatheGeometry, type Material, Mesh,
  MeshPhysicalMaterial, MeshStandardMaterial, type Object3D, Path, Shape, SphereGeometry, TorusGeometry, TubeGeometry, Vector2, Vector3, CatmullRomCurve3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Spin } from './build';

export type SampleKind = 'reactor' | 'gear' | 'drone' | 'cube';
export const SAMPLE_NAMES: Record<SampleKind, string> = { reactor: 'Arc Reactor', gear: 'Planetary Gearbox', drone: 'Recon Drone', cube: 'Puzzle Cube' };

/** Flattering first look, as x/y/z angles. */
export const SAMPLE_TILT: Record<SampleKind, [number, number, number]> = { reactor: [0.16, -0.34, 0], gear: [0.1, -0.42, 0], drone: [0.3, -0.6, 0], cube: [0.42, -0.62, 0] };

const TAU = Math.PI * 2;
const metal = (color: number, roughness = 0.32, metalness = 0.95) => new MeshStandardMaterial({ color, roughness, metalness });
const glow = (color: number, intensity: number, pulse = false) => {
  const m = new MeshStandardMaterial({ color: 0x04080a, emissive: color, emissiveIntensity: intensity, roughness: 0.5, metalness: 0 });
  m.userData.pulse = pulse; m.userData.keep = pulse;
  return m;
};
const glass = (color: number, opacity: number) =>
  // (one draw for both sides: there is nothing behind an open dome or a flat disc that could be sorted wrongly)
  new MeshPhysicalMaterial({ color, roughness: 0.06, metalness: 0, transparent: true, opacity, depthWrite: false, side: DoubleSide, forceSinglePass: true });

/** A named part; `explode` is its offset (in normalised units) when the model is pulled apart. */
function part(name: string, explode: [number, number, number], ...children: Object3D[]): Group {
  const g = new Group();
  g.name = name; g.userData.part = true; g.userData.explode = new Vector3(...explode);
  if (children.length) g.add(...children);
  return g;
}
const mesh = (g: BufferGeometry, m: Material) => new Mesh(g, m);
const spinning = <T extends Object3D>(o: T, axis: Spin['axis'], speed: number, step?: Spin['step']): T => { o.userData.spin = { axis, speed, step } satisfies Spin; return o; };

/** Solid of revolution about z from (radius, z) points; `crisp` repeats points so edges stay sharp. */
function lathe(points: [number, number][], seg = 96, crisp = true): BufferGeometry {
  if (!crisp) return new LatheGeometry(points.map(([r, z]) => new Vector2(r, z)), seg).rotateX(Math.PI / 2);
  // flat bands between points, smooth around the axis
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [r0, z0] = points[i], [r1, z1] = points[i + 1], l = Math.hypot(r1 - r0, z1 - z0);
    if (l < 1e-6) continue;
    const nr = (z1 - z0) / l, nz = -(r1 - r0) / l, b = pos.length / 3;
    for (let s = 0; s <= seg; s++) {
      const c = Math.cos((s / seg) * TAU), t = Math.sin((s / seg) * TAU);
      pos.push(r0 * c, r0 * t, z0, r1 * c, r1 * t, z1); nor.push(nr * c, nr * t, nz, nr * c, nr * t, nz);
      if (s < seg) { const k = b + s * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
    }
  }
  const g = new BoxGeometry(); // reuse a plain geometry shell
  g.clearGroups();
  g.deleteAttribute('uv');
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setIndex(idx);
  return g;
}
/** Ring with a rectangular, bevelled section. Profile runs counter-clockwise so normals point out. */
const ring = (r0: number, r1: number, z0: number, z1: number, b = 0.015, seg = 96) =>
  lathe([[r0 + b, z0], [r1 - b, z0], [r1, z0 + b], [r1, z1 - b], [r1 - b, z1], [r0 + b, z1], [r0, z1 - b], [r0, z0 + b], [r0 + b, z0]], seg);
const disc = (r: number, z0: number, z1: number, b = 0.015, seg = 96) => lathe([[0, z0], [r - b, z0], [r, z0 + b], [r, z1 - b], [r - b, z1], [0, z1]], seg);

const around = (n: number, make: (i: number, angle: number) => Object3D, radius = 0) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU, o = make(i, a);
    o.position.x += Math.cos(a) * radius; o.position.y += Math.sin(a) * radius;
    o.rotation.z += a;
    return o;
  });

/** Annular sector as an extruded, bevelled block. */
function sector(r0: number, r1: number, half: number, depth: number, bevel = 0.01): BufferGeometry {
  const s = new Shape();
  s.absarc(0, 0, r1, -half, half, false);
  s.absarc(0, 0, r0, half * 0.94, -half * 0.94, true);
  return new ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 14 }).translate(0, 0, -depth / 2);
}

// ───────────── arc reactor ─────────────

function reactor(): Group {
  const dark = metal(0x1b232b, 0.42), steel = metal(0x9fb2c0, 0.26), bright = metal(0xdfe9f0, 0.16), copper = metal(0xd9824a, 0.3), gold = metal(0xe2b25c, 0.28), black = metal(0x0b0f13, 0.55, 0.6);
  const cyan = glow(0x1fcfff, 1.5, true), plasma = glow(0x12a8ff, 1.9, true), white = glow(0x8feaff, 2.1, true), amber = glow(0xffb347, 1.2);
  const g = new Group();

  g.add(part('Back plate', [0, 0, -1.25],
    mesh(disc(1.06, -0.3, -0.22, 0.02), dark),
    mesh(ring(0.86, 1.0, -0.225, -0.2, 0.008), steel),
    ...around(12, () => mesh(new CylinderGeometry(0.03, 0.03, 0.04, 6).rotateX(Math.PI / 2).translate(0, 0, -0.2), bright), 0.93),
    ...around(24, () => mesh(new BoxGeometry(0.34, 0.012, 0.02).translate(0.55, 0, -0.215), steel))));

  g.add(part('Housing', [0, 0, -0.62],
    mesh(ring(1.0, 1.16, -0.26, 0.14, 0.03), steel),
    mesh(ring(1.158, 1.185, -0.1, -0.02, 0.008), dark),
    ...around(36, () => mesh(new BoxGeometry(0.035, 0.05, 0.18).translate(1.165, 0, -0.06), dark)),
    ...around(3, () => mesh(new BoxGeometry(0.12, 0.26, 0.24).translate(1.2, 0, -0.06), dark)),
    ...around(3, () => mesh(new BoxGeometry(0.02, 0.16, 0.035).translate(1.262, 0, -0.06), amber))));

  g.add(part('Plasma ring', [0, 0, -0.3], mesh(ring(0.64, 0.96, -0.17, -0.1, 0.02), plasma)));

  const coils = 10;
  for (let i = 0; i < coils; i++) {
    const a = ((i + 0.5) / coils) * TAU, dir: [number, number, number] = [Math.cos(a) * 0.72, Math.sin(a) * 0.72, 0.12];
    const c = part(`Coil ${i + 1}`, dir, mesh(sector(0.655, 0.955, 0.2, 0.15), black));
    for (let w = 0; w < 7; w++) {
      const wire = mesh(sector(0.635, 0.975, 0.012, 0.2, 0.012), copper);
      wire.rotation.z = (w - 3) * 0.048;
      c.add(wire);
    }
    for (const s of [-1, 1]) { const cap = mesh(sector(0.62, 0.99, 0.014, 0.23, 0.01), steel); cap.rotation.z = s * 0.185; c.add(cap); }
    c.rotation.z = a;
    g.add(c);
  }

  g.add(part('Inner ring', [0, 0, 0.3],
    mesh(ring(0.52, 0.625, -0.16, 0.13, 0.02), steel),
    mesh(ring(0.548, 0.597, 0.125, 0.14, 0.004), dark),
    ...around(48, () => mesh(new BoxGeometry(0.04, 0.012, 0.02).translate(0.572, 0, 0.135), cyan))));

  const rotor = spinning(new Group(), 'z', 0.35);
  rotor.add(part('Rotor', [0, 0, 0.62],
    mesh(ring(0.435, 0.485, -0.02, 0.05, 0.012), gold),
    ...around(6, () => mesh(sector(0.4, 0.5, 0.17, 0.045, 0.008).translate(0, 0, 0.03), dark)),
    ...around(6, (i) => { const m = mesh(sector(0.425, 0.475, 0.1, 0.02, 0.004).translate(0, 0, 0.068), i % 3 ? cyan : amber); return m; })));
  g.add(rotor);

  // triangular focus frame, a nod to the classic
  const tri = (r: number) => { const s = new Shape(), p = new Path(); for (const [o, k] of [[s, r], [p, r * 0.8]] as const) { for (let i = 0; i <= 3; i++) { const a = -Math.PI / 2 + (i / 3) * TAU; if (i) o.lineTo(Math.cos(a) * k, Math.sin(a) * k); else o.moveTo(Math.cos(a) * k, Math.sin(a) * k); } } s.holes.push(p); return s; };
  g.add(part('Focus frame', [0, 0, 1.0],
    mesh(new ExtrudeGeometry(tri(0.43), { depth: 0.035, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 2 }).translate(0, 0, 0.085), bright),
    ...around(3, () => mesh(new CylinderGeometry(0.028, 0.028, 0.06, 20).rotateX(Math.PI / 2).translate(0, 0.355, 0.11), gold)).map((o) => { o.rotation.z += Math.PI / 3 + Math.PI / 6; return o; })));

  g.add(part('Core', [0, 0, -0.1],
    mesh(disc(0.36, -0.1, -0.05, 0.015, 64), white),
    mesh(ring(0.36, 0.42, -0.14, 0.02, 0.015, 64), steel),
    mesh(new SphereGeometry(0.2, 40, 20, 0, TAU, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(1, 1, 0.55).translate(0, 0, -0.05), white)));
  g.add(part('Lens', [0, 0, 0.8], mesh(new SphereGeometry(0.4, 48, 16, 0, TAU, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(1, 1, 0.3).translate(0, 0, 0.02), glass(0x9fefff, 0.16))));

  g.add(part('Front bezel', [0, 0, 1.3],
    mesh(ring(0.985, 1.1, 0.13, 0.2, 0.02), bright),
    ...around(9, () => mesh(new CylinderGeometry(0.022, 0.022, 0.03, 6).rotateX(Math.PI / 2).translate(0, 0, 0.205), dark), 1.043),
    ...around(3, () => mesh(new BoxGeometry(0.4, 0.035, 0.03).translate(0.8, 0, 0.16), steel))));
  g.traverse((o) => { if (o.name === 'Front bezel') o.rotation.z = Math.PI / 2; });
  return g;
}

// ───────────── planetary gearbox ─────────────

/** Involute-like spur gear outline. Tooth 0 is centred on +x. */
function gearShape(teeth: number, module: number, internal = false): Shape | Path {
  const pitch = (teeth * module) / 2, add = module * (internal ? 0.85 : 0.95), ded = module * (internal ? 1.05 : 1.15);
  const inner = internal ? pitch - add : pitch - ded, outer = internal ? pitch + ded : pitch + add;
  const s = internal ? new Path() : new Shape(), step = TAU / teeth;
  // Half angle at the inner, pitch and outer radius, with a little backlash. For a ring gear this is the gap between teeth.
  const root = step * (internal ? 0.4 : 0.36), mid = step * (internal ? 0.268 : 0.235), tip = step * (internal ? 0.14 : 0.11);
  const at = (r: number, a: number, first = false) => { const x = Math.cos(a) * r, y = Math.sin(a) * r; if (first) s.moveTo(x, y); else s.lineTo(x, y); };
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    at(inner, a - root, i === 0); at((inner + pitch) / 2, a - ((root + mid) / 2) * 0.97); at(pitch, a - mid); at((pitch + outer) / 2, a - (mid + tip) / 2 * 1.04); at(outer, a - tip);
    at(outer, a); at(outer, a + tip); at((pitch + outer) / 2, a + (mid + tip) / 2 * 1.04); at(pitch, a + mid); at((inner + pitch) / 2, a + ((root + mid) / 2) * 0.97); at(inner, a + root);
  }
  s.closePath();
  return s;
}
const circle = (r: number, x = 0, y = 0) => { const p = new Path(); p.absarc(x, y, r, 0, TAU, true); return p; };
const slab = (s: Shape, z0: number, z1: number, bevel = 0.012, curveSegments = 40) =>
  new ExtrudeGeometry(s, { depth: z1 - z0 - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments }).translate(0, 0, z0 + bevel);

function gearbox(): Group {
  const S = 18, P = 15, R = 48, m = 0.043, orbit = ((S + P) * m) / 2;
  const steel = metal(0x93a5b2, 0.36), dark = metal(0x222b34, 0.45), brass = metal(0xc98f3f, 0.36), bright = metal(0xc9d6df, 0.26), blue = metal(0x2f6f9c, 0.34, 0.85);
  const cyan = glow(0x35e0ff, 1.2), amber = glow(0xffb347, 1.2);
  const g = new Group(), w = 0.55; // sun speed, rad/s
  const carrierSpeed = (w * S) / (S + R), planetSpeed = -((w - carrierSpeed) * S) / P;

  const rim = new Shape(); rim.absarc(0, 0, 1.17, 0, TAU, false); rim.holes.push(gearShape(R, m, true) as Path);
  g.add(part('Ring gear', [0, 0, 0],
    mesh(slab(rim, -0.13, 0.13, 0.014, 96), steel),
    mesh(ring(1.165, 1.2, -0.05, 0.05, 0.012, 128), dark),
    mesh(ring(1.196, 1.206, -0.014, 0.014, 0.004, 128), cyan),
    ...around(12, () => mesh(new CylinderGeometry(0.032, 0.032, 0.05, 6).rotateX(Math.PI / 2).translate(0, 0, 0.135), dark), 1.105)));

  const sun = spinning(new Group(), 'z', w), sunShape = gearShape(S, m) as Shape;
  sunShape.holes.push(circle(0.13));
  sun.add(part('Sun gear', [0, 0, 0.95],
    mesh(slab(sunShape, -0.15, 0.15), brass),
    mesh(ring(0.13, 0.215, 0.14, 0.19, 0.012, 48), bright),
    mesh(ring(0.222, 0.238, 0.15, 0.158, 0.003, 48), amber)));
  sun.add(part('Drive shaft', [0, 0, 1.45],
    mesh(disc(0.128, -0.34, 0.4, 0.02, 48), bright),
    mesh(ring(0.126, 0.137, 0.27, 0.3, 0.004, 48), amber),
    mesh(new BoxGeometry(0.05, 0.05, 0.16).translate(0.115, 0, 0.32), dark)));
  g.add(sun);

  const carrier = spinning(new Group(), 'z', carrierSpeed);
  const plate = new Shape(); plate.absarc(0, 0, orbit + 0.24, 0, TAU, false); plate.holes.push(circle(0.2));
  for (let i = 0; i < 3; i++) { const a = ((i + 0.5) / 3) * TAU; plate.holes.push(circle(0.17, Math.cos(a) * orbit * 0.92, Math.sin(a) * orbit * 0.92)); }
  carrier.add(part('Carrier', [0, 0, -0.75],
    mesh(slab(plate, -0.27, -0.19), blue),
    ...around(3, () => mesh(disc(0.085, -0.2, 0.2, 0.015, 32), bright), orbit),
    mesh(ring(orbit + 0.17, orbit + 0.185, -0.193, -0.184, 0.003, 96), cyan)));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU, planet = spinning(new Group(), 'z', planetSpeed);
    planet.position.set(Math.cos(a) * orbit, Math.sin(a) * orbit, 0);
    // a gap has to face the sun's tooth at angle a; (S·a) mod tooth gives how far that tooth is off
    planet.rotation.z = a + Math.PI + Math.PI / P + (S * a) / P;
    const shape = gearShape(P, m) as Shape;
    shape.holes.push(circle(0.1));
    for (let h = 0; h < 5; h++) { const b = (h / 5) * TAU; shape.holes.push(circle(0.042, Math.cos(b) * 0.185, Math.sin(b) * 0.185)); }
    planet.add(part(`Planet ${i + 1}`, [0, 0, 0.45],
      mesh(slab(shape, -0.12, 0.12), steel),
      mesh(ring(0.092, 0.135, 0.11, 0.145, 0.008, 32), brass)));
    carrier.add(planet);
  }
  g.add(carrier);

  const back = new Shape(); back.absarc(0, 0, 1.17, 0, TAU, false); back.holes.push(circle(0.16));
  g.add(part('Back cover', [0, 0, -1.4],
    mesh(slab(back, -0.4, -0.31, 0.02, 96), dark),
    mesh(ring(0.16, 0.3, -0.46, -0.4, 0.015, 48), steel),
    ...around(24, () => mesh(new BoxGeometry(0.5, 0.02, 0.02).translate(0.78, 0, -0.405), steel)),
    ...around(12, () => mesh(new CylinderGeometry(0.045, 0.045, 0.19, 20).rotateX(Math.PI / 2).translate(0, 0, -0.22), dark), 1.105)));
  return g;
}

// ───────────── drone ─────────────

function blade(len: number): BufferGeometry {
  // twisted, tapered airfoil
  const n = 14, pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, x = 0.04 + t * len, chord = 0.075 * Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.83)) ** 0.7 + 0.008, tw = 0.52 * (1 - t * 0.75), c = Math.cos(tw), s = Math.sin(tw);
    const section: [number, number][] = [[-0.5, 0], [-0.1, 0.09], [0.5, 0], [-0.1, -0.05]];
    for (const [u, v] of section) pos.push(x, (u * s + v * c) * chord, (u * c - v * s) * chord);
    if (i < n) for (let k = 0; k < 4; k++) { const a = i * 4 + k, b = i * 4 + ((k + 1) % 4); idx.push(a, b, a + 4, b, b + 4, a + 4); }
  }
  const e = n * 4; idx.push(e, e + 1, e + 2, e, e + 2, e + 3);
  const g = new BoxGeometry(); g.clearGroups(); g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function drone(): Group {
  const shell = metal(0x2a3642, 0.36, 0.7), carbon = metal(0x10161b, 0.5, 0.55), steel = metal(0xb4c3ce, 0.24), light = metal(0xd8e2ea, 0.3, 0.6), lens = metal(0x0a1a2a, 0.05, 0.9);
  const cyan = glow(0x35e0ff, 2.8), amber = glow(0xffb347, 2.8), prop = metal(0x3d4c59, 0.35, 0.6);
  prop.side = DoubleSide;
  const blur = glass(0x35e0ff, 0.045);
  blur.userData.fx = true;
  const g = new Group();

  const body = mesh(new SphereGeometry(0.36, 48, 28).scale(1, 0.4, 1.35), shell);
  g.add(part('Fuselage', [0, 0, 0], body,
    mesh(new TorusGeometry(0.363, 0.011, 10, 72).rotateX(Math.PI / 2).scale(1, 1, 1.35), cyan),
    mesh(new RoundedBoxGeometry(0.3, 0.1, 0.62, 4, 0.045).translate(0, -0.1, 0), carbon),
    ...[-1, 1].flatMap((s) => [0, 1, 2, 3].map((i) => mesh(new BoxGeometry(0.018, 0.022, 0.05).translate(s * 0.318, 0.052, -0.16 + i * 0.08), carbon)))));
  g.add(part('Canopy', [0, 0.62, 0],
    mesh(new SphereGeometry(0.25, 40, 16, 0, TAU, 0, Math.PI / 2).scale(1, 0.62, 1.42).translate(0, 0.075, 0.02), light),
    mesh(new RoundedBoxGeometry(0.045, 0.02, 0.44, 3, 0.009).translate(0, 0.232, 0.02), cyan)));
  g.add(part('Battery', [0, -0.55, -0.12],
    mesh(new RoundedBoxGeometry(0.22, 0.09, 0.42, 4, 0.025).translate(0, -0.185, -0.06), light),
    ...[0, 1, 2, 3].map((i) => mesh(new BoxGeometry(0.02, 0.012, 0.03).translate(-0.06 + i * 0.04, -0.19, -0.275), i < 3 ? cyan : amber))));

  const arms: [number, number][] = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
  arms.forEach(([sx, sz], i) => {
    const tip = new Vector3(sx * 0.86, 0.1, sz * 0.78), from = new Vector3(sx * 0.2, 0.0, sz * 0.27);
    const curve = new CatmullRomCurve3([from, from.clone().lerp(tip, 0.45).add(new Vector3(0, 0.045, 0)), tip]);
    const out: [number, number, number] = [sx * 0.42, 0.05, sz * 0.38];
    g.add(part(`Arm ${i + 1}`, out,
      mesh(new TubeGeometry(curve, 24, 0.045, 14), carbon),
      mesh(new CapsuleGeometry(0.052, 0.06, 6, 16).rotateZ(Math.PI / 2).translate(from.x + sx * 0.05, from.y + 0.01, from.z + sz * 0.05), steel),
      mesh(new TubeGeometry(new CatmullRomCurve3([curve.getPoint(0.35).add(new Vector3(0, 0.046, 0)), curve.getPoint(0.6).add(new Vector3(0, 0.046, 0)), curve.getPoint(0.8).add(new Vector3(0, 0.046, 0))]), 12, 0.007, 6), sz > 0 ? cyan : amber)));
    g.add(part(`Motor ${i + 1}`, [sx * 0.5, 0.35, sz * 0.46],
      mesh(new CylinderGeometry(0.082, 0.092, 0.05, 36).translate(tip.x, tip.y - 0.01, tip.z), carbon),
      mesh(new CylinderGeometry(0.078, 0.078, 0.075, 36).translate(tip.x, tip.y + 0.055, tip.z), steel),
      ...Array.from({ length: 12 }, (_, k) => { const a = (k / 12) * TAU; return mesh(new BoxGeometry(0.012, 0.055, 0.02).rotateY(-a).translate(tip.x + Math.cos(a) * 0.078, tip.y + 0.055, tip.z + Math.sin(a) * 0.078), carbon); }),
      mesh(new SphereGeometry(0.03, 16, 12).translate(tip.x, tip.y - 0.05, tip.z), sz > 0 ? cyan : amber)));
    g.add(part(`Guard ${i + 1}`, [sx * 0.62, 0.12, sz * 0.58],
      mesh(new TorusGeometry(0.42, 0.014, 10, 80).rotateX(Math.PI / 2).translate(tip.x, tip.y + 0.12, tip.z), carbon),
      ...[0, 1, 2].map((k) => { const a = (k / 3) * TAU + Math.atan2(sz, sx); return mesh(new CylinderGeometry(0.008, 0.008, 0.34, 8).rotateZ(Math.PI / 2).translate(0.25, 0, 0).rotateY(-a).translate(tip.x, tip.y + 0.06, tip.z), carbon); }),
      ...[0, 1, 2].map((k) => { const a = (k / 3) * TAU + Math.atan2(sz, sx); return mesh(new CylinderGeometry(0.008, 0.008, 0.075, 8).translate(tip.x + Math.cos(a) * 0.42, tip.y + 0.088, tip.z + Math.sin(a) * 0.42), carbon); })));
    const spin = spinning(new Group(), 'y', (sx * sz > 0 ? 1 : -1) * 21);
    spin.position.set(tip.x, tip.y + 0.112, tip.z);
    const p = part(`Propeller ${i + 1}`, [0, 0.75, 0], mesh(new CylinderGeometry(0.026, 0.036, 0.045, 24), light));
    for (let b = 0; b < 3; b++) p.add(mesh(blade(0.35).rotateY((b / 3) * TAU), prop));
    // the blur you would see at speed
    p.add(mesh(ring(0.05, 0.385, -0.001, 0.001, 0.0005, 64).rotateX(Math.PI / 2), blur));
    spin.add(p);
    g.add(spin);
  });

  for (const s of [-1, 1]) g.add(part(s < 0 ? 'Left skid' : 'Right skid', [s * 0.42, -0.42, 0],
    mesh(new CapsuleGeometry(0.017, 0.72, 6, 12).rotateX(Math.PI / 2).translate(s * 0.3, -0.38, 0), carbon),
    ...[-1, 1].map((k) => mesh(new TubeGeometry(new CatmullRomCurve3([new Vector3(s * 0.15, -0.09, k * 0.2), new Vector3(s * 0.23, -0.22, k * 0.21), new Vector3(s * 0.3, -0.38, k * 0.23)]), 14, 0.013, 10), steel))));

  g.add(part('Gimbal camera', [0, -0.3, 0.6],
    mesh(new CylinderGeometry(0.05, 0.05, 0.06, 24).translate(0, -0.16, 0.36), steel),
    mesh(new RoundedBoxGeometry(0.2, 0.03, 0.06, 3, 0.012).translate(0, -0.185, 0.37), carbon),
    ...[-1, 1].map((s) => mesh(new RoundedBoxGeometry(0.022, 0.12, 0.05, 3, 0.01).translate(s * 0.096, -0.235, 0.38), carbon)),
    mesh(new SphereGeometry(0.082, 32, 24).translate(0, -0.25, 0.385), light),
    mesh(ring(0.034, 0.052, 0.45, 0.475, 0.004, 32).translate(0, -0.25, 0), carbon),
    mesh(new SphereGeometry(0.036, 24, 16).translate(0, -0.25, 0.442), lens),
    mesh(ring(0.053, 0.058, 0.455, 0.466, 0.002, 32).translate(0, -0.25, 0), cyan)));
  g.add(part('Antennas', [0, 0.3, -0.5],
    ...[-1, 1].map((s) => mesh(new CylinderGeometry(0.006, 0.009, 0.24, 8).translate(0, 0.12, 0).rotateZ(-s * 0.4).rotateX(-0.35).translate(s * 0.1, 0.1, -0.36), steel)),
    ...[-1, 1].map((s) => mesh(new SphereGeometry(0.014, 12, 10).translate(0, 0.24, 0).rotateZ(-s * 0.4).rotateX(-0.35).translate(s * 0.1, 0.1, -0.36), amber))));
  return g;
}

// ───────────── puzzle cube ─────────────

function sticker(size: number, r: number): BufferGeometry {
  const s = new Shape(), h = size / 2;
  s.moveTo(-h + r, -h); s.lineTo(h - r, -h); s.absarc(h - r, -h + r, r, -Math.PI / 2, 0); s.lineTo(h, h - r); s.absarc(h - r, h - r, r, 0, Math.PI / 2);
  s.lineTo(-h + r, h); s.absarc(-h + r, h - r, r, Math.PI / 2, Math.PI); s.lineTo(-h, -h + r); s.absarc(-h + r, -h + r, r, Math.PI, Math.PI * 1.5);
  return new ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2, curveSegments: 6 });
}

function cube(): Group {
  const body = metal(0x121a21, 0.3, 0.75), steel = metal(0xaebdc8, 0.22), core = glow(0x35e0ff, 2.2, true);
  // lit from within rather than painted, so it belongs in this room
  const face = (color: number, k = 0.6) => new MeshStandardMaterial({ color: new Color(color).multiplyScalar(0.22), emissive: color, emissiveIntensity: k, roughness: 0.25, metalness: 0.1 });
  const faces = [face(0xff8a1e), face(0xff2e55), face(0xc9f0ff, 0.6), face(0xffcf3a, 0.5), face(0x19b8ff), face(0x1fe0a0, 0.5)];
  const pitch = 0.62, size = 0.6, geo = new RoundedBoxGeometry(size, size, size, 4, 0.055), tile = sticker(0.47, 0.07);
  const turn: [number, number, number][] = [[0, Math.PI / 2, 0], [0, -Math.PI / 2, 0], [-Math.PI / 2, 0, 0], [Math.PI / 2, 0, 0], [0, 0, 0], [0, Math.PI, 0]];
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const g = new Group();
  for (let y = -1; y <= 1; y++) {
    const layer = spinning(new Group(), 'y', y === 0 ? -1 : 1, { period: 4.8, phase: (y + 1) * 1.6 });
    layer.name = `Layer ${y + 2}`;
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
      if (!x && !y && !z) continue;
      const c = part(`Cubie ${x + 2}${y + 2}${z + 2}`, [x * 0.55, y * 0.55, z * 0.55]), at = new Vector3(x, y, z).multiplyScalar(pitch);
      const b = mesh(geo, body); b.position.copy(at); c.add(b);
      dirs.forEach((d, i) => {
        if (d[0] * x + d[1] * y + d[2] * z !== 1) return;
        const s = mesh(tile, faces[i]);
        s.position.copy(at).add(new Vector3(...(d as [number, number, number])).multiplyScalar(size / 2 - 0.006)); s.rotation.set(...turn[i]);
        c.add(s);
      });
      layer.add(c);
    }
    g.add(layer);
  }
  const mech = part('Core', [0, 0, 0], mesh(new IcosahedronGeometry(0.17, 1), core));
  for (const d of dirs) {
    const rod = mesh(new CylinderGeometry(0.045, 0.045, 0.5, 16).translate(0, 0.25, 0), steel);
    rod.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(...(d as [number, number, number])));
    mech.add(rod);
  }
  g.add(mech);
  return g;
}

export function buildSample(kind: SampleKind): Object3D {
  switch (kind) {
    case 'reactor': return reactor();
    case 'gear': return gearbox();
    case 'drone': return drone();
    case 'cube': return cube();
  }
}
