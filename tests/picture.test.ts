import { afterEach, describe, expect, it, vi } from 'vitest';
import { openCamera } from '../src/tracking/camera';
import { chooseTone } from '../src/tracking/picture';

/** Histogram with the given brightnesses (0..1) in equal parts. */
const grey = (...levels: number[]) => { const h = new Array(256).fill(0); for (const l of levels) h[Math.round(l * 255)] += 100; return [h, levels.length * 100] as const; };
const skin = (v: number) => new Array(42).fill(v);

describe('exposure for the hand model', () => {
  it('leaves a picture alone that uses its range', () => {
    expect(chooseTone(...grey(0.03, 0.3, 0.5, 0.95), skin(0.6), 0)).toEqual({ lo: 0, hi: 1, gamma: 1 });
  });
  it('stretches dark and pale pictures, but never without limit', () => {
    const dark = chooseTone(...grey(0.02, 0.1, 0.2), [], 0), pale = chooseTone(...grey(0.6, 0.65, 0.7), [], 0), flat = chooseTone(...grey(0.5), [], 0);
    expect(dark.lo).toBe(0); expect(dark.hi).toBeLessThan(0.3);
    expect(pale.lo).toBeGreaterThan(0.5); expect(pale.hi).toBeLessThan(0.8);
    for (const t of [dark, pale, flat]) expect(t.hi - t.lo).toBeGreaterThan(0.16);
  });
  it('brightens a hand in front of a window, and never darkens one', () => {
    const t = chooseTone(...grey(0.1, 0.6, 1), skin(0.15), 0);
    expect(((0.15 - t.lo) / (t.hi - t.lo)) ** t.gamma).toBeGreaterThan(0.35);
    expect(chooseTone(...grey(0.05, 0.6, 1), skin(0.95), 0).gamma).toBe(1);
  });
  it('tries a brighter version now and then while there is no hand', () => {
    expect([0, 1, 2, 3].map((n) => chooseTone(...grey(0.03, 0.5, 0.95), [], n).gamma)).toEqual([1, 0.5, 1, 1]);
  });
});

describe('a camera that is slow at 720p', () => {
  afterEach(() => vi.unstubAllGlobals());
  const open = async (settings: object, capabilities: object | undefined, refuse = false) => {
    const apply = vi.fn(async (_: MediaTrackConstraints) => { if (refuse) throw new DOMException('', 'OverconstrainedError'); });
    const s = { getVideoTracks: () => [{ getSettings: () => settings, ...(capabilities ? { getCapabilities: () => capabilities } : {}), applyConstraints: apply }] } as unknown as MediaStream;
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => s } });
    expect(await openCamera()).toBe(s);
    return apply.mock.calls.map((c) => c[0]);
  };
  it('is asked for a smaller, faster picture', async () => {
    expect(await open({ frameRate: 15 }, { frameRate: { max: 30 } })).toEqual([{ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, min: 24 } }]);
  });
  it('is used as it is when it refuses, has nothing faster, or does not tell', async () => {
    expect(await open({ frameRate: 15 }, { frameRate: { max: 30 } }, true)).toHaveLength(1);
    expect(await open({ frameRate: 15 }, { frameRate: { max: 15 } })).toEqual([]);
    expect(await open({ frameRate: 30 }, { frameRate: { max: 60 } })).toEqual([]);
    expect(await open({}, undefined)).toEqual([]);
  });
});
