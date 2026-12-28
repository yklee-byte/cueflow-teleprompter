import { drawSubtitleOnCanvas, createSrtTimeline } from './subtitles.js';
import { fixWebmDuration } from './webmFix.js';

/**
 * Android/iOS-hardened local camera preview & watermark-free aspect-ratio recorder.
 * - Uses a 3-tier getUserMedia fallback cascade for reliable Android Chrome & WebView startup
 * - Waits for video loadedmetadata so preview never stalls on a black frame
 * - Supports instant front <-> back camera switching (flipFacing)
 * - Keeps video frames alive even when preview is hidden ("Hidden" mode)
 * - Composites video onto an offscreen canvas with Fit (full face) or Cover (fill) framing
 */
function pickRecorderMimeType() {
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
  ];
  // Prefer mp4 on iOS Safari (where webm recording isn't always playable)
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const ordered = isIOS
    ? ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', ...candidates]
    : candidates;

  for (const type of ordered) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function getAspectDimensions(aspect = '16:9', sourceW = 1280, sourceH = 720) {
  if (aspect === '9:16') return { w: 720, h: 1280 };
  if (aspect === '1:1') return { w: 720, h: 720 };
  return sourceW >= 1280 && sourceH >= 720
    ? { w: 1280, h: 720 }
    : { w: 960, h: 540 };
}

function classifyCameraError(err) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return 'https-required';
  }
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'permission-denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'no-camera';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'camera-busy';
  if (name === 'SecurityError') return 'https-required';
  return name || 'unknown';
}

function waitForVideoReady(videoEl, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!videoEl) return resolve();
    if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) return resolve();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      videoEl.removeEventListener('loadedmetadata', done);
      videoEl.removeEventListener('canplay', done);
      clearTimeout(timer);
      resolve();
    };
    videoEl.addEventListener('loadedmetadata', done);
    videoEl.addEventListener('canplay', done);
    const timer = setTimeout(done, timeoutMs);
  });
}

export function createCameraManager({ previewVideoEl, onStateChange, getSubtitle }) {
  let stream = null;
  let recorder = null;
  let chunks = [];
  let recordStartTime = 0;
  let drawRaf = 0;
  let canvas = null;
  let canvasStream = null;
  let selectedVideoId = '';
  let selectedAudioId = '';
  let facingMode = 'user'; // 'user' (front selfie) | 'environment' (back camera)
  let mirrorPreview = true;
  let aspect = '16:9';
  let fitMode = 'cover'; // 'cover' (full-bleed exact aspect ratio) | 'contain' (full uncropped face)
  let isRecording = false;
  let isActive = false;
  let usedCanvasStream = false;
  let lastRecordW = 1280;
  let lastRecordH = 720;
  let activeStopPromise = null;
  const srtTimeline = createSrtTimeline();

  function emitState() {
    onStateChange?.({ isActive, isRecording, aspect, fitMode, mirrorPreview, facingMode });
  }

  async function listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { cameras: [], mics: [] };
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return {
        cameras: devices.filter((d) => d.kind === 'videoinput'),
        mics: devices.filter((d) => d.kind === 'audioinput'),
      };
    } catch {
      return { cameras: [], mics: [] };
    }
  }

  async function acquireStream() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('MediaDevices unavailable');
      e.name = 'SecurityError';
      throw e;
    }

    const attempts = [
      // Attempt 1: Crisp, Android-friendly 720p with echo cancellation
      {
        video: {
          ...(selectedVideoId ? { deviceId: { exact: selectedVideoId } } : { facingMode: { ideal: facingMode } }),
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: {
          ...(selectedAudioId ? { deviceId: { exact: selectedAudioId } } : {}),
          echoCancellation: true,
          noiseSuppression: true,
        },
      },
      // Attempt 2: Simple facingMode + default audio
      {
        video: { facingMode: { ideal: facingMode } },
        audio: true,
      },
      // Attempt 3: Bare minimum video + audio
      {
        video: true,
        audio: true,
      },
      // Attempt 4: Video-only (in case microphone permission was denied or busy)
      {
        video: { facingMode: { ideal: facingMode } },
        audio: false,
      },
      {
        video: true,
        audio: false,
      },
    ];

    let lastError = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastError = err;
        // Stop immediately only if the user explicitly blocked permission
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          throw err;
        }
      }
    }
    throw lastError || new Error('Could not start camera');
  }

  async function start(options = {}) {
    if (options.videoId !== undefined) selectedVideoId = options.videoId;
    if (options.audioId !== undefined) selectedAudioId = options.audioId;
    if (options.facingMode !== undefined) facingMode = options.facingMode;

    stopStreamOnly();

    try {
      stream = await acquireStream();
    } catch (err) {
      const code = classifyCameraError(err);
      const wrapped = new Error(code);
      wrapped.code = code;
      wrapped.original = err;
      throw wrapped;
    }

    if (previewVideoEl) {
      previewVideoEl.setAttribute('playsinline', '');
      previewVideoEl.setAttribute('webkit-playsinline', '');
      previewVideoEl.setAttribute('autoplay', '');
      previewVideoEl.setAttribute('muted', '');
      previewVideoEl.muted = true;
      previewVideoEl.srcObject = stream;
      try {
        await previewVideoEl.play();
      } catch {
        // Retry play once metadata arrives
      }
      await waitForVideoReady(previewVideoEl, 3000);
      try {
        await previewVideoEl.play();
      } catch {
        // ignore if already playing
      }
    }

    // Track real active facingMode if reported by hardware
    const vTrack = stream.getVideoTracks()[0];
    const reportedFacing = vTrack?.getSettings?.()?.facingMode;
    if (reportedFacing === 'user' || reportedFacing === 'environment') {
      facingMode = reportedFacing;
      mirrorPreview = facingMode === 'user';
    }

    isActive = true;
    emitState();
    return listDevices();
  }

  async function flipFacing() {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    selectedVideoId = ''; // Clear explicit deviceId so facingMode takes effect
    facingMode = nextFacing;
    mirrorPreview = nextFacing === 'user';
    if (isActive && !isRecording) {
      return start({ facingMode: nextFacing });
    }
    emitState();
    return null;
  }

  function stopStreamOnly() {
    if (drawRaf) {
      cancelAnimationFrame(drawRaf);
      drawRaf = 0;
    }
    if (canvasStream) {
      canvasStream.getTracks().forEach((t) => t.stop());
      canvasStream = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (previewVideoEl) {
      previewVideoEl.pause();
      previewVideoEl.srcObject = null;
    }
    isActive = false;
  }

  function stop() {
    if (isRecording) {
      try { recorder?.stop(); } catch { /* ignore */ }
    }
    stopStreamOnly();
    emitState();
  }

  function setMirror(val) {
    mirrorPreview = Boolean(val);
    emitState();
  }

  function setAspect(nextAspect) {
    aspect = nextAspect;
    emitState();
  }

  function setFitMode(nextFit) {
    const normalized = nextFit === 'cover' ? 'cover' : 'contain';
    if (normalized === fitMode) return;
    fitMode = normalized;
    emitState();
  }

  function startRecording() {
    if (!isActive || !stream || isRecording) return false;

    const vTrack = stream.getVideoTracks()[0];
    const vSettings = vTrack?.getSettings?.() || {};
    const { w, h } = getAspectDimensions(aspect, vSettings.width || 1280, vSettings.height || 720);
    lastRecordW = w;
    lastRecordH = h;

    canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    const drawFrame = () => {
      if (!isActive || !previewVideoEl || previewVideoEl.readyState < 2) {
        if (isRecording) drawRaf = requestAnimationFrame(drawFrame);
        return;
      }
      const vw = previewVideoEl.videoWidth || w;
      const vh = previewVideoEl.videoHeight || h;
      const targetRatio = w / h;
      const srcRatio = vw / vh;

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);

      let dx = 0, dy = 0, dw = w, dh = h;
      let sx = 0, sy = 0, sw = vw, sh = vh;
      if (fitMode === 'contain') {
        if (srcRatio > targetRatio) {
          dh = w / srcRatio;
          dy = (h - dh) / 2;
        } else {
          dw = h * srcRatio;
          dx = (w - dw) / 2;
        }
      } else {
        if (srcRatio > targetRatio) {
          sw = vh * targetRatio;
          sx = (vw - sw) / 2;
        } else {
          sh = vw / targetRatio;
          sy = (vh - sh) / 2;
        }
      }

      ctx.save();
      if (mirrorPreview) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(previewVideoEl, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.restore();

      // Burn crisp broadcast subtitles AFTER mirror restore so text is always readable!
      const sub = getSubtitle?.();
      if (sub && sub.enabled && sub.text) {
        drawSubtitleOnCanvas(ctx, w, h, sub.text, { style: sub.style, size: sub.size });
        srtTimeline.pushText(sub.text);
      } else if (sub && sub.enabled) {
        srtTimeline.pushText('');
      }

      if (isRecording) drawRaf = requestAnimationFrame(drawFrame);
    };

    // Draw one initial frame synchronously so MediaRecorder locks onto the exact canvas aspect ratio immediately
    isRecording = true;
    recordStartTime = Date.now();
    srtTimeline.start(recordStartTime);
    drawFrame();

    let targetStream = stream;
    usedCanvasStream = false;
    try {
      const capturedVideo = canvas.captureStream(30);
      canvasStream = new MediaStream();
      capturedVideo.getVideoTracks().forEach((t) => canvasStream.addTrack(t));
      stream.getAudioTracks().forEach((t) => canvasStream.addTrack(t));
      targetStream = canvasStream;
      usedCanvasStream = true;
    } catch {
      targetStream = stream;
      usedCanvasStream = false;
    }

    const mimeType = pickRecorderMimeType();
    chunks = [];

    // Try multiple configurations on canvasStream FIRST so we NEVER drop the chosen 16:9 / 9:16 / 1:1 ratio!
    const recorderAttempts = usedCanvasStream
      ? [
          () => mimeType ? new MediaRecorder(canvasStream, { mimeType, videoBitsPerSecond: 2_500_000 }) : null,
          () => mimeType ? new MediaRecorder(canvasStream, { mimeType }) : null,
          () => new MediaRecorder(canvasStream),
          () => { usedCanvasStream = false; return new MediaRecorder(stream); },
        ]
      : [
          () => mimeType ? new MediaRecorder(stream, { mimeType }) : null,
          () => new MediaRecorder(stream),
        ];

    recorder = null;
    for (const make of recorderAttempts) {
      try {
        const candidate = make();
        if (candidate) {
          recorder = candidate;
          break;
        }
      } catch {
        // try next fallback while keeping canvasStream whenever possible
      }
    }

    if (!recorder) {
      isRecording = false;
      if (drawRaf) { cancelAnimationFrame(drawRaf); drawRaf = 0; }
      return false;
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    try {
      recorder.start(500);
    } catch {
      recorder.start();
    }
    emitState();
    return true;
  }

  function stopRecording() {
    if (activeStopPromise) return activeStopPromise;
    if (!isRecording || !recorder) return Promise.resolve(null);

    activeStopPromise = new Promise((resolve) => {
      const started = recordStartTime;
      const activeRecorder = recorder;
      const capturedChunks = chunks;
      let finalized = false;

      const finalize = async () => {
        if (finalized) return;
        finalized = true;
        clearTimeout(safetyTimer);
        if (drawRaf) {
          cancelAnimationFrame(drawRaf);
          drawRaf = 0;
        }
        const mime = activeRecorder?.mimeType || 'video/webm';
        const rawBlob = new Blob(capturedChunks, { type: mime });
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const elapsedMs = Math.max(500, Date.now() - started);
        const durationSec = Math.max(1, Math.round(elapsedMs / 1000));
        const srt = srtTimeline.finish(Date.now());
        const outWidth = usedCanvasStream ? lastRecordW : (previewVideoEl?.videoWidth || lastRecordW);
        const outHeight = usedCanvasStream ? lastRecordH : (previewVideoEl?.videoHeight || lastRecordH);

        chunks = [];
        recorder = null;
        isRecording = false;
        activeStopPromise = null;
        if (canvasStream) {
          canvasStream.getTracks().forEach((t) => t.stop());
          canvasStream = null;
        }

        // Patch WebM EBML Duration header so seekbars never drift or show Infinity!
        const blob = ext === 'webm' ? await fixWebmDuration(rawBlob, elapsedMs) : rawBlob;

        emitState();
        resolve({
          blob,
          mime,
          ext,
          durationSec,
          aspect,
          width: outWidth,
          height: outHeight,
          usedCanvasStream,
          srt,
        });
      };

      // Safety timeout so Android WebView can NEVER hang forever if onstop never fires
      const safetyTimer = setTimeout(finalize, 2500);

      activeRecorder.onstop = finalize;
      try {
        if (activeRecorder.state !== 'inactive') {
          activeRecorder.stop();
        } else {
          finalize();
        }
      } catch {
        finalize();
      }
    });

    return activeStopPromise;
  }

  return {
    listDevices,
    start,
    flipFacing,
    stop,
    setMirror,
    setAspect,
    setFitMode,
    startRecording,
    stopRecording,
    getState: () => ({
      isActive,
      isRecording,
      aspect,
      fitMode,
      mirrorPreview,
      facingMode,
      selectedVideoId,
      selectedAudioId,
      elapsedSec: isRecording ? Math.floor((Date.now() - recordStartTime) / 1000) : 0,
    }),
  };
}
