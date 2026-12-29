/**
 * CJK + Latin fuzzy Voice Follow engine built on Web Speech API (v3.0.0).
 * Tracks spoken words/characters locally via the browser's speech recognizer
 * and reports target normalized progress (0..1) through the script.
 *
 * v3.0.0 hardening:
 * - Explicit handling for all SpeechRecognition error codes with clean fatal stop.
 * - Exponential backoff + max retry cap in onend (zero infinite restart loops).
 * - Safe delay on rapid language restart so previous mic session releases cleanly.
 * - English word-boundary spacing when joining result chunks.
 * - Chinese numeral <-> Arabic digit normalization for zh-TW matching.
 * - Set-deduplicated bigram scoring + higher Latin minimum match length.
 */

const CJK_DIGIT_MAP = {
  '零': '0',
  '〇': '0',
  '一': '1',
  '二': '2',
  '兩': '2',
  '三': '3',
  '四': '4',
  '五': '5',
  '六': '6',
  '七': '7',
  '八': '8',
  '九': '9',
};

const FATAL_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'language-not-supported',
]);

const MAX_RETRIES = 5;

function normalizeChineseNumerals(str = '') {
  if (!/[零〇一二兩三四五六七八九十]/.test(str)) return str;
  return str
    .replace(/〇/g, '零')
    .replace(/([一二兩三四五六七八九])十([一二兩三四五六七八九])/g, (_, a, b) => CJK_DIGIT_MAP[a] + CJK_DIGIT_MAP[b])
    .replace(/([一二兩三四五六七八九])十/g, (_, a) => CJK_DIGIT_MAP[a] + '0')
    .replace(/十([一二兩三四五六七八九])/g, (_, b) => '1' + CJK_DIGIT_MAP[b])
    .replace(/十/g, '10')
    .replace(/[零一二兩三四五六七八九]/g, (ch) => CJK_DIGIT_MAP[ch] ?? ch);
}

function normalizeText(str = '') {
  const cleaned = str
    .toLowerCase()
    .replace(/\[[^\]]{1,40}\]/g, ' ');
  return normalizeChineseNumerals(cleaned)
    .replace(/[\p{P}\p{S}\s]+/gu, '');
}

function isCJKChar(ch) {
  return /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(ch);
}

export function isVoiceFollowSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function createVoiceFollow({ onProgress, onStatus, onTranscript, onError }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let running = false;
  let lang = 'zh-TW';
  let sessionToken = 0;
  let restartTimer = 0;
  let retryCount = 0;
  let networkErrors = 0;
  let abortErrors = 0;
  let lastErrorCode = '';
  let lastStartTime = 0;
  let hadResultSinceStart = false;

  let normScript = '';
  let charToRatio = [];
  let cursor = 0; // current matched index in normScript
  let lastMatchTime = 0;

  function clearRestartTimer() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = 0;
    }
  }

  function setScriptText(plainText = '') {
    const cleaned = plainText.replace(/\[[^\]]{1,40}\]/g, ' ');
    const chars = [];
    const ratios = [];
    const totalLen = Math.max(1, cleaned.length);

    let i = 0;
    while (i < cleaned.length) {
      const ch = cleaned[i];
      if (!/[\p{L}\p{N}]/u.test(ch)) {
        i++;
        continue;
      }
      const ratio = i / totalLen;

      // Normalize Chinese numeral sequences in lockstep with ratio map
      if (/[零〇一二兩三四五六七八九十]/.test(ch)) {
        let j = i;
        while (j < cleaned.length && /[零〇一二兩三四五六七八九十]/.test(cleaned[j])) {
          j++;
        }
        const normalized = normalizeChineseNumerals(cleaned.slice(i, j));
        for (const digit of normalized) {
          chars.push(digit);
          ratios.push(ratio);
        }
        i = j;
        continue;
      }

      chars.push(ch.toLowerCase());
      ratios.push(ratio);
      i++;
    }

    normScript = chars.join('');
    charToRatio = ratios;
    cursor = 0;
  }

  function resetCursor(ratio = 0) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    cursor = Math.max(0, Math.min(normScript.length, Math.floor(clamped * normScript.length)));
  }

  function matchSpokenTail(transcript) {
    if (!normScript.length) return;
    const spoken = normalizeText(transcript);
    if (spoken.length < 2) return;

    const maxTail = Math.min(spoken.length, 18);
    const searchStart = Math.max(0, cursor - 20);
    const searchEnd = Math.min(normScript.length, cursor + 220);
    const windowStr = normScript.slice(searchStart, searchEnd);

    // Try progressively shorter tail slices (nearest match to cursor preferred).
    // CJK allows 3-char exact matches; Latin requires >= 5 chars to avoid jumping on "the"/"and".
    for (let len = Math.min(maxTail, 10); len >= 3; len--) {
      const needle = spoken.slice(-len);
      const hasCJK = [...needle].some(isCJKChar);
      if (!hasCJK && len < 5) continue;

      // Find the occurrence closest to the current cursor
      let fromIdx = 0;
      let bestPos = -1;
      let bestDist = Infinity;
      while (fromIdx <= windowStr.length - len) {
        const idx = windowStr.indexOf(needle, fromIdx);
        if (idx === -1) break;
        const candidateEnd = searchStart + idx + len;
        if (candidateEnd >= cursor - 5) {
          const dist = Math.abs(candidateEnd - cursor);
          if (dist < bestDist) {
            bestDist = dist;
            bestPos = candidateEnd;
          }
        }
        fromIdx = idx + 1;
      }

      if (bestPos !== -1) {
        cursor = Math.min(normScript.length, bestPos);
        lastMatchTime = performance.now();
        const ratio = charToRatio[Math.min(cursor, charToRatio.length - 1)] ?? 0;
        onProgress?.(ratio, spoken.slice(-24));
        onStatus?.('matched', transcript.slice(-36));
        return;
      }
    }

    // Deduplicated bigram overlap fallback for slightly imperfect speech recognition
    if (spoken.length >= 6) {
      const tail = spoken.slice(-8);
      const tailBigrams = new Set();
      for (let j = 0; j < tail.length - 1; j++) {
        tailBigrams.add(tail.slice(j, j + 2));
      }
      const minHits = Math.max(3, Math.ceil(tailBigrams.size * 0.55));

      let bestScore = 0;
      let bestEnd = -1;
      const step = 2;
      for (let pos = searchStart; pos <= Math.min(searchEnd - 6, normScript.length - 6); pos += step) {
        const slice = normScript.slice(pos, pos + 10);
        let hits = 0;
        for (const bg of tailBigrams) {
          if (slice.includes(bg)) hits++;
        }
        if (hits > bestScore) {
          bestScore = hits;
          bestEnd = pos + 8;
        }
      }
      if (bestScore >= minHits && bestEnd > cursor) {
        cursor = Math.min(normScript.length, bestEnd);
        lastMatchTime = performance.now();
        const ratio = charToRatio[Math.min(cursor, charToRatio.length - 1)] ?? 0;
        onProgress?.(ratio, transcript.slice(-24));
        onStatus?.('matched', transcript.slice(-36));
        return;
      }
    }

    // Still listening even if ad-libbing
    if (performance.now() - lastMatchTime > 1200) {
      onStatus?.('listening', transcript.slice(-36));
    }
  }

  function fatalStop(code) {
    running = false;
    clearRestartTimer();
    sessionToken++;
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.onerror = null;
        recognition.onresult = null;
        recognition.stop();
      } catch {
        // ignore
      }
      recognition = null;
    }
    onError?.(code);
    onStatus?.('off', '');
  }

  function spawnRecognizer(token) {
    if (!running || token !== sessionToken) return;
    try {
      const rec = new SpeechRec();
      recognition = rec;
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = lang;
      rec.maxAlternatives = 1;
      hadResultSinceStart = false;
      lastStartTime = Date.now();

      rec.onstart = () => {
        if (token !== sessionToken || !running) return;
        onStatus?.('listening', '');
      };

      rec.onresult = (event) => {
        if (token !== sessionToken || !running) return;
        hadResultSinceStart = true;
        retryCount = 0;
        networkErrors = 0;
        abortErrors = 0;
        lastErrorCode = '';

        let latest = '';
        let latestFinal = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = String(event.results[i][0].transcript || '');
          if (latest && piece) {
            const endsSpaceOrCJK = /[\s\u3400-\u9fff]$/.test(latest);
            const startsSpaceOrCJKOrPunct = /^[\s\u3400-\u9fff,.;:!?)）'’]/.test(piece);
            if (!endsSpaceOrCJK && !startsSpaceOrCJKOrPunct) {
              latest += ' ';
            }
          }
          latest += piece;
          if (event.results[i].isFinal) {
            if (latestFinal && piece && !/[\s\u3400-\u9fff]$/.test(latestFinal) && !/^[\s\u3400-\u9fff,.;:!?)）'’]/.test(piece)) {
              latestFinal += ' ';
            }
            latestFinal += piece;
          }
        }
        if (latest.trim()) {
          onTranscript?.(latest.trim(), Boolean(latestFinal));
          matchSpokenTail(latest);
        }
      };

      rec.onerror = (event) => {
        if (token !== sessionToken || !running) return;
        const code = event?.error || 'unknown';
        lastErrorCode = code;

        if (FATAL_ERRORS.has(code)) {
          fatalStop(code);
          return;
        }
        if (code === 'network') {
          networkErrors++;
          if (networkErrors >= 3) {
            fatalStop('network');
          }
          return;
        }
        if (code === 'aborted') {
          abortErrors++;
          if (abortErrors >= MAX_RETRIES) {
            fatalStop('aborted');
          }
          return;
        }
        // 'no-speech' and other minor transient codes are handled gently by onend backoff
      };

      rec.onend = () => {
        if (token !== sessionToken || !running) {
          if (token === sessionToken) onStatus?.('off', '');
          return;
        }

        const ranHealthy = Date.now() - lastStartTime > 5000 && hadResultSinceStart;
        if (ranHealthy) {
          retryCount = 0;
        } else {
          retryCount++;
        }

        if (retryCount > MAX_RETRIES) {
          fatalStop(lastErrorCode || 'network');
          return;
        }

        const delayMs = Math.min(4000, 300 * Math.pow(2, Math.max(0, retryCount - 1)));
        clearRestartTimer();
        restartTimer = setTimeout(() => {
          restartTimer = 0;
          if (!running || token !== sessionToken) return;
          try {
            lastStartTime = Date.now();
            hadResultSinceStart = false;
            rec.start();
          } catch {
            // Recreate fresh instance on invalid-state restart errors
            spawnRecognizer(token);
          }
        }, delayMs);
      };

      rec.start();
    } catch (err) {
      fatalStop(err?.message || 'start-failed');
    }
  }

  function start(speechLang = 'zh-TW') {
    if (!SpeechRec) {
      onError?.('unsupported');
      return false;
    }

    const wasRunning = running || Boolean(recognition);
    clearRestartTimer();
    sessionToken++;
    const token = sessionToken;

    if (recognition) {
      try {
        recognition.onend = null;
        recognition.onerror = null;
        recognition.onresult = null;
        recognition.stop();
      } catch {
        // ignore
      }
      recognition = null;
    }

    lang = speechLang;
    running = true;
    retryCount = 0;
    networkErrors = 0;
    abortErrors = 0;
    lastErrorCode = '';
    onStatus?.('listening', '');

    if (wasRunning) {
      // Wait briefly on rapid language switch so the previous mic session releases cleanly
      restartTimer = setTimeout(() => {
        restartTimer = 0;
        spawnRecognizer(token);
      }, 180);
    } else {
      spawnRecognizer(token);
    }
    return running;
  }

  function stop() {
    running = false;
    clearRestartTimer();
    sessionToken++;
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.onerror = null;
        recognition.onresult = null;
        recognition.stop();
      } catch {
        // ignore
      }
      recognition = null;
    }
    onStatus?.('off', '');
  }

  function isRunning() {
    return running;
  }

  return {
    setScriptText,
    resetCursor,
    start,
    stop,
    isRunning,
    isSupported: isVoiceFollowSupported,
  };
}
