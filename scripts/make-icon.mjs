// Renders build/icon.svg to the PNGs used by the installer and the window.
import { chromium } from 'playwright-core';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'msedge' });
const p = await b.newPage({ viewport: { width: 512, height: 512 } });
await p.setContent(`<style>body{margin:0}svg{display:block;width:512px}</style>${readFileSync('build/icon.svg', 'utf8')}`);
await p.screenshot({ path: 'build/icon.png', omitBackground: true });
await b.close();
mkdirSync('public', { recursive: true }); copyFileSync('build/icon.png', 'public/icon.png');
