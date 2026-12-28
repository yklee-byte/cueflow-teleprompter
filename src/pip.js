/**
 * Floating Pop-Out / Document Picture-in-Picture Teleprompter Window.
 * Uses Document Picture-in-Picture API on Chromium desktops so the script
 * floats always-on-top above Zoom, Google Meet, or slide decks, with a clean
 * popup window fallback for other browsers.
 */
export function createPipController({ onPlayPause, onSpeedChange, onReset, onStateChange }) {
  let pipWindow = null;
  let scrollEl = null;
  let playBtn = null;
  let speedLabel = null;
  let contentEl = null;
  let guideEl = null;

  function isOpen() {
    return Boolean(pipWindow && !pipWindow.closed);
  }

  function close() {
    if (pipWindow && !pipWindow.closed) {
      pipWindow.close();
    }
    pipWindow = null;
    scrollEl = null;
    playBtn = null;
    speedLabel = null;
    contentEl = null;
    guideEl = null;
    onStateChange?.(false);
  }

  function buildPipDocument(win, initialData) {
    const doc = win.document;
    doc.title = 'CueFlow PiP';
    doc.head.innerHTML = `
      <meta charset="utf-8">
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          background: #070b14;
          color: #f8fafc;
          font-family: "Noto Sans TC", "Microsoft JhengHei", system-ui, -apple-system, sans-serif;
          height: 100vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          user-select: none;
        }
        .pip-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 8px 10px;
          background: #0f172a;
          border-bottom: 1px solid rgba(148,163,184,0.2);
          flex-shrink: 0;
        }
        .pip-group { display: flex; align-items: center; gap: 6px; }
        button {
          background: #1e293b;
          color: #f8fafc;
          border: 1px solid rgba(148,163,184,0.25);
          border-radius: 8px;
          padding: 5px 10px;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
        }
        button:hover { background: #334155; }
        button.primary { background: #0ea5e9; border-color: #38bdf8; color: #04121f; }
        .speed { font-size: 12px; color: #94a3b8; min-width: 34px; text-align: center; font-variant-numeric: tabular-nums; }
        .stage { position: relative; flex: 1; overflow: hidden; }
        .scroll {
          position: absolute;
          inset: 0;
          overflow-y: auto;
          scrollbar-width: none;
          cursor: pointer;
          padding: 36vh 18px 65vh;
        }
        .scroll::-webkit-scrollbar { display: none; }
        .content {
          line-height: 1.55;
          font-weight: 500;
          word-break: break-word;
          transform-origin: center top;
        }
        .content p { margin-bottom: 0.7em; }
        .content h2, .content h3 { color: #38bdf8; margin: 0.8em 0 0.45em; font-size: 1.15em; }
        .content mark.hl-amber { background: rgba(245,158,11,0.34); color: #fef3c7; padding: 0 3px; border-radius: 4px; }
        .content mark.hl-cyan { background: rgba(34,211,238,0.28); color: #cffafe; padding: 0 3px; border-radius: 4px; }
        .content mark.hl-green { background: rgba(34,197,94,0.28); color: #dcfce7; padding: 0 3px; border-radius: 4px; }
        .cue-pill {
          display: inline-block;
          font-size: 0.62em;
          font-weight: 700;
          padding: 2px 8px;
          border-radius: 999px;
          margin: 0 4px;
          vertical-align: middle;
          background: rgba(56,189,248,0.2);
          border: 1px solid rgba(56,189,248,0.5);
          color: #7dd3fc;
        }
        .cue-pill[data-cue-type="pause"] { background: rgba(245,158,11,0.2); border-color: rgba(245,158,11,0.55); color: #fcd34d; }
        .cue-pill[data-cue-type="smile"] { background: rgba(34,197,94,0.2); border-color: rgba(34,197,94,0.55); color: #86efac; }
        .guide {
          position: absolute;
          left: 0; right: 0;
          top: 36%;
          height: 2px;
          background: linear-gradient(90deg, rgba(56,189,248,0.9), rgba(56,189,248,0.25) 35%, rgba(56,189,248,0.25) 65%, rgba(56,189,248,0.9));
          pointer-events: none;
        }
      </style>
    `;
    doc.body.innerHTML = `
      <div class="pip-bar">
        <div class="pip-group">
          <button id="pip-play" class="primary">Play</button>
          <button id="pip-reset" title="Reset">↺</button>
        </div>
        <div class="pip-group">
          <button id="pip-slower">−</button>
          <span class="speed" id="pip-speed">${initialData.speed}</span>
          <button id="pip-faster">+</button>
        </div>
      </div>
      <div class="stage">
        <div class="scroll" id="pip-scroll"><div class="content" id="pip-content"></div></div>
        <div class="guide" id="pip-guide"></div>
      </div>
    `;

    scrollEl = doc.getElementById('pip-scroll');
    contentEl = doc.getElementById('pip-content');
    playBtn = doc.getElementById('pip-play');
    speedLabel = doc.getElementById('pip-speed');
    guideEl = doc.getElementById('pip-guide');

    playBtn.addEventListener('click', () => onPlayPause?.());
    scrollEl.addEventListener('click', () => onPlayPause?.());
    doc.getElementById('pip-reset').addEventListener('click', () => onReset?.());
    doc.getElementById('pip-slower').addEventListener('click', () => onSpeedChange?.(-5));
    doc.getElementById('pip-faster').addEventListener('click', () => onSpeedChange?.(5));

    win.addEventListener('keydown', (e) => {
      if (e.code === 'Space') { e.preventDefault(); onPlayPause?.(); }
      else if (e.code === 'ArrowUp') { e.preventDefault(); onSpeedChange?.(5); }
      else if (e.code === 'ArrowDown') { e.preventDefault(); onSpeedChange?.(-5); }
      else if (e.code === 'KeyR') { e.preventDefault(); onReset?.(); }
    });

    win.addEventListener('pagehide', () => close());
    win.addEventListener('beforeunload', () => close());

    update(initialData);
  }

  async function open(initialData) {
    if (isOpen()) {
      close();
      return false;
    }
    try {
      if ('documentPictureInPicture' in window) {
        pipWindow = await window.documentPictureInPicture.requestWindow({
          width: 460,
          height: 360,
        });
      } else {
        pipWindow = window.open('', 'CueFlowPiP', 'width=460,height=360,resizable=yes,scrollbars=no');
      }
      if (!pipWindow) return false;
      buildPipDocument(pipWindow, initialData);
      onStateChange?.(true);
      return true;
    } catch {
      pipWindow = null;
      onStateChange?.(false);
      return false;
    }
  }

  function update({ html, isPlaying, speed, fontSize, lineHeight, textColor, mirrorH, mirrorV, showGuide, guidePosPct, progressRatio }) {
    if (!isOpen()) return;
    if (contentEl && html !== undefined && contentEl.dataset.sig !== String(html.length) + html.slice(0, 32)) {
      contentEl.innerHTML = html;
      contentEl.dataset.sig = String(html.length) + html.slice(0, 32);
    }
    if (contentEl) {
      if (fontSize) contentEl.style.fontSize = `${Math.max(18, Math.round(fontSize * 0.68))}px`;
      if (lineHeight) contentEl.style.lineHeight = String(lineHeight);
      if (textColor) contentEl.style.color = textColor;
      const sx = mirrorH ? -1 : 1;
      const sy = mirrorV ? -1 : 1;
      contentEl.style.transform = `scale(${sx}, ${sy})`;
    }
    if (playBtn && isPlaying !== undefined) {
      playBtn.textContent = isPlaying ? 'Pause' : 'Play';
    }
    if (speedLabel && speed !== undefined) {
      speedLabel.textContent = String(speed);
    }
    if (guideEl) {
      if (showGuide !== undefined) guideEl.style.display = showGuide ? 'block' : 'none';
      if (guidePosPct !== undefined) guideEl.style.top = `${guidePosPct}%`;
    }
    if (scrollEl && typeof progressRatio === 'number') {
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      scrollEl.scrollTop = progressRatio * maxScroll;
    }
  }

  return { open, close, isOpen, update };
}
