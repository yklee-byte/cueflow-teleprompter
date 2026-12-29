export const DEFAULT_SCRIPT_SETTINGS = {
  speed: 45,          // pixels/sec base mapped to comfortable reading pace (10–220)
  fontSize: 42,       // px (22–88)
  lineHeight: 1.55,   // unitless (1.2–2.2)
  widthPct: 78,       // % container width (45–100)
  guidePosPct: 38,    // % from top for eye-line guide (15–70)
  dimOpacity: 0.52,   // dimming outside reading line (0–0.85)
  overlayOpacity: 0.18, // camera overlay scrim opacity (0.00–0.80)
  splitRatioPct: 54,    // camera share in Side-by-Side mode (35–70%)
  aspect: '16:9',       // '16:9' | '9:16' | '1:1' (saved per script)
  cameraFit: 'cover',   // 'cover' (full-bleed ratio, zero black bars) | 'contain' (full uncropped face)
  mirrorRecord: false,  // keep recorded video un-mirrored by default (separate from preview mirror)
  subtitleEnabled: false, // burn subtitles into recorded video & export .srt
  subtitleMode: 'script', // 'script' (zero-typo synced with script/voice) | 'live' (live speech transcript)
  subtitleStyle: 'outline', // 'outline' (default frameless cinema white) | 'accent' (frameless warm yellow) | 'clean' (soft mist)
  subtitleSize: 'm',      // 's' | 'm' | 'l'
  countdownSec: 3,    // 0 | 3 | 5 | 10
  mirrorH: false,
  mirrorV: false,
  showGuide: true,
  textColor: '#f8fafc',
  speechLang: 'zh-TW', // 'zh-TW' | 'en-US'
  lensLock: false,
  lensPreset: 'laptop', // 'laptop' | 'phone' | 'tablet' | 'custom'
  lensMaxWidthPx: 420,  // narrow column cap in Lens-Lock Mode (240–720)
  textAlign: 'left',    // 'left' | 'center'
  autoHideChrome: true, // auto-hide topbar during play/record in Lens-Lock
};

/**
 * Converts internal scroll speed (px/sec, 0–140) to a friendly 0–10 level
 * (in 0.5 steps) so presenters never have to guess what "45 px/s" means.
 */
export function speedPxToLevel(px = 45) {
  const num = Number(px);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // Smooth mapping: 1 -> 18, 4 -> 45, 7 -> 82, 10 -> 140
  if (num <= 18) return Math.round((num / 18) * 2) / 2;
  const norm = Math.min(1, Math.max(0, (num - 18) / (140 - 18)));
  const level = 1 + Math.pow(norm, 1 / 1.32) * 9;
  return Math.max(0, Math.min(10, Math.round(level * 2) / 2));
}

export function speedLevelToPx(level = 4) {
  const lv = Math.max(0, Math.min(10, Number(level) || 0));
  if (lv <= 0) return 0;
  if (lv <= 1) return Math.round(lv * 18);
  const px = 18 + Math.pow((lv - 1) / 9, 1.32) * (140 - 18);
  return Math.round(px);
}

export function getSpeedPaceTag(level = 4, lang = 'en') {
  const lv = Number(level) || 0;
  if (lv <= 0) return lang === 'zh-TW' ? '手動' : 'Manual';
  if (lv <= 2) return lang === 'zh-TW' ? '很慢' : 'Very Slow';
  if (lv <= 3.5) return lang === 'zh-TW' ? '舒緩' : 'Relaxed';
  if (lv <= 5) return lang === 'zh-TW' ? '自然' : 'Natural';
  if (lv <= 7) return lang === 'zh-TW' ? '輕快' : 'Brisk';
  if (lv <= 8.5) return lang === 'zh-TW' ? '偏快' : 'Fast';
  return lang === 'zh-TW' ? '極快' : 'Rapid';
}

export function uid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function stripHtml(html = '') {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  const root = doc.body.firstChild;
  if (!root) return '';
  // Turn block breaks into newlines for accurate text extraction without executing inline handlers
  root.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
  root.querySelectorAll('p, div, h1, h2, h3, h4, li').forEach((el) => {
    el.appendChild(doc.createTextNode('\n'));
  });
  return (root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

export function countReadableUnits(text = '') {
  // Strip bracketed speaker cues like [PAUSE] / [停頓] from speaking count
  const clean = text.replace(/\[[^\]]{1,40}\]/g, ' ');
  const cjkMatches = clean.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || [];
  const latinMatches = clean.replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || [];
  const cjkCount = cjkMatches.length;
  const wordCount = latinMatches.length;
  const totalUnits = cjkCount + wordCount;
  const isPrimarilyCJK = cjkCount > wordCount;
  return { cjkCount, wordCount, totalUnits, isPrimarilyCJK };
}

export function estimateReadSeconds(text = '', speedSetting = 45) {
  const { cjkCount, wordCount } = countReadableUnits(text);
  // Natural speaking pace baseline at speed 45:
  // ~140 WPM for English, ~220 CPM for Traditional Chinese.
  // In Manual mode (speed <= 0), report natural baseline speaking time (factor = 1).
  const speedNum = Number(speedSetting);
  const factor = (!Number.isFinite(speedNum) || speedNum <= 0)
    ? 1
    : Math.max(0.35, Math.min(3.2, speedNum / 45));
  const enSeconds = (wordCount / (140 * factor)) * 60;
  const cjkSeconds = (cjkCount / (220 * factor)) * 60;
  const cues = (text.match(/\[(PAUSE|停頓|SLOW|放慢)/gi) || []).length * 1.5;
  return Math.max(0, Math.round(enSeconds + cjkSeconds + cues));
}

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatRelativeDate(ts, lang = 'en') {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return lang === 'zh-TW' ? '剛剛' : 'Just now';
  if (mins < 60) return lang === 'zh-TW' ? `${mins} 分鐘前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return lang === 'zh-TW' ? `${hrs} 小時前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return lang === 'zh-TW' ? `${days} 天前` : `${days}d ago`;
  return new Date(ts).toLocaleDateString(lang === 'zh-TW' ? 'zh-TW' : 'en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ALLOWED_TAGS = new Set([
  'P', 'BR', 'DIV', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'MARK',
  'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'HR'
]);

const ALLOWED_STYLES = new Set(['color', 'background-color', 'font-weight', 'font-style', 'text-decoration']);

export function sanitizeHtml(dirty = '') {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${dirty}</div>`, 'text/html');
  const root = doc.body.firstChild;

  function cleanNode(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return document.createDocumentFragment();
    }
    const tag = node.tagName.toUpperCase();
    if (!ALLOWED_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      Array.from(node.childNodes).forEach((child) => frag.appendChild(cleanNode(child)));
      return frag;
    }
    const el = document.createElement(tag.toLowerCase());
    if (node.hasAttribute('class')) {
      const safeClasses = node.getAttribute('class')
        .split(/\s+/)
        .filter((c) => /^(cue-pill|hl-amber|hl-cyan|hl-green|text-accent|script-heading)$/.test(c));
      if (safeClasses.length) el.className = safeClasses.join(' ');
    }
    if (node.hasAttribute('style')) {
      const stylePairs = [];
      node.getAttribute('style').split(';').forEach((rule) => {
        const idx = rule.indexOf(':');
        if (idx === -1) return;
        const prop = rule.slice(0, idx).trim().toLowerCase();
        const val = rule.slice(idx + 1).trim();
        if (ALLOWED_STYLES.has(prop) && /^[#a-zA-Z0-9(),.\s%-]+$/.test(val)) {
          stylePairs.push(`${prop}: ${val}`);
        }
      });
      if (stylePairs.length) el.setAttribute('style', stylePairs.join('; '));
    }
    Array.from(node.childNodes).forEach((child) => el.appendChild(cleanNode(child)));
    return el;
  }

  const out = document.createElement('div');
  if (root) {
    Array.from(root.childNodes).forEach((child) => out.appendChild(cleanNode(child)));
  }
  return out.innerHTML;
}

/**
 * Turns speaker cue tags like [PAUSE], [SLIDE 2], [停頓] into styled badge pills
 * for the live teleprompter reading view (without mutating the saved HTML).
 */
export function decorateForPrompter(html = '') {
  const safe = sanitizeHtml(html);
  const wrapper = document.createElement('div');
  wrapper.innerHTML = safe;

  const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT, null);
  const textNodes = [];
  let n;
  while ((n = walker.nextNode())) {
    if (n.parentElement && n.parentElement.classList.contains('cue-pill')) continue;
    if (/\[[^\]]{1,40}\]/.test(n.textContent)) textNodes.push(n);
  }

  textNodes.forEach((node) => {
    const parts = node.textContent.split(/(\[[^\]]{1,40}\])/g);
    const frag = document.createDocumentFragment();
    parts.forEach((part) => {
      if (/^\[[^\]]{1,40}\]$/.test(part)) {
        const span = document.createElement('span');
        span.className = 'cue-pill';
        span.textContent = part;
        if (/pause|停頓/i.test(part)) span.dataset.cueType = 'pause';
        else if (/slide|投影片/i.test(part)) span.dataset.cueType = 'slide';
        else if (/smile|微笑|lens|鏡頭/i.test(part)) span.dataset.cueType = 'smile';
        else if (/slow|放慢/i.test(part)) span.dataset.cueType = 'slow';
        frag.appendChild(span);
      } else if (part) {
        frag.appendChild(document.createTextNode(part));
      }
    });
    node.replaceWith(frag);
  });

  return wrapper.innerHTML;
}

export function plainTextToHtml(text = '') {
  const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  return lines
    .map((line) => {
      if (!line.trim()) return '<p><br></p>';
      let escaped = escapeHtml(line);
      // Lightweight inline markdown support for imported .md / .txt
      if (/^###\s+/.test(line)) return `<h3>${escapeHtml(line.replace(/^###\s+/, ''))}</h3>`;
      if (/^##\s+/.test(line)) return `<h2>${escapeHtml(line.replace(/^##\s+/, ''))}</h2>`;
      if (/^#\s+/.test(line)) return `<h2>${escapeHtml(line.replace(/^#\s+/, ''))}</h2>`;
      escaped = escaped
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/__([^_]+)__/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/==([^=]+)==/g, '<mark class="hl-amber">$1</mark>');
      return `<p>${escaped}</p>`;
    })
    .join('\n');
}

export function htmlToMarkdown(html = '') {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = sanitizeHtml(html);

  function walk(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toLowerCase();
    const inner = Array.from(node.childNodes).map(walk).join('');
    if (tag === 'br') return '\n';
    if (tag === 'h1' || tag === 'h2') return `\n## ${inner.trim()}\n\n`;
    if (tag === 'h3' || tag === 'h4') return `\n### ${inner.trim()}\n\n`;
    if (tag === 'p' || tag === 'div') return `${inner.trim()}\n\n`;
    if (tag === 'strong' || tag === 'b') return `**${inner}**`;
    if (tag === 'em' || tag === 'i') return `*${inner}*`;
    if (tag === 'mark') return `==${inner}==`;
    if (tag === 'li') return `- ${inner.trim()}\n`;
    if (tag === 'ul' || tag === 'ol') return `${inner}\n`;
    return inner;
  }

  return walk(wrapper).replace(/\n{3,}/g, '\n\n').trim();
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function writeBlobChunkedToCapacitor(Filesystem, path, blob, directory = 'CACHE') {
  // 192 KB is divisible by 3, ensuring clean unpadded base64 chunks when appending
  const CHUNK_SIZE = 192 * 1024;
  if (blob.size <= CHUNK_SIZE) {
    const base64 = arrayBufferToBase64(await blob.arrayBuffer());
    return Filesystem.writeFile({ path, data: base64, directory });
  }

  let writtenUri = null;
  for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
    const slice = blob.slice(offset, Math.min(blob.size, offset + CHUNK_SIZE));
    const base64 = arrayBufferToBase64(await slice.arrayBuffer());
    if (offset === 0) {
      const res = await Filesystem.writeFile({ path, data: base64, directory });
      writtenUri = res?.uri || null;
    } else if (typeof Filesystem.appendFile === 'function') {
      await Filesystem.appendFile({ path, data: base64, directory });
    } else {
      const fullBase64 = arrayBufferToBase64(await blob.arrayBuffer());
      const res = await Filesystem.writeFile({ path, data: fullBase64, directory });
      writtenUri = res?.uri || null;
      break;
    }
  }
  if (!writtenUri && typeof Filesystem.getUri === 'function') {
    const uriRes = await Filesystem.getUri({ path, directory });
    writtenUri = uriRes?.uri || null;
  }
  return { uri: writtenUri };
}

export async function downloadBlob(blob, filename) {
  const cap = window.Capacitor;
  const plugins = cap?.isNativePlatform?.() ? (cap.Plugins || {}) : null;

  // Native Android APK path: write via Capacitor Filesystem + open Share sheet fallback
  if (plugins?.Filesystem && plugins?.Share) {
    try {
      const written = await writeBlobChunkedToCapacitor(plugins.Filesystem, filename, blob, 'CACHE');
      if (written?.uri) {
        await plugins.Share.share({
          title: filename,
          files: [written.uri],
        });
        return { ok: true, native: true };
      }
    } catch (err) {
      const msg = String(err?.message || err || '').toLowerCase();
      if (msg.includes('cancel')) return { ok: true, native: true };
      console.error('Native downloadBlob failed:', err);
      return { ok: false, native: true };
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 15000);
  return { ok: true, native: false };
}

export function slugifyFilename(title = 'script') {
  return (title || 'script')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .trim()
    .slice(0, 60) || 'script';
}
