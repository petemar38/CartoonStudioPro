// 16-bit PCM WAV in and out, for the export mixdown (and the tests): no Web Audio needed.

/** @returns { sampleRate, channels: Float32Array[] } for 8/16/24/32-bit PCM or 32-bit float WAV */
export function parseWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (bytes.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file.');
  let format = null; let data = null;
  for (let offset = 12; offset + 8 <= bytes.byteLength;) {
    const id = tag(offset); const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') format = { code: view.getUint16(offset + 8, true), channels: view.getUint16(offset + 10, true), rate: view.getUint32(offset + 12, true), bits: view.getUint16(offset + 22, true) };
    else if (id === 'data') { data = { offset: offset + 8, size: Math.min(size, bytes.byteLength - offset - 8) }; break; }
    offset += 8 + size + (size % 2);
  }
  if (!format || !data) throw new Error('WAV file has no fmt or data chunk.');
  const bytesPer = format.bits / 8;
  const frames = Math.floor(data.size / (bytesPer * format.channels));
  const channels = Array.from({ length: format.channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < format.channels; c += 1) {
      const at = data.offset + (i * format.channels + c) * bytesPer;
      let v;
      if (format.code === 3 && format.bits === 32) v = view.getFloat32(at, true);
      else if (format.bits === 16) v = view.getInt16(at, true) / 32768;
      else if (format.bits === 8) v = (view.getUint8(at) - 128) / 128;
      else if (format.bits === 24) v = ((view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)) / 8388608);
      else if (format.bits === 32) v = view.getInt32(at, true) / 2147483648;
      else throw new Error(`Unsupported WAV format (${format.bits}-bit, code ${format.code}).`);
      channels[c][i] = v;
    }
  }
  return { sampleRate: format.rate, channels };
}

/** Stereo 16-bit PCM WAV. */
export function encodeWav(left, right, sampleRate) {
  const frames = left.length;
  const out = new Uint8Array(44 + frames * 4);
  const view = new DataView(out.buffer);
  const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, 36 + frames * 4, true); write(8, 'WAVE'); write(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, frames * 4, true);
  const toInt = (x) => { const v = Math.max(-1, Math.min(1, x)); return v < 0 ? Math.round(v * 32768) : Math.round(v * 32767); };
  for (let i = 0; i < frames; i += 1) { view.setInt16(44 + i * 4, toInt(left[i]), true); view.setInt16(46 + i * 4, toInt(right[i]), true); }
  return out;
}
