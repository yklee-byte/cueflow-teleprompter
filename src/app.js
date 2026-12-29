import { createI18n } from './i18n.js';
import {
  DEFAULT_SCRIPT_SETTINGS,
  uid,
  stripHtml,
  countReadableUnits,
  estimateReadSeconds,
  formatDuration,
  formatBytes,
  formatRelativeDate,
  escapeHtml,
  downloadBlob,
  slugifyFilename,
  speedPxToLevel,
  speedLevelToPx,
  getSpeedPaceTag,
} from './utils.js';
import {
  getAllScripts,
  saveScript,
  deleteScript,
  getAllTakes,
  saveTake,
  deleteTake,
  clearAllTakes,
  getPref,
  setPref,
  estimateStorageUsage,
  requestPersistentStorage,
} from './db.js';
import { buildStarterScripts } from './sampleScripts.js';
import { importScriptFile, exportScript } from './fileParser.js';
import { createVoiceFollow } from './voiceFollow.js';
import { extractSpokenTextFromHtml, splitScriptIntoSubtitleChunks, getSubtitleAtRatio } from './subtitles.js';
import { createCameraManager } from './camera.js';
import { createPipController } from './pip.js';
import { createEditorController } from './editor.js';
import { createPrompterEngine } from './prompter.js';

const $ = (id) => document.getElementById(id);

const i18n = createI18n('en');

const state = {
  view: 'library',
  scripts: [],
  takes: [],
  activeScriptId: null,
  studioLayout: 'overlay', // 'overlay' | 'split' | 'text'
  recTimerInterval: 0,
  deferredInstallPrompt: null,
  objectUrls: [],
  wakeLock: null,
  chromeForceShown: false,
  subtitleChunks: [],
  liveSpokenText: '',
  liveSpokenTimer: 0,
  isStoppingRecord: false,
  isSwitchingView: false,
  isStartingCamera: false,
  voiceFollowWanted: false,
  saveSettingsTimer: 0,
  previewTake: null,
  previewTakeUrl: null,
  prevBeforeLensLock: null,
};

function safeDateTag(ts) {
  const d = new Date(ts || Date.now());
  if (Number.isNaN(d.getTime())) return 'date';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function trimTranscriptPreview(text = '') {
  const clean = String(text || '').trim();
  if (!clean) return '';
  const hasCJK = /[\u3400-\u9fff]/.test(clean);
  const maxLen = hasCJK ? 26 : 56;
  if (clean.length <= maxLen) return clean;
  const tail = clean.slice(-maxLen);
  if (hasCJK) return tail;
  const spaceIdx = tail.indexOf(' ');
  return spaceIdx > 0 && spaceIdx < 16 ? tail.slice(spaceIdx + 1) : tail;
}

function setMoreMenuOpen(open) {
  const menu = $('st-more-menu');
  const btn = $('st-btn-more');
  if (!menu || !btn) return;
  menu.classList.toggle('open', Boolean(open));
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setDrawerOpen(open) {
  const drawer = $('studio-drawer');
  const backdrop = $('st-drawer-backdrop');
  if (!drawer) return;
  drawer.classList.toggle('closed', !open);
  if (backdrop) backdrop.classList.toggle('hidden', !open);
}

const LENS_PRESETS = {
  laptop: { guidePosPct: 13, lensMaxWidthPx: 390, fontSize: 34, lineHeight: 1.48, textAlign: 'center', dimOpacity: 0.56 },
  phone:  { guidePosPct: 15, lensMaxWidthPx: 340, fontSize: 30, lineHeight: 1.45, textAlign: 'center', dimOpacity: 0.54 },
  tablet: { guidePosPct: 16, lensMaxWidthPx: 430, fontSize: 36, lineHeight: 1.5,  textAlign: 'center', dimOpacity: 0.54 },
};

async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || state.wakeLock) return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
  } catch {
    // ignore (battery saver or unsupported browser)
  }
}

async function releaseWakeLock() {
  if (!state.wakeLock) return;
  try {
    await state.wakeLock.release();
  } catch {
    // ignore
  }
  state.wakeLock = null;
}

function updateStudioChromeVisibility() {
  const view = $('view-studio');
  const s = prompter.getSettings();
  const isActiveRun = prompter.getIsPlaying() || camera.getState().isRecording || voiceFollow.isRunning();
  const shouldHide = Boolean(s.lensLock && s.autoHideChrome && isActiveRun && !state.chromeForceShown);
  view.classList.toggle('chrome-hidden', shouldHide);
  view.classList.toggle('lens-lock-on', Boolean(s.lensLock));
  $('lens-beacon').classList.toggle('hidden', !s.lensLock);
  $('st-btn-reveal-bar').classList.toggle('hidden', !shouldHide);
  setTimeout(() => prompter.refreshLayout(), 60);
}

function isIOSSafari() {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;
  return isIOS && !isStandalone;
}

function showToast(message, type = 'info', action = null) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const span = document.createElement('span');
  span.textContent = message;
  el.appendChild(span);

  if (action) {
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm btn-primary';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.onClick();
      el.remove();
    });
    el.appendChild(btn);
  }

  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'opacity 180ms ease, transform 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, action ? 5200 : 2800);
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = i18n.t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', i18n.t(el.dataset.i18nPlaceholder));
    el.setAttribute('data-placeholder', i18n.t(el.dataset.i18nPlaceholder));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', i18n.t(el.dataset.i18nTitle));
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', i18n.t(el.dataset.i18nAriaLabel));
  });
  document.title = i18n.getLang() === 'zh-TW' ? 'CueFlow 提詞機' : 'CueFlow — Teleprompter';
  renderLibrary();
  if (state.view === 'takes') renderTakes();
  editor.updateStats();
  syncStudioButtons();
}

function applyTheme(theme) {
  const safeTheme = ['studio', 'light', 'contrast'].includes(theme) ? theme : 'studio';
  document.documentElement.setAttribute('data-theme', safeTheme);
  $('theme-select').value = safeTheme;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.content = safeTheme === 'light' ? '#ffffff' : safeTheme === 'contrast' ? '#000000' : '#0f172a';
  }
}

function getActiveScript() {
  return state.scripts.find((s) => s.id === state.activeScriptId) || state.scripts[0] || null;
}

// ========== INITIALIZE CONTROLLERS ==========
const editor = createEditorController({
  titleEl: $('editor-title'),
  bodyEl: $('editor-body'),
  saveStatusEl: $('editor-save-status'),
  statCountEl: $('editor-stat-count'),
  statTimeEl: $('editor-stat-time'),
  i18n,
  onSave: async (updated) => {
    const idx = state.scripts.findIndex((s) => s.id === updated.id);
    if (idx !== -1) state.scripts[idx] = { ...updated };
    else state.scripts.unshift({ ...updated });
    await saveScript(updated);
  },
});

let pipUsedFallback = false;
const pip = createPipController({
  onPlayPause: () => prompter.togglePlay({ useCountdown: false }),
  onSpeedChange: (delta) => adjustSpeedLevel(delta > 0 ? 0.5 : -0.5),
  onFontChange: (delta) => adjustFont(delta),
  onReset: () => {
    prompter.reset();
    voiceFollow.resetCursor(0);
  },
  onStateChange: () => syncStudioButtons(),
  onFallback: () => {
    pipUsedFallback = true;
    showToast(i18n.t('pipFallbackToast'), 'info');
  },
  getLabels: () => ({
    title: i18n.t('pipFloatTitle'),
    play: i18n.t('play'),
    pause: i18n.t('pause'),
    reset: i18n.t('reset'),
    close: i18n.t('close'),
    sizeS: i18n.t('pipSizeS'),
    sizeM: i18n.t('pipSizeM'),
    sizeL: i18n.t('pipSizeL'),
  }),
});

const voiceFollow = createVoiceFollow({
  onProgress: (ratio) => {
    // Only auto-scroll if user explicitly turned on Voice Scroll (not merely Live Speech subtitles!)
    if (state.voiceFollowWanted) {
      prompter.glideToVoiceRatio(ratio);
    }
  },
  onTranscript: (text) => {
    const snippet = trimTranscriptPreview(text);
    const liveSpan = $('st-voice-transcript');
    if (liveSpan) liveSpan.textContent = snippet ? `「${snippet}」` : '';

    // Feed Live Speech subtitle mode when enabled
    state.liveSpokenText = snippet;
    clearTimeout(state.liveSpokenTimer);
    state.liveSpokenTimer = setTimeout(() => {
      state.liveSpokenText = '';
      if ($('st-voice-transcript')) $('st-voice-transcript').textContent = '';
      renderLiveSubtitle();
    }, 3200);
    renderLiveSubtitle();
  },
  onStatus: (status) => {
    const pill = $('st-pill-voice');
    const lbl = $('st-voice-label');
    if (status === 'off') {
      pill.classList.add('hidden');
      state.liveSpokenText = '';
      if ($('st-voice-transcript')) $('st-voice-transcript').textContent = '';
      renderLiveSubtitle();
    } else {
      pill.classList.remove('hidden');
      lbl.textContent = status === 'matched' ? i18n.t('voiceMatched') : i18n.t('voiceListening');
    }
    syncStudioButtons();
  },
  onError: (err) => {
    state.voiceFollowWanted = false;
    if (err === 'unsupported') showToast(i18n.t('voiceUnsupported'), 'error');
    else if (err === 'network') showToast(i18n.t('voiceErrNetwork'), 'error');
    else if (err === 'audio-capture' || err === 'not-allowed' || err === 'service-not-allowed') showToast(i18n.t('voiceErrMic'), 'error');
    else if (err === 'language-not-supported') showToast(i18n.t('voiceErrLang'), 'error');
    else showToast(i18n.t('voiceErrGeneric'), 'error');
    if (!prompter.getIsPlaying() && !camera.getState().isRecording) releaseWakeLock();
    syncStudioButtons();
    updateStudioChromeVisibility();
  },
});

function getActiveSubtitleText() {
  const s = prompter.getSettings();
  if (!s.subtitleEnabled) return '';
  if (s.subtitleMode === 'live') {
    return state.liveSpokenText || '';
  }
  // Script Sync mode: clean zero-typo subtitle synced with current reading / voice-follow position
  return getSubtitleAtRatio(state.subtitleChunks, prompter.getProgressRatio());
}

function renderLiveSubtitle() {
  const wrap = $('st-live-subtitle-wrap');
  const pill = $('st-live-subtitle');
  if (!wrap || !pill) return;
  const s = prompter.getSettings();
  if (!s.subtitleEnabled) {
    wrap.classList.add('hidden');
    return;
  }
  const text = getActiveSubtitleText();
  if (!text) {
    wrap.classList.add('hidden');
    return;
  }
  pill.className = `live-subtitle-pill style-${s.subtitleStyle || 'outline'} size-${s.subtitleSize || 'm'}`;
  pill.textContent = text;
  wrap.classList.remove('hidden');
}

const camera = createCameraManager({
  previewVideoEl: $('camera-video'),
  getSubtitle: () => {
    const s = prompter.getSettings();
    return {
      enabled: Boolean(s.subtitleEnabled),
      text: getActiveSubtitleText(),
      style: s.subtitleStyle || 'outline',
      size: s.subtitleSize || 'm',
    };
  },
  onStateChange: (camState) => {
    const pane = $('camera-pane');
    pane.classList.toggle('hidden-cam', !camState.isActive);
    const vid = $('camera-video');
    vid.classList.toggle('mirrored', camState.mirrorPreview);
    vid.classList.toggle('fit-cover', camState.fitMode === 'cover');
    const frame = $('camera-frame');
    frame.className = `camera-frame aspect-${camState.aspect.replace(':', '-')}`;
    prompter.setCameraOverlayActive(Boolean(camState.isActive && state.studioLayout === 'overlay'));
    syncStudioButtons();
  },
});

const prompter = createPrompterEngine({
  viewportEl: $('prompter-viewport'),
  trackEl: $('prompter-track'),
  contentEl: $('prompter-content'),
  guideEl: $('eye-line-guide'),
  maskTopEl: $('guide-mask-top'),
  maskBottomEl: $('guide-mask-bottom'),
  progressInputEl: $('st-progress'),
  onScrub: (ratio) => {
    voiceFollow.resetCursor(ratio);
  },
  onTick: ({ ratio, elapsedSec, remainingSec, isPlaying, settings, html }) => {
    $('st-time-elapsed').textContent = formatDuration(elapsedSec);
    $('st-time-remaining').textContent = `−${formatDuration(remainingSec)}`;
    renderLiveSubtitle();
    pip.update({
      html,
      isPlaying,
      speed: settings.speed,
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      textColor: settings.textColor,
      mirrorH: settings.mirrorH,
      mirrorV: settings.mirrorV,
      showGuide: settings.showGuide,
      guidePosPct: settings.guidePosPct,
      progressRatio: ratio,
    });
  },
  onPlayStateChange: (playing) => {
    const btn = $('st-btn-play');
    btn.classList.toggle('playing', playing);
    btn.innerHTML = playing ? `⏸ <span>${escapeHtml(i18n.t('pause'))}</span>` : `▶ <span>${escapeHtml(i18n.t('play'))}</span>`;
    if (playing && voiceFollow.isRunning() && !(prompter.getSettings().subtitleEnabled && prompter.getSettings().subtitleMode === 'live')) {
      state.voiceFollowWanted = false;
      voiceFollow.stop();
    }
    if (playing || camera.getState().isRecording || voiceFollow.isRunning()) {
      acquireWakeLock();
    } else {
      state.chromeForceShown = false;
      releaseWakeLock();
    }
    updateStudioChromeVisibility();
  },
  onFinish: () => {
    showToast(i18n.t('finishedPrompt'), 'info');
  },
  onCountdown: (secs) => {
    const ov = $('countdown-overlay');
    if (secs > 0) {
      ov.classList.remove('hidden');
      const num = $('countdown-number');
      num.textContent = String(secs);
      num.style.animation = 'none';
      // Trigger reflow for clean pop animation on each beat
      void num.offsetWidth;
      num.style.animation = 'countPop 900ms cubic-bezier(0.22, 1, 0.36, 1)';
    } else {
      ov.classList.add('hidden');
    }
  },
});

// ========== NAVIGATION ==========
async function switchView(nextView) {
  if (state.isSwitchingView) return;
  state.isSwitchingView = true;
  try {
    setMoreMenuOpen(false);
    setDrawerOpen(false);

    if (state.view === 'editor' && nextView !== 'editor') {
      await editor.flushSave();
    }
    if (state.view === 'studio' && nextView !== 'studio') {
      prompter.stop();
      state.voiceFollowWanted = false;
      voiceFollow.stop();
      pip.close();
      releaseWakeLock();
      state.chromeForceShown = false;
      try {
        if (camera.getState().isRecording) {
          await handleStopRecording({ skipPreview: true });
        }
      } catch (err) {
        console.error('Stop recording during navigation failed:', err);
      }
      await camera.stop();
    }
    if (state.view === 'takes' && nextView !== 'takes') {
      // Free video object URLs when leaving Takes view
      state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
      state.objectUrls = [];
    }

    state.view = nextView;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(`view-${nextView}`).classList.add('active');
    document.querySelectorAll('.nav-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.nav === nextView);
    });

    $('main-topbar').classList.toggle('hidden', nextView === 'studio');

    if (nextView === 'library') {
      renderLibrary();
    } else if (nextView === 'editor') {
      const active = getActiveScript();
      if (!active) {
        state.isSwitchingView = false;
        await createNewScript();
        return;
      }
      state.activeScriptId = active.id;
      editor.load(active);
      syncEditorSettingsUI(active.settings);
    } else if (nextView === 'studio') {
      const active = getActiveScript();
      if (!active) {
        state.isSwitchingView = false;
        await createNewScript();
        return;
      }
      state.activeScriptId = active.id;
      $('st-script-title').textContent = active.title;
      prompter.loadScript(active);
      state.subtitleChunks = splitScriptIntoSubtitleChunks(extractSpokenTextFromHtml(active.contentHtml));
      state.liveSpokenText = '';
      voiceFollow.setScriptText(prompter.getPlainText());
      syncStudioSettingsUI(prompter.getSettings());
      setStudioLayout(state.studioLayout);
      updateStudioChromeVisibility();
      renderLiveSubtitle();
      setTimeout(() => prompter.refreshLayout(), 60);
    } else if (nextView === 'takes') {
      await renderTakes();
    }
  } finally {
    state.isSwitchingView = false;
  }
}

// ========== LIBRARY ==========
function renderLibrary() {
  const grid = $('scripts-grid');
  const empty = $('library-empty');
  const query = ($('library-search')?.value || '').trim().toLowerCase();
  const sort = $('library-sort')?.value || 'updated';

  let list = [...state.scripts];
  if (query) {
    list = list.filter((s) =>
      (s.title || '').toLowerCase().includes(query) ||
      stripHtml(s.contentHtml).toLowerCase().includes(query)
    );
  }

  if (sort === 'title') {
    list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  } else if (sort === 'duration') {
    list.sort((a, b) =>
      estimateReadSeconds(stripHtml(b.contentHtml), b.settings?.speed) -
      estimateReadSeconds(stripHtml(a.contentHtml), a.settings?.speed)
    );
  } else {
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  const takeCounts = new Map();
  state.takes.forEach((t) => {
    takeCounts.set(t.scriptId, (takeCounts.get(t.scriptId) || 0) + 1);
  });

  grid.innerHTML = list.map((s) => {
    const plain = stripHtml(s.contentHtml);
    const excerpt = plain.slice(0, 150) || '—';
    const { totalUnits, isPrimarilyCJK } = countReadableUnits(plain);
    const unit = isPrimarilyCJK ? i18n.t('charsUnit') : i18n.t('wordsUnit');
    const est = formatDuration(estimateReadSeconds(plain, s.settings?.speed || 45));
    const takes = takeCounts.get(s.id) || 0;
    const updated = formatRelativeDate(s.updatedAt, i18n.getLang());

    return `
      <article class="script-card" data-id="${escapeHtml(s.id)}">
        <div class="script-card-title">${escapeHtml(s.title)}</div>
        <div class="script-card-excerpt">${escapeHtml(excerpt)}</div>
        <div class="script-card-meta">
          <span class="meta-chip">${totalUnits} ${unit}</span>
          <span class="meta-chip">⏱ ${i18n.t('estRead')} ${est}</span>
          ${takes > 0 ? `<span class="meta-chip">🎬 ${takes} ${i18n.t('takesCount')}</span>` : ''}
          <span class="meta-chip">${updated}</span>
        </div>
        <div class="script-card-actions">
          <div class="left-group">
            <button class="btn btn-sm btn-primary" data-action="present">▶ ${escapeHtml(i18n.t('presentNow'))}</button>
            <button class="btn btn-sm" data-action="edit">✎ ${escapeHtml(i18n.t('openInEditor'))}</button>
          </div>
          <div class="right-group">
            <button class="btn btn-sm btn-ghost" data-action="duplicate" title="${escapeHtml(i18n.t('duplicate'))}">⧉</button>
            <button class="btn btn-sm btn-ghost" data-action="delete" title="${escapeHtml(i18n.t('delete'))}" style="color:var(--danger)">🗑</button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

async function createNewScript() {
  const now = Date.now();
  const isZh = i18n.getLang() === 'zh-TW';
  const script = {
    id: uid('script'),
    title: isZh ? '未命名的簡報講稿' : 'Untitled Presentation Script',
    contentHtml: `<p><br></p>`,
    settings: { ...DEFAULT_SCRIPT_SETTINGS, speechLang: isZh ? 'zh-TW' : 'en-US' },
    createdAt: now,
    updatedAt: now,
  };
  await saveScript(script);
  state.scripts.unshift(script);
  state.activeScriptId = script.id;
  await switchView('editor');
  $('editor-title').select();
}

async function handleImportFile(file) {
  if (!file) return;
  try {
    const parsed = await importScriptFile(file);
    const now = Date.now();
    const { isPrimarilyCJK } = countReadableUnits(stripHtml(parsed.contentHtml));
    const script = {
      id: uid('script'),
      title: parsed.title,
      contentHtml: parsed.contentHtml,
      settings: {
        ...DEFAULT_SCRIPT_SETTINGS,
        speechLang: isPrimarilyCJK ? 'zh-TW' : 'en-US',
      },
      createdAt: now,
      updatedAt: now,
    };
    await saveScript(script);
    state.scripts.unshift(script);
    state.activeScriptId = script.id;
    showToast(`${i18n.t('importedOk')} (${parsed.format.toUpperCase()})`, 'success');
    await switchView('editor');
  } catch (err) {
    console.error('Import error:', err);
    showToast(i18n.t('importError'), 'error');
  }
}

// ========== EDITOR SETTINGS SYNC ==========
function syncEditorSettingsUI(settings) {
  const s = { ...DEFAULT_SCRIPT_SETTINGS, ...(settings || {}) };
  const lv = speedPxToLevel(s.speed);
  $('ed-speed').value = String(lv);
  $('ed-val-speed').textContent = `${lv} · ${getSpeedPaceTag(lv, i18n.getLang())}`;
  $('ed-font').value = String(s.fontSize);
  $('ed-val-font').textContent = `${s.fontSize}px`;
  $('ed-lh').value = String(s.lineHeight);
  $('ed-val-lh').textContent = Number(s.lineHeight).toFixed(2);
  $('ed-width').value = String(s.widthPct);
  $('ed-val-width').textContent = `${s.widthPct}%`;
  $('ed-guide').value = String(s.guidePosPct);
  $('ed-val-guide').textContent = `${s.guidePosPct}%`;
  $('ed-countdown').value = String(s.countdownSec);
}

// ========== STUDIO SETTINGS SYNC ==========
function syncStudioSettingsUI(settings) {
  const s = { ...DEFAULT_SCRIPT_SETTINGS, ...(settings || {}) };
  const lv = speedPxToLevel(s.speed);
  $('st-speed').value = String(lv);
  $('st-val-speed').textContent = String(lv);
  $('st-val-speed').title = getSpeedPaceTag(lv, i18n.getLang());
  $('st-font').value = String(s.fontSize);
  $('st-val-font').textContent = `${s.fontSize}px`;
  $('st-lh').value = String(s.lineHeight);
  $('st-val-lh').textContent = Number(s.lineHeight).toFixed(2);
  $('st-width').value = String(s.widthPct);
  $('st-val-width').textContent = `${s.widthPct}%`;
  $('st-guide').value = String(s.guidePosPct);
  $('st-val-guide').textContent = `${s.guidePosPct}%`;
  $('st-dim').value = String(Math.round(s.dimOpacity * 100));
  $('st-val-dim').textContent = `${Math.round(s.dimOpacity * 100)}%`;
  $('st-overlay').value = String(Math.round(s.overlayOpacity * 100));
  $('st-val-overlay').textContent = `${Math.round(s.overlayOpacity * 100)}%`;
  $('camera-scrim').style.background = `rgba(4, 7, 15, ${s.overlayOpacity})`;

  const splitRatio = Math.max(35, Math.min(70, Number(s.splitRatioPct || 54)));
  $('st-split-ratio').value = String(splitRatio);
  $('st-val-split').textContent = `${splitRatio}%`;
  $('studio-stage').style.setProperty('--split-ratio', `${splitRatio}%`);

  const savedAspect = ['16:9', '9:16', '1:1'].includes(s.aspect) ? s.aspect : '16:9';
  if (camera.getState().aspect !== savedAspect) camera.setAspect(savedAspect);
  const fit = s.cameraFit === 'contain' ? 'contain' : 'cover';
  if (camera.getState().fitMode !== fit) camera.setFitMode(fit);
  const mirrorRec = Boolean(s.mirrorRecord);
  if (camera.getState().mirrorRecord !== mirrorRec) camera.setMirrorRecord(mirrorRec);
  if ($('st-mirror-record')) $('st-mirror-record').checked = mirrorRec;
  document.querySelectorAll('[data-cam-fit]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.camFit === fit);
  });
  $('st-countdown').value = String(s.countdownSec);
  $('st-speech-lang').value = s.speechLang || 'zh-TW';

  // Lens-Lock UI controls
  $('st-lens-lock-toggle').checked = Boolean(s.lensLock);
  $('st-lens-width').value = String(s.lensMaxWidthPx || 390);
  $('st-val-lens-width').textContent = `${s.lensMaxWidthPx || 390}px`;
  $('st-auto-hide-chrome').checked = s.autoHideChrome !== false;
  document.querySelectorAll('[data-lens-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lensPreset === (s.lensPreset || 'laptop'));
  });
  document.querySelectorAll('[data-text-align]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.textAlign === (s.textAlign || (s.lensLock ? 'center' : 'left')));
  });

  // Subtitles UI controls
  $('st-sub-toggle').checked = Boolean(s.subtitleEnabled);
  document.querySelectorAll('[data-sub-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.subMode === (s.subtitleMode || 'script'));
  });
  document.querySelectorAll('[data-sub-style]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.subStyle === (s.subtitleStyle || 'outline'));
  });
  document.querySelectorAll('[data-sub-size]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.subSize === (s.subtitleSize || 'm'));
  });
  renderLiveSubtitle();

  document.querySelectorAll('#st-text-colors .color-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.color === s.textColor);
  });
  syncStudioButtons();
  updateStudioChromeVisibility();
}

function syncStudioButtons() {
  const s = prompter.getSettings();
  const camState = camera.getState();

  const setPressed = (id, on) => {
    const el = $(id);
    if (el) el.setAttribute('aria-pressed', on ? 'true' : 'false');
  };

  $('st-btn-lens-lock').classList.toggle('lens-active', Boolean(s.lensLock));
  setPressed('st-btn-lens-lock', s.lensLock);
  $('st-btn-cc').classList.toggle('cc-active', Boolean(s.subtitleEnabled));
  setPressed('st-btn-cc', s.subtitleEnabled);
  $('st-btn-mirror-h').classList.toggle('active', Boolean(s.mirrorH));
  setPressed('st-btn-mirror-h', s.mirrorH);
  $('st-btn-mirror-v').classList.toggle('active', Boolean(s.mirrorV));
  setPressed('st-btn-mirror-v', s.mirrorV);
  $('st-btn-guide').classList.toggle('active', Boolean(s.showGuide));
  setPressed('st-btn-guide', s.showGuide);
  $('st-btn-pip').classList.toggle('active', pip.isOpen());
  setPressed('st-btn-pip', pip.isOpen());

  const camBtn = $('st-btn-cam');
  camBtn.classList.toggle('active', camState.isActive);
  setPressed('st-btn-cam', camState.isActive);
  camBtn.innerHTML = camState.isActive
    ? `📷 <span class="cam-label lbl-full">${escapeHtml(i18n.t('cameraOff'))}</span><span class="cam-label lbl-short">${escapeHtml(i18n.t('camShort'))}</span>`
    : `📷 <span class="cam-label lbl-full">${escapeHtml(i18n.t('cameraOn'))}</span><span class="cam-label lbl-short">${escapeHtml(i18n.t('camShort'))}</span>`;

  $('st-btn-flip').classList.toggle('hidden', !camState.isActive);
  $('st-btn-flip').disabled = camState.isRecording;
  $('st-cam-select').disabled = camState.isRecording;
  $('st-mic-select').disabled = camState.isRecording;
  if ($('st-mirror-preview')) $('st-mirror-preview').checked = Boolean(camState.mirrorPreview);
  if ($('st-mirror-record')) $('st-mirror-record').checked = Boolean(camState.mirrorRecord);
  $('st-pill-cam-hidden').classList.toggle('hidden', !(camState.isActive && state.studioLayout === 'text'));

  const voiceBtn = $('st-btn-voice');
  const voiceActive = voiceFollow.isRunning() && state.voiceFollowWanted;
  voiceBtn.classList.toggle('voice-live', voiceActive);
  setPressed('st-btn-voice', voiceActive);
  voiceBtn.innerHTML = voiceActive
    ? `🎙 <span class="lbl-full">${escapeHtml(i18n.t('voiceListening'))}</span><span class="lbl-short">${escapeHtml(i18n.t('voiceShort'))}</span>`
    : `🎙 <span class="lbl-full">${escapeHtml(i18n.t('voiceFollow'))}</span><span class="lbl-short">${escapeHtml(i18n.t('voiceShort'))}</span>`;

  const recBtn = $('st-btn-record');
  recBtn.classList.toggle('recording', camState.isRecording);
  recBtn.innerHTML = `<span class="rec-dot"></span><span>${escapeHtml(camState.isRecording ? i18n.t('stopRecord') : i18n.t('record'))}</span>`;
  $('st-pill-rec').classList.toggle('hidden', !camState.isRecording);

  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.layout === state.studioLayout);
  });
  document.querySelectorAll('[data-aspect]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.aspect === camState.aspect);
  });

  const playBtn = $('st-btn-play');
  const playing = prompter.getIsPlaying();
  playBtn.classList.toggle('playing', playing);
  playBtn.innerHTML = playing
    ? `⏸ <span>${escapeHtml(i18n.t('pause'))}</span>`
    : `▶ <span>${escapeHtml(i18n.t('play'))}</span>`;
}

function persistScriptSetting(partial) {
  prompter.updateSettings(partial);
  syncStudioSettingsUI(prompter.getSettings());
  const active = getActiveScript();
  if (active) {
    active.settings = { ...active.settings, ...partial };
    active.updatedAt = Date.now();
    clearTimeout(state.saveSettingsTimer);
    state.saveSettingsTimer = setTimeout(() => {
      saveScript(active).catch((err) => console.error('Failed to save settings:', err));
    }, 220);
  }
}

function adjustSpeedLevel(deltaLevel) {
  const curLv = speedPxToLevel(prompter.getSettings().speed);
  const nextLv = Math.max(0, Math.min(10, Math.round((curLv + deltaLevel) * 2) / 2));
  persistScriptSetting({ speed: speedLevelToPx(nextLv) });
}

function adjustFont(delta) {
  const cur = prompter.getSettings().fontSize;
  const next = Math.max(22, Math.min(88, cur + delta));
  persistScriptSetting({ fontSize: next });
}

function setStudioLayout(layout) {
  state.studioLayout = layout;
  const stage = $('studio-stage');
  stage.classList.remove('layout-overlay', 'layout-split', 'layout-text');
  stage.classList.add(`layout-${layout}`);
  prompter.setCameraOverlayActive(Boolean(camera.getState().isActive && layout === 'overlay'));
  syncStudioButtons();
  setTimeout(() => prompter.refreshLayout(), 50);
}

// ========== CAMERA & RECORDING ==========
async function populateCameraDevices(devices) {
  const camSel = $('st-cam-select');
  const micSel = $('st-mic-select');
  const cur = camera.getState();

  camSel.innerHTML = devices.cameras.length
    ? devices.cameras.map((d, i) => `<option value="${escapeHtml(d.deviceId)}" ${d.deviceId === cur.selectedVideoId ? 'selected' : ''}>${escapeHtml(d.label || `Camera ${i + 1}`)}</option>`).join('')
    : `<option value="">${escapeHtml(i18n.t('noCameraDevices'))}</option>`;

  micSel.innerHTML = devices.mics.length
    ? devices.mics.map((d, i) => `<option value="${escapeHtml(d.deviceId)}" ${d.deviceId === cur.selectedAudioId ? 'selected' : ''}>${escapeHtml(d.label || `Microphone ${i + 1}`)}</option>`).join('')
    : `<option value="">${escapeHtml(i18n.t('noMicDevices'))}</option>`;
}

function formatCameraErrorMessage(err) {
  const code = err?.code || '';
  if (code === 'permission-denied') return i18n.t('camErrPermission');
  if (code === 'no-camera') return i18n.t('camErrNoCamera');
  if (code === 'camera-busy') return i18n.t('camErrBusy');
  if (code === 'https-required') return i18n.t('camErrHttps');
  return i18n.t('cameraError');
}

async function toggleCamera() {
  if (camera.getState().isActive) {
    if (camera.getState().isRecording) {
      await handleStopRecording();
    }
    camera.stop();
    return;
  }
  try {
    const devices = await camera.start();
    await populateCameraDevices(devices);
    if (state.studioLayout === 'text') {
      // Keep user's explicit Hidden choice if they want, or clarify with badge
      syncStudioButtons();
    }
  } catch (err) {
    console.error('Camera start failed:', err);
    showToast(formatCameraErrorMessage(err), 'error');
  }
}

async function handleFlipCamera() {
  try {
    const devices = await camera.flipFacing();
    if (devices) await populateCameraDevices(devices);
  } catch (err) {
    showToast(formatCameraErrorMessage(err), 'error');
  }
}

async function handleToggleRecording() {
  if (state.isStartingCamera || state.isStoppingRecord) return;
  if (camera.getState().isRecording) {
    await handleStopRecording();
    return;
  }
  if (!camera.getState().isActive) {
    state.isStartingCamera = true;
    try {
      const devices = await camera.start();
      await populateCameraDevices(devices);
    } catch (err) {
      showToast(formatCameraErrorMessage(err), 'error');
      return;
    } finally {
      state.isStartingCamera = false;
    }
  }

  const started = camera.startRecording();
  if (!started) {
    showToast(i18n.t('cameraError'), 'error');
    return;
  }

  // Only start SpeechRecognition for Live Speech subtitles if Voice Scroll isn't already running
  // (onProgress is gated by state.voiceFollowWanted so it won't hijack manual scroll!).
  const subSettings = prompter.getSettings();
  if (subSettings.subtitleEnabled && subSettings.subtitleMode === 'live' && !voiceFollow.isRunning() && voiceFollow.isSupported()) {
    voiceFollow.setScriptText(prompter.getPlainText());
    voiceFollow.start(subSettings.speechLang || 'zh-TW');
  }

  clearInterval(state.recTimerInterval);
  state.recTimerInterval = setInterval(() => {
    $('st-rec-timer').textContent = formatDuration(camera.getState().elapsedSec);
  }, 250);

  if (!prompter.getIsPlaying() && prompter.getProgressRatio() < 0.03) {
    prompter.startWithCountdown();
  }
}

async function handleStopRecording({ skipPreview = false } = {}) {
  if (state.isStoppingRecord) return;
  state.isStoppingRecord = true;
  clearInterval(state.recTimerInterval);
  state.recTimerInterval = 0;
  prompter.pause();

  try {
    const result = await camera.stopRecording();
    if (!result || !result.blob || result.blob.size === 0) {
      showToast(i18n.t('takeEmptyWarning'), 'error');
      return;
    }

    const active = getActiveScript();
    const take = {
      id: uid('take'),
      scriptId: active?.id || '',
      scriptTitle: active?.title || 'Untitled',
      blob: result.blob,
      mime: result.mime,
      ext: result.ext,
      size: result.blob.size,
      durationSec: result.durationSec,
      aspect: result.aspect,
      width: result.width || 0,
      height: result.height || 0,
      srt: result.srt || '',
      createdAt: Date.now(),
    };

    try {
      await saveTake(take);
      requestPersistentStorage();
      state.takes.unshift(take);
      updateTakesBadge();
    } catch (saveErr) {
      console.error('Failed to persist take in IndexedDB:', saveErr);
      showToast(i18n.t('takeSaveWarn'), 'error');
    }

    if (result.usedCanvasStream === false) {
      showToast(i18n.t('aspectFallbackWarn'), 'info');
    }

    if (!skipPreview) {
      openTakePreviewModal(take);
    }
  } catch (err) {
    console.error('Stop recording failed:', err);
    showToast(i18n.t('takeEmptyWarning'), 'error');
  } finally {
    state.isStoppingRecord = false;
    syncStudioButtons();
  }
}

function openTakePreviewModal(take) {
  closeTakePreviewModal();
  state.previewTake = take;
  const url = URL.createObjectURL(take.blob);
  state.previewTakeUrl = url;

  const wrap = $('tp-video-wrap');
  wrap.className = `take-video-wrap aspect-${(take.aspect || '16:9').replace(':', '-')}`;
  const video = $('tp-video');
  video.src = url;
  video.load();

  const resChip = take.width && take.height ? `<span class="meta-chip">${take.width}×${take.height}</span>` : '';
  $('tp-meta').innerHTML = `
    <span class="meta-chip">${formatDuration(take.durationSec)}</span>
    <span class="meta-chip">${escapeHtml(take.aspect || '16:9')}</span>
    ${resChip}
    <span class="meta-chip">${formatBytes(take.size)}</span>
    <span class="meta-chip">${escapeHtml((take.ext || 'webm').toUpperCase())}</span>
    ${take.srt ? `<span class="meta-chip" style="color:var(--warning)">${escapeHtml(i18n.t('ccBadge'))}</span>` : ''}
  `;
  $('tp-btn-srt').classList.toggle('hidden', !take.srt);
  $('tp-btn-share').classList.toggle('hidden', !canShareVideoFiles(take.mime));
  attachSeekbarFix(video);
  $('take-preview-modal').classList.remove('hidden');
}

function closeTakePreviewModal() {
  const modal = $('take-preview-modal');
  if (modal) modal.classList.add('hidden');
  const video = $('tp-video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  if (state.previewTakeUrl) {
    URL.revokeObjectURL(state.previewTakeUrl);
    state.previewTakeUrl = null;
  }
  state.previewTake = null;
}

// ========== VOICE FOLLOW ==========
function toggleLensLock() {
  const cur = prompter.getSettings();
  if (!cur.lensLock) {
    // Remember user's previous layout values so turning off Gaze Helper restores them!
    state.prevBeforeLensLock = {
      guidePosPct: cur.guidePosPct,
      textAlign: cur.textAlign,
      fontSize: cur.fontSize,
      lineHeight: cur.lineHeight,
      dimOpacity: cur.dimOpacity,
    };
    const isPhonePortrait = window.innerWidth <= 640 && window.innerHeight > window.innerWidth;
    const presetKey = isPhonePortrait ? 'phone' : (cur.lensPreset && LENS_PRESETS[cur.lensPreset] ? cur.lensPreset : 'laptop');
    const preset = LENS_PRESETS[presetKey];
    state.chromeForceShown = false;
    persistScriptSetting({
      lensLock: true,
      lensPreset: presetKey,
      ...preset,
      showGuide: true,
    });
    showToast(i18n.t('lensLockHint'), 'info');
  } else {
    state.chromeForceShown = false;
    const prev = state.prevBeforeLensLock || { guidePosPct: 38, textAlign: 'left' };
    persistScriptSetting({
      lensLock: false,
      guidePosPct: prev.guidePosPct ?? 38,
      textAlign: prev.textAlign ?? 'left',
      ...(prev.fontSize ? { fontSize: prev.fontSize } : {}),
      ...(prev.lineHeight ? { lineHeight: prev.lineHeight } : {}),
      ...(prev.dimOpacity !== undefined ? { dimOpacity: prev.dimOpacity } : {}),
    });
  }
}

function applyLensPreset(presetKey) {
  const preset = LENS_PRESETS[presetKey];
  if (!preset) return;
  persistScriptSetting({
    lensLock: true,
    lensPreset: presetKey,
    ...preset,
    showGuide: true,
  });
}

function toggleVoiceFollow() {
  if (state.voiceFollowWanted && voiceFollow.isRunning()) {
    state.voiceFollowWanted = false;
    voiceFollow.stop();
    if (!prompter.getIsPlaying() && !camera.getState().isRecording) releaseWakeLock();
    updateStudioChromeVisibility();
    return;
  }
  if (!voiceFollow.isSupported()) {
    showToast(i18n.t('voiceUnsupported'), 'error');
    return;
  }
  prompter.pause();
  voiceFollow.setScriptText(prompter.getPlainText());
  voiceFollow.resetCursor(prompter.getProgressRatio());
  state.voiceFollowWanted = true;
  const started = voiceFollow.start(prompter.getSettings().speechLang || 'zh-TW');
  if (started) {
    acquireWakeLock();
    showToast(i18n.t('voiceStartHint'), 'info');
  } else {
    state.voiceFollowWanted = false;
  }
  updateStudioChromeVisibility();
}

// ========== TAKES VIEW ==========
function updateTakesBadge() {
  const badge = $('takes-nav-badge');
  badge.textContent = String(state.takes.length);
  badge.classList.toggle('hidden', state.takes.length === 0);
}

async function renderTakes() {
  // Revoke previous object URLs to prevent memory leaks
  state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.objectUrls = [];

  const grid = $('takes-grid');
  const empty = $('takes-empty');
  const clearBtn = $('btn-clear-takes');
  updateTakesBadge();

  const est = await estimateStorageUsage();
  const totalTakeBytes = state.takes.reduce((acc, t) => acc + (t.size || 0), 0);
  $('storage-usage-chip').textContent = `${i18n.t('storageUsed')}: ${formatBytes(totalTakeBytes || est.usage)}`;

  if (state.takes.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    clearBtn.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  clearBtn.classList.remove('hidden');

  const allowShare = canShareVideoFiles();
  grid.innerHTML = state.takes.map((t) => {
    const url = URL.createObjectURL(t.blob);
    state.objectUrls.push(url);
    const aspectCls = `aspect-${(t.aspect || '16:9').replace(':', '-')}`;
    const resChip = t.width && t.height ? `<span class="meta-chip">${t.width}×${t.height}</span>` : '';
    return `
      <article class="take-card" data-id="${escapeHtml(t.id)}">
        <div class="take-video-wrap ${aspectCls}">
          <video src="${url}" controls preload="metadata" playsinline></video>
        </div>
        <div class="take-body">
          <div class="take-title">${escapeHtml(t.scriptTitle || 'Recording')}</div>
          <div class="take-meta">
            <span class="meta-chip">${formatDuration(t.durationSec)}</span>
            <span class="meta-chip">${escapeHtml(t.aspect || '16:9')}</span>
            ${resChip}
            <span class="meta-chip">${formatBytes(t.size)}</span>
            <span class="meta-chip">${escapeHtml((t.ext || 'webm').toUpperCase())}</span>
            ${t.srt ? `<span class="meta-chip" style="color:var(--warning)">${escapeHtml(i18n.t('ccBadge'))}</span>` : ''}
            <span class="meta-chip">${formatRelativeDate(t.createdAt, i18n.getLang())}</span>
          </div>
          <div class="take-actions">
            <button class="btn btn-sm btn-primary" data-take-action="download">↓ ${escapeHtml(i18n.t('download'))}</button>
            ${t.srt ? `<button class="btn btn-sm" data-take-action="download-srt">↓ .srt</button>` : ''}
            ${allowShare ? `<button class="btn btn-sm" data-take-action="share">↗ ${escapeHtml(i18n.t('share'))}</button>` : ''}
            <button class="btn btn-sm btn-ghost" data-take-action="delete" style="color:var(--danger);margin-left:auto" title="${escapeHtml(i18n.t('delete'))}">🗑</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('video').forEach((vid) => attachSeekbarFix(vid));
}

/**
 * Ensures older WebM recordings (missing EBML Duration header) stop cleanly
 * at the real end without the progress bar drifting/looping afterward.
 */
function attachSeekbarFix(videoEl) {
  if (!videoEl || videoEl.dataset.seekFixBound) return;
  videoEl.dataset.seekFixBound = '1';

  let fixingDuration = false;
  videoEl.addEventListener('loadedmetadata', () => {
    if (videoEl.duration === Infinity || Number.isNaN(videoEl.duration)) {
      fixingDuration = true;
      const onSeek = () => {
        videoEl.removeEventListener('timeupdate', onSeek);
        videoEl.currentTime = 0;
        videoEl.pause();
        fixingDuration = false;
      };
      videoEl.addEventListener('timeupdate', onSeek);
      try {
        videoEl.currentTime = 1e101;
      } catch {
        fixingDuration = false;
      }
    }
  });

  videoEl.addEventListener('ended', () => {
    if (fixingDuration) return;
    videoEl.pause();
    if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
      try {
        videoEl.currentTime = videoEl.duration;
      } catch {
        // ignore
      }
    }
  });
}

function getCapacitorPlugins() {
  const cap = window.Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const plugins = cap.Plugins || {};
  if (plugins.Share && plugins.Filesystem) {
    return { Share: plugins.Share, Filesystem: plugins.Filesystem };
  }
  return null;
}

function canShareVideoFiles(sampleMime = '') {
  if (getCapacitorPlugins()) return true;
  if (typeof navigator.canShare !== 'function' || typeof navigator.share !== 'function') {
    return false;
  }
  const mimesToCheck = sampleMime ? [sampleMime] : ['video/mp4', 'video/webm'];
  for (const m of mimesToCheck) {
    try {
      const ext = m.includes('mp4') ? 'mp4' : 'webm';
      const testFile = new File(['x'], `cueflow.${ext}`, { type: m });
      if (navigator.canShare({ files: [testFile] })) return true;
    } catch {
      // try next mime
    }
  }
  return false;
}

async function writeBlobChunkedToCache(Filesystem, blob, filename) {
  const CHUNK_SIZE = 192 * 1024; // divisible by 3 so base64 chunks join cleanly
  const toB64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  };
  let offset = 0;
  let first = true;
  while (offset < blob.size) {
    const slice = blob.slice(offset, Math.min(blob.size, offset + CHUNK_SIZE));
    const b64 = toB64(await slice.arrayBuffer());
    if (first) {
      await Filesystem.writeFile({ path: filename, data: b64, directory: 'CACHE' });
      first = false;
    } else {
      await Filesystem.appendFile({ path: filename, data: b64, directory: 'CACHE' });
    }
    offset += CHUNK_SIZE;
  }
  const { uri } = await Filesystem.getUri({ path: filename, directory: 'CACHE' });
  return uri;
}

async function shareTake(take) {
  const filename = `${slugifyFilename(take.scriptTitle)}_${safeDateTag(take.createdAt)}.${take.ext || 'webm'}`;

  const capPlugins = getCapacitorPlugins();
  if (capPlugins) {
    try {
      const uri = await writeBlobChunkedToCache(capPlugins.Filesystem, take.blob, filename);
      await capPlugins.Share.share({
        title: take.scriptTitle,
        files: [uri],
      });
      return;
    } catch (err) {
      const msg = String(err?.message || err || '').toLowerCase();
      if (msg.includes('cancel')) return;
      console.error('Native share failed:', err);
      const dl = await downloadBlob(take.blob, filename);
      showToast(dl?.native ? i18n.t('savedToPhone') : i18n.t('shareNotSupported'), 'info');
      return;
    }
  }

  const file = new File([take.blob], filename, { type: take.mime || take.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ title: take.scriptTitle, files: [file] });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }

  const dl = await downloadBlob(take.blob, filename);
  showToast(dl?.native ? i18n.t('savedToPhone') : i18n.t('shareNotSupported'), 'info');
}

// ========== MODAL ==========
function openShortcutsModal() {
  $('shortcuts-modal').classList.remove('hidden');
}

function closeShortcutsModal() {
  $('shortcuts-modal').classList.add('hidden');
}

// ========== SHARE TO PHONE / QR MODAL ==========
function getDefaultShareUrl() {
  const cleanUrl = window.location.href.split('#')[0].split('?')[0];
  return cleanUrl.endsWith('/index.html') ? cleanUrl.slice(0, -10) : cleanUrl;
}

function getApkReleaseUrl(urlStr) {
  // Automatically infer GitHub Releases latest APK URL when hosted on *.github.io/<repo>/
  try {
    const u = new URL(urlStr);
    if (u.hostname.endsWith('.github.io')) {
      const owner = u.hostname.replace(/\.github\.io$/, '');
      const repo = u.pathname.split('/').filter(Boolean)[0];
      if (owner && repo) {
        return `https://github.com/${owner}/${repo}/releases/latest/download/CueFlow-Android.apk`;
      }
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

function renderShareQr(urlStr) {
  const box = $('share-qr-box');
  if (!box) return;
  const val = (urlStr || '').trim() || getDefaultShareUrl();
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(val);
  $('share-local-warning').classList.toggle('hidden', !isLocal);

  const apkBtn = $('btn-download-apk');
  const apkUrl = getApkReleaseUrl(val);
  if (apkUrl) {
    apkBtn.href = apkUrl;
    apkBtn.classList.remove('is-disabled');
    apkBtn.removeAttribute('aria-disabled');
  } else {
    apkBtn.href = '#';
    apkBtn.classList.add('is-disabled');
    apkBtn.setAttribute('aria-disabled', 'true');
  }

  if (typeof window.qrcode === 'function') {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(val);
      qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    } catch {
      box.innerHTML = '<span style="color:#0f172a;font-size:12px">URL too long for QR</span>';
    }
  } else {
    box.innerHTML = '<span style="color:#0f172a;font-size:12px">QR unavailable</span>';
  }
}

function openSharePhoneModal() {
  const url = getDefaultShareUrl();
  $('share-url-input').value = url;
  renderShareQr(url);
  $('share-phone-modal').classList.remove('hidden');
}

function closeSharePhoneModal() {
  $('share-phone-modal').classList.add('hidden');
}

// ========== WIRE EVENTS ==========
function bindEvents() {
  // Navigation
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.nav));
  });

  // Theme & Language
  $('theme-select').addEventListener('change', (e) => {
    applyTheme(e.target.value);
    setPref('theme', e.target.value);
  });

  $('btn-lang-toggle').addEventListener('click', () => {
    i18n.toggleLang();
    setPref('lang', i18n.getLang());
    applyTranslations();
  });

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });
  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('btn-install-pwa').classList.add('hidden');
  });

  // Shortcuts Modal
  $('btn-shortcuts').addEventListener('click', openShortcutsModal);
  $('st-btn-shortcuts').addEventListener('click', openShortcutsModal);
  $('btn-close-shortcuts').addEventListener('click', closeShortcutsModal);
  $('btn-ok-shortcuts').addEventListener('click', closeShortcutsModal);
  $('shortcuts-modal').addEventListener('click', (e) => {
    if (e.target === $('shortcuts-modal')) closeShortcutsModal();
  });

  // Post-recording Preview Modal actions
  $('btn-close-take-preview').addEventListener('click', closeTakePreviewModal);
  $('take-preview-modal').addEventListener('click', (e) => {
    if (e.target === $('take-preview-modal')) closeTakePreviewModal();
  });
  $('tp-btn-download').addEventListener('click', async () => {
    const t = state.previewTake;
    if (!t) return;
    const filename = `${slugifyFilename(t.scriptTitle)}_${safeDateTag(t.createdAt)}.${t.ext || 'webm'}`;
    const res = await downloadBlob(t.blob, filename);
    if (res?.native) showToast(i18n.t('savedToPhone'), 'success');
  });
  $('tp-btn-srt').addEventListener('click', async () => {
    const t = state.previewTake;
    if (!t || !t.srt) return;
    const filename = `${slugifyFilename(t.scriptTitle)}_${safeDateTag(t.createdAt)}.srt`;
    const res = await downloadBlob(new Blob([t.srt], { type: 'text/plain;charset=utf-8' }), filename);
    if (res?.native) showToast(i18n.t('savedToPhone'), 'success');
  });
  $('tp-btn-share').addEventListener('click', async () => {
    if (state.previewTake) await shareTake(state.previewTake);
  });
  $('tp-btn-retake').addEventListener('click', () => {
    closeTakePreviewModal();
    prompter.reset();
    voiceFollow.resetCursor(0);
  });
  $('tp-btn-all-takes').addEventListener('click', async () => {
    closeTakePreviewModal();
    await switchView('takes');
  });

  // Share to Phone / QR Modal
  $('btn-share-phone').addEventListener('click', openSharePhoneModal);
  $('btn-close-share-phone').addEventListener('click', closeSharePhoneModal);
  $('btn-ok-share-phone').addEventListener('click', closeSharePhoneModal);
  $('share-phone-modal').addEventListener('click', (e) => {
    if (e.target === $('share-phone-modal')) closeSharePhoneModal();
  });
  $('share-url-input').addEventListener('input', (e) => renderShareQr(e.target.value));
  $('btn-copy-share-url').addEventListener('click', async () => {
    const val = $('share-url-input').value.trim();
    try {
      await navigator.clipboard.writeText(val);
      showToast(i18n.t('shareLinkCopied'), 'success');
    } catch {
      $('share-url-input').select();
      document.execCommand('copy');
      showToast(i18n.t('shareLinkCopied'), 'success');
    }
  });

  // Prevent disabled APK link from opening blank tab
  $('btn-download-apk').addEventListener('click', (e) => {
    if ($('btn-download-apk').classList.contains('is-disabled')) {
      e.preventDefault();
    }
  });

  // One-tap cache clear & update button
  $('btn-force-update').addEventListener('click', async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // ignore
    }
    window.location.reload();
  });

  // Library actions
  $('btn-new-script').addEventListener('click', createNewScript);
  $('btn-empty-new').addEventListener('click', createNewScript);
  $('btn-import-file').addEventListener('click', () => $('global-file-input').click());
  $('btn-empty-import').addEventListener('click', () => $('global-file-input').click());
  $('global-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    await handleImportFile(file);
  });

  $('library-search').addEventListener('input', renderLibrary);
  $('library-sort').addEventListener('change', renderLibrary);

  $('scripts-grid').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    const card = e.target.closest('.script-card');
    if (!btn || !card) return;
    const id = card.dataset.id;
    const script = state.scripts.find((s) => s.id === id);
    if (!script) return;

    const action = btn.dataset.action;
    if (action === 'present') {
      state.activeScriptId = id;
      await switchView('studio');
    } else if (action === 'edit') {
      state.activeScriptId = id;
      await switchView('editor');
    } else if (action === 'duplicate') {
      const now = Date.now();
      const copy = {
        ...script,
        id: uid('script'),
        title: `${script.title} (Copy)`,
        settings: { ...script.settings },
        createdAt: now,
        updatedAt: now,
      };
      await saveScript(copy);
      state.scripts.unshift(copy);
      renderLibrary();
      showToast(i18n.t('scriptDuplicated'), 'success');
    } else if (action === 'delete') {
      if (!confirm(i18n.t('confirmDeleteScript'))) return;
      await deleteScript(id);
      state.scripts = state.scripts.filter((s) => s.id !== id);
      if (state.activeScriptId === id) state.activeScriptId = state.scripts[0]?.id || null;
      renderLibrary();
      showToast(i18n.t('scriptDeleted'), 'info');
    }
  });

  // Global drag-and-drop file import
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth++;
      $('drop-overlay').classList.remove('hidden');
    }
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('drop-overlay').classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop-overlay').classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (file) await handleImportFile(file);
  });

  // Editor header & toolbar
  $('btn-editor-back').addEventListener('click', () => switchView('library'));
  $('btn-editor-present').addEventListener('click', async () => {
    await editor.flushSave();
    await switchView('studio');
  });

  const exportDd = $('export-dropdown');
  $('btn-export-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    exportDd.classList.toggle('open');
  });
  document.addEventListener('click', () => exportDd.classList.remove('open'));
  exportDd.querySelectorAll('[data-export]').forEach((item) => {
    item.addEventListener('click', async () => {
      await editor.flushSave();
      const active = getActiveScript();
      if (!active) return;
      const ok = exportScript(active, item.dataset.export);
      exportDd.classList.remove('open');
      if (ok === false) {
        showToast(i18n.t('pdfPopupBlocked'), 'info');
      } else {
        showToast(i18n.t('exportedOk'), 'success');
      }
    });
  });

  document.querySelectorAll('.editor-toolbar [data-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => editor.execFormat(btn.dataset.cmd));
  });
  document.querySelectorAll('.editor-toolbar [data-highlight]').forEach((btn) => {
    btn.addEventListener('click', () => editor.wrapSelectionWithTag('mark', btn.dataset.highlight));
  });
  $('tool-heading').addEventListener('click', () => editor.toggleHeading());
  $('tool-text-accent').addEventListener('click', () => editor.wrapSelectionWithTag('span', 'text-accent'));
  $('tool-clear-fmt').addEventListener('click', () => editor.clearFormatting());

  const cueMap = {
    pause: () => i18n.t('cuePause'),
    slow: () => i18n.t('cueSlow'),
    smile: () => i18n.t('cueSmile'),
    slide: () => i18n.getLang() === 'zh-TW' ? '[換投影片 2]' : '[SLIDE 2]',
    lens: () => i18n.t('cueLookLens'),
  };
  document.querySelectorAll('.editor-toolbar [data-cue]').forEach((btn) => {
    btn.addEventListener('click', () => editor.insertCue(cueMap[btn.dataset.cue]()));
  });

  // Editor per-script settings sliders
  $('ed-speed').addEventListener('input', (e) => {
    const lv = Number(e.target.value);
    $('ed-val-speed').textContent = `${lv} · ${getSpeedPaceTag(lv, i18n.getLang())}`;
    editor.updateSetting('speed', speedLevelToPx(lv));
  });
  $('ed-font').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('ed-val-font').textContent = `${v}px`;
    editor.updateSetting('fontSize', v);
  });
  $('ed-lh').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('ed-val-lh').textContent = v.toFixed(2);
    editor.updateSetting('lineHeight', v);
  });
  $('ed-width').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('ed-val-width').textContent = `${v}%`;
    editor.updateSetting('widthPct', v);
  });
  $('ed-guide').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('ed-val-guide').textContent = `${v}%`;
    editor.updateSetting('guidePosPct', v);
  });
  $('ed-countdown').addEventListener('change', (e) => {
    editor.updateSetting('countdownSec', Number(e.target.value));
  });

  // Studio controls
  $('st-btn-exit').addEventListener('click', () => switchView('library'));
  $('st-dock-back').addEventListener('click', () => switchView('library'));
  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => setStudioLayout(btn.dataset.layout));
  });
  $('st-btn-cam').addEventListener('click', toggleCamera);
  $('st-btn-flip').addEventListener('click', handleFlipCamera);
  $('st-btn-lens-lock').addEventListener('click', toggleLensLock);
  $('st-btn-cc').addEventListener('click', () => {
    const next = !prompter.getSettings().subtitleEnabled;
    persistScriptSetting({ subtitleEnabled: next });
    if (next && prompter.getSettings().subtitleMode === 'live' && !voiceFollow.isRunning() && voiceFollow.isSupported()) {
      voiceFollow.setScriptText(prompter.getPlainText());
      voiceFollow.start(prompter.getSettings().speechLang || 'zh-TW');
    }
  });
  $('st-btn-reveal-bar').addEventListener('click', () => {
    state.chromeForceShown = true;
    updateStudioChromeVisibility();
  });
  $('st-btn-voice').addEventListener('click', toggleVoiceFollow);
  $('st-btn-mirror-h').addEventListener('click', () => persistScriptSetting({ mirrorH: !prompter.getSettings().mirrorH }));
  $('st-btn-mirror-v').addEventListener('click', () => persistScriptSetting({ mirrorV: !prompter.getSettings().mirrorV }));
  $('st-btn-guide').addEventListener('click', () => persistScriptSetting({ showGuide: !prompter.getSettings().showGuide }));
  $('st-btn-pip').addEventListener('click', async () => {
    const wasOpen = pip.isOpen();
    pipUsedFallback = false;
    const opened = await pip.open({
      html: prompter.getDecoratedHtml(),
      isPlaying: prompter.getIsPlaying(),
      ...prompter.getSettings(),
      progressRatio: prompter.getProgressRatio(),
    });
    if (!wasOpen && opened && pip.getMode() === 'in-app' && !pipUsedFallback) {
      showToast(i18n.t('pipInAppToast'), 'info');
    }
    syncStudioButtons();
  });

  // Studio More menu popover (mobile <= 640px)
  $('st-btn-more').addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = $('st-more-menu').classList.contains('open');
    setMoreMenuOpen(!isOpen);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('.more-menu-wrap')) {
      setMoreMenuOpen(false);
    }
  });
  $('st-more-menu').addEventListener('click', (e) => {
    if (e.target.closest('button')) setMoreMenuOpen(false);
  });

  const drawer = $('studio-drawer');
  $('st-dock-settings').addEventListener('click', () => setDrawerOpen(drawer.classList.contains('closed')));
  $('st-drawer-close').addEventListener('click', () => setDrawerOpen(false));
  $('st-drawer-backdrop').addEventListener('click', () => setDrawerOpen(false));

  // Studio tap-to-play/pause (ignore accidental text drag)
  let pointerDownY = 0;
  $('prompter-viewport').addEventListener('pointerdown', (e) => { pointerDownY = e.clientY; });
  $('prompter-viewport').addEventListener('pointerup', (e) => {
    if (Math.abs(e.clientY - pointerDownY) < 8) {
      prompter.togglePlay({ useCountdown: false });
    }
  });
  $('countdown-overlay').addEventListener('click', () => prompter.cancelCountdown());

  // Studio dock controls
  $('st-btn-play').addEventListener('click', () => prompter.togglePlay({ useCountdown: true }));
  $('st-btn-reset').addEventListener('click', () => {
    prompter.reset();
    voiceFollow.resetCursor(0);
  });
  $('st-btn-record').addEventListener('click', handleToggleRecording);
  $('st-speed-down').addEventListener('click', () => adjustSpeedLevel(-0.5));
  $('st-speed-up').addEventListener('click', () => adjustSpeedLevel(0.5));
  $('st-speed').addEventListener('input', (e) => persistScriptSetting({ speed: speedLevelToPx(Number(e.target.value)) }));
  $('st-font-down').addEventListener('click', () => adjustFont(-2));
  $('st-font-up').addEventListener('click', () => adjustFont(2));

  // Studio drawer settings
  $('st-font').addEventListener('input', (e) => persistScriptSetting({ fontSize: Number(e.target.value) }));
  $('st-lens-lock-toggle').addEventListener('change', (e) => {
    if (e.target.checked !== Boolean(prompter.getSettings().lensLock)) toggleLensLock();
  });
  document.querySelectorAll('[data-lens-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyLensPreset(btn.dataset.lensPreset));
  });
  $('st-lens-width').addEventListener('input', (e) => persistScriptSetting({ lensMaxWidthPx: Number(e.target.value) }));
  document.querySelectorAll('[data-text-align]').forEach((btn) => {
    btn.addEventListener('click', () => persistScriptSetting({ textAlign: btn.dataset.textAlign }));
  });
  $('st-auto-hide-chrome').addEventListener('change', (e) => persistScriptSetting({ autoHideChrome: e.target.checked }));
  $('st-sub-toggle').addEventListener('change', (e) => persistScriptSetting({ subtitleEnabled: e.target.checked }));
  document.querySelectorAll('[data-sub-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.subMode;
      persistScriptSetting({ subtitleMode: mode, subtitleEnabled: true });
      if (mode === 'live' && !voiceFollow.isRunning() && voiceFollow.isSupported()) {
        voiceFollow.setScriptText(prompter.getPlainText());
        voiceFollow.start(prompter.getSettings().speechLang || 'zh-TW');
      } else if (mode === 'script' && voiceFollow.isRunning() && !state.voiceFollowWanted) {
        voiceFollow.stop();
      }
    });
  });
  document.querySelectorAll('[data-sub-style]').forEach((btn) => {
    btn.addEventListener('click', () => persistScriptSetting({ subtitleStyle: btn.dataset.subStyle }));
  });
  document.querySelectorAll('[data-sub-size]').forEach((btn) => {
    btn.addEventListener('click', () => persistScriptSetting({ subtitleSize: btn.dataset.subSize }));
  });
  $('st-lh').addEventListener('input', (e) => persistScriptSetting({ lineHeight: Number(e.target.value) }));
  $('st-width').addEventListener('input', (e) => persistScriptSetting({ widthPct: Number(e.target.value) }));
  $('st-guide').addEventListener('input', (e) => persistScriptSetting({ guidePosPct: Number(e.target.value) }));
  $('st-dim').addEventListener('input', (e) => persistScriptSetting({ dimOpacity: Number(e.target.value) / 100 }));
  $('st-overlay').addEventListener('input', (e) => persistScriptSetting({ overlayOpacity: Number(e.target.value) / 100 }));
  $('st-split-ratio').addEventListener('input', (e) => persistScriptSetting({ splitRatioPct: Number(e.target.value) }));
  document.querySelectorAll('[data-cam-fit]').forEach((btn) => {
    btn.addEventListener('click', () => persistScriptSetting({ cameraFit: btn.dataset.camFit }));
  });
  $('st-countdown').addEventListener('change', (e) => persistScriptSetting({ countdownSec: Number(e.target.value) }));
  $('st-speech-lang').addEventListener('change', (e) => {
    const lang = e.target.value;
    persistScriptSetting({ speechLang: lang });
    if (voiceFollow.isRunning()) {
      voiceFollow.start(lang);
    }
  });
  document.querySelectorAll('#st-text-colors .color-chip').forEach((chip) => {
    chip.addEventListener('click', () => persistScriptSetting({ textColor: chip.dataset.color }));
  });

  // Camera options
  document.querySelectorAll('[data-aspect]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextAspect = btn.dataset.aspect;
      camera.setAspect(nextAspect);
      persistScriptSetting({ aspect: nextAspect });
    });
  });
  $('st-mirror-preview').addEventListener('change', (e) => camera.setMirror(e.target.checked));
  $('st-mirror-record').addEventListener('change', (e) => persistScriptSetting({ mirrorRecord: e.target.checked }));
  $('st-cam-select').addEventListener('change', async (e) => {
    if (camera.getState().isRecording) return;
    if (camera.getState().isActive) {
      try {
        const devices = await camera.start({ videoId: e.target.value });
        await populateCameraDevices(devices);
      } catch (err) {
        showToast(formatCameraErrorMessage(err), 'error');
      }
    }
  });
  $('st-mic-select').addEventListener('change', async (e) => {
    if (camera.getState().isRecording) return;
    if (camera.getState().isActive) {
      try {
        const devices = await camera.start({ audioId: e.target.value });
        await populateCameraDevices(devices);
      } catch (err) {
        showToast(formatCameraErrorMessage(err), 'error');
      }
    }
  });

  // Takes actions
  $('btn-takes-to-library').addEventListener('click', () => switchView('library'));
  $('btn-clear-takes').addEventListener('click', async () => {
    if (!confirm(i18n.t('confirmClearTakes'))) return;
    await clearAllTakes();
    state.takes = [];
    await renderTakes();
  });
  $('takes-grid').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-take-action]');
    const card = e.target.closest('.take-card');
    if (!btn || !card) return;
    const id = card.dataset.id;
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;

    const action = btn.dataset.takeAction;
    if (action === 'download') {
      const filename = `${slugifyFilename(take.scriptTitle)}_${safeDateTag(take.createdAt)}.${take.ext || 'webm'}`;
      const res = await downloadBlob(take.blob, filename);
      if (res?.native) showToast(i18n.t('savedToPhone'), 'success');
    } else if (action === 'download-srt' && take.srt) {
      const filename = `${slugifyFilename(take.scriptTitle)}_${safeDateTag(take.createdAt)}.srt`;
      const res = await downloadBlob(new Blob([take.srt], { type: 'text/plain;charset=utf-8' }), filename);
      if (res?.native) showToast(i18n.t('savedToPhone'), 'success');
    } else if (action === 'share') {
      await shareTake(take);
    } else if (action === 'delete') {
      if (!confirm(i18n.t('confirmDeleteTake'))) return;
      await deleteTake(id);
      state.takes = state.takes.filter((t) => t.id !== id);
      await renderTakes();
      showToast(i18n.t('takeDeleted'), 'info');
    }
  });

  // Keyboard & Bluetooth Remote Shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const isEditing = tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a' || e.target?.isContentEditable;

    if (e.key === 'Escape') {
      if ($('st-more-menu')?.classList.contains('open')) {
        setMoreMenuOpen(false);
        return;
      }
      if (!$('take-preview-modal').classList.contains('hidden')) {
        closeTakePreviewModal();
        return;
      }
      if (!$('share-phone-modal').classList.contains('hidden')) {
        closeSharePhoneModal();
        return;
      }
      if (!$('shortcuts-modal').classList.contains('hidden')) {
        closeShortcutsModal();
        return;
      }
      if (prompter.getIsCountingDown()) {
        prompter.cancelCountdown();
        return;
      }
      if (!drawer.classList.contains('closed')) {
        setDrawerOpen(false);
        return;
      }
    }

    if (isEditing || state.view !== 'studio') return;

    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      prompter.togglePlay({ useCountdown: false });
    } else if (e.code === 'ArrowUp' || e.key === '+' || e.key === '=') {
      e.preventDefault();
      adjustSpeedLevel(0.5);
    } else if (e.code === 'ArrowDown' || e.key === '-') {
      e.preventDefault();
      adjustSpeedLevel(-0.5);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      prompter.nudge(120);
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      prompter.nudge(-120);
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      prompter.reset();
      voiceFollow.resetCursor(0);
    } else if (e.key === 'c' || e.key === 'C') {
      e.preventDefault();
      handleToggleRecording();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      persistScriptSetting({ mirrorH: !prompter.getSettings().mirrorH });
    } else if (e.key === 'g' || e.key === 'G') {
      e.preventDefault();
      persistScriptSetting({ showGuide: !prompter.getSettings().showGuide });
    } else if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      toggleLensLock();
    } else if (e.key === ']') {
      e.preventDefault();
      adjustFont(2);
    } else if (e.key === '[') {
      e.preventDefault();
      adjustFont(-2);
    } else if (e.key === 'v' || e.key === 'V') {
      e.preventDefault();
      toggleVoiceFollow();
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      setDrawerOpen(drawer.classList.contains('closed'));
    }
  });
}

// ========== BOOTSTRAP ==========
async function init() {
  let savedTheme = 'studio';
  let savedLang = navigator.language?.startsWith('zh') ? 'zh-TW' : 'en';
  let idbOk = true;

  try {
    savedTheme = await getPref('theme', 'studio');
    savedLang = await getPref('lang', savedLang);
    state.scripts = await getAllScripts();
    state.takes = await getAllTakes();

    // One-time gentle migrations
    const migratedOverlay = await getPref('migratedOverlayV22', false);
    if (!migratedOverlay && state.scripts.length > 0) {
      for (const s of state.scripts) {
        if (s.settings && s.settings.overlayOpacity === 0.52) {
          s.settings.overlayOpacity = 0.18;
          await saveScript(s);
        }
        if (s.settings && !s.settings.splitRatioPct) {
          s.settings.splitRatioPct = 54;
          s.settings.cameraFit = 'cover';
          await saveScript(s);
        }
      }
      await setPref('migratedOverlayV22', true).catch(() => {});
    }

    const cleanedStarters = await getPref('cleanedStarterHeadingsV261', false);
    if (!cleanedStarters && state.scripts.length > 0) {
      for (const s of state.scripts) {
        const cleaned = (s.contentHtml || '')
          .replace(/<h2>\s*歡迎使用\s*CueFlow\s*提詞機\s*<\/h2>\s*/gi, '')
          .replace(/<h2>\s*Welcome\s+to\s+CueFlow\s+Teleprompter\s*<\/h2>\s*/gi, '');
        if (cleaned !== s.contentHtml) {
          s.contentHtml = cleaned;
          await saveScript(s);
        }
      }
      await setPref('cleanedStarterHeadingsV261', true).catch(() => {});
    }

    const migratedSubStyle = await getPref('migratedSubStyleV262', false);
    if (!migratedSubStyle && state.scripts.length > 0) {
      for (const s of state.scripts) {
        if (s.settings && (!s.settings.subtitleStyle || s.settings.subtitleStyle === 'clean')) {
          s.settings.subtitleStyle = 'outline';
          await saveScript(s);
        }
      }
      await setPref('migratedSubStyleV262', true).catch(() => {});
    }
  } catch (err) {
    idbOk = false;
    console.error('IndexedDB unavailable, using in-memory mode:', err);
  }

  applyTheme(savedTheme);
  i18n.setLang(savedLang);

  if (state.scripts.length === 0) {
    const starters = buildStarterScripts();
    if (idbOk) {
      for (const s of starters) {
        try { await saveScript(s); } catch { /* ignore */ }
      }
    }
    state.scripts = starters;
  }
  state.activeScriptId = state.scripts[0]?.id || null;

  bindEvents();
  applyTranslations();
  updateTakesBadge();

  if (!idbOk) {
    showToast(i18n.t('dbError'), 'error');
  } else {
    requestPersistentStorage();
  }

  // Register Service Worker ONLY on web/PWA (never inside native Capacitor APK!)
  const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
  if (!isNative && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      showToast(i18n.t('updateReadyToast'), 'info');
    });
  }

  if (isIOSSafari()) {
    try {
      const shown = await getPref('iosInstallTipShown', false);
      if (!shown) {
        setTimeout(() => showToast(i18n.t('iosInstallHint'), 'info'), 1500);
        setPref('iosInstallTipShown', true).catch(() => {});
      }
    } catch { /* ignore */ }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.view === 'studio' && (prompter.getIsPlaying() || camera.getState().isRecording || voiceFollow.isRunning())) {
      acquireWakeLock();
    }
  });
}

init();
