/**
 * Hybrid Floating Teleprompter Controller.
 *
 * Strategy:
 * 1. Desktop Chromium (Chrome / Edge): uses Document Picture-in-Picture API
 *    so the script truly floats always-on-top above Zoom, Google Meet, or slides.
 * 2. Phones / Tablets / Capacitor Android APK: NEVER calls window.open('')
 *    (which causes a black screen or navigates away in WebViews). Instead, opens
 *    a smooth, draggable, translucent in-app floating card that stays live over
 *    the camera preview without interrupting recording.
 * 3. Any popup block or PiP error automatically falls back to the in-app
 *    floating card with a clear status callback instead of failing silently!
 */
export function createPipController({ onPlayPause, onSpeedChange, onReset, onStateChange, onFallback, getLabels }) {
  let mode = null; // 'document-pip' | 'popup' | 'in-app' | null
  let pipWindow = null;

  // Shared refs (point to whichever surface is currently open)
  let scrollEl = null;
  let contentEl = null;
  let playBtn = null;
  let speedLabel = null;
  let guideEl = null;
  let cardEl = null;
  let lastData = {};

  function labels() {
    const l = getLabels?.() || {};
    return {
      title: l.title || 'CueFlow Float',
      play: l.play || 'Play',
      pause: l.pause || 'Pause',
      reset: l.reset || 'Reset',
      close: l.close || 'Close',
    };
  }

  function isMobileOrWebView() {
    const ua = navigator.userAgent || '';
    const isCapacitor = Boolean(window.Capacitor?.isNativePlatform?.() || window.Capacitor);
    const isTouchMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    const isNarrow = window.innerWidth <= 820;
    return isCapacitor || isTouchMobile || isNarrow;
  }

  function isOpen() {
    if (mode === 'in-app') return Boolean(cardEl && cardEl.isConnected && !cardEl.classList.contains('hidden'));
    if (mode === 'document-pip' || mode === 'popup') return Boolean(pipWindow && !pipWindow.closed);
    return false;
  }

  function close() {
    if (pipWindow && !pipWindow.closed) {
      try { pipWindow.close(); } catch { /* ignore */ }
    }
    if (cardEl) {
      cardEl.remove();
      cardEl = null;
    }
    pipWindow = null;
    mode = null;
    scrollEl = null;
    contentEl = null;
    playBtn = null;
    speedLabel = null;
    guideEl = null;
    onStateChange?.(false, null);
  }

  function buildExternalDocument(win, initialData) {
    const doc = win.document;
    const lbl = labels();
    doc.title = lbl.title;

    // Safe DOM-based style injection (works identically in Document PiP and popups)
    const styleEl = doc.createElement('style');
    styleEl.textContent = `
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: 100%;
        height: 100%;
        background: #070b14;
        color: #f8fafc;
        font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, -apple-system, sans-serif;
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
        border-bottom: 1px solid rgba(148,163,184,0.22);
        flex-shrink: 0;
      }
      .pip-group { display: flex; align-items: center; gap: 6px; }
      button {
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid rgba(148,163,184,0.28);
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
      }
      button:hover { background: #334155; }
      button.primary { background: #0ea5e9; border-color: #38bdf8; color: #04121f; }
      .speed { font-size: 12px; color: #cbd5e1; min-width: 30px; text-align: center; font-variant-numeric: tabular-nums; }
      .stage { position: relative; flex: 1; min-height: 0; overflow: hidden; }
      .scroll {
        position: absolute;
        inset: 0;
        overflow-y: auto;
        scrollbar-width: none;
        cursor: pointer;
        padding: 32vh 18px 65vh;
      }
      .scroll::-webkit-scrollbar { display: none; }
      .content {
        line-height: 1.55;
        font-weight: 600;
        word-break: break-word;
        transform-origin: center top;
        text-align: center;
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
        top: 32%;
        height: 2px;
        background: linear-gradient(90deg, rgba(56,189,248,0.9), rgba(56,189,248,0.22) 35%, rgba(56,189,248,0.22) 65%, rgba(56,189,248,0.9));
        pointer-events: none;
      }
    `;
    doc.head.innerHTML = '';
    doc.head.appendChild(styleEl);

    doc.body.innerHTML = `
      <div class="pip-bar">
        <div class="pip-group">
          <button id="pip-play" class="primary">${lbl.play}</button>
          <button id="pip-reset" title="${lbl.reset}">↺</button>
        </div>
        <div class="pip-group">
          <button id="pip-slower">−</button>
          <span class="speed" id="pip-speed">${initialData.speed ?? 45}</span>
          <button id="pip-faster">+</button>
          <button id="pip-close" title="${lbl.close}">✕</button>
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
    doc.getElementById('pip-close').addEventListener('click', () => close());

    win.addEventListener('keydown', (e) => {
      if (e.code === 'Space') { e.preventDefault(); onPlayPause?.(); }
      else if (e.code === 'ArrowUp') { e.preventDefault(); onSpeedChange?.(5); }
      else if (e.code === 'ArrowDown') { e.preventDefault(); onSpeedChange?.(-5); }
      else if (e.code === 'KeyR') { e.preventDefault(); onReset?.(); }
      else if (e.key === 'Escape') { close(); }
    });

    win.addEventListener('pagehide', () => {
      if (mode === 'document-pip' || mode === 'popup') {
        pipWindow = null;
        mode = null;
        scrollEl = null;
        contentEl = null;
        playBtn = null;
        speedLabel = null;
        guideEl = null;
        onStateChange?.(false, null);
      }
    });

    update(initialData);
  }

  function openInAppFloatingCard(initialData) {
    const lbl = labels();
    const el = document.createElement('div');
    el.className = 'floating-card';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', lbl.title);

    const initW = Math.min(window.innerWidth - 20, window.innerWidth <= 640 ? 330 : 400);
    const initH = Math.min(window.innerHeight - 160, 220);
    const initLeft = Math.max(10, Math.round((window.innerWidth - initW) / 2));
    const initTop = Math.max(118, Math.min(window.innerHeight - initH - 130, 128));

    el.style.width = `${initW}px`;
    el.style.height = `${initH}px`;
    el.style.left = `${initLeft}px`;
    el.style.top = `${initTop}px`;

    el.innerHTML = `
      <div class="fc-header" data-fc-drag="true">
        <span class="fc-grip">⋮⋮ ${lbl.title}</span>
        <div class="fc-actions">
          <button type="button" class="fc-btn" id="fc-op-down" title="More transparent">◐−</button>
          <button type="button" class="fc-btn" id="fc-op-up" title="More solid">◐+</button>
          <button type="button" class="fc-btn" id="fc-close" title="${lbl.close}">✕</button>
        </div>
      </div>
      <div class="fc-stage">
        <div class="fc-scroll" id="fc-scroll"><div class="fc-content" id="fc-content"></div></div>
        <div class="fc-guide" id="fc-guide"></div>
      </div>
      <div class="fc-footer">
        <div class="fc-group">
          <button type="button" class="fc-btn primary" id="fc-play">${lbl.play}</button>
          <button type="button" class="fc-btn" id="fc-reset" title="${lbl.reset}">↺</button>
        </div>
        <div class="fc-group">
          <button type="button" class="fc-btn" id="fc-slower">−</button>
          <span class="fc-speed" id="fc-speed">${initialData.speed ?? 45}</span>
          <button type="button" class="fc-btn" id="fc-faster">+</button>
        </div>
      </div>
      <div class="fc-resize" id="fc-resize" aria-hidden="true"></div>
    `;

    document.body.appendChild(el);
    cardEl = el;
    mode = 'in-app';
    scrollEl = el.querySelector('#fc-scroll');
    contentEl = el.querySelector('#fc-content');
    playBtn = el.querySelector('#fc-play');
    speedLabel = el.querySelector('#fc-speed');
    guideEl = el.querySelector('#fc-guide');

    // Opacity toggle
    let bgAlpha = 0.78;
    const applyAlpha = () => {
      el.style.setProperty('--fc-alpha', String(bgAlpha));
    };
    applyAlpha();
    el.querySelector('#fc-op-down').addEventListener('click', () => {
      bgAlpha = Math.max(0.28, Math.round((bgAlpha - 0.14) * 100) / 100);
      applyAlpha();
    });
    el.querySelector('#fc-op-up').addEventListener('click', () => {
      bgAlpha = Math.min(0.96, Math.round((bgAlpha + 0.14) * 100) / 100);
      applyAlpha();
    });

    // Controls
    playBtn.addEventListener('click', () => onPlayPause?.());
    scrollEl.addEventListener('click', () => onPlayPause?.());
    el.querySelector('#fc-reset').addEventListener('click', () => onReset?.());
    el.querySelector('#fc-slower').addEventListener('click', () => onSpeedChange?.(-5));
    el.querySelector('#fc-faster').addEventListener('click', () => onSpeedChange?.(5));
    el.querySelector('#fc-close').addEventListener('click', () => close());

    // Pointer-driven Drag (works on Android touch, iOS touch, and desktop mouse)
    const header = el.querySelector('.fc-header');
    let dragState = null;
    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      header.setPointerCapture(e.pointerId);
      const rect = el.getBoundingClientRect();
      dragState = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    });
    header.addEventListener('pointermove', (e) => {
      if (!dragState) return;
      const rect = el.getBoundingClientRect();
      const maxLeft = Math.max(0, window.innerWidth - rect.width);
      const maxTop = Math.max(0, window.innerHeight - rect.height);
      const nextLeft = Math.max(0, Math.min(maxLeft, e.clientX - dragState.dx));
      const nextTop = Math.max(0, Math.min(maxTop, e.clientY - dragState.dy));
      el.style.left = `${nextLeft}px`;
      el.style.top = `${nextTop}px`;
    });
    header.addEventListener('pointerup', () => { dragState = null; });
    header.addEventListener('pointercancel', () => { dragState = null; });

    // Pointer-driven Resize corner handle
    const resizer = el.querySelector('#fc-resize');
    let resizeState = null;
    resizer.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      resizer.setPointerCapture(e.pointerId);
      const rect = el.getBoundingClientRect();
      resizeState = { startX: e.clientX, startY: e.clientY, startW: rect.width, startH: rect.height };
    });
    resizer.addEventListener('pointermove', (e) => {
      if (!resizeState) return;
      const nextW = Math.max(220, Math.min(window.innerWidth - 12, resizeState.startW + (e.clientX - resizeState.startX)));
      const nextH = Math.max(150, Math.min(window.innerHeight - 80, resizeState.startH + (e.clientY - resizeState.startY)));
      el.style.width = `${nextW}px`;
      el.style.height = `${nextH}px`;
    });
    resizer.addEventListener('pointerup', () => { resizeState = null; });
    resizer.addEventListener('pointercancel', () => { resizeState = null; });

    update(initialData);
    onStateChange?.(true, 'in-app');
  }

  async function open(initialData = {}) {
    if (isOpen()) {
      close();
      return false;
    }
    lastData = { ...initialData };

    // On mobile / touch / Capacitor Android APK, ALWAYS use the in-app draggable
    // translucent card instead of window.open('') which causes black screens!
    if (isMobileOrWebView()) {
      openInAppFloatingCard(initialData);
      return true;
    }

    // Desktop Chromium: try true always-on-top Document Picture-in-Picture first
    if ('documentPictureInPicture' in window && window.isSecureContext) {
      try {
        const win = await window.documentPictureInPicture.requestWindow({
          width: 460,
          height: 360,
        });
        if (win) {
          pipWindow = win;
          mode = 'document-pip';
          buildExternalDocument(win, initialData);
          onStateChange?.(true, 'document-pip');
          return true;
        }
      } catch (err) {
        console.warn('Document PiP unavailable, falling back:', err);
      }
    }

    // Desktop fallback #1: Popup window (if not blocked by popup blocker)
    try {
      const popup = window.open('', 'CueFlowPiP', 'width=460,height=360,resizable=yes,scrollbars=no');
      if (popup && !popup.closed) {
        pipWindow = popup;
        mode = 'popup';
        buildExternalDocument(popup, initialData);
        onStateChange?.(true, 'popup');
        return true;
      }
    } catch (err) {
      console.warn('Popup blocked, falling back to in-app floating card:', err);
    }

    // Universal guaranteed fallback: In-app draggable translucent floating card!
    openInAppFloatingCard(initialData);
    onFallback?.('in-app');
    return true;
  }

  function update(data = {}) {
    lastData = { ...lastData, ...data };
    if (!isOpen()) return;
    const { html, isPlaying, speed, fontSize, lineHeight, textColor, mirrorH, mirrorV, showGuide, guidePosPct, progressRatio } = lastData;
    const lbl = labels();

    if (contentEl && html !== undefined) {
      const sig = `${html.length}:${html.slice(0, 48)}`;
      if (contentEl.dataset.sig !== sig) {
        contentEl.innerHTML = html;
        contentEl.dataset.sig = sig;
      }
    }
    if (contentEl) {
      if (fontSize) {
        const scale = mode === 'in-app' ? 0.54 : 0.68;
        contentEl.style.fontSize = `${Math.max(16, Math.round(fontSize * scale))}px`;
      }
      if (lineHeight) contentEl.style.lineHeight = String(lineHeight);
      if (textColor) contentEl.style.color = textColor;
      const sx = mirrorH ? -1 : 1;
      const sy = mirrorV ? -1 : 1;
      contentEl.style.transform = `scale(${sx}, ${sy})`;
    }
    if (playBtn && isPlaying !== undefined) {
      playBtn.textContent = isPlaying ? lbl.pause : lbl.play;
    }
    if (speedLabel && speed !== undefined) {
      speedLabel.textContent = String(speed);
    }
    if (guideEl) {
      if (showGuide !== undefined) guideEl.style.display = showGuide ? 'block' : 'none';
      if (guidePosPct !== undefined) {
        guideEl.style.top = mode === 'in-app' ? '28%' : `${Math.max(15, Math.min(70, guidePosPct))}%`;
      }
    }
    if (scrollEl && typeof progressRatio === 'number') {
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      scrollEl.scrollTop = progressRatio * maxScroll;
    }
  }

  return {
    open,
    close,
    isOpen,
    getMode: () => mode,
    update,
  };
}
