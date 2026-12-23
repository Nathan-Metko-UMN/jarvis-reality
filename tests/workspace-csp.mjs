// Serves the built harness with the packaged app's own Content Security Policy, read from electron/main.cjs:
//   npx vite build --config dev/workspace.vite.config.ts && node tests/workspace-csp.mjs
//   node tests/workspace-drive.mjs http://127.0.0.1:5223/ cad formats
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const main = readFileSync('electron/main.cjs', 'utf8'), from = main.indexOf('[', main.indexOf('const CSP'));
const csp = [...main.slice(from, main.indexOf('].join', from)).matchAll(/"([^"]+)"/g)].map((m) => m[1]).join('; ');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css' };
createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    let body = readFileSync(join('tests/out/workspace/dist', path === '/' ? 'dev/workspace.html' : path));
    if (path === '/') body = String(body).replaceAll('../assets', './assets'); // the app's page sits at the root
    res.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] ?? 'application/octet-stream', 'content-security-policy': csp });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(5223, '127.0.0.1', () => console.log('csp', csp, '\npid', process.pid));
