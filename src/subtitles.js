/**
 * CueFlow Subtitle Engine (v3.0.0)
 * - Splits bilingual scripts (繁體中文 + English) into clean, glanceable subtitle chunks
 *   while stripping private stage cues like [PAUSE], [停頓], [SLIDE 2].
 * - Maps chunks onto normalized progress (0..1) so subtitles glide at the exact pace
 *   of the teleprompter / Voice Follow engine with zero recognition typos.
 * - Renders broadcast-grade wrapped subtitles (up to 3 clean lines) directly onto the
 *   recording canvas AFTER mirror restore so text is always readable.
 * - Tracks timestamped cues during recording and builds standard .srt files.
 */

function isCJKChar(ch) {
  return /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(ch);
}

function visualLength(str = '') {
  let len = 0;
  for (const ch of str) {
    len += isCJKChar(ch) ? 1.85 : 1;
  }
  return len;
}

function splitLongSegment(seg, maxUnits = 30) {
  const trimmed = seg.trim();
  if (!trimmed) return [];
  if (visualLength(trimmed) <= maxUnits) return [trimmed];

  // Try splitting softly on commas/semicolons first
  const softParts = trimmed.split(/([,，、;；:：—–]+)/);
  const combined = [];
  for (let i = 0; i < softParts.length; i += 2) {
    const piece = (softParts[i] + (softParts[i + 1] || '')).trim();
    if (piece) combined.push(piece);
  }

  const out = [];
  let cur = '';
  for (const part of combined) {
    const candidate = cur ? `${cur}${/^[A-Za-z0-9]/.test(part) ? ' ' : ''}${part}` : part;
    if (visualLength(candidate) <= maxUnits) {
      cur = candidate;
    } else {
      if (cur) out.push(cur.trim());
      if (visualLength(part) <= maxUnits) {
        cur = part;
      } else {
        // Wrap mixed CJK + Latin safely by tokenizing CJK chars individually
        const tokens = tokenizeMixedText(part);
        let line = '';
        for (const tok of tokens) {
          if (/^\s+$/.test(tok) && !line) continue;
          const cand = line + tok;
          if (visualLength(cand) <= maxUnits || !line) {
            line = cand;
          } else {
            if (line.trim()) out.push(line.trim());
            line = /^\s+$/.test(tok) ? '' : tok;
          }
        }
        cur = line;
      }
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Tokenizes mixed CJK + Latin strings so every CJK character is individually
 * breakable while Latin words/numbers stay intact even when spaces are present.
 */
function tokenizeMixedText(text = '') {
  return text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[^\s\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+|\s+/g) || [];
}

/**
 * Splits bilingual text into sentences without regex lookbehind (compatible with
 * all Safari / WebKit versions) and splits Chinese `。！？` even with zero spaces.
 */
function splitIntoSentences(clean = '') {
  const sentences = [];
  let buf = '';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '\n') {
      if (buf.trim()) sentences.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
    if (ch === '。' || ch === '！' || ch === '？') {
      if (buf.trim()) sentences.push(buf.trim());
      buf = '';
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?') {
      const next = clean[i + 1];
      if (!next || next === ' ' || next === '\t' || next === '\n' || isCJKChar(next)) {
        if (buf.trim()) sentences.push(buf.trim());
        buf = '';
      }
    }
  }
  if (buf.trim()) sentences.push(buf.trim());
  return sentences;
}

/**
 * Extracts only spoken body text from script HTML by skipping section headings
 * (h1–h4) so internal outline titles never leak into viewer-facing subtitles.
 * Uses DOMParser instead of innerHTML to prevent executing inline handlers.
 */
export function extractSpokenTextFromHtml(html = '') {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  const root = doc.body.firstChild;
  if (!root) return '';

  const hasBodyContent = Array.from(root.querySelectorAll('p, li, blockquote'))
    .some((el) => (el.textContent || '').replace(/\[[^\]]{1,40}\]/g, '').trim().length > 0);
  if (hasBodyContent) {
    root.querySelectorAll('h1, h2, h3, h4').forEach((h) => h.remove());
  }
  root.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
  root.querySelectorAll('p, div, li, blockquote').forEach((el) => el.appendChild(doc.createTextNode('\n')));
  return (root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

export function splitScriptIntoSubtitleChunks(plainText = '') {
  // Remove bracketed speaker cues like [PAUSE], [停頓], [換投影片 2], [SMILE]
  const clean = String(plainText || '')
    .replace(/\[[^\]]{1,40}\]/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!clean) return [];

  const rawSentences = splitIntoSentences(clean);
  const texts = [];
  for (const s of rawSentences) {
    const pieces = splitLongSegment(s, 38);
    texts.push(...pieces);
  }

  // Assign speaking-weight normalized start/end ratios
  const weights = texts.map((t) => Math.max(4, visualLength(t)));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return texts.map((text, idx) => {
    const startRatio = acc / totalWeight;
    acc += weights[idx];
    const endRatio = acc / totalWeight;
    return { text, startRatio, endRatio };
  });
}

export function getSubtitleAtRatio(chunks = [], ratio = 0) {
  if (!chunks.length) return '';
  const r = Math.max(0, Math.min(1, ratio));
  for (let i = 0; i < chunks.length; i++) {
    if (r <= chunks[i].endRatio || i === chunks.length - 1) {
      return chunks[i].text;
    }
  }
  return chunks[chunks.length - 1].text;
}

function wrapCanvasLines(ctx, text, maxWidth) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (ctx.measureText(clean).width <= maxWidth) return [clean];

  const tokens = tokenizeMixedText(clean);
  const lines = [];
  let current = '';

  for (const tok of tokens) {
    if (/^\s+$/.test(tok) && !current) continue;
    const candidate = current + tok;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      if (current.trim()) lines.push(current.trim());
      current = /^\s+$/.test(tok) ? '' : tok;
    }
  }
  if (current.trim()) lines.push(current.trim());

  // Keep up to 3 clean lines preserving the beginning of the subtitle cue
  if (lines.length > 3) {
    const head = lines.slice(0, 3);
    head[2] = head[2].replace(/…$/, '') + '…';
    return head;
  }
  return lines;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawSubtitleOnCanvas(ctx, canvasW, canvasH, text, options = {}) {
  const clean = String(text || '').trim();
  if (!clean) return;

  const style = options.style || 'outline'; // 'outline' | 'accent' | 'clean'
  const sizeKey = options.size || 'm';    // 's' | 'm' | 'l'
  const sizeScale = sizeKey === 's' ? 0.82 : sizeKey === 'l' ? 1.2 : 1.0;

  const baseDim = Math.min(canvasW, canvasH);
  const fontSize = Math.max(18, Math.round(baseDim * 0.044 * sizeScale));
  const lineHeight = Math.round(fontSize * 1.32);
  const maxTextWidth = canvasW * 0.86;

  ctx.save();
  ctx.font = `700 ${fontSize}px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const lines = wrapCanvasLines(ctx, clean, maxTextWidth);
  if (!lines.length) {
    ctx.restore();
    return;
  }

  let maxMeasured = 0;
  for (const line of lines) {
    maxMeasured = Math.max(maxMeasured, ctx.measureText(line).width);
  }

  const padX = Math.round(fontSize * 0.65);
  const padY = Math.round(fontSize * 0.36);
  const boxW = Math.min(canvasW * 0.94, maxMeasured + padX * 2);
  const boxH = lines.length * lineHeight + padY * 2;
  const bottomMargin = Math.max(24, Math.round(canvasH * 0.075));
  const boxX = (canvasW - boxW) / 2;
  const boxY = canvasH - bottomMargin - boxH;
  const centerX = canvasW / 2;

  if (style === 'clean') {
    // Ultra-subtle translucent mist (only for very busy backgrounds)
    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, Math.round(fontSize * 0.38));
    ctx.fillStyle = 'rgba(6, 10, 20, 0.34)';
    ctx.fill();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.16));
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = '#f8fafc';
    lines.forEach((line, i) => {
      const y = boxY + padY + lineHeight * (i + 0.5);
      ctx.fillText(line, centerX, y);
    });
  } else if (style === 'accent') {
    // Frameless warm yellow with soft dark edge (zero black box!)
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.11));
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = Math.max(8, Math.round(fontSize * 0.32));
    ctx.shadowOffsetY = Math.max(1, Math.round(fontSize * 0.06));
    ctx.fillStyle = '#fde047';
    lines.forEach((line, i) => {
      const y = boxY + padY + lineHeight * (i + 0.5);
      ctx.strokeText(line, centerX, y);
      ctx.fillText(line, centerX, y);
    });
  } else {
    // 'outline' (default) — Frameless Cinema soft-glow white text, zero black box!
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(2.5, Math.round(fontSize * 0.1));
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
    ctx.shadowBlur = Math.max(10, Math.round(fontSize * 0.36));
    ctx.shadowOffsetY = Math.max(1, Math.round(fontSize * 0.06));
    ctx.fillStyle = '#ffffff';
    lines.forEach((line, i) => {
      const y = boxY + padY + lineHeight * (i + 0.5);
      ctx.strokeText(line, centerX, y);
      ctx.fillText(line, centerX, y);
    });
  }

  ctx.restore();
}

export function formatSrtTimestamp(ms = 0) {
  const safe = Math.max(0, Math.floor(ms));
  const hrs = Math.floor(safe / 3600000);
  const mins = Math.floor((safe % 3600000) / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function createSrtTimeline() {
  let startTime = 0;
  let cues = [];
  let activeText = '';
  let activeStartMs = 0;

  function start(nowMs = Date.now()) {
    startTime = nowMs;
    cues = [];
    activeText = '';
    activeStartMs = 0;
  }

  function pushText(text, nowMs = Date.now()) {
    const clean = String(text || '').trim();
    const relMs = Math.max(0, nowMs - startTime);
    if (clean === activeText) return;

    if (activeText && relMs - activeStartMs >= 250) {
      cues.push({ startMs: activeStartMs, endMs: relMs, text: activeText });
    }
    activeText = clean;
    activeStartMs = relMs;
  }

  function finish(nowMs = Date.now()) {
    const relMs = Math.max(0, nowMs - startTime);
    if (activeText && relMs - activeStartMs >= 200) {
      cues.push({ startMs: activeStartMs, endMs: relMs, text: activeText });
    }
    activeText = '';
    return buildSrtString(cues);
  }

  return { start, pushText, finish, getCues: () => [...cues] };
}

export function buildSrtString(cues = []) {
  return cues
    .filter((c) => c.text && c.endMs > c.startMs)
    .map((c, idx) => `${idx + 1}\n${formatSrtTimestamp(c.startMs)} --> ${formatSrtTimestamp(c.endMs)}\n${c.text}\n`)
    .join('\n')
    .trim();
}
