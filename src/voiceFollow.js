/**
 * CJK + Latin fuzzy Voice Follow engine built on Web Speech API.
 * Tracks spoken words/characters locally via the browser's speech recognizer
 * and reports target normalized progress (0..1) through the script.
 */
function normalizeText(str = '') {
  return str
    .toLowerCase()
    .replace(/\[[^\]]{1,40}\]/g, ' ')
    .replace(/[\p{P}\p{S}\s]+/gu, '');
}

export function isVoiceFollowSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function createVoiceFollow({ onProgress, onStatus, onTranscript, onError }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let running = false;
  let lang = 'zh-TW';

  let normScript = '';
  let charToRatio = [];
  let cursor = 0; // current matched index in normScript
  let lastMatchTime = 0;

  function setScriptText(plainText = '') {
    // Build normalized character stream with parallel ratio map
    const cleaned = plainText.replace(/\[[^\]]{1,40}\]/g, ' ');
    const chars = [];
    const ratios = [];
    const totalLen = Math.max(1, cleaned.length);
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (/[\p{L}\p{N}]/u.test(ch)) {
        chars.push(ch.toLowerCase());
        ratios.push(i / totalLen);
      }
    }
    normScript = chars.join('');
    charToRatio = ratios;
    cursor = 0;
  }

  function resetCursor(ratio = 0) {
    cursor = Math.max(0, Math.min(normScript.length, Math.floor(ratio * normScript.length)));
  }

  function matchSpokenTail(transcript) {
    if (!normScript.length) return;
    const spoken = normalizeText(transcript);
    if (spoken.length < 2) return;

    // Look at the most recent spoken phrase (last 18 normalized chars)
    const maxTail = Math.min(spoken.length, 18);
    const searchStart = Math.max(0, cursor - 20);
    const searchEnd = Math.min(normScript.length, cursor + 220);
    const windowStr = normScript.slice(searchStart, searchEnd);

    // Try progressively shorter tail slices (exact match first)
    for (let len = Math.min(maxTail, 10); len >= 3; len--) {
      const needle = spoken.slice(-len);
      const idx = windowStr.indexOf(needle);
      if (idx !== -1) {
        const matchedPos = searchStart + idx + len;
        if (matchedPos >= cursor - 5) {
          cursor = Math.min(normScript.length, matchedPos);
          lastMatchTime = performance.now();
          const ratio = charToRatio[Math.min(cursor, charToRatio.length - 1)] ?? 0;
          onProgress?.(ratio, spoken.slice(-24));
          onStatus?.('matched', transcript.slice(-36));
          return;
        }
      }
    }

    // Bigram overlap fallback for slightly imperfect speech recognition
    if (spoken.length >= 6) {
      const tail = spoken.slice(-8);
      let bestScore = 0;
      let bestEnd = -1;
      const step = 2;
      for (let pos = searchStart; pos <= Math.min(searchEnd - 6, normScript.length - 6); pos += step) {
        const slice = normScript.slice(pos, pos + 10);
        let hits = 0;
        for (let j = 0; j < tail.length - 1; j++) {
          if (slice.includes(tail.slice(j, j + 2))) hits++;
        }
        if (hits > bestScore) {
          bestScore = hits;
          bestEnd = pos + 8;
        }
      }
      if (bestScore >= 3 && bestEnd > cursor) {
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

  function start(speechLang = 'zh-TW') {
    if (!SpeechRec) {
      onError?.('unsupported');
      return false;
    }
    lang = speechLang;
    if (running) stop();
    running = true;

    try {
      recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = lang;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        onStatus?.('listening', '');
      };

      recognition.onresult = (event) => {
        let latest = '';
        let latestFinal = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          latest += piece;
          if (event.results[i].isFinal) latestFinal += piece;
        }
        if (latest.trim()) {
          onTranscript?.(latest.trim(), Boolean(latestFinal));
          matchSpokenTail(latest);
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          running = false;
          onError?.(event.error);
          onStatus?.('off', '');
        }
      };

      recognition.onend = () => {
        if (running) {
          // Auto-restart because Chromium stops continuous recognition periodically
          try {
            recognition.start();
          } catch {
            // ignore transient restart errors
          }
        } else {
          onStatus?.('off', '');
        }
      };

      recognition.start();
      return true;
    } catch (err) {
      running = false;
      onError?.(err?.message || 'start-failed');
      onStatus?.('off', '');
      return false;
    }
  }

  function stop() {
    running = false;
    if (recognition) {
      try {
        recognition.onend = null;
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
