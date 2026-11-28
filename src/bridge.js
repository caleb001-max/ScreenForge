// ScreenForge — runtime bridge.
// Wraps the Electron preload API when running as a desktop app,
// otherwise falls back to plain browser APIs so the UI also works as a web preview.
'use strict';

(function () {
  const isElectron = !!(window.forge && window.forge.isElectron);
  const webLibrary = []; // in-memory recordings for browser mode
  let webSeq = 0;

  const electronBridge = {
    isElectron: true,
    invoke: (ch, data) => window.forge.invoke(ch, data),
    on: (ch, cb) => window.forge.on(ch, cb),

    async listSources() {
      const res = await window.forge.invoke('sources:list');
      return res && res.ok ? res.sources : [];
    },
    async prepareSource(sourceId) {
      await window.forge.invoke('capture:prepare', { sourceId });
    },
    async getSettings() {
      const res = await window.forge.invoke('settings:get');
      return res.settings;
    },
    async setSettings(partial) {
      const res = await window.forge.invoke('settings:set', partial);
      return res.settings;
    },
    async resetSettings() {
      const res = await window.forge.invoke('settings:reset');
      return res.settings;
    },
    async pickFolder() {
      return window.forge.invoke('app:pickFolder');
    },
    async versions() {
      return window.forge.invoke('app:versions');
    },
    async saveRecording(name, blob, wantFormat) {
      const buffer = new Uint8Array(await blob.arrayBuffer());
      return window.forge.invoke('rec:save', { name, buffer, wantFormat });
    },
    async saveShot(name, blob) {
      const buffer = new Uint8Array(await blob.arrayBuffer());
      return window.forge.invoke('rec:save', { name, buffer, wantFormat: 'shot' });
    },
    async listRecordings() {
      const res = await window.forge.invoke('rec:list');
      return res && res.ok ? res.items : [];
    },
    async getThumb(path) {
      const res = await window.forge.invoke('rec:thumb', { path });
      return res && res.ok ? res.thumb : null;
    },
    async deleteRec(item) { return window.forge.invoke('rec:delete', { path: item.path }); },
    async renameRec(item, name) { return window.forge.invoke('rec:rename', { path: item.path, name }); },
    async trimRec(item, start, end) { return window.forge.invoke('rec:trim', { path: item.path, start, end }); },
    async toGif(item, width) { return window.forge.invoke('rec:gif', { path: item.path, width }); },
    async toMp4(item) { return window.forge.invoke('rec:toMp4', { path: item.path }); },
    openRec(item) { return window.forge.invoke('rec:open', { path: item.path }); },
    openFolder(item) { return window.forge.invoke('rec:openFolder', { path: item.path }); },

    hudShow() { return window.forge.invoke('hud:show'); },
    hudHide() { return window.forge.invoke('hud:hide'); },
    hudState(state) { return window.forge.invoke('hud:state', state); },
    onHudAction(cb) { return window.forge.on('hud-action', cb); },

    stealth(on) { return window.forge.invoke('win:stealth', { on }); },
    winToggle() { return window.forge.invoke('win:toggle'); },
    trayVisible(on) { return window.forge.invoke('tray:visible', { on }); },
    sleepKeep(on) { return window.forge.invoke('sleep:keep', { on }); },

    annoShow() { return window.forge.invoke('anno:show'); },
    annoHide() { return window.forge.invoke('anno:hide'); },
    annoClear() { return window.forge.invoke('anno:clear'); },
    annoUndo() { return window.forge.invoke('anno:undo'); },
    annoPalette(data) { return window.forge.invoke('anno:palette', data); },
    onAnnoStroke(cb) { return window.forge.on('anno-stroke', cb); },

    async registerHotkeys(map) {
      return window.forge.invoke('hotkeys:register', { map });
    },
    onHotkey(cb) { return window.forge.on('hotkey', cb); },
    onWinState(cb) { return window.forge.on('win-state', cb); },
    winMinimize() { return window.forge.invoke('win:minimize'); },
    winMaximize() { return window.forge.invoke('win:maximize'); },
    winClose() { return window.forge.invoke('win:close'); },
  };

  // ---------------------------------------------------------------------------
  const webBridge = {
    isElectron: false,
    invoke: async () => ({ ok: false, error: 'desktop only' }),
    on: () => () => {},

    async listSources() {
      // Browser has no window enumeration; the OS picker handles it.
      return [
        { id: 'picker:screen', name: 'Entire screen', type: 'screen', thumbnail: '', generic: 'monitor' },
        { id: 'picker:window', name: 'Window / tab', type: 'window', thumbnail: '', generic: 'window' },
      ];
    },
    async prepareSource() { /* system picker appears at capture time */ },
    async getSettings() {
      try {
        return JSON.parse(localStorage.getItem('screenforge.settings')) || {};
      } catch { return {}; }
    },
    async setSettings(partial) {
      const cur = await this.getSettings();
      const next = {
        ...cur, ...partial,
        hotkeys: { ...(cur.hotkeys || {}), ...((partial && partial.hotkeys) || {}) },
        mic: { ...(cur.mic || {}), ...((partial && partial.mic) || {}) },
        webcam: { ...(cur.webcam || {}), ...((partial && partial.webcam) || {}) },
      };
      localStorage.setItem('screenforge.settings', JSON.stringify(next));
      return next;
    },
    async resetSettings() {
      localStorage.removeItem('screenforge.settings');
      return {};
    },
    async pickFolder() { return { ok: false, error: 'Folders are fixed in browser mode' }; },
    async versions() {
      return { ok: true, versions: { electron: '—', chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] || 'web', node: '—', ffmpeg: false }, outputDir: 'Downloads' };
    },

    async saveRecording(name, blob, wantFormat) {
      const id = 'web-' + (++webSeq);
      const url = URL.createObjectURL(blob);
      const item = {
        id, name, path: name, url, ext: (name.split('.').pop() || 'webm').toLowerCase(),
        kind: 'video', size: blob.size, created: Date.now(), duration: null, blob,
      };
      webLibrary.unshift(item);
      // Auto-download so the user keeps the file.
      const a = document.createElement('a');
      a.href = url; a.download = name;
      a.click();
      return { ok: true, path: name, name, size: blob.size, created: item.created, converted: false };
    },
    async saveShot(name, blob) {
      const id = 'web-' + (++webSeq);
      const url = URL.createObjectURL(blob);
      const item = {
        id, name, path: name, url, ext: (name.split('.').pop() || 'png').toLowerCase(),
        kind: 'shot', size: blob.size, created: Date.now(), duration: null, blob,
      };
      webLibrary.unshift(item);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      a.click();
      return { ok: true, path: name, name, size: blob.size, created: item.created };
    },
    async listRecordings() { return webLibrary.slice(); },
    async getThumb() { return null; },
    async deleteRec(item) {
      const i = webLibrary.indexOf(item);
      if (i >= 0) webLibrary.splice(i, 1);
      return { ok: true };
    },
    async renameRec(item, name) {
      const ext = item.name.split('.').pop();
      item.name = `${name}.${ext}`;
      item.path = item.name;
      return { ok: true, path: item.path, name: item.name };
    },
    async trimRec() { return { ok: false, error: 'Trim is available in the Windows app' }; },
    async toGif() { return { ok: false, error: 'GIF export is available in the Windows app' }; },
    async toMp4() { return { ok: false, error: 'MP4 conversion is available in the Windows app' }; },
    openRec(item) {
      if (item && item.url) window.open(item.url, '_blank');
      return { ok: true };
    },
    openFolder() {
      document.querySelector('[data-view="library"]')?.click();
      return { ok: true };
    },

    hudShow: async () => ({ ok: true }),
    hudHide: async () => ({ ok: true }),
    hudState: async () => ({ ok: true }),
    onHudAction: () => () => {},

    stealth: async () => ({ ok: true }),
    winToggle: async () => ({ ok: true }),
    trayVisible: async () => ({ ok: true }),
    sleepKeep: async () => ({ ok: true }),

    annoShow: async () => ({ ok: true }),
    annoHide: async () => ({ ok: true }),
    annoClear: async () => ({ ok: true }),
    annoUndo: async () => ({ ok: true }),
    annoPalette: async () => ({ ok: true }),
    onAnnoStroke: () => () => {},

    // Hotkeys work while the page is focused in browser mode.
    async registerHotkeys(map) {
      if (this._hotkeyHandler) window.removeEventListener('keydown', this._hotkeyHandler);
      this._hotkeyHandler = (e) => {
        const combo = webCombo(e);
        for (const [action, accel] of Object.entries(map || {})) {
          if (accel && accel.toLowerCase() === combo.toLowerCase()) {
            e.preventDefault();
            this._hotkeyCb && this._hotkeyCb({ action });
          }
        }
      };
      window.addEventListener('keydown', this._hotkeyHandler);
      return { ok: true, failed: [] };
    },
    onHotkey(cb) {
      this._hotkeyCb = cb;
      return () => { this._hotkeyCb = null; };
    },
    onWinState: () => () => {},
    winMinimize: async () => ({}),
    winMaximize: async () => ({}),
    winClose: async () => ({}),
  };

  function webCombo(e) {
    const parts = [];
    if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    let key = e.key;
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return '';
    if (key === ' ') key = 'Space';
    else if (key.length === 1) key = key.toUpperCase();
    parts.push(key);
    return parts.join('+');
  }

  window.SF = {
    isElectron,
    runtime: isElectron ? 'electron' : 'web',
    bridge: isElectron ? electronBridge : webBridge,
  };
})();
