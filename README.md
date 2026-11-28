# 🎬 ScreenForge

**A lightweight Windows screen recorder where every premium feature is free.**
No watermarks. No time limits. No paywalls — everything other apps sell, unlocked.

---

## Why ScreenForge?

The "rea" breakdown of the screen-recorder market shows the same pattern everywhere:

| Feature | What others charge | ScreenForge |
|---|---|---|
| Watermark-free recording | Bandicam **$39.95** | ✅ Free |
| Unlimited recording length | Bandicam free = **10-min cap** | ✅ Free |
| Real-time drawing / annotation | Bandicam / Camtasia paid tiers | ✅ Free |
| Trim & GIF export | Snagit **$39–63/yr** | ✅ Free |
| Webcam overlay | Movavi / Icecream paid tiers | ✅ Free |
| Scheduled auto-start/stop | Bandicam paid | ✅ Free |
| Global hotkeys | ShareX / paid tools | ✅ Free |
| 4K @ 60 fps, system audio + mic | Camtasia **$179/yr** | ✅ Free |

## Features

- 🖥 **Capture modes** — full screen, window, custom region, or camera-only
- 🎙 **Audio** — system sound + microphone, mixed live, with level meters & gain
- 📷 **Webcam overlay** — circle or rounded rect, corner placement, adjustable size
- ✏️ **Draw on screen** — pen, highlighter, arrows, eraser — while recording
- ⏸ **Pause / resume**, countdown timer, auto-stop timer
- 👻 **Background mode** — record with no window, no HUD, no tray icon: nothing shows the screen is being recorded
- ⏹ **Alt+PrtSc stops & saves** from anywhere in Windows, even while hidden
- 🌍 **Global hotkeys** — work anywhere in Windows, even minimized
- 🖼 **Screenshots** — one hotkey, straight to your library
- ✂️ **Trim**, **GIF export**, **MP4 conversion** (ffmpeg, bundled on install)
- 🗂 **Library** — thumbnails, durations, rename, delete, open-in-folder
- 🎛 **Floating HUD** — always-on-top recording toolbar (auto-fades for clean capture)
- 🌙 **Modern dark UI** with 5 accent themes
- 🚫 **No watermark, no limits, no telemetry — free forever**

## Run on Windows

Requirements: **Windows 10/11** and **Node.js LTS** (nodejs.org).

```powershell
# 1. Install dependencies (also downloads the bundled ffmpeg)
npm install

# 2. Start ScreenForge
npm start
```

## Build a Windows installer

```powershell
# Standard installer (NSIS) + portable exe -> .\dist\
npm run dist
```

## Default hotkeys

| Action | Hotkey |
|---|---|
| Start / stop recording | `Ctrl + Alt + R` |
| **Stop & save (works hidden)** | **`Alt + PrtSc`** |
| Pause / resume | `Ctrl + Alt + P` |
| Screenshot | `Ctrl + Alt + S` |
| Toggle draw-on-screen | `Ctrl + Alt + A` |
| Show / hide ScreenForge | `Ctrl + Alt + H` |
| Mute / unmute mic | `Ctrl + Alt + M` |

All hotkeys are rebindable in **Settings**.

## Background mode

With **Background mode** on (default), pressing record makes ScreenForge vanish:
the window, taskbar entry, HUD and tray icon all disappear while recording runs
uninterrupted in the background. Stop and save with `Alt + PrtSc` (or `Ctrl + Alt + R`);
`Ctrl + Alt + H` brings the window back at any time. The app also blocks display
sleep so long unattended captures never freeze.

*Use it for clean captures and unattended recordings — always follow local
consent/recording laws.*

## Project structure

```
screenforge/
├── main.js              # Electron main process (windows, tray, hotkeys, ffmpeg)
├── preload.js           # Secure IPC bridge for the main window
├── package.json         # Scripts + electron-builder config (NSIS / portable)
├── icon.png/.ico        # App icon
├── src/                 # Renderer (the app UI)
│   ├── index.html       # Layout, SVG icon set, modals
│   ├── styles.css       # Modern dark theme (accent-switchable)
│   ├── bridge.js        # Electron ⇄ browser runtime abstraction
│   ├── engine.js        # Capture engine: composite + audio mix + MediaRecorder
│   └── app.js           # UI logic, library, settings, hotkeys
└── windows/
    ├── mini-preload.js  # Shared preload for utility windows
    ├── toolbar.html     # Floating recording HUD
    └── annotation.html  # Fullscreen draw-on-screen overlay
```

## How capture works

1. You pick a source in-app (screens/windows are enumerated with thumbnails).
2. The compositor canvas draws: screen (or region crop) → webcam overlay → annotations.
3. System audio (`loopback`) + microphone are mixed through the Web Audio API.
4. `MediaRecorder` encodes the canvas + mixed audio; MP4 when supported natively,
   otherwise WebM and ffmpeg auto-converts to MP4 on save.
5. While recording fullscreen, use hotkeys or the auto-fading HUD to control —
   the drawing overlay is captured natively so annotations land in the recording.

## Roadmap

- GPU-accelerated encoding presets (NVENC / QSV / AMF via ffmpeg)
- Scheduled recordings (cron-style auto-start)
- Cursor click-highlight (requires a small native helper)
- Multi-track audio export (separate mic/system stems)

---

MIT licensed. Made with the "everything free" philosophy.
