/**
 * Pure-JS offline WebM duration header fixer (v2.9.0).
 * Chromium / Android MediaRecorder omits the EBML Duration tag in .webm files,
 * causing <video> players to show Infinity duration and seekbars to drift after
 * playback stops. This helper safely writes or patches Duration (0x4489) inside
 * Segment -> Info so CueFlow, Chrome, LINE, VLC, and editors all show the exact
 * duration and stop cleanly at the end.
 */

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;

function readVint(bytes, offset, keepMarker = false) {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let mask = 0x80;
  let len = 1;
  while (len <= 8 && (first & mask) === 0) {
    mask >>= 1;
    len++;
  }
  if (len > 8 || offset + len > bytes.length) return null;

  let value = keepMarker ? first : (first & ~mask);
  let allOnes = !keepMarker && (first & ~mask) === (mask - 1);
  for (let i = 1; i < len; i++) {
    const b = bytes[offset + i];
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { value, len, unknown: allOnes };
}

function encodeVintSize(value, fixedLen = null) {
  let len = fixedLen;
  if (!len) {
    len = 1;
    while (len < 8 && value >= Math.pow(2, 7 * len) - 1) {
      len++;
    }
  }
  const out = new Uint8Array(len);
  let v = value;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  out[0] |= 1 << (8 - len);
  return out;
}

function readUint(bytes, offset, len) {
  let val = 0;
  for (let i = 0; i < len; i++) {
    val = val * 256 + bytes[offset + i];
  }
  return val;
}

function writeFloat(value, size = 8) {
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  if (size === 4) dv.setFloat32(0, value, false);
  else dv.setFloat64(0, value, false);
  return new Uint8Array(buf);
}

function concatBytes(parts) {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export async function fixWebmDuration(blob, durationMs) {
  if (!blob || !durationMs || durationMs <= 0) return blob;
  const type = (blob.type || '').toLowerCase();
  if (!type.includes('webm')) return blob;

  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    // Quick EBML magic check (0x1A 0x45 0xDF 0xA3)
    if (bytes.length < 32 || bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) {
      return blob;
    }

    // Find top-level Segment element
    let pos = 0;
    const ebmlId = readVint(bytes, pos, true);
    if (!ebmlId) return blob;
    pos += ebmlId.len;
    const ebmlSize = readVint(bytes, pos, false);
    if (!ebmlSize) return blob;
    pos += ebmlSize.len + ebmlSize.value;

    const segIdPos = pos;
    const segId = readVint(bytes, pos, true);
    if (!segId || segId.value !== ID_SEGMENT) return blob;
    pos += segId.len;
    const segSizePos = pos;
    const segSize = readVint(bytes, pos, false);
    if (!segSize) return blob;
    pos += segSize.len;
    const segContentStart = pos;

    // Scan Segment children for Info element (within first 4 KB)
    const scanLimit = Math.min(bytes.length, segContentStart + 4096);
    let infoIdPos = -1;
    let infoSizePos = -1;
    let infoSize = null;
    let infoContentStart = -1;

    while (pos < scanLimit) {
      const id = readVint(bytes, pos, true);
      if (!id) break;
      const size = readVint(bytes, pos + id.len, false);
      if (!size) break;
      if (id.value === ID_INFO) {
        infoIdPos = pos;
        infoSizePos = pos + id.len;
        infoSize = size;
        infoContentStart = pos + id.len + size.len;
        break;
      }
      if (size.unknown) break;
      pos += id.len + size.len + size.value;
    }

    if (infoIdPos === -1 || infoSize.unknown) return blob;
    const infoEnd = infoContentStart + infoSize.value;
    if (infoEnd > bytes.length) return blob;

    // Scan Info children for TimecodeScale & existing Duration
    let timecodeScale = 1_000_000; // default 1ms
    let durDataPos = -1;
    let durDataLen = 0;
    let p = infoContentStart;

    while (p < infoEnd) {
      const id = readVint(bytes, p, true);
      if (!id) break;
      const size = readVint(bytes, p + id.len, false);
      if (!size || size.unknown) break;
      const dataStart = p + id.len + size.len;
      if (id.value === ID_TIMECODE_SCALE && size.value >= 1 && size.value <= 8) {
        timecodeScale = readUint(bytes, dataStart, size.value) || 1_000_000;
      } else if (id.value === ID_DURATION && (size.value === 4 || size.value === 8)) {
        durDataPos = dataStart;
        durDataLen = size.value;
      }
      p = dataStart + size.value;
    }

    const scaledDuration = durationMs * (1_000_000 / timecodeScale);

    // Case 1: Duration already exists — patch cleanly in-place!
    if (durDataPos !== -1) {
      const patched = bytes.slice();
      patched.set(writeFloat(scaledDuration, durDataLen), durDataPos);
      return new Blob([patched], { type: blob.type });
    }

    // Case 2: Duration is missing — append 11-byte Duration element inside Info
    // Element bytes: [0x44, 0x89, 0x88, <8-byte float64 BE>]
    const durElement = concatBytes([
      new Uint8Array([0x44, 0x89, 0x88]),
      writeFloat(scaledDuration, 8),
    ]);

    const newInfoBodyLen = infoSize.value + durElement.length;
    const newInfoSizeBytes = encodeVintSize(newInfoBodyLen);
    const infoSizeDelta = (newInfoSizeBytes.length - infoSize.len) + durElement.length;

    const segSizeHeader = segSize.unknown
      ? bytes.slice(segSizePos, segSizePos + segSize.len)
      : encodeVintSize(segSize.value + infoSizeDelta, segSize.len);

    // Bail safely if fixed-width segment header would overflow
    if (!segSize.unknown && segSizeHeader.length !== segSize.len) return blob;

    const rebuilt = concatBytes([
      bytes.slice(0, segSizePos),
      segSizeHeader,
      bytes.slice(segContentStart, infoSizePos),
      newInfoSizeBytes,
      bytes.slice(infoContentStart, infoEnd),
      durElement,
      bytes.slice(infoEnd),
    ]);

    return new Blob([rebuilt], { type: blob.type });
  } catch {
    return blob;
  }
}
