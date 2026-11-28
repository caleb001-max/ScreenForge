// ScreenForge — application UI logic.
'use strict';

(function () {
  const { bridge, isElectron } = window.SF;
  const engine = new window.CaptureEngine();
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------
  const state = {
    settings: null,
    sources: [],
    selectedSourceId: null,
    mode: 'screen', // screen | window | region | camera
    region: null,
    recording: false,
    phase: 'idle', // idle | countdown | starting | recording
    paused: false,
    micMuted: false,
    libTab: 'rec',
    items: [],
    annoOn: false,
    annoTool: 'pen',
    annoColor: '#ff3b4e',
    annoSize: 5,
    trimItem: null,
    renameItem: null,
    hotkeyListening: null,
    autoStopTimer: null,
  };

  const DEFAULTS = {
    hotkeys: {
      record: 'CommandOrControl+Alt+R',
      pause: 'CommandOrControl+Alt+P',
      screenshot: 'CommandOrControl+Alt+S',
      annotate: 'CommandOrControl+Alt+A',
      micmute: 'CommandOrControl+Alt+M',
      stop: 'Alt+PrintScreen',
      showhide: 'CommandOrControl+Alt+H',
    },
    outputDir: '', format: 'mp4', quality: 'best', fps: 60, countdown: 3,
    autoStopMin: 0, showCursor: true, showHud: true, accent: 'violet', sysAudio: true,
    stealth: true, stealthTray: true,
    mic: { on: true, deviceId: '', gain: 1 },
    webcam: { on: false, deviceId: '', shape: 'circle', pos: 'br', size: 18 },
    region: null,
  };

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------
  function toast(type, msg) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const icon = type === 'error' ? '#i-close' : type === 'ok' ? '#i-check' : '#i-info';
    el.innerHTML = `<svg class="ic ic-16"><use href="${icon}"/></svg><span></span>`;
    el.querySelector('span').textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, 3600);
  }

  function fmtTime(ms) {
    const s = Math.floor(ms / 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  }
  function fmtDur(sec) {
    if (sec == null) return '';
    const s = Math.round(sec);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  function fmtSize(bytes) {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  }
  function fmtAccel(accel) {
    return accel
      .replace(/CommandOrControl/g, 'Ctrl')
      .replace(/Command/g, 'Cmd')
      .replace(/Control/g, 'Ctrl')
      .replace(/\+/g, ' + ');
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }
  $$('.modal').forEach((m) => {
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden');
    });
  });

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------
  async function loadSettings() {
    const saved = (await bridge.getSettings()) || {};
    state.settings = {
      ...DEFAULTS, ...saved,
      hotkeys: { ...DEFAULTS.hotkeys, ...(saved.hotkeys || {}) },
      mic: { ...DEFAULTS.mic, ...(saved.mic || {}) },
      webcam: { ...DEFAULTS.webcam, ...(saved.webcam || {}) },
    };
  }
  async function saveSettings() {
    state.settings = await bridge.setSettings(state.settings);
    applySettingsToUI();
  }

  function applyAccent(name) {
    document.documentElement.dataset.accent = name;
    $$('#accent-picker .accent-swatch').forEach((b) => b.classList.toggle('active', b.dataset.accent === name));
  }

  function applySettingsToUI() {
    const s = state.settings;
    applyAccent(s.accent);
    $('#audio-sys-toggle').checked = !!s.sysAudio;
    $('#audio-mic-toggle').checked = !!s.mic.on;
    $('#mic-gain').value = Math.round((s.mic.gain ?? 1) * 100);
    $('#mic-gain-val').textContent = `${Math.round((s.mic.gain ?? 1) * 100)}%`;
    $('#cam-toggle').checked = !!s.webcam.on;
    $('#cam-settings').classList.toggle('on', !!s.webcam.on);
    $('#cam-size').value = s.webcam.size;
    $('#cam-size-val').textContent = `${s.webcam.size}%`;
    $$('[data-cam-shape]').forEach((b) => b.classList.toggle('active', b.dataset.camShape === s.webcam.shape));
    $$('[data-cam-pos]').forEach((b) => b.classList.toggle('active', b.dataset.camPos === s.webcam.pos));
    $$('#format-seg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.format === s.format));
    $('#out-quality').value = s.quality;
    $('#out-fps').value = String(s.fps);
    $('#opt-countdown').value = String(s.countdown);
    $('#opt-autostop').value = String(s.autoStopMin);
    $('#opt-cursor').checked = !!s.showCursor;
    $('#opt-hud').checked = !!s.showHud;
    $('#opt-stealth').checked = s.stealth !== false;
    $('#opt-stealth-tray').checked = s.stealthTray !== false;
    $('#set-hud').checked = !!s.showHud;
    $('#set-cursor').checked = !!s.showCursor;
    $('#chip-countdown').textContent = s.countdown > 0 ? `${s.countdown}s countdown` : 'No countdown';
    $('#chip-format').textContent = `${s.format.toUpperCase()} · ${s.quality[0].toUpperCase() + s.quality.slice(1)}`;
    $('#chip-hotkey').lastChild.textContent = ' ' + fmtAccel(s.hotkeys.record);
    $$('#hk-list .hk-row').forEach((row) => {
      const accel = s.hotkeys[row.dataset.action];
      if (accel) row.querySelector('.btn-key').textContent = fmtAccel(accel);
    });
    if (state.region == null && s.region) state.region = s.region;
  }

  // -------------------------------------------------------------------------
  // Window controls (Electron)
  // -------------------------------------------------------------------------
  $('#btn-min').addEventListener('click', () => bridge.winMinimize());
  $('#btn-max').addEventListener('click', () => bridge.winMaximize());
  $('#btn-close').addEventListener('click', () => bridge.winClose());
  if (!isElectron) {
    $('.tb-controls').style.display = 'none';
  }

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------
  $$('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.nav-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $$('.view').forEach((v) => v.classList.remove('active'));
      $(`#view-${btn.dataset.view}`).classList.add('active');
      if (btn.dataset.view === 'library') refreshLibrary();
    });
  });

  // -------------------------------------------------------------------------
  // Source grid
  // -------------------------------------------------------------------------
  async function loadSources() {
    const sources = await bridge.listSources();
    state.sources = sources;
    const grid = $('#source-grid');
    grid.innerHTML = '';

    if (state.mode === 'camera') {
      const card = document.createElement('div');
      card.className = 'source-card selected';
      card.innerHTML = `
        <div class="source-generic"><svg class="ic"><use href="#i-camera"/></svg></div>
        <div class="source-info"><svg class="ic ic-14 accent-text"><use href="#i-camera"/></svg><b>Camera only</b></div>`;
      grid.appendChild(card);
      state.selectedSourceId = 'camera';
      return;
    }

    const wantType = state.mode === 'window' ? 'window' : 'screen';
    const filtered = sources.filter((s) => s.type === wantType || (state.mode === 'region' && s.type === 'screen'));

    filtered.forEach((src, i) => {
      const card = document.createElement('div');
      card.className = 'source-card' + ((i === 0 && !state.selectedSourceId) || src.id === state.selectedSourceId ? ' selected' : '');
      card.dataset.id = src.id;
      card.innerHTML = `
        <div class="source-type">${src.type}</div>
        <div class="source-check"><svg class="ic"><use href="#i-check"/></svg></div>
        ${src.thumbnail
          ? `<img class="source-thumb" src="${src.thumbnail}" alt="">`
          : `<div class="source-generic"><svg class="ic"><use href="#i-${src.generic || 'monitor'}"/></svg></div>`}
        <div class="source-info"><svg class="ic ic-14 accent-text"><use href="#i-${src.type === 'screen' ? 'monitor' : 'window'}"/></svg><b></b></div>`;
      card.querySelector('b').textContent = src.name;
      card.addEventListener('click', () => {
        $$('.source-card').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        state.selectedSourceId = src.id;
        if (state.mode === 'region') openRegionPicker();
      });
      grid.appendChild(card);
    });
    if (filtered.length && !state.selectedSourceId) state.selectedSourceId = filtered[0].id;
    if (state.mode === 'region' && state.region) {
      const note = document.createElement('div');
      note.className = 'source-card selected';
      note.style.cursor = 'pointer';
      note.innerHTML = `
        <div class="source-generic"><svg class="ic"><use href="#i-crop"/></svg></div>
        <div class="source-info"><svg class="ic ic-14 accent-text"><use href="#i-crop"/></svg><b>Custom region</b></div>`;
      note.addEventListener('click', openRegionPicker);
      grid.appendChild(note);
    }
  }

  $$('#mode-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#mode-seg .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.mode = btn.dataset.mode;
      state.selectedSourceId = null;
      loadSources();
      if (state.mode === 'region') openRegionPicker();
    });
  });

  // -------------------------------------------------------------------------
  // Region picker
  // -------------------------------------------------------------------------
  let regionDrag = null;
  async function openRegionPicker() {
    try {
      const dataUrl = await window.CaptureEngine.grabStill(state.selectedSourceId);
      $('#region-img').src = dataUrl;
      $('#region-box').style.display = 'none';
      $('#region-info').textContent = 'Drag on the preview to select an area';
      openModal('#modal-region');
    } catch (e) {
      toast('error', 'Could not capture the screen for region picking.');
    }
  }

  const stage = $('#region-stage');
  stage.addEventListener('pointerdown', (e) => {
    const r = stage.getBoundingClientRect();
    regionDrag = { x0: e.clientX - r.left, y0: e.clientY - r.top, r };
    const box = $('#region-box');
    box.style.display = 'block';
    box.style.left = `${regionDrag.x0}px`;
    box.style.top = `${regionDrag.y0}px`;
    box.style.width = '0px';
    box.style.height = '0px';
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!regionDrag) return;
    const { x0, y0, r } = regionDrag;
    const x1 = e.clientX - r.left, y1 = e.clientY - r.top;
    const left = Math.min(x0, x1), top = Math.min(y0, y1);
    const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    const box = $('#region-box');
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    regionDrag.rect = { left, top, w, h };
    const img = $('#region-img');
    const px = Math.round((w / r.width) * img.naturalWidth);
    const py = Math.round((h / r.height) * img.naturalHeight);
    $('#region-info').textContent = `Selection: ${px} × ${py} px`;
  });
  stage.addEventListener('pointerup', () => {
    if (regionDrag && regionDrag.rect && regionDrag.rect.w < 10) {
      $('#region-box').style.display = 'none';
    }
    regionDrag = null;
  });

  $('#region-confirm').addEventListener('click', () => {
    const rect = regionDrag?.rect || null;
    const box = $('#region-box');
    const r = stage.getBoundingClientRect();
    let sel = rect;
    if (!sel) {
      const s = { left: parseFloat(box.style.left), top: parseFloat(box.style.top), w: parseFloat(box.style.width), h: parseFloat(box.style.height) };
      if (!s.w || s.w < 10) { toast('error', 'Drag a region first.'); return; }
      sel = s;
    }
    state.region = {
      x: sel.left / r.width,
      y: sel.top / r.height,
      w: sel.w / r.width,
      h: sel.h / r.height,
    };
    state.settings.region = state.region;
    saveSettings();
    closeModal('#modal-region');
    toast('ok', `Region locked · ${Math.round(state.region.w * 1920)}×${Math.round(state.region.h * 1080)} (at 1080p)`);
  });

  // -------------------------------------------------------------------------
  // Devices (mic / webcam)
  // -------------------------------------------------------------------------
  async function loadDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === 'audioinput');
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const ms = $('#mic-select');
      const cs = $('#cam-select');
      ms.innerHTML = '';
      cs.innerHTML = '';
      mics.forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || `Microphone ${i + 1}`;
        ms.appendChild(o);
      });
      cams.forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || `Camera ${i + 1}`;
        cs.appendChild(o);
      });
      if (!mics.length) { const o = document.createElement('option'); o.textContent = 'Default microphone'; ms.appendChild(o); }
      if (!cams.length) { const o = document.createElement('option'); o.textContent = 'Default camera'; cs.appendChild(o); }
      if (state.settings.mic.deviceId) ms.value = state.settings.mic.deviceId;
      if (state.settings.webcam.deviceId) cs.value = state.settings.webcam.deviceId;
    } catch { /* device list optional */ }
  }
  navigator.mediaDevices?.addEventListener?.('devicechange', loadDevices);

  // -------------------------------------------------------------------------
  // Record flow
  // -------------------------------------------------------------------------
  function buildCfg() {
    const s = state.settings;
    return {
      mode: state.mode,
      sourceId: state.selectedSourceId,
      region: state.region,
      fps: Number(s.fps) || 60,
      showCursor: !!s.showCursor,
      sysAudio: !!s.sysAudio,
      mic: { on: !!s.mic.on, deviceId: s.mic.deviceId, gain: s.mic.gain ?? 1 },
      webcam: { ...s.webcam },
      countdownSec: 0, // countdown is handled by the UI layer
      format: s.format,
      quality: s.quality,
      compositeAnno: !isElectron || state.mode === 'camera',
    };
  }

  function resetRecordButton() {
    $('#btn-record').classList.remove('recording');
    $('#record-label').textContent = 'Start recording';
    $('.br-dot').style.borderRadius = '50%';
    $('#countdown-overlay').classList.add('hidden');
  }

  let countdownToken = 0;
  async function runCountdown(sec) {
    const token = ++countdownToken;
    $('#btn-record').classList.add('recording');
    $('#record-label').textContent = 'Cancel countdown';
    for (let n = sec; n > 0; n--) {
      if (token !== countdownToken) return false;
      $('#countdown-overlay').classList.remove('hidden');
      $('#countdown-num').textContent = n;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (token !== countdownToken) return false;
    $('#countdown-overlay').classList.add('hidden');
    return true;
  }

  async function startRecording() {
    if (state.phase === 'countdown') {
      countdownToken++; // invalidate the running countdown
      state.phase = 'idle';
      resetRecordButton();
      toast('', 'Countdown cancelled.');
      return;
    }
    if (state.phase !== 'idle' || state.recording) return;
    if (state.mode !== 'camera' && !state.selectedSourceId && isElectron) {
      toast('error', 'Pick a capture source first.');
      return;
    }
    if (state.mode === 'region' && !state.region) {
      openRegionPicker();
      toast('', 'Select a region, then press Record again.');
      return;
    }
    try {
      const cfg = buildCfg();
      if (Number(state.settings.countdown) > 0) {
        state.phase = 'countdown';
        const ready = await runCountdown(Number(state.settings.countdown));
        if (!ready) { state.phase = 'idle'; resetRecordButton(); return; }
      }
      state.phase = 'starting';
      const result = await engine.start(cfg);
      if (result !== 'started') {
        state.phase = 'idle';
        resetRecordButton();
        return;
      }
      state.recording = true;
      state.paused = false;
      state.micMuted = false;
      state.phase = 'recording';
      $('#preview-empty').classList.add('hidden');
      $('#rec-hud').classList.remove('hidden');
      $('#btn-record').classList.add('recording');
      $('#record-label').textContent = 'Stop recording';
      $('.br-dot').style.borderRadius = '3px';
      if (state.settings.stealth) {
        // Background mode: no window, no HUD, no tray — nothing shows that we record.
        bridge.sleepKeep(true);
        bridge.stealth(true);
        if (state.settings.stealthTray !== false) bridge.trayVisible(false);
        toast('ok', 'Background recording — ScreenForge is hidden. Alt+PrtSc stops & saves, Ctrl+Alt+H shows the window.');
      } else if (state.settings.showHud) {
        bridge.hudShow();
        bridge.hudState({ recording: true, paused: false, elapsed: 0, micMuted: false });
      }
      if (state.settings.autoStopMin > 0) {
        state.autoStopTimer = setTimeout(() => {
          toast('', 'Auto-stop timer reached — saving recording.');
          stopRecording();
        }, state.settings.autoStopMin * 60000);
      }
      toast('ok', 'Recording started.');
    } catch (e) {
      console.error(e);
      state.phase = 'idle';
      resetRecordButton();
      toast('error', e && e.name === 'NotAllowedError'
        ? 'Capture permission denied.'
        : 'Could not start recording: ' + (e.message || e));
    }
  }

  async function stopRecording() {
    if (!state.recording) return;
    clearTimeout(state.autoStopTimer);
    const res = await engine.stop();
    state.recording = false;
    state.paused = false;
    $('#rec-hud').classList.add('hidden');
    $('#btn-record').classList.remove('recording');
    $('#record-label').textContent = 'Start recording';
    $('.br-dot').style.borderRadius = '50%';
    bridge.hudHide();
    if (state.settings.stealth) {
      // Bring the app back so the save result is visible.
      bridge.sleepKeep(false);
      bridge.trayVisible(true);
      bridge.stealth(false);
    }
    state.phase = 'idle';
    resetRecordButton();
    if (res && res.blob) {
      const want = state.settings.format;
      const name = `ScreenForge ${stamp()}.${res.ext}`;
      toast('', 'Saving recording…');
      const saved = await bridge.saveRecording(name, res.blob, want);
      if (saved && saved.ok) {
        toast('ok', `Saved: ${saved.name}`);
        refreshLibrary();
      } else {
        toast('error', (saved && saved.error) || 'Could not save recording.');
      }
    }
  }

  function toggleRecord() {
    if (state.recording) stopRecording();
    else startRecording();
  }

  $('#btn-record').addEventListener('click', toggleRecord);
  $('#btn-stop').addEventListener('click', stopRecording);
  $('#btn-pause').addEventListener('click', togglePause);

  function togglePause() {
    if (!state.recording) return;
    if (state.paused) {
      engine.resume();
      state.paused = false;
      $('#btn-pause').classList.remove('active');
      $('.rec-dot').classList.remove('paused');
      toast('', 'Recording resumed.');
    } else {
      engine.pause();
      state.paused = true;
      $('#btn-pause').classList.add('active');
      $('.rec-dot').classList.add('paused');
      toast('', 'Recording paused.');
    }
    bridge.hudState({ recording: true, paused: state.paused, elapsed: engine.elapsed, micMuted: state.micMuted });
  }

  engine.on('tick', (ms) => {
    $('#rec-time').textContent = fmtTime(ms);
    if (state.recording) bridge.hudState({ recording: true, paused: state.paused, elapsed: ms, micMuted: state.micMuted });
  });

  engine.on('ended', () => {
    if (state.recording) {
      toast('', 'Screen share ended — saving recording.');
      stopRecording();
    }
  });

  // -------------------------------------------------------------------------
  // Screenshots
  // -------------------------------------------------------------------------
  async function takeScreenshot() {
    const blob = await engine.snapshot();
    if (!blob) {
      toast('error', 'Start recording first — screenshots capture the preview.');
      return;
    }
    const name = `Screenshot ${stamp()}.png`;
    const saved = await bridge.saveShot(name, blob);
    if (saved && saved.ok) toast('ok', `Screenshot saved: ${saved.name}`);
    else toast('error', 'Could not save screenshot.');
  }
  $('#btn-snap').addEventListener('click', takeScreenshot);

  // -------------------------------------------------------------------------
  // Annotation
  // -------------------------------------------------------------------------
  function toggleAnno() {
    state.annoOn = !state.annoOn;
    $('#anno-bar').classList.toggle('hidden', !state.annoOn);
    $('#btn-anno').classList.toggle('active', state.annoOn);
    if (isElectron) {
      if (state.annoOn) {
        bridge.annoShow();
        bridge.annoPalette({ color: state.annoColor, tool: state.annoTool, size: state.annoSize });
      } else {
        bridge.annoHide();
      }
    }
    toast('', state.annoOn ? 'Draw-on-screen enabled — draw anywhere.' : 'Draw-on-screen disabled.');
  }
  $('#btn-anno').addEventListener('click', toggleAnno);

  $$('.anno-tool').forEach((b) => b.addEventListener('click', () => {
    $$('.anno-tool').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.annoTool = b.dataset.tool;
    bridge.annoPalette({ tool: state.annoTool });
  }));
  $$('.anno-color').forEach((b) => b.addEventListener('click', () => {
    $$('.anno-color').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.annoColor = b.dataset.color;
    bridge.annoPalette({ color: state.annoColor });
  }));
  $('#anno-undo').addEventListener('click', () => {
    engine.undoStroke();
    bridge.annoUndo();
  });
  $('#anno-clear').addEventListener('click', () => {
    engine.clearStrokes();
    bridge.annoClear();
  });

  // Strokes from the desktop annotation overlay (vector events, normalized coords)
  bridge.onAnnoStroke((msg) => {
    if (!msg) return;
    if (msg.op === 'clear') engine.clearStrokes();
    else if (msg.op === 'undo') engine.undoStroke();
    else engine.addStroke(msg);
  });

  // Drawing directly on the preview canvas (web mode / camera mode)
  const canvas = $('#preview-canvas');
  let drawing = false;
  let currentStroke = null;
  function canvasPoint(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.annoOn || isElectron) return;
    drawing = true;
    currentStroke = { tool: state.annoTool, color: state.annoColor, size: state.annoSize, points: [canvasPoint(e)] };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing || !currentStroke) return;
    currentStroke.points.push(canvasPoint(e));
  });
  canvas.addEventListener('pointerup', () => {
    if (currentStroke && currentStroke.points.length) engine.addStroke(currentStroke);
    drawing = false;
    currentStroke = null;
  });

  // -------------------------------------------------------------------------
  // Preview canvas <-> engine
  // -------------------------------------------------------------------------
  function previewLoop() {
    if (engine.canvas && state.recording) {
      const ctx = canvas.getContext('2d');
      if (canvas.width !== engine.canvas.width || canvas.height !== engine.canvas.height) {
        canvas.width = engine.canvas.width;
        canvas.height = engine.canvas.height;
      }
      ctx.drawImage(engine.canvas, 0, 0);
    }
    requestAnimationFrame(previewLoop);
  }
  requestAnimationFrame(previewLoop);

  // Audio meters
  setInterval(() => {
    if (state.recording) {
      const lv = engine.levels();
      $('#audio-sys-meter').style.width = `${Math.round(lv.sys * 100)}%`;
      $('#audio-mic-meter').style.width = `${Math.round(lv.mic * 100)}%`;
    }
  }, 120);

  // -------------------------------------------------------------------------
  // Settings bindings
  // -------------------------------------------------------------------------
  $('#audio-sys-toggle').addEventListener('change', (e) => { state.settings.sysAudio = e.target.checked; saveSettings(); });
  $('#audio-mic-toggle').addEventListener('change', (e) => { state.settings.mic.on = e.target.checked; saveSettings(); });
  $('#mic-select').addEventListener('change', (e) => { state.settings.mic.deviceId = e.target.value; saveSettings(); });
  $('#mic-gain').addEventListener('input', (e) => {
    const g = Number(e.target.value) / 100;
    state.settings.mic.gain = g;
    $('#mic-gain-val').textContent = `${e.target.value}%`;
    engine.setMicGain(g);
    saveSettings();
  });
  $('#cam-toggle').addEventListener('change', (e) => {
    state.settings.webcam.on = e.target.checked;
    $('#cam-settings').classList.toggle('on', e.target.checked);
    saveSettings();
  });
  $('#cam-select').addEventListener('change', (e) => { state.settings.webcam.deviceId = e.target.value; saveSettings(); });
  $$('[data-cam-shape]').forEach((b) => b.addEventListener('click', () => {
    state.settings.webcam.shape = b.dataset.camShape;
    saveSettings();
  }));
  $$('[data-cam-pos]').forEach((b) => b.addEventListener('click', () => {
    state.settings.webcam.pos = b.dataset.camPos;
    saveSettings();
  }));
  $('#cam-size').addEventListener('input', (e) => {
    state.settings.webcam.size = Number(e.target.value);
    $('#cam-size-val').textContent = `${e.target.value}%`;
    saveSettings();
  });
  $$('#format-seg .seg-btn').forEach((b) => b.addEventListener('click', () => {
    state.settings.format = b.dataset.format;
    saveSettings();
  }));
  $('#out-quality').addEventListener('change', (e) => { state.settings.quality = e.target.value; saveSettings(); });
  $('#out-fps').addEventListener('change', (e) => { state.settings.fps = Number(e.target.value); saveSettings(); });
  $('#opt-countdown').addEventListener('change', (e) => { state.settings.countdown = Number(e.target.value); saveSettings(); });
  $('#opt-autostop').addEventListener('change', (e) => { state.settings.autoStopMin = Number(e.target.value); saveSettings(); });
  $('#opt-cursor').addEventListener('change', (e) => { state.settings.showCursor = e.target.checked; saveSettings(); });
  $('#opt-hud').addEventListener('change', (e) => { state.settings.showHud = e.target.checked; saveSettings(); });
  $('#opt-stealth').addEventListener('change', (e) => {
    state.settings.stealth = e.target.checked;
    saveSettings();
    toast('', e.target.checked
      ? 'Background mode ON — nothing will show while recording.'
      : 'Background mode OFF — the HUD will show while recording.');
  });
  $('#opt-stealth-tray').addEventListener('change', (e) => { state.settings.stealthTray = e.target.checked; saveSettings(); });
  $('#set-hud').addEventListener('change', (e) => { state.settings.showHud = e.target.checked; saveSettings(); });
  $('#set-cursor').addEventListener('change', (e) => { state.settings.showCursor = e.target.checked; saveSettings(); });

  async function changeFolder() {
    const res = await bridge.pickFolder();
    if (res && res.ok && res.path) {
      state.settings.outputDir = res.path;
      saveSettings();
      $('#out-folder').textContent = res.path;
      $('#set-folder').textContent = res.path;
      toast('ok', 'Output folder updated.');
    }
  }
  $('#btn-folder').addEventListener('click', changeFolder);
  $('#set-btn-folder').addEventListener('click', changeFolder);

  $('#btn-reset-settings').addEventListener('click', async () => {
    state.settings = await bridge.resetSettings();
    await loadSettings();
    applySettingsToUI();
    toast('ok', 'Settings reset to defaults.');
  });

  $$('#accent-picker .accent-swatch').forEach((b) => b.addEventListener('click', () => {
    state.settings.accent = b.dataset.accent;
    applyAccent(b.dataset.accent);
    saveSettings();
  }));

  // -------------------------------------------------------------------------
  // Hotkeys
  // -------------------------------------------------------------------------
  $$('#hk-list .hk-row').forEach((row) => {
    const btn = row.querySelector('.btn-key');
    btn.addEventListener('click', () => {
      if (state.hotkeyListening) {
        state.hotkeyListening.classList.remove('listening');
      }
      state.hotkeyListening = btn;
      btn.classList.add('listening');
      btn.textContent = 'Press keys…';
    });
  });

  window.addEventListener('keydown', (e) => {
    if (state.hotkeyListening) {
      e.preventDefault();
      const parts = [];
      if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      let key = e.key;
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return;
      if (key === ' ') key = 'Space';
      else if (key.length === 1) key = key.toUpperCase();
      parts.push(key);
      const accel = parts.join('+');
      const row = state.hotkeyListening.closest('.hk-row');
      const action = row.dataset.action;
      state.settings.hotkeys[action] = accel;
      state.hotkeyListening.textContent = fmtAccel(accel);
      state.hotkeyListening.classList.remove('listening');
      state.hotkeyListening = null;
      saveSettings().then(registerHotkeys);
      return;
    }
    // Escape closes modals
    if (e.key === 'Escape') $$('.modal').forEach((m) => m.classList.add('hidden'));
  });

  async function registerHotkeys() {
    const res = await bridge.registerHotkeys(state.settings.hotkeys);
    if (res && res.failed && res.failed.length && isElectron) {
      toast('error', `Some hotkeys are in use by other apps: ${res.failed.join(', ')}`);
    }
  }

  bridge.onHotkey(({ action }) => {
    switch (action) {
      case 'record': toggleRecord(); break;
      case 'stop': stopRecording(); break;
      case 'pause': togglePause(); break;
      case 'screenshot': takeScreenshot(); break;
      case 'annotate': toggleAnno(); break;
      case 'showhide': bridge.winToggle(); break;
      case 'micmute':
        state.micMuted = !state.micMuted;
        engine.setMicMuted(state.micMuted);
        $('#btn-micmute').innerHTML = `<svg class="ic"><use href="#i-mic${state.micMuted ? '-off' : ''}"/></svg>`;
        toast('', state.micMuted ? 'Microphone muted.' : 'Microphone live.');
        break;
    }
  });

  $('#btn-micmute').addEventListener('click', () => {
    state.micMuted = !state.micMuted;
    engine.setMicMuted(state.micMuted);
    $('#btn-micmute').innerHTML = `<svg class="ic"><use href="#i-mic${state.micMuted ? '-off' : ''}"/></svg>`;
    toast('', state.micMuted ? 'Microphone muted.' : 'Microphone live.');
  });

  // HUD toolbar actions
  bridge.onHudAction(({ action }) => {
    switch (action) {
      case 'toggle': toggleRecord(); break;
      case 'pause': togglePause(); break;
      case 'stop': stopRecording(); break;
      case 'screenshot': takeScreenshot(); break;
      case 'micmute': $('#btn-micmute').click(); break;
    }
  });

  // -------------------------------------------------------------------------
  // Library
  // -------------------------------------------------------------------------
  async function refreshLibrary() {
    state.items = await bridge.listRecordings();
    renderLibrary();
  }

  function renderLibrary() {
    const grid = $('#lib-grid');
    grid.innerHTML = '';
    const items = state.items.filter((it) =>
      state.libTab === 'rec' ? it.kind !== 'shot' : it.kind === 'shot');
    $('#lib-empty').classList.toggle('hidden', items.length > 0);
    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'lib-card';
      card.innerHTML = `
        <div class="lib-thumb">
          <div class="ph"><svg class="ic ic-48 muted-text"><use href="#i-${item.kind === 'shot' ? 'image' : 'play'}"/></svg></div>
          <div class="lib-kind">${item.kind === 'shot' ? 'screenshot' : item.ext}</div>
          ${item.duration ? `<div class="lib-dur">${fmtDur(item.duration)}</div>` : ''}
        </div>
        <div class="lib-body">
          <div class="lib-name"></div>
          <div class="lib-meta">${fmtSize(item.size)} · ${new Date(item.created).toLocaleString()}</div>
          <div class="lib-actions">
            <button class="btn-icon" data-act="play" title="Play / preview"><svg class="ic ic-16"><use href="#i-play"/></svg></button>
            ${item.kind === 'video' ? `
              <button class="btn-icon" data-act="trim" title="Trim"><svg class="ic ic-16"><use href="#i-scissors"/></svg></button>
              <button class="btn-icon" data-act="gif" title="Export GIF"><svg class="ic ic-16"><use href="#i-gif"/></svg></button>
              ${item.ext !== 'mp4' ? `<button class="btn-icon" data-act="mp4" title="Convert to MP4"><svg class="ic ic-16"><use href="#i-download"/></svg></button>` : ''}` : ''}
            <button class="btn-icon" data-act="rename" title="Rename"><svg class="ic ic-16"><use href="#i-edit"/></svg></button>
            <button class="btn-icon" data-act="folder" title="Show in folder"><svg class="ic ic-16"><use href="#i-folder"/></svg></button>
            <button class="btn-icon danger" data-act="delete" title="Delete"><svg class="ic ic-16"><use href="#i-trash"/></svg></button>
          </div>
        </div>`;
      card.querySelector('.lib-name').textContent = item.name;

      // thumbnail (lazy)
      const thumbWrap = card.querySelector('.lib-thumb');
      if (item.kind !== 'shot') {
        bridge.getThumb(item.path).then((thumb) => {
          if (thumb) {
            const img = document.createElement('img');
            img.src = thumb;
            thumbWrap.prepend(img);
          }
        });
      } else if (item.url) {
        const img = document.createElement('img');
        img.src = item.url;
        thumbWrap.prepend(img);
      }

      card.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', () => libAction(btn.dataset.act, item));
      });
      card.querySelector('.lib-thumb').addEventListener('click', () => libAction('play', item));
      grid.appendChild(card);
    });
  }

  async function libAction(act, item) {
    switch (act) {
      case 'play': {
        $('#play-title').textContent = item.name;
        const video = $('#play-video');
        const image = $('#play-image');
        if (item.kind === 'shot') {
          video.classList.add('hidden');
          image.classList.remove('hidden');
          image.src = item.url;
        } else {
          image.classList.add('hidden');
          video.classList.remove('hidden');
          video.src = item.url;
        }
        openModal('#modal-play');
        break;
      }
      case 'trim': {
        if (!isElectron) { toast('error', 'Trim is available in the Windows app.'); return; }
        state.trimItem = item;
        const video = $('#trim-video');
        video.src = item.url;
        video.onloadedmetadata = () => {
          $('#trim-start').value = '0';
          $('#trim-end').value = '100';
          $('#trim-start-val').textContent = '0:00';
          $('#trim-end-val').textContent = fmtDur(video.duration);
        };
        openModal('#modal-trim');
        break;
      }
      case 'gif': {
        toast('', 'Exporting GIF…');
        const res = await bridge.toGif(item, 480);
        if (res && res.ok) { toast('ok', `GIF saved: ${res.name}`); refreshLibrary(); }
        else toast('error', (res && res.error) || 'GIF export failed.');
        break;
      }
      case 'mp4': {
        toast('', 'Converting to MP4…');
        const res = await bridge.toMp4(item);
        if (res && res.ok) { toast('ok', `Converted: ${res.name}`); refreshLibrary(); }
        else toast('error', (res && res.error) || 'Conversion failed.');
        break;
      }
      case 'rename': {
        state.renameItem = item;
        $('#rename-input').value = item.name.replace(/\.[^.]+$/, '');
        openModal('#modal-rename');
        break;
      }
      case 'folder': bridge.openFolder(item); break;
      case 'delete': {
        await bridge.deleteRec(item);
        toast('ok', 'Deleted.');
        refreshLibrary();
        break;
      }
    }
  }

  // Trim modal
  const trimVideo = $('#trim-video');
  function trimPctToSec(pct) {
    return (Number(pct) / 100) * (trimVideo.duration || 0);
  }
  $('#trim-start').addEventListener('input', (e) => {
    $('#trim-start-val').textContent = fmtDur(trimPctToSec(e.target.value));
    if (trimPctToSec(e.target.value) > trimPctToSec($('#trim-end').value)) {
      $('#trim-end').value = e.target.value;
      $('#trim-end-val').textContent = fmtDur(trimPctToSec(e.target.value));
    }
  });
  $('#trim-end').addEventListener('input', (e) => {
    $('#trim-end-val').textContent = fmtDur(trimPctToSec(e.target.value));
    if (trimPctToSec(e.target.value) < trimPctToSec($('#trim-start').value)) {
      $('#trim-start').value = e.target.value;
      $('#trim-start-val').textContent = fmtDur(trimPctToSec(e.target.value));
    }
  });
  $('#trim-save').addEventListener('click', async () => {
    const start = trimPctToSec($('#trim-start').value);
    const end = trimPctToSec($('#trim-end').value);
    if (end - start < 0.3) { toast('error', 'Pick a longer range.'); return; }
    const res = await bridge.trimRec(state.trimItem, start.toFixed(2), end.toFixed(2));
    if (res && res.ok) { toast('ok', `Trimmed copy saved: ${res.name}`); closeModal('#modal-trim'); refreshLibrary(); }
    else toast('error', (res && res.error) || 'Trim failed.');
  });

  // Rename modal
  $('#rename-save').addEventListener('click', async () => {
    const name = $('#rename-input').value.trim();
    if (!name) return;
    const res = await bridge.renameRec(state.renameItem, name);
    if (res && res.ok) { toast('ok', 'Renamed.'); closeModal('#modal-rename'); refreshLibrary(); }
    else toast('error', 'Rename failed.');
  });

  $$('#lib-tabs .seg-btn').forEach((b) => b.addEventListener('click', () => {
    $$('#lib-tabs .seg-btn').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.libTab = b.dataset.tab;
    renderLibrary();
  }));
  $('#btn-refresh-lib').addEventListener('click', refreshLibrary);
  $('#btn-open-folder').addEventListener('click', () => bridge.openFolder({ path: state.settings.outputDir || '' }));

  // -------------------------------------------------------------------------
  // About
  // -------------------------------------------------------------------------
  async function loadVersions() {
    const res = await bridge.versions();
    if (res && res.versions) {
      const v = res.versions;
      $('#about-versions').innerHTML = `
        <div class="v-row"><span>ScreenForge</span><span class="mono">1.0.0</span></div>
        <div class="v-row"><span>Electron</span><span class="mono">${v.electron || '—'}</span></div>
        <div class="v-row"><span>Chromium</span><span class="mono">${v.chrome || '—'}</span></div>
        <div class="v-row"><span>Node</span><span class="mono">${v.node || '—'}</span></div>
        <div class="v-row"><span>ffmpeg</span><span class="mono">${v.ffmpeg ? 'bundled' : 'run npm install to enable'}</span></div>
        <div class="v-row"><span>Recordings folder</span><span class="mono small">${res.outputDir || 'Downloads'}</span></div>`;
      if (res.outputDir) {
        $('#out-folder').textContent = res.outputDir;
        $('#set-folder').textContent = res.outputDir;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Init
  // -------------------------------------------------------------------------
  async function init() {
    await loadSettings();
    applySettingsToUI();
    loadSources();
    loadDevices();
    registerHotkeys();
    loadVersions();
    refreshLibrary();
  }
  init();
})();
