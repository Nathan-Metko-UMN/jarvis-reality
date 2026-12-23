import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createAuto3d } from '../src/core/auto3d';
import { effectiveEye } from '../src/core/projection';
import { createSettings, DEFAULT_SETTINGS, screenInfo } from '../src/core/settings';
import { SCREEN } from './rig/app';
import { TrackingCore } from '../src/tracking/core';
import { follow } from './rig/head';
import { Rng } from './rig/rng';
import { CH, CW, face, FOV } from './rig/sensor';
const { parseEdid, parseRegistry, sizeOf } = createRequire(import.meta.url)('../electron/screenSize.cjs') as {
  parseEdid(b: Buffer): { name: string; w: number; h: number; inches: number } | null; parseRegistry(t: string): NonNullable<ReturnType<typeof parseEdid>>[]; sizeOf(d: object, k: object[]): number };

/** An EDID as monitors send it. */
function edid(o: { name?: string; w: number; h: number; mm?: [number, number]; cm?: [number, number] }) {
  const b = Buffer.alloc(128), [mw, mh] = o.mm ?? [0, 0]; Buffer.from('00ffffffffffff00', 'hex').copy(b); [b[21], b[22]] = o.cm ?? [0, 0];
  b.writeUInt16LE(14850, 54); b[56] = o.w & 255; b[58] = (o.w >> 8) << 4; b[59] = o.h & 255; b[61] = (o.h >> 8) << 4; b[66] = mw & 255; b[67] = mh & 255; b[68] = ((mw >> 8) << 4) | (mh >> 8);
  if (o.name) { b[75] = 0xfc; b.write(`${o.name}\n`.padEnd(13), 77, 'latin1'); }
  return b;
}
const display = (o: object) => ({ label: '', internal: false, size: { width: 1920, height: 1080 }, scaleFactor: 1, ...o });

describe('size of the screen, as Windows knows it', () => {
  const desk = edid({ name: 'DELL G2410', w: 1920, h: 1080, mm: [531, 298], cm: [53, 30] }), panel = edid({ w: 2880, h: 1800, mm: [302, 189], cm: [30, 19] });
  it('reads what monitors say', () => {
    expect(parseEdid(desk)).toEqual({ name: 'DELL G2410', w: 1920, h: 1080, inches: 24 }); expect(parseEdid(panel)).toEqual({ name: '', w: 2880, h: 1800, inches: 14 });
    expect(parseEdid(edid({ w: 1920, h: 1080, cm: [53, 30] }))!.inches).toBeCloseTo(24, 1);
    // Millimetres that do not fit the centimetres.
    expect(parseEdid(edid({ w: 1920, h: 1080, mm: [531, 298], cm: [34, 19] }))!.inches).toBeCloseTo(15.3, 1);
  });
  it('does not believe a television that sends its shape, or one that says nothing', () => {
    for (const o of [{ cm: [16, 9] }, { cm: [160, 90] }, { mm: [1600, 900], cm: [160, 90] }, { mm: [160, 90] }, {}, { cm: [0, 79] }] as { cm?: [number, number]; mm?: [number, number] }[]) expect(parseEdid(edid({ w: 1920, h: 1080, ...o }))!.inches).toBe(0);
    expect(parseEdid(Buffer.alloc(128))).toBeNull(); expect(parseEdid(Buffer.alloc(3))).toBeNull();
  });
  it('finds the right one among old ones', () => {
    const line = (b: Buffer) => `\r\nHKEY_LOCAL_MACHINE\\X\r\n    EDID    REG_BINARY    ${b.toString('hex').toUpperCase()}\r\n`, big = edid({ name: 'LG', w: 2560, h: 1440, mm: [697, 392], cm: [70, 39] });
    const known = parseRegistry([desk, panel, big, big].map(line).join('') + '\r\nEnd of search: 4 match(es) found.'); expect(known).toHaveLength(4);
    expect(sizeOf(display({ label: 'DELL G2410' }), known)).toBe(24); expect(sizeOf(display({ label: 'LG', size: { width: 2048, height: 1152 }, scaleFactor: 1.25 }), known)).toBeCloseTo(31.5, 1);
    const laptop = { internal: true, size: { width: 1440, height: 900 }, scaleFactor: 2 };
    expect(sizeOf(display(laptop), known)).toBe(14); expect(sizeOf(display({ ...laptop, label: 'Built-in' }), known)).toBe(14);
    expect(sizeOf(display({ ...laptop, size: { width: 900, height: 1440 } }), known)).toBe(14); // turned upright
    // Below its native resolution, with its timing only in an extension, and with a name that Electron does not pass on.
    expect(sizeOf(display({ ...laptop, size: { width: 1280, height: 800 }, scaleFactor: 1.5 }), known)).toBe(14); expect(sizeOf(display({ ...laptop, size: { width: 1280, height: 720 }, scaleFactor: 1.5 }), known)).toBe(0);
    const bare = edid({ w: 0, h: 0, cm: [31, 19] }); bare.fill(0, 54); expect(sizeOf(display(laptop), [known[0], parseEdid(bare)!])).toBeCloseTo(14.3, 1);
    expect(sizeOf(display(laptop), [known[0], { name: 'ATNA40', w: 2880, h: 1800, inches: 14 }])).toBe(14);
    // A named monitor nobody has heard of, and two panels that do not agree: rather nothing than a wrong size.
    expect(sizeOf(display({ label: 'Other' }), known)).toBe(0); expect(sizeOf(display(laptop), [...known, { name: '', w: 2880, h: 1800, inches: 16 }])).toBe(0); expect(sizeOf(display(laptop), [])).toBe(0);
  });
});

describe('the 3D view sets itself up', () => {
  const store = (v: object) => { let text = JSON.stringify(v); return { getItem: () => text, setItem: (_k: string, t: string) => { text = t; } }; };
  it('replaces what had to be set by hand before, and keeps what is known about the camera', () => {
    const s = createSettings(store({ cameraMirrored: true, parallax: 0.55, headFlip: true, centred: true, scaleLocked: false, screenInches: 17, cameraFov: 62, bpm: 90 })); createAuto3d(s, () => '');
    expect(s.value).toMatchObject({ auto3d: true, parallax: 1, headFlip: false, centred: true, cameraMirrored: true, screenInches: 17, cameraFov: 62, bpm: 90 }); expect('scaleLocked' in s.value).toBe(false);
  });
  it('follows the screen, and leaves everything alone when it is told to', () => {
    const s = createSettings(null), a = createAuto3d(s, () => '');
    a.screen(14, true); expect(s.value.screenInches).toBe(14); a.screen(24, false); a.screen(undefined, false); expect(s.value).toMatchObject({ screenInches: 24, sizeKnown: true });
    s.set({ parallax: 0.5, screenInches: 30 }); expect(s.value).toMatchObject({ parallax: 1, screenInches: 24 });
    s.set({ auto3d: false }); s.set({ parallax: 0.5, screenInches: 30 }); a.screen(14, true); expect(s.value).toMatchObject({ parallax: 0.5, screenInches: 30, sizeKnown: false });
    s.set({ auto3d: true }); expect(s.value).toMatchObject({ parallax: 1, screenInches: 14 });
    const again = createSettings(store({ ...DEFAULT_SETTINGS, auto3d: false, parallax: 0.5 })); createAuto3d(again, () => ''); expect(again.value.parallax).toBe(0.5);
  });
  it('does not keep the size of another screen, but one that was set by hand', () => {
    const s = createSettings(null), a = createAuto3d(s, () => '');
    a.screen(0, false); expect(s.value).toMatchObject({ screenInches: 24, sizeKnown: false }); a.screen(27, false); a.screen(0, true); expect(s.value).toMatchObject({ screenInches: 15, sizeKnown: false });
    s.set({ screenInches: 16 }); a.screen(0, true); expect(s.value.screenInches).toBe(16); a.screen(27, false); expect(s.value.screenInches).toBe(27);
    // Saved in an earlier session, on another screen.
    const next = createSettings(store({ ...DEFAULT_SETTINGS, screenInches: 27, sizeKnown: true })); createAuto3d(next, () => '').screen(0, true); expect(next.value.screenInches).toBe(15);
  });
  it('leaves an effect alone that was switched off', () => {
    const s = createSettings(store({ cameraMirrored: false, parallax: 0 })), a = createAuto3d(s, () => ''); a.screen(14, true); expect(s.value).toMatchObject({ auto3d: true, parallax: 0, screenInches: 14 }); s.set({ parallax: 0.3 }); expect(s.value.parallax).toBe(1);
  });
  it('knows that the view angle belongs to one camera', () => {
    let id = 'a'; const s = createSettings(null), a = createAuto3d(s, () => id);
    a.camera(); s.set({ cameraFov: 58 }); expect(s.value.scaleCamera).toBe('a'); a.camera(); expect(s.value.cameraFov).toBe(58);
    id = ''; a.camera(); id = 'b'; a.camera(); expect(s.value).toMatchObject({ scaleCamera: 'b', cameraFov: 70 }); id = 'a'; a.camera(); expect(s.value).toMatchObject({ scaleCamera: 'a', cameraFov: 58, cameraAngles: { a: 58 } });
    for (const bad of [null, [1], { a: 'x' }]) expect(createSettings(store({ cameraAngles: bad, bpm: 90 })).value).toMatchObject({ cameraAngles: {}, bpm: 90 });
    // Measured in an earlier version, which did not note the camera.
    const old = createSettings(store({ cameraMirrored: false, cameraFov: 62 })); id = 'c'; createAuto3d(old, () => id).camera(); expect(old.value).toMatchObject({ scaleCamera: 'c', cameraFov: 62 });
  });
  it('sees that the camera is on another screen, but not on a laptop or for somebody who sits a little to the side', () => {
    const at = (x: number, lid: boolean, inches = 24) => {
      const core = new TrackingCore(false), rng = new Rng(4); core.head.autoCenter = true; core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV }, screenInfo(inches, 1920, 1080, 1920, 1080, { left: 0, top: 0, lid }));
      for (let i = 0; i < 240; i++) { const now = (i * 1000) / 60; if (i % 2 === 0) core.pushFace(face(x, -0.1, 0.6, rng, 0), CW, CH, now); core.update(1 / 60, now); }
      return { aside: core.head.reading.aside, x: core.head.state.eye.x };
    };
    // A 24 inch screen is 53 cm wide.
    expect(at(0.2, false)).toMatchObject({ aside: false }); expect(at(0.2, false).x).toBeCloseTo(2, 0); expect(at(0.2, false, 14).aside).toBe(true); expect(at(0.2, true, 14).aside).toBe(false);
    for (const x of [-0.31, 0.31]) { const r = at(x, false); expect(r.aside).toBe(true); expect(Math.abs(r.x)).toBeLessThan(0.15); }
  });
  const sit = (o: { lid?: boolean; elsewhere?: boolean; auto3d?: boolean }, ...stays: [seconds: number, x: number | null, change?: { lid?: boolean }][]) => {
    const core = new TrackingCore(false), rng = new Rng(4), set = (c: object) => core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV, auto3d: o.auto3d ?? true }, screenInfo(24, 1920, 1080, 1920, 1080, { left: 0, top: 0, ...o, ...c }));
    core.head.autoCenter = true; set({}); let now = 0;
    for (const [seconds, x, change] of stays) { if (change) set(change); for (let i = 0; i < seconds * 60; i++) { now += 1000 / 60; if (x !== null && i % 2 === 0) core.pushFace(face(x, -0.1, 0.6, rng, 0), CW, CH, now); core.update(1 / 60, now); } }
    return { aside: core.head.reading.aside, x: core.head.state.eye.x };
  };
  it('gets out of a wrong verdict without R', () => {
    // Started the camera from beside the desk, then sat down.
    let r = sit({}, [25, 0.31], [7, 0]); expect(r.aside).toBe(false); expect(Math.abs(r.x)).toBeLessThan(0.15);
    // From the laptop to the monitor beside it, at once or after a while.
    for (const wait of [1, 30]) { r = sit({ lid: true }, [25, 0], [wait, 0, { lid: false }], [14, 0.5]); expect(r.aside).toBe(true); expect(Math.abs(r.x)).toBeLessThan(0.15); }
    // Leaning over for a few seconds is not another seat.
    r = sit({}, [25, 0], [6, 0.31]); expect(r.aside).toBe(false); expect(r.x).toBeCloseTo(3.1, 0);
  });
  it('believes a camera that says it is in the laptop, and somebody who sets it up by hand', () => {
    expect(sit({ elsewhere: true }, [4, 0.15]).aside).toBe(true); expect(Math.abs(sit({ elsewhere: true }, [4, 0.15]).x)).toBeLessThan(0.15);
    const r = sit({ auto3d: false }, [4, 0.31]); expect(r.aside).toBe(false); expect(r.x).toBeCloseTo(3.1, 0);
  });
});

describe('real scale', () => {
  const end = (r: ReturnType<typeof follow>, i: 0 | 1 | 2) => { const a = r.out.slice(-60); return a.reduce((s, o) => s + o.eye[i], 0) / a.length; };
  // The rig's person sits 60 cm away; `eye` is relative to 60 cm.
  const back = (s: number): [number, number, number] => [0, 0, 0.2 * Math.min(1, s)];
  it('draws from where the eyes are, and in step with them', () => {
    expect(end(follow(back, 5, 30, 30, { settings: {} }), 2)).toBeCloseTo(2, 0);
    expect(end(follow(s => [0.1 * Math.min(1, s), 0, 0], 5, 30, 30, { settings: {} }), 0)).toBeCloseTo(1, 0);
  });
  it('changes camera angle and centring while running without a jump, and keeps the distance when centred again', () => {
    const { core } = follow(back, 5, 30, 30), { eye } = core.head.state;
    let now = 7500, z = eye.z, most = 0; const run = (n: number) => { for (let i = 0; i < n; i++) { now += 1000 / 60; core.head.update(1 / 60, now); most = Math.max(most, Math.abs(eye.z - z)); z = eye.z; } };
    const set = (o: object) => core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV, ...o }, SCREEN); set({ centred: true }); run(10); set({ centred: true, cameraFov: FOV - 12 }); run(15); expect(most).toBeLessThan(0.25);
    const before = core.head.reading.absolute.z; core.head.recenter(); expect(core.head.reading.absolute.z).toBe(before);
  });
  it('leaves the drawn eye as it is at a strength of 1', () => {
    const e = effectiveEye({ x: 1, y: -0.5, z: 4.4 }, 1); expect([e.x, e.y, e.z]).toEqual([1, -0.5, 4.4]);
  });
  it('follows when the screen size or the mirroring is corrected', () => {
    const { core } = follow(() => [0.05, 0, 0], 4, 30, 30), { eye } = core.head.state, base = { ...DEFAULT_SETTINGS, cameraFov: FOV }; core.head.recenter();
    let now = 6500; const rng = new Rng(3);
    const sit = () => { for (let i = 0; i < 90; i++) { now += 1000 / 60; if (i % 2 === 0) core.pushFace(face(0.05, 0.12, 0.6, rng, 0), CW, CH, now); core.update(1 / 60, now); } };
    const y = SCREEN.cameraY! + 1.2, k = 1.8; sit(); expect(Math.hypot(eye.x - 0.5, eye.y - y)).toBeLessThan(0.1);
    core.configure(base, { ...SCREEN, width: SCREEN.width * k, height: SCREEN.height * k, cameraY: SCREEN.cameraY! * k }); sit(); expect(Math.hypot(eye.x - 0.5, eye.y - SCREEN.cameraY! * k - 1.2)).toBeLessThan(0.15);
    core.configure({ ...base, cameraMirrored: true }, SCREEN); sit(); expect(Math.hypot(eye.x + 0.5, eye.y - y)).toBeLessThan(0.15);
    core.configure({ ...base, centred: true }, SCREEN); core.head.recenter(); sit(); expect(Math.hypot(eye.x, eye.y)).toBeLessThan(0.1);
  });
});
