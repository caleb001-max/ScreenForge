// ScreenForge — Electron main process
// Window management, IPC, global hotkeys, tray, ffmpeg pipeline, HUD + annotation windows.
'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu,
  globalShortcut, session, desktopCapturer, nativeImage, screen, powerSaveBlocker,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

// Optional heavy deps — graceful when missing (npm install enables convert/trim/gif).
let ffmpegPath = null;
let ffprobePath = null;
try { ffmpegPath = require('ffmpeg-static'); } catch { /* optional */ }
try { ffprobePath = require('ffprobe-static').path; } catch { /* optional */ }

const APP_NAME = 'ScreenForge';
app.setName(APP_NAME);

let mainWindow = null;
let toolbarWindow = null;
let annotationWindow = null;
let tray = null;
let chosenSourceId = null; // display source the renderer picked
let sleepBlockerId = null;
const thumbCache = new Map(); // path -> dataURL

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const DEFAULT_SETTINGS = {
  hotkeys: {
    record: 'CommandOrControl+Alt+R',
    pause: 'CommandOrControl+Alt+P',
    screenshot: 'CommandOrControl+Alt+S',
    annotate: 'CommandOrControl+Alt+A',
    micmute: 'CommandOrControl+Alt+M',
    stop: 'Alt+PrintScreen',
    showhide: 'CommandOrControl+Alt+H',
  },
  outputDir: '',
  format: 'mp4',            // mp4 | webm
  quality: 'best',          // good | better | best | lossless
  fps: 60,
  countdown: 3,             // seconds, 0 = off
  autoStopMin: 0,           // minutes, 0 = off
  showCursor: true,
  showHud: true,
  stealth: true,            // hide the app entirely while recording
  stealthTray: true,        // hide the tray icon while recording too
  accent: 'violet',
  sysAudio: true,
  mic: { on: true, deviceId: '', gain: 1 },
  webcam: { on: false, deviceId: '', shape: 'circle', pos: 'br', size: 18 },
  region: null,
};

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) || {}; } catch { /* fresh */ }
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...(raw.hotkeys || {}) },
    mic: { ...DEFAULT_SETTINGS.mic, ...(raw.mic || {}) },
    webcam: { ...DEFAULT_SETTINGS.webcam, ...(raw.webcam || {}) },
  };
}

let settings = loadSettings();

function saveSettings() {
  try {
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
    return true;
  } catch {
    return false;
  }
}

function outputDir() {
  const dir = settings.outputDir && settings.outputDir.trim()
    ? settings.outputDir
    : path.join(app.getPath('videos') || app.getPath('home'), APP_NAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------------------
// Small utils
// ---------------------------------------------------------------------------
function runBin(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.split('\n').slice(-6).join('\n') || `exit ${code}`));
    });
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    if (!ffprobePath) return resolve(null);
    let out = '';
    const child = spawn(ffprobePath, ['-v', 'quiet', '-print_format', 'json', '-show_format', file], { windowsHide: true });
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      try {
        const j = JSON.parse(out);
        resolve(parseFloat(j.format && j.format.duration) || null);
      } catch { resolve(null); }
    });
  });
}

function stampName(prefix, ext) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${prefix} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.${ext}`;
}

function fileUrl(p) {
  return 'file:///' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
}

async function makeThumb(file) {
  if (thumbCache.has(file)) return thumbCache.get(file);
  if (!ffmpegPath) return null;
  try {
    const tmp = path.join(app.getPath('temp'), `sf-thumb-${Date.now()}.png`);
    await runBin(ffmpegPath, ['-y', '-ss', '1.2', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-1', tmp]);
    const data = 'data:image/png;base64,' + fs.readFileSync(tmp).toString('base64');
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    thumbCache.set(file, data);
    return data;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1260,
    height: 820,
    minWidth: 1020,
    minHeight: 680,
    frame: false,
    show: false,
    backgroundColor: '#0b0f17',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('maximize', () => mainWindow.webContents.send('win-state', { maximized: true }));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('win-state', { maximized: false }));
  mainWindow.on('closed', () => { mainWindow = null; });
}

function createToolbar() {
  if (toolbarWindow) { toolbarWindow.show(); return; }
  const display = screen.getPrimaryDisplay();
  const { width: W, height: H } = display.workAreaSize;
  toolbarWindow = new BrowserWindow({
    width: 470,
    height: 88,
    x: display.workArea.x + Math.round((W - 470) / 2),
    y: display.workArea.y + H - 88 - 28,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'windows', 'mini-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  toolbarWindow.loadFile(path.join(__dirname, 'windows', 'toolbar.html'));
  toolbarWindow.setAlwaysOnTop(true, 'screen-saver');
  toolbarWindow.on('closed', () => { toolbarWindow = null; });
}

function hideToolbar() {
  if (toolbarWindow) { toolbarWindow.hide(); }
}

function destroyToolbar() {
  if (toolbarWindow) { toolbarWindow.destroy(); toolbarWindow = null; }
}

function createAnnotationWindow() {
  if (annotationWindow) { annotationWindow.show(); return; }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  annotationWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'windows', 'mini-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  annotationWindow.loadFile(path.join(__dirname, 'windows', 'annotation.html'));
  annotationWindow.setAlwaysOnTop(true, 'screen-saver');
  annotationWindow.on('closed', () => { annotationWindow = null; });
}

function destroyAnnotationWindow() {
  if (annotationWindow) { annotationWindow.destroy(); annotationWindow = null; }
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------
function createTray() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 20, height: 20 });
    tray = new Tray(img);
    tray.setToolTip(APP_NAME);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
      { type: 'separator' },
      { label: 'Start / Stop Recording', click: () => mainWindow && mainWindow.webContents.send('hotkey', { action: 'record' }) },
      { label: 'Pause / Resume', click: () => mainWindow && mainWindow.webContents.send('hotkey', { action: 'pause' }) },
      { label: 'Take Screenshot', click: () => mainWindow && mainWindow.webContents.send('hotkey', { action: 'screenshot' }) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]));
    tray.on('double-click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
  } catch { /* tray is optional */ }
}

// ---------------------------------------------------------------------------
// Display capture: the renderer picks a source; we serve it to getDisplayMedia.
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 360, height: 220 },
      });
      const src = sources.find((s) => s.id === chosenSourceId)
        || sources.find((s) => s.id.startsWith('screen:'))
        || sources[0];
      if (src) callback({ video: src, audio: 'loopback' }); // loopback = system audio on Windows
      else callback({});
    } catch {
      callback({});
    }
  });
});

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function registerIpc() {
  // --- window chrome ---
  ipcMain.handle('win:minimize', () => { mainWindow && mainWindow.minimize(); return true; });
  ipcMain.handle('win:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('win:close', () => { mainWindow && mainWindow.close(); return true; });

  // --- background (stealth) recording ---
  ipcMain.handle('win:stealth', (_e, { on } = {}) => {
    if (!mainWindow) return { ok: true };
    if (on) {
      mainWindow.setSkipTaskbar(true);
      mainWindow.hide();
    } else {
      mainWindow.setSkipTaskbar(false);
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true };
  });
  ipcMain.handle('win:toggle', () => {
    if (!mainWindow) return { ok: true };
    if (mainWindow.isVisible()) {
      mainWindow.setSkipTaskbar(true);
      mainWindow.hide();
    } else {
      mainWindow.setSkipTaskbar(false);
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true, visible: mainWindow.isVisible() };
  });
  ipcMain.handle('tray:visible', (_e, { on } = {}) => {
    try {
      if (on && !tray) createTray();
      else if (!on && tray) { tray.destroy(); tray = null; }
    } catch { /* tray optional */ }
    return { ok: true };
  });
  ipcMain.handle('sleep:keep', (_e, { on } = {}) => {
    try {
      if (on && sleepBlockerId == null) {
        sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      } else if (!on && sleepBlockerId != null) {
        powerSaveBlocker.stop(sleepBlockerId);
        sleepBlockerId = null;
      }
    } catch { /* blocker optional */ }
    return { ok: true };
  });

  // --- capture sources ---
  ipcMain.handle('sources:list', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 360, height: 220 },
      });
      return {
        ok: true,
        sources: sources.map((s) => ({
          id: s.id,
          name: s.name,
          type: s.id.startsWith('screen:') ? 'screen' : 'window',
          thumbnail: s.thumbnail ? s.thumbnail.toDataURL() : '',
        })),
      };
    } catch (e) {
      return { ok: false, error: String(e), sources: [] };
    }
  });

  ipcMain.handle('capture:prepare', (_e, { sourceId } = {}) => {
    chosenSourceId = sourceId || null;
    return { ok: true };
  });

  // --- settings ---
  ipcMain.handle('settings:get', () => ({ ok: true, settings }));
  ipcMain.handle('settings:set', (_e, partial) => {
    settings = {
      ...settings,
      ...partial,
      hotkeys: { ...settings.hotkeys, ...((partial && partial.hotkeys) || {}) },
      mic: { ...settings.mic, ...((partial && partial.mic) || {}) },
      webcam: { ...settings.webcam, ...((partial && partial.webcam) || {}) },
    };
    saveSettings();
    return { ok: true, settings };
  });
  ipcMain.handle('settings:reset', () => {
    settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    saveSettings();
    return { ok: true, settings };
  });

  // --- app helpers ---
  ipcMain.handle('app:pickFolder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose recordings folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return { ok: !res.canceled, path: res.canceled ? '' : res.filePaths[0] };
  });
  ipcMain.handle('app:openPath', (_e, { path: p } = {}) => {
    if (p) shell.openPath(p);
    return { ok: true };
  });
  ipcMain.handle('app:openExternal', (_e, { url } = {}) => {
    if (url) shell.openExternal(url);
    return { ok: true };
  });
  ipcMain.handle('app:versions', () => ({
    ok: true,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      ffmpeg: !!ffmpegPath,
    },
    outputDir: outputDir(),
  }));

  // --- recordings library ---
  ipcMain.handle('rec:save', async (_e, { name, buffer, wantFormat } = {}) => {
    try {
      const dir = outputDir();
      let ext = (name.split('.').pop() || 'webm').toLowerCase();
      let base = name.replace(/\.[^.]+$/, '');
      let file = path.join(dir, `${base}.${ext}`);
      let n = 1;
      while (fs.existsSync(file)) { file = path.join(dir, `${base} (${n++}).${ext}`); }
      fs.writeFileSync(file, Buffer.from(buffer));

      // Auto-convert webm -> mp4 when the user asked for MP4 and we have ffmpeg.
      if (wantFormat === 'mp4' && ext === 'webm' && ffmpegPath) {
        const mp4 = file.replace(/\.webm$/i, '.mp4');
        try {
          await runBin(ffmpegPath, ['-y', '-i', file, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', mp4]);
          try { fs.unlinkSync(file); } catch { /* keep going */ }
          file = mp4;
          ext = 'mp4';
        } catch { /* keep the webm */ }
      }
      thumbCache.delete(file);
      const stat = fs.statSync(file);
      return { ok: true, path: file, name: path.basename(file), size: stat.size, created: stat.mtimeMs, converted: ext !== ((name.split('.').pop() || '').toLowerCase()) };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle('rec:list', async () => {
    const dir = outputDir();
    const items = [];
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => /\.(webm|mp4|gif|png|jpg|jpeg)$/i.test(f));
    } catch { return { ok: true, items: [] }; }
    for (const f of files) {
      const full = path.join(dir, f);
      try {
        const stat = fs.statSync(full);
        const ext = (f.split('.').pop() || '').toLowerCase();
        const kind = ext === 'png' || ext === 'jpg' || ext === 'jpeg' ? 'shot' : (ext === 'gif' ? 'gif' : 'video');
        items.push({
          id: full,
          name: f,
          path: full,
          url: fileUrl(full),
          ext,
          kind,
          size: stat.size,
          created: stat.mtimeMs,
          duration: kind === 'video' ? await probeDuration(full) : null,
        });
      } catch { /* skip broken entry */ }
    }
    items.sort((a, b) => b.created - a.created);
    return { ok: true, items };
  });

  ipcMain.handle('rec:thumb', async (_e, { path: p } = {}) => {
    if (!p) return { ok: false };
    const thumb = await makeThumb(p);
    return { ok: !!thumb, thumb };
  });

  ipcMain.handle('rec:delete', async (_e, { path: p } = {}) => {
    try {
      if (p && fs.existsSync(p)) fs.unlinkSync(p);
      thumbCache.delete(p);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
  });

  ipcMain.handle('rec:rename', async (_e, { path: p, name } = {}) => {
    try {
      const dir = path.dirname(p);
      const ext = path.extname(p);
      let target = path.join(dir, `${name}${ext}`);
      if (target !== p && fs.existsSync(target)) {
        target = path.join(dir, `${name} (${Date.now() % 1000})${ext}`);
      }
      fs.renameSync(p, target);
      return { ok: true, path: target, name: path.basename(target) };
    } catch (e) { return { ok: false, error: String(e) }; }
  });

  ipcMain.handle('rec:trim', async (_e, { path: p, start, end } = {}) => {
    if (!ffmpegPath) return { ok: false, error: 'ffmpeg unavailable — run npm install' };
    try {
      const ext = path.extname(p);
      const out = p.replace(ext, `-trim${ext}`);
      const args = ['-y', '-ss', String(start), '-to', String(end), '-i', p, '-c', 'copy', out];
      try {
        await runBin(ffmpegPath, args);
      } catch {
        await runBin(ffmpegPath, ['-y', '-ss', String(start), '-to', String(end), '-i', p, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', out]);
      }
      return { ok: true, path: out, name: path.basename(out) };
    } catch (e) { return { ok: false, error: String(e) }; }
  });

  ipcMain.handle('rec:gif', async (_e, { path: p, width } = {}) => {
    if (!ffmpegPath) return { ok: false, error: 'ffmpeg unavailable — run npm install' };
    try {
      const out = p.replace(/\.[^.]+$/, '.gif');
      const w = Math.max(240, Math.min(960, width || 480));
      await runBin(ffmpegPath, ['-y', '-i', p, '-vf', `fps=15,scale=${w}:-2:flags=lanczos`, '-loop', '0', out]);
      return { ok: true, path: out, name: path.basename(out) };
    } catch (e) { return { ok: false, error: String(e) }; }
  });

  ipcMain.handle('rec:toMp4', async (_e, { path: p } = {}) => {
    if (!ffmpegPath) return { ok: false, error: 'ffmpeg unavailable — run npm install' };
    try {
      const out = p.replace(/\.[^.]+$/, '.mp4');
      await runBin(ffmpegPath, ['-y', '-i', p, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out]);
      return { ok: true, path: out, name: path.basename(out) };
    } catch (e) { return { ok: false, error: String(e) }; }
  });

  ipcMain.handle('rec:open', (_e, { path: p } = {}) => { if (p) shell.openPath(p); return { ok: true }; });
  ipcMain.handle('rec:openFolder', (_e, { path: p } = {}) => { if (p) shell.showItemInFolder(p); return { ok: true }; });

  // --- HUD toolbar ---
  ipcMain.handle('hud:show', () => { createToolbar(); return { ok: true }; });
  ipcMain.handle('hud:hide', () => { hideToolbar(); destroyToolbar(); return { ok: true }; });
  ipcMain.handle('hud:state', (_e, state) => {
    if (toolbarWindow && !toolbarWindow.isDestroyed()) toolbarWindow.webContents.send('hud-state', state);
    return { ok: true };
  });
  ipcMain.handle('hud:action', (_e, { action } = {}) => {
    if (mainWindow) mainWindow.webContents.send('hud-action', { action });
    return { ok: true };
  });

  // --- annotation overlay ---
  ipcMain.handle('anno:show', () => { createAnnotationWindow(); return { ok: true }; });
  ipcMain.handle('anno:hide', () => { destroyAnnotationWindow(); return { ok: true }; });
  ipcMain.handle('anno:stroke', (_e, stroke) => {
    if (mainWindow) mainWindow.webContents.send('anno-stroke', stroke);
    return { ok: true };
  });
  ipcMain.handle('anno:clear', () => {
    if (annotationWindow && !annotationWindow.isDestroyed()) annotationWindow.webContents.send('anno-sync', { op: 'clear' });
    if (mainWindow) mainWindow.webContents.send('anno-stroke', { op: 'clear' });
    return { ok: true };
  });
  ipcMain.handle('anno:undo', () => {
    if (annotationWindow && !annotationWindow.isDestroyed()) annotationWindow.webContents.send('anno-sync', { op: 'undo' });
    if (mainWindow) mainWindow.webContents.send('anno-stroke', { op: 'undo' });
    return { ok: true };
  });
  ipcMain.handle('anno:palette', (_e, data) => {
    if (annotationWindow && !annotationWindow.isDestroyed()) annotationWindow.webContents.send('anno-sync', { op: 'palette', ...data });
    return { ok: true };
  });

  // --- global hotkeys ---
  ipcMain.handle('hotkeys:register', (_e, { map } = {}) => {
    globalShortcut.unregisterAll();
    const failed = [];
    const entries = Object.entries(map || {});
    for (const [action, accel] of entries) {
      if (!accel) continue;
      // PrintScreen is spelled differently across Electron versions.
      const variants = /printscreen|prtsc/i.test(accel)
        ? [accel, accel.replace(/PrintScreen|PrtSc|Print Screen/gi, 'PrintScreen'), accel.replace(/PrintScreen|PrtSc|Print Screen/gi, 'Print Screen'), accel.replace(/PrintScreen|PrtSc|Print Screen/gi, 'PrtSc')]
        : [accel];
      let registered = false;
      for (const v of variants) {
        try {
          if (globalShortcut.register(v, () => {
            if (mainWindow) mainWindow.webContents.send('hotkey', { action });
          })) { registered = true; break; }
        } catch { /* try next variant */ }
      }
      if (!registered) failed.push(action);
    }
    return { ok: true, failed };
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpc();
    createMainWindow();
    createTray();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    destroyToolbar();
    destroyAnnotationWindow();
  });
}
