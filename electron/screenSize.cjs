// How big the screens really are. Every monitor tells Windows in its EDID, and Windows keeps those in the registry, also
// of monitors that are no longer there.
const { execFile } = require('node:child_process');
const path = require('node:path');

const MM = 25.4;
const inches = (w, h) => Math.round((Math.hypot(w, h) / MM) * 10) / 10;
/** Television sets often send their shape, 16 to 9, where the size belongs. */
const isShape = (w, h) => [[16, 9], [16, 10], [4, 3]].some(([a, b]) => { const k = w / a; return Math.abs(h - k * b) < 1e-6 && [1, 10, 100].includes(k); });
const possible = (w, h) => w > 0 && h > 0 && !isShape(w, h) && inches(w, h) >= 7 && inches(w, h) <= 120;

/** { name, w, h (native pixels), inches (0 = it does not tell) }, or null for something that is no EDID. */
function parseEdid(b) {
  if (b.length < 128 || b.readUInt32BE(0) !== 0x00ffffff || b.readUInt32BE(4) !== 0xffffff00) return null;
  const out = { name: '', w: 0, h: 0, inches: 0 }, cm = [b[21] * 10, b[22] * 10];
  let mm = null;
  for (let o = 54; o <= 108; o += 18) {
    if (b.readUInt16LE(o)) {
      if (out.w) continue; // the first one is the native mode
      out.w = b[o + 2] | ((b[o + 4] & 0xf0) << 4); out.h = b[o + 5] | ((b[o + 7] & 0xf0) << 4);
      mm = [b[o + 12] | ((b[o + 14] & 0xf0) << 4), b[o + 13] | ((b[o + 14] & 0x0f) << 8)];
    } else if (b[o + 3] === 0xfc) out.name = b.toString('latin1', o + 5, o + 18).split('\n')[0].trim();
  }
  const rough = possible(...cm);
  // Millimetres are better than centimetres, unless the two do not agree.
  if (mm && possible(...mm) && (!rough || (Math.abs(mm[0] - cm[0]) <= 15 && Math.abs(mm[1] - cm[1]) <= 15))) out.inches = inches(...mm);
  else if (rough) out.inches = inches(...cm);
  return out;
}
const parseRegistry = text => [...text.matchAll(/REG_BINARY\s+([0-9A-F]+)/gi)].map(m => parseEdid(Buffer.from(m[1], 'hex'))).filter(Boolean);

/** Diagonal in inches of the display Electron describes, 0 when that is not certain. */
function sizeOf(display, known) {
  const w = display.size.width * display.scaleFactor, h = display.size.height * display.scaleFactor;
  const near = (a, b) => Math.abs(a - b) <= 4, fits = e => (near(e.w, w) && near(e.h, h)) || (near(e.w, h) && near(e.h, w));
  const label = (display.label ?? '').trim();
  // The desktop may run below the native resolution, but then in the same shape.
  const shaped = e => e.w * e.h && Math.max(e.w, e.h) >= Math.max(w, h) - 4 && Math.abs((Math.max(e.w, e.h) / Math.min(e.w, e.h)) / (Math.max(w, h) / Math.min(w, h)) - 1) < 0.02;
  const nameless = known.filter(e => !e.name), named = known.filter(e => label && e.name === label);
  // The panel of a laptop seldom has a name, and newer ones keep their native mode in an extension (w = 0 here).
  const steps = named.length ? [named.filter(fits), named] : display.internal ? [nameless.filter(fits), nameless.filter(e => !e.w), nameless.filter(shaped), known.filter(fits)].map(l => l.filter(e => e.inches <= 18.5)) // no laptop is bigger, but an old monitor may be
    : label ? [] : [nameless.filter(fits)];
  const list = steps.find(l => l.some(e => e.inches)) ?? [];
  const sizes = list.map(e => e.inches).filter(Boolean);
  return sizes.length && Math.max(...sizes) / Math.min(...sizes) < 1.03 ? sizes[0] : 0;
}

/** Never fails: without an answer the list is empty. */
const readKnown = () => new Promise(done => {
  if (process.platform !== 'win32') { done([]); return; }
  execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Enum\\DISPLAY', '/s', '/v', 'EDID'],
    { windowsHide: true, timeout: 4000, maxBuffer: 1 << 24 }, (_err, text) => { try { done(parseRegistry(String(text ?? ''))); } catch { done([]); } });
});
module.exports = { parseEdid, parseRegistry, sizeOf, readKnown };
