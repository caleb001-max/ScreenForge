// ScreenForge — capture engine.
// Composites display/camera + webcam overlay + annotation layer onto a canvas,
// mixes system audio + microphone, and records with MediaRecorder.
'use strict';

(function () {
  const QUALITY_BPS = { good: 6e6, better: 10e6, best: 16e6, lossless: 32e6 };

  function pickMime(format) {
    const candidates = format === 'mp4'
      ? ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    for (const m of candidates) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch { /* keep looking */ }
    }
    return '';
  }

  function makeVideoEl(stream) {
    const v = document.createElement('video');
    v.srcObject = stream;
    v.muted = true;
    v.playsInline = true;
    v.style.cssText = 'position:fixed;left:-9999px;top:0;width:4px;height:4px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
    return v;
  }

  class CaptureEngine {
    constructor() {
      this.state = 'idle'; // idle | countdown | recording | paused
      this.listeners = {};
      this.cfg = null;
      this.canvas = null;
      this.ctx = null;
      this.annoCanvas = null;
      this.annoCtx = null;
      this.strokes = [];
      this.displayStream = null;
      this.micStream = null;
      this.camStream = null;
      this.recorder = null;
      this.chunks = [];
      this.recBlob = null;
      this.recMime = '';
      this.els = {};
      this.audio = {};
      this.elapsed = 0;
      this._tick = null;
      this._raf = null;
      this._t0 = 0;
      this.outW = 1280;
      this.outH = 720;
    }

    on(ev, cb) { (this.listeners[ev] = this.listeners[ev] || []).push(cb); }
    emit(ev, data) { (this.listeners[ev] || []).forEach((cb) => { try { cb(data); } catch { /* listener error */ } }); }

    async start(cfg) {
      if (this.state !== 'idle') return;
      this.cfg = cfg;

      // Countdown
      if (cfg.countdownSec > 0) {
        this.state = 'countdown';
        for (let n = cfg.countdownSec; n > 0; n--) {
          this.emit('countdown', n);
          await new Promise((r) => setTimeout(r, 1000));
          if (this.state !== 'countdown') return 'aborted'; // aborted
        }
        this.emit('countdown', 0);
      }

      // ---- video source ----
      if (cfg.mode === 'camera') {
        this.camStream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: cfg.webcam.deviceId || undefined, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        this.els.camMain = makeVideoEl(this.camStream);
        await this.els.camMain.play();
      } else {
        if (window.SF && !window.SF.isElectron) {
          /* web: system picker at capture time */
        } else {
          await window.SF.bridge.prepareSource(cfg.sourceId);
        }
        try {
          this.displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: cfg.fps, max: cfg.fps }, cursor: cfg.showCursor ? 'always' : 'never' },
            audio: true,
          });
        } catch (e) {
          // Retry without the cursor hint (some browsers reject unknown constraints).
          try {
            this.displayStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: cfg.fps, max: cfg.fps } }, audio: true });
          } catch (e2) {
            try {
              this.displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
            } catch (e3) {
              this.state = 'idle';
              throw e3;
            }
          }
        }
        this.els.display = makeVideoEl(this.displayStream);
        await this.els.display.play();
        this.displayStream.getVideoTracks()[0].addEventListener('ended', () => {
          if (this.state === 'recording' || this.state === 'paused') this.emit('ended');
        });
      }

      // ---- webcam overlay (when not camera-only mode) ----
      if (cfg.mode !== 'camera' && cfg.webcam.on) {
        try {
          this.camStream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: cfg.webcam.deviceId || undefined, width: { ideal: 640 }, height: { ideal: 480 } },
          });
          this.els.camOverlay = makeVideoEl(this.camStream);
          await this.els.camOverlay.play();
        } catch { /* webcam optional */ }
      }

      // ---- output size ----
      let srcW = 1280, srcH = 720;
      const track = (this.displayStream || this.camStream).getVideoTracks()[0];
      const st = track.getSettings ? track.getSettings() : {};
      srcW = st.width || this.els.display?.videoWidth || this.els.camMain?.videoWidth || 1280;
      srcH = st.height || this.els.display?.videoHeight || this.els.camMain?.videoHeight || 720;
      let outW = srcW, outH = srcH;
      if (cfg.mode === 'region' && cfg.region) {
        outW = Math.max(160, Math.round(srcW * cfg.region.w));
        outH = Math.max(90, Math.round(srcH * cfg.region.h));
      }
      const maxW = 3840;
      if (outW > maxW) { outH = Math.round(outH * maxW / outW); outW = maxW; }
      outW = outW & ~1; outH = outH & ~1;
      this.outW = outW; this.outH = outH;

      // ---- compositing canvases ----
      this.canvas = document.createElement('canvas');
      this.canvas.width = outW; this.canvas.height = outH;
      this.ctx = this.canvas.getContext('2d');
      this.annoCanvas = document.createElement('canvas');
      this.annoCanvas.width = outW; this.annoCanvas.height = outH;
      this.annoCtx = this.annoCanvas.getContext('2d');

      // ---- audio graph ----
      const wantAudio = (cfg.sysAudio && cfg.mode !== 'camera') || cfg.mic.on;
      let mixedTrack = null;
      if (wantAudio) {
        try {
          const actx = new (window.AudioContext || window.webkitAudioContext)();
          await actx.resume();
          const dest = actx.createMediaStreamDestination();
          this.audio = { actx, dest, micGain: null, sysGain: null, micAn: null, sysAn: null };

          const sysTrack = this.displayStream && this.displayStream.getAudioTracks()[0];
          if (cfg.sysAudio && sysTrack) {
            const src = actx.createMediaStreamSource(new MediaStream([sysTrack]));
            const gain = actx.createGain();
            const an = actx.createAnalyser(); an.fftSize = 256;
            src.connect(gain); gain.connect(an); gain.connect(dest);
            this.audio.sysGain = gain; this.audio.sysAn = an;
          }
          if (cfg.mic.on) {
            try {
              this.micStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                  deviceId: cfg.mic.deviceId || undefined,
                  echoCancellation: true, noiseSuppression: true, autoGainControl: false,
                },
              });
              const src = actx.createMediaStreamSource(this.micStream);
              const gain = actx.createGain();
              gain.gain.value = cfg.mic.gain ?? 1;
              const an = actx.createAnalyser(); an.fftSize = 256;
              src.connect(gain); gain.connect(an); gain.connect(dest);
              this.audio.micGain = gain; this.audio.micAn = an;
            } catch { /* mic optional */ }
          }
          mixedTrack = dest.stream.getAudioTracks()[0] || null;
        } catch { /* audio optional */ }
      }

      // ---- MediaRecorder ----
      const fps = cfg.fps || 60;
      // Manual frame capture (captureStream(0) + requestFrame): compositor-driven
      // capture freezes in hidden windows; this keeps recording in background mode.
      const canvasStream = this.canvas.captureStream(0);
      this.videoTrack = canvasStream.getVideoTracks()[0] || null;
      const tracks = [];
      if (this.videoTrack) tracks.push(this.videoTrack);
      if (mixedTrack) tracks.push(mixedTrack);
      const recStream = new MediaStream(tracks);

      this.recMime = pickMime(cfg.format || 'webm');
      const scale = Math.max(0.5, Math.min(2.5, (outW * outH) / (1920 * 1080)));
      const bps = Math.round((QUALITY_BPS[cfg.quality] || QUALITY_BPS.best) * scale);
      const opts = { videoBitsPerSecond: bps };
      if (this.recMime) opts.mimeType = this.recMime;

      try {
        this.recorder = new MediaRecorder(recStream, opts);
      } catch {
        this.recorder = new MediaRecorder(recStream);
        this.recMime = this.recorder.mimeType || 'video/webm';
      }
      this.chunks = [];
      this.recBlob = null;
      this.recorder.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
      this.recorder.onstop = () => {
        const type = (this.recMime || 'video/webm').split(';')[0];
        this.recBlob = new Blob(this.chunks, { type });
      };

      // ---- go ----
      this.elapsed = 0;
      this._t0 = performance.now();
      this.state = 'recording';
      this.recorder.start(1000);
      this._loop();
      this._tick = setInterval(() => {
        if (this.state === 'recording') {
          this.elapsed = performance.now() - this._t0;
          this.emit('tick', this.elapsed);
        }
      }, 250);
      this.emit('state', this.state);
      this.emit('tick', 0);
      return 'started';
    }

    _loop() {
      // Hidden windows throttle requestAnimationFrame to zero, which would freeze
      // the recording during background capture — fall back to a timer there.
      const interval = Math.max(4, Math.round(1000 / (this.cfg.fps || 30)));
      const draw = () => {
        if (this.state !== 'recording' && this.state !== 'paused') return;
        this.drawFrame();
        if (typeof document !== 'undefined' && document.hidden) {
          this._drawTimer = setTimeout(draw, interval);
        } else {
          this._raf = requestAnimationFrame(draw);
        }
      };
      this._raf = requestAnimationFrame(draw);
    }

    drawFrame() {
      const { ctx, canvas, cfg } = this;
      if (!ctx || !cfg) return;
      const W = canvas.width, H = canvas.height;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);

      if (cfg.mode === 'camera' && this.els.camMain) {
        ctx.drawImage(this.els.camMain, 0, 0, W, H);
      } else if (this.els.display) {
        const v = this.els.display;
        const vw = v.videoWidth || 1280, vh = v.videoHeight || 720;
        if (cfg.mode === 'region' && cfg.region) {
          const sx = vw * cfg.region.x, sy = vh * cfg.region.y;
          const sw = vw * cfg.region.w, sh = vh * cfg.region.h;
          ctx.drawImage(v, sx, sy, sw, sh, 0, 0, W, H);
        } else {
          ctx.drawImage(v, 0, 0, vw, vh, 0, 0, W, H);
        }
      }

      // webcam overlay
      if (cfg.mode !== 'camera' && cfg.webcam.on && this.els.camOverlay && this.els.camOverlay.videoWidth) {
        const cam = this.els.camOverlay;
        const size = W * (cfg.webcam.size || 18) / 100;
        const margin = W * 0.028;
        let x = margin, y = margin;
        const pos = cfg.webcam.pos || 'br';
        if (pos.includes('r')) x = W - size - margin;
        if (pos.includes('b')) y = H - size - margin;
        const shape = cfg.webcam.shape || 'circle';
        ctx.save();
        ctx.beginPath();
        if (shape === 'circle') {
          ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
        } else {
          const r = size * 0.12;
          const w = size, h = size * 0.75;
          const yy = y + (size - h) / 2;
          ctx.roundRect ? ctx.roundRect(x, yy, w, h, r) : ctx.rect(x, yy, w, h);
        }
        ctx.clip();
        if (shape === 'circle') {
          ctx.drawImage(cam, x, y, size, size);
        } else {
          const w = size, h = size * 0.75;
          ctx.drawImage(cam, x, y + (size - h) / 2, w, h);
        }
        ctx.restore();
        // glow border
        ctx.beginPath();
        ctx.lineWidth = Math.max(2, W / 640);
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        if (shape === 'circle') ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
        else {
          const r = size * 0.12, w = size, h = size * 0.75, yy = y + (size - h) / 2;
          ctx.roundRect ? ctx.roundRect(x, yy, w, h, r) : ctx.rect(x, yy, w, h);
        }
        ctx.stroke();
      }

      // annotation layer (used in web mode / camera mode; in desktop fullscreen
      // mode the transparent overlay window is captured naturally)
      if (this.cfg.compositeAnno) {
        ctx.drawImage(this.annoCanvas, 0, 0);
      }

      // push the fresh frame into the recording stream (manual capture mode)
      if (this.videoTrack && this.videoTrack.requestFrame) {
        try { this.videoTrack.requestFrame(); } catch { /* not ready yet */ }
      }
    }

    // ---- annotations ----
    addStroke(stroke) {
      this.strokes.push(stroke);
      this._redrawAnno();
    }
    undoStroke() {
      this.strokes.pop();
      this._redrawAnno();
    }
    clearStrokes() {
      this.strokes = [];
      this._redrawAnno();
    }
    _redrawAnno() {
      if (!this.annoCtx) return;
      const c = this.annoCtx, W = this.annoCanvas.width, H = this.annoCanvas.height;
      c.clearRect(0, 0, W, H);
      for (const s of this.strokes) {
        const pts = s.points || [];
        if (!pts.length) continue;
        c.save();
        c.lineCap = 'round';
        c.lineJoin = 'round';
        const scale = W / 1200;
        if (s.tool === 'eraser') {
          c.globalCompositeOperation = 'destination-out';
          c.strokeStyle = 'rgba(0,0,0,1)';
          c.lineWidth = (s.size || 6) * scale * 2.2;
        } else if (s.tool === 'highlight') {
          c.globalAlpha = 0.38;
          c.strokeStyle = s.color || '#ff3b4e';
          c.lineWidth = (s.size || 6) * scale * 2.6;
        } else if (s.tool === 'arrow') {
          c.globalAlpha = 1;
          c.strokeStyle = s.color || '#ff3b4e';
          c.lineWidth = (s.size || 6) * scale * 1.35;
        } else {
          c.globalAlpha = 1;
          c.strokeStyle = s.color || '#ff3b4e';
          c.lineWidth = (s.size || 6) * scale * 1.35;
        }
        if (s.tool === 'arrow' && pts.length >= 2) {
          const a = pts[0], b = pts[pts.length - 1];
          const ax = a.x * W, ay = a.y * H, bx = b.x * W, by = b.y * H;
          c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke();
          const ang = Math.atan2(by - ay, bx - ax);
          const head = Math.max(12, (s.size || 6) * scale * 3.4);
          c.beginPath();
          c.moveTo(bx, by);
          c.lineTo(bx - head * Math.cos(ang - Math.PI / 7), by - head * Math.sin(ang - Math.PI / 7));
          c.moveTo(bx, by);
          c.lineTo(bx - head * Math.cos(ang + Math.PI / 7), by - head * Math.sin(ang + Math.PI / 7));
          c.stroke();
        } else {
          c.beginPath();
          c.moveTo(pts[0].x * W, pts[0].y * H);
          for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x * W, pts[i].y * H);
          if (pts.length === 1) c.lineTo(pts[0].x * W + 0.5, pts[0].y * H);
          c.stroke();
        }
        c.restore();
      }
    }

    // ---- audio meters ----
    levels() {
      const out = { sys: 0, mic: 0 };
      const rms = (an) => {
        if (!an) return 0;
        const buf = new Uint8Array(an.fftSize);
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
        return Math.min(1, Math.sqrt(sum / buf.length) * 3.2);
      };
      out.sys = rms(this.audio.sysAn);
      out.mic = rms(this.audio.micAn);
      return out;
    }

    setMicGain(g) {
      if (this.audio.micGain) this.audio.micGain.gain.value = g;
    }
    setMicMuted(muted) {
      if (this.audio.micGain) {
        this._micSaved = this._micSaved ?? this.audio.micGain.gain.value;
        this.audio.micGain.gain.value = muted ? 0 : (this._micSaved || 1);
      }
    }

    pause() {
      if (this.state !== 'recording') return;
      try { this.recorder.pause(); } catch { /* ignore */ }
      this._pausedAt = performance.now();
      this.state = 'paused';
      this.emit('state', this.state);
    }
    resume() {
      if (this.state !== 'paused') return;
      try { this.recorder.resume(); } catch { /* ignore */ }
      this._t0 += performance.now() - this._pausedAt;
      this.state = 'recording';
      this.emit('state', this.state);
    }

    async stop() {
      if (this.state === 'idle') return null;
      if (this.state === 'countdown') {
        this.state = 'idle';
        this.emit('state', this.state);
        return null;
      }
      const wasRecording = this.state === 'recording' || this.state === 'paused';
      this.state = 'idle';
      clearInterval(this._tick);
      cancelAnimationFrame(this._raf);
      clearTimeout(this._drawTimer);
      if (wasRecording && this.recorder && this.recorder.state !== 'inactive') {
        await new Promise((resolve) => {
          const prev = this.recorder.onstop;
          this.recorder.onstop = () => { prev && prev(); resolve(); };
          try { this.recorder.stop(); } catch { resolve(); }
          setTimeout(resolve, 2500);
        });
      }
      // cleanup tracks
      [this.displayStream, this.micStream, this.camStream].forEach((s) => {
        if (s) s.getTracks().forEach((t) => t.stop());
      });
      this.displayStream = this.micStream = this.camStream = null;
      Object.values(this.els).forEach((el) => { if (el && el.remove) el.remove(); });
      this.els = {};
      if (this.audio.actx) { try { this.audio.actx.close(); } catch { /* ignore */ } }
      this.audio = {};

      const ext = (this.recMime || '').includes('mp4') ? 'mp4' : 'webm';
      const blob = this.recBlob;
      this.recBlob = null;
      this.recorder = null;
      this.emit('state', this.state);
      return blob ? { blob, ext } : null;
    }

    async snapshot() {
      if (!this.canvas) return null;
      this.drawFrame();
      return new Promise((resolve) => this.canvas.toBlob(resolve, 'image/png'));
    }

    // Grab one still frame of the chosen source (for region picking).
    static async grabStill(sourceId) {
      if (window.SF && window.SF.isElectron && sourceId) {
        await window.SF.bridge.prepareSource(sourceId);
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const v = makeVideoEl(stream);
      await v.play();
      await new Promise((r) => setTimeout(r, 120));
      const c = document.createElement('canvas');
      c.width = v.videoWidth || 1280;
      c.height = v.videoHeight || 720;
      c.getContext('2d').drawImage(v, 0, 0);
      stream.getTracks().forEach((t) => t.stop());
      v.remove();
      return c.toDataURL('image/png');
    }
  }

  window.CaptureEngine = CaptureEngine;
})();
