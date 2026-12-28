# CueFlow 提詞機

An ad-free, watermark-free, 100% privacy-first **bilingual teleprompter & practice recorder** built for presentations and knowledge sharing — runs on **Windows, macOS, Android, and iOS**.

## Open or Install Right Now
- **Web App (Android & iPhone & PC):** https://yklee-byte.github.io/cueflow-teleprompter/
  - **Android (Chrome):** Open the link → tap `⋮` → **Install app / Add to Home screen**
  - **iPhone / iPad (Safari):** Open the link → tap **Share** → **Add to Home Screen**
- **Direct Android `.apk` Installer:** https://github.com/yklee-byte/cueflow-teleprompter/releases/latest/download/CueFlow-Android.apk
  - *(Android will ask once to allow installing from your browser/Files app — normal for direct `.apk` installs outside Google Play.)*

## Features
- **🎯 Lens-Lock Mode (Camera-Core Eye Gaze)** — press `L` or tap **Lens Lock** to hug the active reading line right under your physical camera lens (laptop webcam, iPhone Dynamic Island, or Android punch-hole camera), narrow the script into a tight centered column to minimize left-to-right eye sweep, auto-hide the top bar while playing/recording, and show a subtle top-center lens beacon.
  - Built-in presets: **Laptop Top**, **Phone Portrait**, and **Tablet / Side**.
- **Smooth Variable-Speed Scrolling + Voice Follow (語音跟讀)** — real-time speed slider & hotkeys, progress scrubbing, live elapsed & remaining read-time estimates, configurable countdown (`0 / 3 / 5 / 10s`), plus optional **Traditional Chinese (`zh-TW`)** and **English (`en-US`)** speech tracking.
- **Integrated Camera & Watermark-Free Recording** — choose **Overlay**, **Side-by-Side**, or **Script Only**, switch `16:9` / `9:16` / `1:1`, pick camera & mic, mirror preview, and save recordings locally (`.mp4` on Safari/supported browsers, `.webm` elsewhere) with instant playback, download, and mobile Web Share.
- **Rich Presentation Script Editor** — bold, italic, underline, headings, multi-color highlights, accent text, and speaker cue pills (`[PAUSE]`/`[停頓]`, `[SLOW DOWN]`/`[放慢語速]`, `[SMILE]`/`[微笑]`, `[SLIDE 2]`/`[換投影片 2]`, `[LOOK AT LENS]`/`[看鏡頭]`).
- **Offline File Import & Export** — drag-and-drop or browse `.txt`, `.md`, `.docx`, and `.pdf` (parsed 100% locally via bundled `vendor/` libraries). Export to `.txt`, `.md`, `.doc`, or Print / PDF.
- **Mobile-Ready PWA** — safe-area notch/Dynamic Island support, **Screen Wake Lock** so phones never dim or sleep mid-presentation, touch-friendly controls, and bottom-sheet settings drawer on small screens.
- **Pro Presenter Extras** — eye-line focus bar with dimmed surroundings, horizontal & vertical mirror mode (for hardware glass rigs), **Floating Pop-Out / Document Picture-in-Picture**, and keyboard/Bluetooth clicker remote shortcuts.
- **Bilingual & Themes** — **English / 繁體中文** toggle and **Studio Dark / Light / High Contrast** themes.

## Quick Start on Windows
Double-click **`Start-CueFlow.bat`**.
It starts a local static server at `http://127.0.0.1:4173` using Python (no Node.js required!) and opens CueFlow in your browser.

## Run on Android & iOS Smartphones (Free HTTPS!)
Mobile browsers **require HTTPS** for camera & microphone access and Home Screen installation. Pick whichever option is easiest:

### Option A — Drag & Drop (Fastest, 10 seconds)
1. Go to [app.netlify.com/drop](https://app.netlify.com/drop) (or Cloudflare Pages Direct Upload).
2. Drag **`cueflow-deploy.zip`** onto the page.
3. Open the generated `https://...` URL on your phone!
   - **Android (Chrome):** Menu `⋮` → **Install app / Add to Home screen**.
   - **iPhone / iPad (Safari):** **Share** button → **Add to Home Screen**.

### Option B — GitHub Pages (Included Workflow)
1. Push this folder to a GitHub repository (`main` branch).
2. In repo **Settings → Pages → Source**, choose **GitHub Actions**.
3. The included `.github/workflows/deploy-pages.yml` automatically publishes your private HTTPS URL.

### Option C — Firebase Hosting (Included Config)
With Firebase CLI signed in, run from this folder:
```bash
firebase deploy --only hosting
```

## Keyboard & Bluetooth Remote Shortcuts
| Key | Action |
|---|---|
| `Space` / `Enter` | Play / Pause scrolling |
| `↑` / `+` | Increase scroll speed |
| `↓` / `−` | Decrease scroll speed |
| `←` / `→` | Scroll backward / forward |
| `R` | Reset script to top |
| `C` | Start / Stop camera recording |
| `M` | Toggle horizontal mirror mode |
| `G` | Toggle eye-line reading guide |
| `L` | Toggle Lens-Lock Mode (camera-core gaze) |
| `[` / `]` | Decrease / Increase font size |
| `V` | Toggle Voice Follow mode |
| `S` | Toggle studio settings drawer |
| `Esc` | Cancel countdown / close modal / close drawer |

## Privacy
All scripts, per-script settings, and recorded videos stay strictly in your browser's **IndexedDB**. Nothing is ever uploaded to any server.
