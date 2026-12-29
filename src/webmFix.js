/**
 * Pure-JS offline WebM duration header fixer (v3.0.0).
 * Chromium / Android MediaRecorder omits the EBML Duration tag in .webm files,
 * causing <video> players to show Infinity duration and seekbars to drift after
 * playback stops.
 *
 * v3.0.0 hardening:
 * - Reads only the first 64 KB header slice (zero full-video RAM copy / OOM fix).
 * - Fixes dead overflow guard in encodeVintSize().
 * - Never emits a duplicate Duration element when a 0-byte placeholder exists.
 * - Prefers overwriting Void padding inside Info so zero byte offsets shift.
 * - Only appends Duration when no SeekHead or Cues exist to avoid corrupting
 *   seek offsets in VLC, ffmpeg, Safari, or LINE.
 */

const ID_SEGMENT = 0x18538067;
const ID_SEEK_HEAD = 0x114d9b74;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_CLUSTER = 0x1f43b675;
const ID_CUES = 0x1c53bb6b;
const ID_VOID = 0xec;

const HEADER_READ_LIMIT = 65536;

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
  if (fixedLen !== null) {
    if (value < 0 || value >= Math.pow(2, 7 * fixedLen) - 1) return null;
  }
  let len = fixedLen;
  if (!len) {
    len = 1;
    while (len < 8 && value >= Math.pow(2, 7 * len) - 1) {
      len++;
    }
    if (value >= Math.pow(2, 7 * len) - 1) return null;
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

function buildVoidElement(totalLen) {
  if (totalLen < 2) return null;
  const maxBody1 = 126;
  if (totalLen - 2 <= maxBody1) {
    const out = new Uint8Array(totalLen);
    out[0] = ID_VOID;
    out[1] = 0x80 | (totalLen - 2);
    return out;
  }
  const sizeBytes = encodeVintSize(totalLen - 3, 2);
  if (!sizeBytes) return null;
  const out = new Uint8Array(totalLen);
  out[0] = ID_VOID;
  out.set(sizeBytes, 1);
  return out;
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

function reassembleWithTail(headerPart, originalBlob, tailStartOffset) {
  if (tailStartOffset >= originalBlob.size) {
    return new Blob([headerPart], { type: originalBlob.type });
  }
  return new Blob([headerPart, originalBlob.slice(tailStartOffset)], { type: originalBlob.type });
}

export async function fixWebmDuration(blob, durationMs) {
  if (!blob || !durationMs || durationMs <= 0) return blob;
  const type = (blob.type || '').toLowerCase();
  if (!type.includes('webm')) return blob;

  try {
    const readLen = Math.min(blob.size, HEADER_READ_LIMIT);
    const buffer = await blob.slice(0, readLen).arrayBuffer();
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
    if (!ebmlSize || ebmlSize.unknown) return blob;
    pos += ebmlSize.len + ebmlSize.value;

    const segId = readVint(bytes, pos, true);
    if (!segId || segId.value !== ID_SEGMENT) return blob;
    pos += segId.len;
    const segSizePos = pos;
    const segSize = readVint(bytes, pos, false);
    if (!segSize) return blob;
    pos += segSize.len;
    const segContentStart = pos;

    // Scan Segment children inside the header slice (stop at Cluster)
    let infoIdPos = -1;
    let infoSizePos = -1;
    let infoSize = null;
    let infoContentStart = -1;
    let hasSeekHead = false;
    let hasCues = false;

    while (pos < bytes.length) {
      const id = readVint(bytes, pos, true);
      if (!id) break;
      const size = readVint(bytes, pos + id.len, false);
      if (!size) break;

      if (id.value === ID_CLUSTER) break;
      if (id.value === ID_SEEK_HEAD) hasSeekHead = true;
      if (id.value === ID_CUES) hasCues = true;
      if (id.value === ID_INFO && infoIdPos === -1) {
        infoIdPos = pos;
        infoSizePos = pos + id.len;
        infoSize = size;
        infoContentStart = pos + id.len + size.len;
      }

      if (size.unknown) break;
      pos += id.len + size.len + size.value;
    }

    if (infoIdPos === -1 || !infoSize || infoSize.unknown) return blob;
    const infoEnd = infoContentStart + infoSize.value;
    if (infoEnd > bytes.length) return blob;

    // Scan Info children for TimecodeScale, existing Duration, and reusable Void padding
    let timecodeScale = 1_000_000; // default 1ms
    let hasDuration = false;
    let durDataPos = -1;
    let durDataLen = 0;
    let usableVoid = null;
    let p = infoContentStart;

    while (p < infoEnd) {
      const id = readVint(bytes, p, true);
      if (!id) break;
      const size = readVint(bytes, p + id.len, false);
      if (!size || size.unknown) break;
      const dataStart = p + id.len + size.len;
      const elemTotalLen = id.len + size.len + size.value;

      if (id.value === ID_TIMECODE_SCALE && size.value >= 1 && size.value <= 8) {
        timecodeScale = readUint(bytes, dataStart, size.value) || 1_000_000;
      } else if (id.value === ID_DURATION) {
        hasDuration = true;
        if (size.value === 4 || size.value === 8) {
          durDataPos = dataStart;
          durDataLen = size.value;
        }
      } else if (id.value === ID_VOID && !usableVoid) {
        // Need 11 bytes for float64 Duration (or exact 11 / >= 13 for leftover Void header),
        // or 7 bytes for float32 Duration (exact 7 / >= 9).
        if (elemTotalLen === 11 || elemTotalLen >= 13) {
          usableVoid = { pos: p, totalLen: elemTotalLen, floatSize: 8 };
        } else if (elemTotalLen === 7 || elemTotalLen >= 9) {
          usableVoid = { pos: p, totalLen: elemTotalLen, floatSize: 4 };
        }
      }
      p = dataStart + size.value;
    }

    const scaledDuration = durationMs * (1_000_000 / timecodeScale);

    // Case 1: Duration already exists with 4 or 8 bytes — patch cleanly in-place
    if (durDataPos !== -1) {
      const patched = bytes.slice();
      patched.set(writeFloat(scaledDuration, durDataLen), durDataPos);
      return reassembleWithTail(patched, blob, readLen);
    }

    // Case 2: Duration element exists with non-standard length (e.g., 0-byte placeholder) —
    // bail safely so we never emit a duplicate Duration or shift offsets
    if (hasDuration) {
      return blob;
    }

    // Case 3: Overwrite Void padding inside Info (zero offset shift anywhere in file!)
    if (usableVoid) {
      const durHeader = new Uint8Array([0x44, 0x89, 0x80 | usableVoid.floatSize]);
      const durElem = concatBytes([durHeader, writeFloat(scaledDuration, usableVoid.floatSize)]);
      const rem = usableVoid.totalLen - durElem.length;
      const patched = bytes.slice();
      patched.set(durElem, usableVoid.pos);
      if (rem > 0) {
        const leftoverVoid = buildVoidElement(rem);
        if (!leftoverVoid) return blob;
        patched.set(leftoverVoid, usableVoid.pos + durElem.length);
      }
      return reassembleWithTail(patched, blob, readLen);
    }

    // Case 4: No SeekHead and no Cues in header — safe to append 11-byte Duration inside Info
    // without corrupting seek offsets. (Also refuse if known Segment size would overflow.)
    if (hasSeekHead || hasCues) {
      return blob;
    }

    const durElement = concatBytes([
      new Uint8Array([0x44, 0x89, 0x88]),
      writeFloat(scaledDuration, 8),
    ]);

    const newInfoBodyLen = infoSize.value + durElement.length;
    const newInfoSizeBytes = encodeVintSize(newInfoBodyLen);
    if (!newInfoSizeBytes) return blob;
    const infoSizeDelta = (newInfoSizeBytes.length - infoSize.len) + durElement.length;

    const segSizeHeader = segSize.unknown
      ? bytes.slice(segSizePos, segSizePos + segSize.len)
      : encodeVintSize(segSize.value + infoSizeDelta, segSize.len);

    if (!segSizeHeader) return blob;

    const patchedHeader = concatBytes([
      bytes.slice(0, segSizePos),
      segSizeHeader,
      bytes.slice(segContentStart, infoSizePos),
      newInfoSizeBytes,
      bytes.slice(infoContentStart, infoEnd),
      durElement,
    ]);

    return reassembleWithTail(patchedHeader, blob, infoEnd);
  } catch {
    return blob;
  }
}
