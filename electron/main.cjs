const { app, BrowserWindow, protocol, session, shell, Menu, powerSaveBlocker } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

// JARVIS_DIST lets tests run another build; ignored in the packaged app.
const ROOT = path.resolve((!app.isPackaged && process.env.JARVIS_DIST) || path.join(__dirname, '..', 'dist'));
const ORIGIN = 'app://jarvis';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary', '.txt': 'text/plain; charset=utf-8',
};
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval' blob:", "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "media-src 'self' blob: mediastream:",
  "connect-src 'self' blob: data:", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

app.setName('Jarvis Reality');
// Laptops with two GPUs: prefer the fast one. Tracking and rendering must not be throttled when unfocused.
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
// Presenting with vsync blocks the GPU thread that MediaPipe's readbacks also wait on: measured 6 -> 30
// tracking results/s and 170 -> 17 ms latency. Rendering is still paced by requestAnimationFrame.
app.commandLine.appendSwitch('disable-gpu-vsync');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// app:// is a secure origin, which the camera, wasm streaming and workers all need. file:// is not.
protocol.registerSchemesAsPrivileged([{ scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

async function serve(request) {
  const url = new URL(request.url);
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.normalize(path.join(ROOT, rel));
  if (url.host !== 'jarvis' || !file.startsWith(ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
  try {
    return new Response(await fs.readFile(file), { headers: {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-security-policy': CSP, 'x-content-type-options': 'nosniff',
    } });
  } catch { return new Response('Not found', { status: 404 }); }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 960, minHeight: 600, show: false,
    backgroundColor: '#02060c', title: 'Jarvis Reality', autoHideMenuBar: true,
    icon: path.join(ROOT, 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN + '/')) e.preventDefault(); });
  win.webContents.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') win.reload(); });
  win.webContents.on('before-input-event', (_e, i) => {
    if (i.type === 'keyDown' && i.key === 'F12') win.webContents.toggleDevTools();
  });
  void win.loadURL(ORIGIN + '/');
  return win;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', serve);
    const ours = (wc, origin) => (origin || wc?.getURL() || '').startsWith(ORIGIN);
    // Camera, microphone (voice instrument only) and fullscreen; nothing else.
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb, d) =>
      cb(ours(wc, d.requestingUrl) && (perm === 'fullscreen' || perm === 'media')));
    session.defaultSession.setPermissionCheckHandler((wc, perm, origin) =>
      ours(wc, origin) && (perm === 'fullscreen' || perm === 'media'));
    powerSaveBlocker.start('prevent-display-sleep');
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
