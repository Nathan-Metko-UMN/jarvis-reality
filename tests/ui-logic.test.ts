import { describe, expect, it } from 'vitest';
import { mapKey, type KeyContext, type KeyLike } from '../src/ui/keys';
import { cardPxFor, inchesFromCard, stampedName, TapTempo } from '../src/ui/tempo';
import { sortFiles } from '../src/ui/files';

const key = (code: string, k = code, o: Partial<KeyLike> = {}): KeyLike => ({ key: k, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, repeat: false, ...o });
const music: KeyContext = { mode: 'music', typing: false, modal: false }, ws: KeyContext = { ...music, mode: 'workspace' };

describe('shortcuts', () => {
  it('maps instruments and loop cells', () => {
    expect(mapKey(key('Digit3', '3'), music)).toEqual({ do: 'instrument', index: 2 });
    expect(mapKey(key('Digit8', '8'), music)).toEqual({ do: 'instrument', index: 7 });
    expect(mapKey(key('Digit9', '9'), music)).toBeNull();
    expect(mapKey(key('F6'), music)).toEqual({ do: 'loop', index: 5 });
    expect(mapKey(key('Digit2', '@', { shiftKey: true }), music)).toEqual({ do: 'loop', index: 1 });
    expect(mapKey(key('Digit7', '&', { shiftKey: true }), music)).toEqual({ do: 'nothing' });
    expect(mapKey(key('F5'), ws)).toEqual({ do: 'nothing' }); // must not reload the page
  });
  it('maps the rest', () => {
    const d = (e: KeyLike, c: KeyContext) => mapKey(e, c)?.do;
    expect(d(key('Space', ' '), music)).toBe('playStop'); expect(d(key('Space', ' '), ws)).toBe('playStop');
    for (const [k, to] of [['KeyL', 'log'], ['KeyP', 'perf']]) { expect(d(key(k), ws)).toBe(to); expect(d(key(k), music)).toBe(to); }
    expect(d(key('KeyT', 't'), music)).toBe('tap'); expect(d(key('Tab'), ws)).toBe('switchMode');
    expect(d(key('KeyR', 'r'), ws)).toBe('recenter'); expect(d(key('KeyH', 'h'), ws)).toBe('help'); expect(d(key('KeyV', 'v'), music)).toBe('camera');
    expect(d(key('F11'), ws)).toBe('fullscreen'); expect(d(key('KeyF', 'f'), ws)).toBe('fullscreen');
    expect(d(key('KeyO', 'o', { ctrlKey: true }), music)).toBe('open'); expect(d(key('KeyZ', 'z', { ctrlKey: true }), ws)).toBe('undo');
    expect(d(key('Delete'), ws)).toBe('delete'); expect(d(key('Delete'), music)).toBeUndefined(); expect(d(key('Escape'), ws)).toBe('close');
  });
  it('leaves typing alone and ignores key repeat', () => {
    for (const k of [key('KeyF', 'f'), key('Space', ' '), key('Digit1', '1'), key('Delete'), key('KeyZ', 'z', { ctrlKey: true })]) expect(mapKey(k, { ...music, typing: true })).toBeNull();
    expect(mapKey(key('Tab', 'Tab', { repeat: true }), ws)).toEqual({ do: 'nothing' });
    expect(mapKey(key('KeyR', 'r', { repeat: true }), ws)).toBeNull();
  });
  it('blocks scene keys behind a dialog', () => {
    const c = { ...music, modal: true };
    expect(mapKey(key('Space', ' '), c)).toBeNull(); expect(mapKey(key('F1'), c)).toEqual({ do: 'nothing' });
    expect(mapKey(key('Enter'), c)).toEqual({ do: 'confirm' }); expect(mapKey(key('KeyO', 'o', { ctrlKey: true }), c)).toBeNull();
  });
});
describe('small maths', () => {
  it('taps a tempo, shrugs off one sloppy tap and restarts after a pause', () => {
    const t = new TapTempo(); expect(t.tap(0)).toBeNull(); expect(t.tap(500)).toBe(120);
    t.tap(1000); t.tap(1620); t.tap(2000); expect(t.tap(2500)).toBe(120);
    expect(t.tap(9000)).toBeNull(); expect(t.tap(9600)).toBe(100);
  });
  it('gets the display size from a bank card', () => {
    expect(inchesFromCard(cardPxFor(14, 1440, 900), 1440, 900)).toBeCloseTo(14);
    // 24" 1920x1080 is 91.8 px/inch, so a card is 309 px.
    expect(inchesFromCard(309.3, 1920, 1080)).toBeCloseTo(24, 1);
  });
  it('names recordings and sorts files', () => {
    expect(stampedName(new Date(2026, 0, 5, 9, 3, 7))).toBe('jarvis-reality_2026-01-05_09-03-07.wav');
    expect(sortFiles([{ name: 'A.STEP' }, { name: 'a.mtl' }, { name: 'x.txt' }])).toMatchObject({ models: 1, skipped: 1 });
    expect(sortFiles([{ name: 'a.gltf' }, { name: 'skin.avif' }, { name: 'env.dds' }, { name: 'part.P21' }])).toMatchObject({ models: 2, skipped: 0 });
  });
});
