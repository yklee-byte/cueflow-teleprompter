import { speedPxToLevel } from './utils.js';

/**
 * Hybrid Floating Teleprompter Controller (v2.5.0).
 *
 * - Desktop Chromium (Chrome / Edge): supports true always-on-top Document PiP
 *   with crisp buttons (Play/Pause, Reset, Speed -/+, Font A-/A+, S/M/L, Close).
 * - Mobile / Android APK / Fallback: opens a buttery-smooth, draggable,
 *   clearly resizable translucent floating card inside CueFlow with:
 *   - Dedicated drag header (only header uses touch-action: none so button taps NEVER drop!)
 *   - Large, obvious 34x34 corner resize grip (⤢) positioned completely clear of buttons
 *   - One-tap S / M / L size preset buttons
 *   - Independent font size (A- / A+) controls
 *   - Instant live opacity control (◐- / ◐+ with visible %)
 *   - Play / Pause, Reset, Speed - / +, and Close buttons with immediate feedback
 */
export function createPipController({ onPlayPause, onSpeedChange, onFontChange, onReset, onStateChange, onFallback, getLabels }) {
  let mode = null; // 'document-pip' | 'popup' | 'in-app' | null
  let pipWindow = null;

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
      title: l.title || 'Floating Script',
      play: l.play || 'Play',
      pause: l.pause || 'Pause',
      reset: l.reset || 'Reset',
      close: l.close || 'Close',
      sizeS: l.sizeS || 'S',
      sizeM: l.sizeM || 'M',
      sizeL: l.sizeL || 'L',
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
    if (mode === 'in-app') return Boolean(cardEl && cardEl.isConnected);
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

  function bindSafeClick(btn, handler) {
    if (!btn) return;
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handler(e);
    });
  }

  function buildExternalDocument(win, initialData) {
    const doc = win.document;
    const lbl = labels();
    doc.title = lbl.title;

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
        flex-wrap: wrap;
        gap: 6px;
        padding: 8px 10px;
        background: #0f172a;
        border-bottom: 1px solid rgba(148,163,184,0.24);
        flex-shrink: 0;
      }
      .pip-group { display: flex; align-items: center; gap: 5px; }
      button {
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid rgba(148,163,184,0.34);
        border-radius: 8px;
        min-width: 30px;
        height: 30px;
        padding: 0 9px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        transition: transform 80ms ease, background 120ms ease;
      }
      button:hover { background: #334155; }
      button:active { transform: scale(0.94); }
      button.primary { background: #38bdf8; border-color: #38bdf8; color: #04121f; }
      .speed { font-size: 12px; color: #e2e8f0; min-width: 28px; text-align: center; font-variant-numeric: tabular-nums; font-weight: 700; }
      .stage { position: relative; flex: 1; min-height: 0; overflow: hidden; }
      .scroll {
        position: absolute;
        inset: 0;
        overflow-y: auto;
        scrollbar-width: none;
        cursor: pointer;
        padding: 20px 18px 65vh;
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
      .content h2, .content h3 { color: #38bdf8; margin: 0.6em 0 0.4em; font-size: 1.15em; }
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
        top: 28%;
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
          <button type="button" id="pip-play" class="primary">${lbl.play}</button>
          <button type="button" id="pip-reset" title="${lbl.reset}">↺</button>
          <button type="button" id="pip-font-down" title="A−">A−</button>
          <button type="button" id="pip-font-up" title="A+">A+</button>
        </div>
        <div class="pip-group">
          <button type="button" id="pip-slower">−</button>
          <span class="speed" id="pip-speed">${initialData.speed ?? 45}</span>
          <button type="button" id="pip-faster">+</button>
          <button type="button" id="pip-close" title="${lbl.close}">✕</button>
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

    bindSafeClick(playBtn, () => onPlayPause?.());
    bindSafeClick(doc.getElementById('pip-reset'), () => onReset?.());
    bindSafeClick(doc.getElementById('pip-font-down'), () => onFontChange?.(-2));
    bindSafeClick(doc.getElementById('pip-font-up'), () => onFontChange?.(2));
    bindSafeClick(doc.getElementById('pip-slower'), () => onSpeedChange?.(-5));
    bindSafeClick(doc.getElementById('pip-faster'), () => onSpeedChange?.(5));
    bindSafeClick(doc.getElementById('pip-close'), () => close());
    scrollEl.addEventListener('click', () => onPlayPause?.());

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

  function clampPosition(el) {
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(0, window.innerWidth - rect.width);
    const maxTop = Math.max(0, window.innerHeight - rect.height);
    const left = Math.max(0, Math.min(maxLeft, parseFloat(el.style.left) || 0));
    const top = Math.max(0, Math.min(maxTop, parseFloat(el.style.top) || 0));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function openInAppFloatingCard(initialData) {
    const lbl = labels();
    const isNarrow = window.innerWidth <= 640;
    const el = document.createElement('div');
    el.className = 'floating-card';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', lbl.title);

    const presets = {
      s: { w: Math.min(window.innerWidth - 16, 268), h: 190 },
      m: { w: Math.min(window.innerWidth - 16, isNarrow ? 344 : 420), h: isNarrow ? 255 : 285 },
      l: { w: Math.min(window.innerWidth - 12, isNarrow ? 376 : 560), h: Math.min(window.innerHeight - 160, isNarrow ? 380 : 420) },
    };

    const startSize = presets.m;
    const initLeft = Math.max(8, Math.round((window.innerWidth - startSize.w) / 2));
    const initTop = Math.max(118, Math.min(window.innerHeight - startSize.h - 130, 126));

    el.style.width = `${startSize.w}px`;
    el.style.height = `${startSize.h}px`;
    el.style.left = `${initLeft}px`;
    el.style.top = `${initTop}px`;

    el.innerHTML = `
      <div class="fc-header" id="fc-drag-bar">
        <span class="fc-grip">⋮⋮ ${lbl.title}</span>
        <div class="fc-actions">
          <button type="button" class="fc-btn fc-size-btn" data-fc-size="s">${lbl.sizeS}</button>
          <button type="button" class="fc-btn fc-size-btn active" data-fc-size="m">${lbl.sizeM}</button>
          <button type="button" class="fc-btn fc-size-btn" data-fc-size="l">${lbl.sizeL}</button>
          <button type="button" class="fc-btn fc-close-btn" id="fc-close" title="${lbl.close}">✕</button>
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
          <button type="button" class="fc-btn" id="fc-font-down" title="A−">A−</button>
          <button type="button" class="fc-btn" id="fc-font-up" title="A+">A+</button>
        </div>
        <div class="fc-group">
          <button type="button" class="fc-btn" id="fc-op-down" title="Opacity −">◐</button>
          <button type="button" class="fc-btn" id="fc-slower">−</button>
          <span class="fc-speed" id="fc-speed">${initialData.speed ?? 45}</span>
          <button type="button" class="fc-btn" id="fc-faster">+</button>
        </div>
      </div>
      <div class="fc-resize-row">
        <span class="fc-alpha-label" id="fc-alpha-label">78%</span>
        <button type="button" class="fc-resize-handle" id="fc-resize" title="Drag to resize" aria-label="Drag to resize">⤢</button>
      </div>
    `;

    document.body.appendChild(el);
    cardEl = el;
    mode = 'in-app';
    scrollEl = el.querySelector('#fc-scroll');
    contentEl = el.querySelector('#fc-content');
    playBtn = el.querySelector('#fc-play');
    speedLabel = el.querySelector('#fc-speed');
    guideEl = el.querySelector('#fc-guide');

    // Cycle opacity smoothly across 3 clear levels (78% -> 50% -> 28% -> 94%)
    const alphaSteps = [0.94, 0.78, 0.50, 0.28];
    let alphaIdx = 1;
    const applyAlpha = () => {
      const a = alphaSteps[alphaIdx];
      el.style.backgroundColor = `rgba(7, 11, 20, ${a})`;
      const lblEl = el.querySelector('#fc-alpha-label');
      if (lblEl) lblEl.textContent = `${Math.round(a * 100)}%`;
    };
    applyAlpha();

    // Size preset buttons (S / M / L)
    const sizeBtns = el.querySelectorAll('[data-fc-size]');
    const applySizePreset = (key) => {
      const p = presets[key];
      if (!p) return;
      el.style.width = `${p.w}px`;
      el.style.height = `${p.h}px`;
      sizeBtns.forEach((b) => b.classList.toggle('active', b.dataset.fcSize === key));
      clampPosition(el);
    };
    sizeBtns.forEach((btn) => bindSafeClick(btn, () => applySizePreset(btn.dataset.fcSize)));

    // Bind every control button cleanly (stopPropagation on pointerdown prevents drag interception!)
    bindSafeClick(playBtn, () => onPlayPause?.());
    bindSafeClick(el.querySelector('#fc-reset'), () => onReset?.());
    bindSafeClick(el.querySelector('#fc-font-down'), () => onFontChange?.(-2));
    bindSafeClick(el.querySelector('#fc-font-up'), () => onFontChange?.(2));
    bindSafeClick(el.querySelector('#fc-slower'), () => onSpeedChange?.(-5));
    bindSafeClick(el.querySelector('#fc-faster'), () => onSpeedChange?.(5));
    bindSafeClick(el.querySelector('#fc-op-down'), () => {
      alphaIdx = (alphaIdx + 1) % alphaSteps.length;
      applyAlpha();
    });
    bindSafeClick(el.querySelector('#fc-close'), () => close());

    // Tap text area to toggle play/pause (ignore scroll drags)
    let scrollDownY = 0;
    scrollEl.addEventListener('pointerdown', (e) => { scrollDownY = e.clientY; });
    scrollEl.addEventListener('pointerup', (e) => {
      if (Math.abs(e.clientY - scrollDownY) < 8) onPlayPause?.();
    });

    // Dedicated drag header (mouse + touch via Pointer Events)
    const header = el.querySelector('#fc-drag-bar');
    let dragState = null;
    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      try { header.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const rect = el.getBoundingClientRect();
      dragState = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    });
    header.addEventListener('pointermove', (e) => {
      if (!dragState) return;
      const rect = el.getBoundingClientRect();
      const maxLeft = Math.max(0, window.innerWidth - rect.width);
      const maxTop = Math.max(0, window.innerHeight - rect.height);
      el.style.left = `${Math.round(Math.max(0, Math.min(maxLeft, e.clientX - dragState.dx)))}px`;
      el.style.top = `${Math.round(Math.max(0, Math.min(maxTop, e.clientY - dragState.dy)))}px`;
    });
    const endDrag = () => { dragState = null; };
    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);

    // Large, obvious bottom-right resize grip (mouse + touch via Pointer Events)
    const resizer = el.querySelector('#fc-resize');
    let resizeState = null;
    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { resizer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const rect = el.getBoundingClientRect();
      resizeState = { startX: e.clientX, startY: e.clientY, startW: rect.width, startH: rect.height };
      sizeBtns.forEach((b) => b.classList.remove('active'));
    });
    resizer.addEventListener('pointermove', (e) => {
      if (!resizeState) return;
      const nextW = Math.max(240, Math.min(window.innerWidth - 10, resizeState.startW + (e.clientX - resizeState.startX)));
      const nextH = Math.max(170, Math.min(window.innerHeight - 60, resizeState.startH + (e.clientY - resizeState.startY)));
      el.style.width = `${Math.round(nextW)}px`;
      el.style.height = `${Math.round(nextH)}px`;
    });
    const endResize = () => { resizeState = null; };
    resizer.addEventListener('pointerup', endResize);
    resizer.addEventListener('pointercancel', endResize);

    update(initialData);
    onStateChange?.(true, 'in-app');
  }

  async function open(initialData = {}) {
    if (isOpen()) {
      close();
      return false;
    }
    lastData = { ...initialData };

    if (isMobileOrWebView()) {
      openInAppFloatingCard(initialData);
      return true;
    }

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
        const scale = mode === 'in-app' ? 0.56 : 0.68;
        contentEl.style.fontSize = `${Math.max(15, Math.round(fontSize * scale))}px`;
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
      speedLabel.textContent = String(speedPxToLevel(speed));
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
