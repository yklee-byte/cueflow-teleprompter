import { decorateForPrompter, estimateReadSeconds, stripHtml, DEFAULT_SCRIPT_SETTINGS } from './utils.js';

/**
 * Smooth 60fps requestAnimationFrame teleprompter engine (v3.0.0).
 * Supports variable speed, progress scrubbing, eye-line focus bar with dimming,
 * horizontal/vertical mirror mode, countdown timer, elapsed/remaining timers,
 * and Voice-Follow smooth interpolation.
 */
export function createPrompterEngine({
  viewportEl,
  trackEl,
  contentEl,
  guideEl,
  maskTopEl,
  maskBottomEl,
  progressInputEl,
  onTick,
  onPlayStateChange,
  onFinish,
  onCountdown,
  onScrub,
}) {
  let settings = { ...DEFAULT_SCRIPT_SETTINGS };
  let decoratedHtml = '';
  let plainText = '';
  let scrollPos = 0;
  let targetVoicePos = null;
  let isPlaying = false;
  let rafId = 0;
  let lastFrame = 0;
  let elapsedSec = 0;
  let countdownTimer = 0;
  let isCountingDown = false;
  let isUserScrubbing = false;
  let cameraOverlayActive = false;
  let manualScrollNotifyTimer = 0;

  function setCameraOverlayActive(active) {
    cameraOverlayActive = Boolean(active);
    applyVisualSettings();
  }

  function getMaxScroll() {
    return Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
  }

  function applyVisualSettings() {
    const vh = viewportEl.clientHeight || window.innerHeight || 700;
    const isLens = Boolean(settings.lensLock);
    const guidePct = isLens
      ? Math.max(6, Math.min(28, settings.guidePosPct))
      : Math.max(12, Math.min(72, settings.guidePosPct));
    const padTopPct = `${guidePct}%`;

    contentEl.style.fontSize = `${settings.fontSize}px`;
    contentEl.style.lineHeight = String(settings.lineHeight);
    contentEl.style.textAlign = settings.textAlign || (isLens ? 'center' : 'left');

    if (isLens) {
      const capPx = Math.max(240, Math.min(720, Number(settings.lensMaxWidthPx || 390)));
      contentEl.style.maxWidth = `min(${settings.widthPct}%, ${capPx}px)`;
    } else {
      contentEl.style.maxWidth = `${settings.widthPct}%`;
    }
    contentEl.style.color = settings.textColor;

    const sx = settings.mirrorH ? -1 : 1;
    const sy = settings.mirrorV ? -1 : 1;
    contentEl.style.transform = `scale(${sx}, ${sy})`;

    // Align reading eye-line position
    guideEl.style.top = padTopPct;
    guideEl.style.display = settings.showGuide ? 'flex' : 'none';

    const dim = settings.showGuide ? settings.dimOpacity : 0;
    const halfBandPx = Math.max(
      isLens ? 30 : 38,
      Math.round(settings.fontSize * settings.lineHeight * (isLens ? 0.62 : 0.72))
    );
    const guidePx = Math.round(vh * (guidePct / 100));
    const topMaskH = Math.max(0, guidePx - halfBandPx);

    // When camera is visible behind text (Overlay mode), avoid heavy black masks over the face!
    if (cameraOverlayActive) {
      maskTopEl.style.display = 'none';
      maskBottomEl.style.display = 'none';
      guideEl.classList.add('overlay-reading-strip');
      guideEl.style.height = `${halfBandPx * 2}px`;
    } else {
      guideEl.classList.remove('overlay-reading-strip');
      guideEl.style.height = '2px';
      maskTopEl.style.display = settings.showGuide && dim > 0 && topMaskH > 0 ? 'block' : 'none';
      maskBottomEl.style.display = settings.showGuide && dim > 0 ? 'block' : 'none';
      maskTopEl.style.height = `${topMaskH}px`;
      maskBottomEl.style.top = `${guidePx + halfBandPx}px`;

      if (isLens) {
        maskTopEl.style.background = `linear-gradient(to bottom, rgba(4, 7, 15, ${Math.min(0.9, dim + 0.14)}), rgba(4, 7, 15, ${dim * 0.45}))`;
        maskBottomEl.style.background = `linear-gradient(to bottom, rgba(4, 7, 15, ${dim * 0.55}), rgba(4, 7, 15, ${Math.min(0.92, dim + 0.16)}) 45%, rgba(4, 7, 15, ${Math.min(0.96, dim + 0.24)}))`;
      } else {
        maskTopEl.style.background = `rgba(4, 7, 15, ${dim})`;
        maskBottomEl.style.background = `rgba(4, 7, 15, ${dim})`;
      }
    }

    // Center first line right inside the eye-line band (with clear space under Lens Beacon)
    const minTopClearance = isLens ? 40 : 0;
    const firstLineOffset = Math.max(minTopClearance, guidePx - Math.round(settings.fontSize * settings.lineHeight * 0.52));
    trackEl.style.paddingTop = `${firstLineOffset}px`;
    trackEl.style.paddingBottom = `${Math.round(vh * 0.82)}px`;
  }

  function loadScript(script) {
    stop();
    cancelCountdown();
    settings = { ...DEFAULT_SCRIPT_SETTINGS, ...(script?.settings || {}) };
    decoratedHtml = decorateForPrompter(script?.contentHtml || '');
    plainText = stripHtml(script?.contentHtml || '');
    contentEl.innerHTML = decoratedHtml || '<p style="opacity:0.5">Empty script</p>';
    scrollPos = 0;
    targetVoicePos = null;
    elapsedSec = 0;
    viewportEl.scrollTop = 0;
    applyVisualSettings();
    emitTick();
  }

  function updateSettings(partial = {}) {
    settings = { ...settings, ...partial };
    applyVisualSettings();
    emitTick();
  }

  function getProgressRatio() {
    const max = getMaxScroll();
    return max > 0 ? Math.max(0, Math.min(1, scrollPos / max)) : 0;
  }

  function emitTick() {
    const ratio = getProgressRatio();
    if (progressInputEl && !isUserScrubbing) {
      progressInputEl.value = String(Math.round(ratio * 1000));
    }
    const totalEst = estimateReadSeconds(plainText, settings.speed);
    const remainingSec = Math.max(0, Math.round(totalEst * (1 - ratio)));
    onTick?.({
      ratio,
      scrollPos,
      elapsedSec,
      remainingSec,
      totalEst,
      isPlaying,
      settings,
      html: decoratedHtml,
    });
  }

  function frame(now) {
    if (!lastFrame) lastFrame = now;
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;

    const max = getMaxScroll();
    if (isPlaying) {
      if (max <= 0) {
        isPlaying = false;
        rafId = 0;
        emitTick();
        onPlayStateChange?.(false);
        onFinish?.();
        return;
      }

      if (settings.speed > 0) {
        scrollPos = Math.min(max, scrollPos + settings.speed * dt);
        viewportEl.scrollTop = scrollPos;
        elapsedSec += dt;
      }
      emitTick();

      if (scrollPos >= max && settings.speed > 0) {
        isPlaying = false;
        rafId = 0;
        onPlayStateChange?.(false);
        onFinish?.();
        return;
      }
      rafId = requestAnimationFrame(frame);
    } else if (targetVoicePos !== null) {
      // Smooth glide toward Voice-Follow target position
      const diff = targetVoicePos - scrollPos;
      if (Math.abs(diff) > 1) {
        scrollPos += diff * Math.min(1, dt * 6.5);
        viewportEl.scrollTop = scrollPos;
        if (settings.speed > 0) {
          elapsedSec += dt;
        }
        emitTick();
        rafId = requestAnimationFrame(frame);
      } else {
        targetVoicePos = null;
        rafId = 0;
      }
    } else {
      rafId = 0;
    }
  }

  function startImmediate() {
    cancelCountdown();
    const max = getMaxScroll();
    if (max <= 0) {
      emitTick();
      onFinish?.();
      return;
    }
    if (scrollPos >= max - 2) {
      scrollPos = 0;
      viewportEl.scrollTop = 0;
      elapsedSec = 0;
    }
    targetVoicePos = null;
    isPlaying = true;
    lastFrame = 0;
    onPlayStateChange?.(true);
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(frame);
  }

  function startWithCountdown(overrideSec = null) {
    const secs = overrideSec !== null ? overrideSec : Number(settings.countdownSec || 0);
    if (secs <= 0) {
      startImmediate();
      return;
    }
    cancelCountdown();
    isCountingDown = true;
    let remaining = secs;
    onCountdown?.(remaining);
    countdownTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        cancelCountdown();
        startImmediate();
      } else {
        onCountdown?.(remaining);
      }
    }, 1000);
  }

  function cancelCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = 0;
    }
    if (isCountingDown) {
      isCountingDown = false;
      onCountdown?.(0);
    }
  }

  function pause() {
    cancelCountdown();
    isPlaying = false;
    cancelAnimationFrame(rafId);
    rafId = 0;
    onPlayStateChange?.(false);
    emitTick();
  }

  function stop() {
    pause();
    targetVoicePos = null;
    if (manualScrollNotifyTimer) {
      clearTimeout(manualScrollNotifyTimer);
      manualScrollNotifyTimer = 0;
    }
  }

  function togglePlay({ useCountdown = false } = {}) {
    if (isCountingDown) {
      cancelCountdown();
      return false;
    }
    if (isPlaying) {
      pause();
      return false;
    }
    if (useCountdown && settings.countdownSec > 0 && getProgressRatio() < 0.02) {
      startWithCountdown();
    } else {
      startImmediate();
    }
    return true;
  }

  function reset() {
    pause();
    targetVoicePos = null;
    scrollPos = 0;
    elapsedSec = 0;
    viewportEl.scrollTop = 0;
    emitTick();
  }

  function scrubToRatio(ratio) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const max = getMaxScroll();
    scrollPos = Math.max(0, Math.min(max, clamped * max));
    targetVoicePos = null;
    viewportEl.scrollTop = scrollPos;
    emitTick();
    onScrub?.(getProgressRatio());
  }

  function nudge(deltaPx) {
    const max = getMaxScroll();
    scrollPos = Math.max(0, Math.min(max, scrollPos + deltaPx));
    targetVoicePos = null;
    viewportEl.scrollTop = scrollPos;
    emitTick();
    onScrub?.(getProgressRatio());
  }

  function glideToVoiceRatio(ratio) {
    if (isPlaying) return; // Manual scroll takes priority when actively playing
    const max = getMaxScroll();
    targetVoicePos = Math.max(0, Math.min(max, ratio * max));
    if (!rafId) {
      lastFrame = 0;
      rafId = requestAnimationFrame(frame);
    }
  }

  // Keep internal scrollPos synced when user scrolls manually with mouse wheel / touch
  viewportEl.addEventListener('scroll', () => {
    if (!isPlaying && targetVoicePos === null) {
      scrollPos = viewportEl.scrollTop;
      emitTick();
      if (manualScrollNotifyTimer) clearTimeout(manualScrollNotifyTimer);
      manualScrollNotifyTimer = setTimeout(() => {
        manualScrollNotifyTimer = 0;
        onScrub?.(getProgressRatio());
      }, 150);
    }
  }, { passive: true });

  if (progressInputEl) {
    const endScrub = () => { isUserScrubbing = false; };
    progressInputEl.addEventListener('pointerdown', () => { isUserScrubbing = true; });
    progressInputEl.addEventListener('pointerup', endScrub);
    progressInputEl.addEventListener('pointercancel', endScrub);
    progressInputEl.addEventListener('blur', endScrub);
    progressInputEl.addEventListener('input', () => {
      scrubToRatio(Number(progressInputEl.value) / 1000);
    });
  }

  window.addEventListener('resize', () => {
    if (!viewportEl.clientHeight) return; // Skip layout work when Studio view is hidden
    applyVisualSettings();
    emitTick();
  });

  return {
    loadScript,
    updateSettings,
    startImmediate,
    startWithCountdown,
    cancelCountdown,
    pause,
    stop,
    togglePlay,
    reset,
    scrubToRatio,
    nudge,
    glideToVoiceRatio,
    getProgressRatio,
    getIsPlaying: () => isPlaying,
    getIsCountingDown: () => isCountingDown,
    getSettings: () => ({ ...settings }),
    getPlainText: () => plainText,
    getDecoratedHtml: () => decoratedHtml,
    setCameraOverlayActive,
    refreshLayout: () => { applyVisualSettings(); emitTick(); },
  };
}
