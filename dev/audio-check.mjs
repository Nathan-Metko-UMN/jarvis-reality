// Runs jobs of dev/audio.html in a muted headless browser with a fake microphone; pictures and WAVs go to tests/out/audio.
// node dev/audio-check.mjs [--build] job...      (jobs: scenario names, rtf, live, loop, plucks)
import { mkdirSync, writeFileSync } from 'node:fs';
import { build, createServer, preview } from 'vite';
import { chromium } from 'playwright-core';

const OUT = 'tests/out/audio', configFile = 'dev/audio.vite.config.ts', args = process.argv.slice(2), production = args.includes('--build');
mkdirSync(OUT, { recursive: true });
if (production) await build({ configFile, logLevel: 'warn' });
const server = production ? await preview({ configFile, preview: { port: 5214, strictPort: true, host: '127.0.0.1' } }) : await (await createServer({ configFile, logLevel: 'warn' })).listen();
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1220 } });
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log(`[${m.type()}]`, m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:5214/dev/audio.html');
await page.waitForFunction(() => window.harness, null, { timeout: 30000 });
for (const job of args.filter((a) => a !== '--build')) {
  const scenario = await page.evaluate((n) => harness.names.includes(n), job);
  console.log(job, JSON.stringify(await page.evaluate(([n, s]) => (s ? harness.render(n) : harness[n]()), [job, scenario])));
  if (!scenario) continue;
  await page.locator('#c').screenshot({ path: `${OUT}/${job}.png` });
  const wav = await page.evaluate(async () => { const b = new Uint8Array(await window.wav.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); });
  writeFileSync(`${OUT}/${job}.wav`, Buffer.from(wav, 'base64'));
}
await browser.close(); await server.close?.();
process.exit(0);
