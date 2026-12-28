/**
 * Local camera preview & watermark-free aspect-ratio recorder.
 * Uses MediaStream + offscreen Canvas crop/mirror compositor so exported
 * videos match the chosen 16:9 / 9:16 / 1:1 framing cleanly.
 */
function pickRecorderMimeType() {
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function getAspectDimensions(aspect = '16:9', sourceW = 1280, sourceH = 720) {
  if (aspect === '9:16') return { w: 720, h: 1280 };
  if (aspect === '1:1') return { w: 1080, h: 1080 };
  // Default 16:9
  return sourceW >= 1920 && sourceH >= 1080
    ? { w: 1920, h: 1080 }
    : { w: 1280, h: 720 };
}

export function createCameraManager({ previewVideoEl, onStateChange }) {
  let stream = null;
  let recorder = null;
  let chunks = [];
  let recordStartTime = 0;
  let drawRaf = 0;
  let canvas = null;
  let canvasStream = null;
  let selectedVideoId = '';
  let selectedAudioId = '';
  let mirrorPreview = true;
  let aspect = '16:9';
  let fitMode = 'contain'; // 'contain' (full face visible) | 'cover' (fill crop)
  let isRecording = false;
  let isActive = false;

  async function listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { cameras: [], mics: [] };
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      cameras: devices.filter((d) => d.kind === 'videoinput'),
      mics: devices.filter((d) => d.kind === 'audioinput'),
    };
  }

  async function start(options = {}) {
    if (options.videoId !== undefined) selectedVideoId = options.videoId;
    if (options.audioId !== undefined) selectedAudioId = options.audioId;

    stopStreamOnly();

    const constraints = {
      video: {
        ...(selectedVideoId ? { deviceId: { exact: selectedVideoId } } : { facingMode: 'user' }),
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: {
        ...(selectedAudioId ? { deviceId: { exact: selectedAudioId } } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    };

    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch {
      // Fallback: video-only or default constraints if selected device disappeared
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: true,
      });
    }

    if (previewVideoEl) {
      previewVideoEl.srcObject = stream;
      previewVideoEl.muted = true;
      await previewVideoEl.play().catch(() => {});
    }
    isActive = true;
    onStateChange?.({ isActive, isRecording, aspect, mirrorPreview });
    return listDevices();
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
      previewVideoEl.srcObject = null;
    }
    isActive = false;
  }

  function stop() {
    if (isRecording) {
      try { recorder?.stop(); } catch { /* ignore */ }
    }
    stopStreamOnly();
    onStateChange?.({ isActive, isRecording: false, aspect, mirrorPreview });
  }

  function setMirror(val) {
    mirrorPreview = Boolean(val);
    onStateChange?.({ isActive, isRecording, aspect, mirrorPreview });
  }

  function setAspect(nextAspect) {
    aspect = nextAspect;
    onStateChange?.({ isActive, isRecording, aspect, mirrorPreview, fitMode });
  }

  function setFitMode(nextFit) {
    const normalized = nextFit === 'cover' ? 'cover' : 'contain';
    if (normalized === fitMode) return;
    fitMode = normalized;
    onStateChange?.({ isActive, isRecording, aspect, mirrorPreview, fitMode });
  }

  function startRecording() {
    if (!isActive || !stream || isRecording) return false;

    const vTrack = stream.getVideoTracks()[0];
    const vSettings = vTrack?.getSettings?.() || {};
    const { w, h } = getAspectDimensions(aspect, vSettings.width || 1280, vSettings.height || 720);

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

      if (isRecording) drawRaf = requestAnimationFrame(drawFrame);
    };

    const capturedVideo = canvas.captureStream(30);
    canvasStream = new MediaStream();
    capturedVideo.getVideoTracks().forEach((t) => canvasStream.addTrack(t));
    stream.getAudioTracks().forEach((t) => canvasStream.addTrack(t));

    const mimeType = pickRecorderMimeType();
    chunks = [];
    try {
      recorder = mimeType
        ? new MediaRecorder(canvasStream, { mimeType, videoBitsPerSecond: 4_500_000 })
        : new MediaRecorder(canvasStream);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    isRecording = true;
    recordStartTime = Date.now();
    drawFrame();
    recorder.start(500);
    onStateChange?.({ isActive, isRecording, aspect, mirrorPreview });
    return true;
  }

  function stopRecording() {
    if (!isRecording || !recorder) return Promise.resolve(null);
    return new Promise((resolve) => {
      const started = recordStartTime;
      const activeRecorder = recorder;
      activeRecorder.onstop = () => {
        if (drawRaf) {
          cancelAnimationFrame(drawRaf);
          drawRaf = 0;
        }
        const mime = activeRecorder.mimeType || 'video/webm';
        const blob = new Blob(chunks, { type: mime });
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const durationSec = Math.max(1, Math.round((Date.now() - started) / 1000));
        chunks = [];
        recorder = null;
        isRecording = false;
        if (canvasStream) {
          canvasStream.getTracks().forEach((t) => t.stop());
          canvasStream = null;
        }
        onStateChange?.({ isActive, isRecording, aspect, mirrorPreview });
        resolve({ blob, mime, ext, durationSec, aspect });
      };
      try {
        activeRecorder.stop();
      } catch {
        isRecording = false;
        resolve(null);
      }
    });
  }

  return {
    listDevices,
    start,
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
      selectedVideoId,
      selectedAudioId,
      elapsedSec: isRecording ? Math.floor((Date.now() - recordStartTime) / 1000) : 0,
    }),
  };
}
