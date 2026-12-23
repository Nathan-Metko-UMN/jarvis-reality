const { app, BrowserWindow, dialog, Menu, powerMonitor, powerSaveBlocker, protocol, screen, session, shell } = require('electron');
const path = require('node:path');
const os = require('node:os');
const { existsSync, mkdirSync } = require('node:fs');
const fs = require('node:fs/promises');
const { readKnown, sizeOf } = require('./screenSize.cjs');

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

// ───────── talking to the page: there is no preload, so everything is a DOM event with plain data
const tell = (win, name, detail) => {
  if (!win.isDestroyed()) win.webContents.executeJavaScript(`dispatchEvent(new CustomEvent(${JSON.stringify('jarvis:' + name)}, { detail: ${JSON.stringify(detail ?? null)} }))`).catch(() => {});
};
/** A page that hangs or crashed must never keep the window open. */
const ask = (win, code, ms) => Promise.race([win.webContents.executeJavaScript(code).catch(() => null), new Promise(r => setTimeout(r, ms, null))]);

/** Facts for the test log that a page cannot find out by itself. */
let lastExit;
/** Read again when a monitor comes or goes. */
let sizes;
const hostInfo = async win => {
  const known = await (sizes ??= readKnown()); if (!known.length) sizes = undefined; // another try next time
  const d = screen.getDisplayMatching(win.getBounds());
  return { lid: d.internal === true, inches: sizeOf(d, known), hz: Math.round(d.displayFrequency), ratio: d.scaleFactor, processor: os.cpus()[0]?.model.trim(), memoryGB: Math.round(os.totalmem() / 2 ** 30),
    battery: powerMonitor.isOnBatteryPower(), windows: os.release(), electron: process.versions.electron, lastExit };
};

/** The size of the screen comes from another program; by then the window may be closed, which hostInfo does not survive. */
const tellHost = async win => { if (win.isDestroyed()) return; const info = await hostInfo(win).catch(() => null); if (info) tell(win, 'host', info); };

// ───────── saving without a dialog
const saving = new Set();
/** Short enough for a message, and without the user name. */
const shown = file => { const r = path.relative(app.getPath('home'), file); return r.startsWith('..') || path.isAbsolute(r) ? file : r; };
/** Tests save here, and no folder window opens for them. */
const TEST_DIR = !app.isPackaged && process.env.JARVIS_SAVE_DIR;
function freePath(name) {
  const music = path.extname(name).toLowerCase() === '.wav';
  const folders = TEST_DIR ? [() => TEST_DIR] : music
    ? [() => path.join(app.getPath('music'), 'Jarvis Reality'), () => path.join(app.getPath('documents'), 'Jarvis Reality'), () => app.getPath('downloads')]
    : [() => app.getPath('downloads'), () => app.getPath('documents'), () => app.getPath('desktop')];
  for (const folder of folders) try {
    const dir = folder(), { name: base, ext } = path.parse(name);
    mkdirSync(dir, { recursive: true });
    for (let i = 1; ; i++) { const p = path.join(dir, i > 1 ? `${base} (${i})${ext}` : name); if (!existsSync(p)) return p; }
  } catch { /* this folder is missing or read-only: next one */ }
  return null;
}
function onDownload(_e, item, wc) {
  const win = BrowserWindow.fromWebContents(wc), url = item.getURL(), file = freePath(path.basename(item.getFilename()));
  if (!file) { item.cancel(); if (win) tell(win, 'saved', { url, ok: false, path: '' }); return; }
  item.setSavePath(file);
  saving.add(item);
  item.once('done', (_e2, state) => {
    saving.delete(item);
    if (win) tell(win, 'saved', { url, ok: state === 'completed', path: shown(file) });
    if (state === 'completed' && file.endsWith('.json') && !TEST_DIR) shell.showItemInFolder(file);
  });
}

/** Closing: a running recording is saved first. */
async function leave(win) {
  if (await ask(win, 'window.__jarvisHost?.closing()', 1500)) {
    const ok = await ask(win, 'window.__jarvisHost.finish()', 30000);
    if (ok === false && !win.isDestroyed()) {
      const { response } = await dialog.showMessageBox(win, { type: 'warning', message: 'The recording could not be saved.', detail: 'Closing now throws it away.',
        buttons: ['Keep the app open', 'Close anyway'], defaultId: 0, cancelId: 0, noLink: true });
      if (response === 0) { void ask(win, 'window.__jarvisHost.stay()', 1000); return; }
    }
  }
  for (let i = 0; saving.size && i < 50; i++) await new Promise(r => setTimeout(r, 100));
  if (!win.isDestroyed()) win.destroy();
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 960, minHeight: 600, show: false,
    backgroundColor: '#02060c', title: 'Jarvis Reality', autoHideMenuBar: true,
    icon: path.join(ROOT, 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      // Lets the page see and switch off Windows' own camera effects.
      enableBlinkFeatures: 'MediaCaptureCameraControls' },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN + '/')) e.preventDefault(); });
  win.webContents.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') { lastExit = d.reason; win.reload(); } });
  win.webContents.on('did-finish-load', () => void tellHost(win));
  for (const e of ['on-battery', 'on-ac', 'resume']) powerMonitor.on(e, () => void tellHost(win));
  // 'moved' comes only after dragging with the mouse; Windows also moves windows itself, as when a monitor is unplugged.
  let display, later;
  const moved = () => { clearTimeout(later); later = setTimeout(() => {
    if (win.isDestroyed()) return;
    const d = screen.getDisplayMatching(win.getBounds()), now = `${d.id} ${d.internal} ${d.scaleFactor} ${d.size.width} ${d.size.height}`;
    if (now !== display) { display = now; void tellHost(win); }
  }, 200); };
  for (const e of ['move', 'resize', 'maximize', 'unmaximize']) win.on(e, moved);
  const changes = ['display-added', 'display-removed', 'display-metrics-changed'];
  const plugged = () => { sizes = undefined; moved(); };
  for (const e of changes) screen.on(e, plugged);
  win.on('closed', () => { clearTimeout(later); for (const e of changes) screen.off(e, plugged); });
  // The page cannot notice being minimised: background throttling is off, so it stays "visible".
  for (const e of ['minimize', 'hide']) win.on(e, () => tell(win, 'hidden'));
  for (const e of ['restore', 'show']) win.on(e, () => tell(win, 'shown'));
  let leaving = false;
  win.on('close', e => {
    e.preventDefault();
    if (leaving) return;
    leaving = true;
    void leave(win).catch(() => win.destroy()).finally(() => { leaving = false; });
  });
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
    session.defaultSession.on('will-download', onDownload);
    app.on('child-process-gone', (_e, d) => { for (const win of BrowserWindow.getAllWindows()) tell(win, 'process-gone', { type: d.type, reason: d.reason }); });
    powerSaveBlocker.start('prevent-display-sleep');
    createWindow();
  });
  // The process can linger for a few seconds; without this, starting the app again in that time would silently do nothing.
  app.on('window-all-closed', () => { app.releaseSingleInstanceLock(); app.quit(); });
}
