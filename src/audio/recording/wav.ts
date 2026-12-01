/**
 * WAV writing (M7), streaming: a header for a known frame count, then each chunk
 * encoded and interleaved on its own, so exporting a long recording never needs
 * the whole file in one buffer (the parts become one Blob).
 *
 * Formats: 16-bit PCM (optional TPDF dither), 24-bit PCM, 32-bit IEEE float.
 * Headers follow the RIFF/WAVE spec:
 *   - mono/stereo 16-bit: WAVE_FORMAT_PCM (1), 16-byte fmt chunk;
 *   - 24-bit or more than 2 channels: WAVE_FORMAT_EXTENSIBLE (0xFFFE) with valid
 *     bits and dwChannelMask = 0 (channels carry no speaker positions, matching
 *     the engine's discrete channels);
 *   - float: WAVE_FORMAT_IEEE_FLOAT (3), or extensible with the float sub-format
 *     above 2 channels, plus a 'fact' chunk (required for non-PCM formats).
 * The data chunk must stay below 4 GiB (a RIFF limit); exportable length is checked.
 */
import type { WavFormat } from '../../types/storage.ts';

export const WAV_FORMATS: ReadonlyArray<{ id: WavFormat; label: string; bits: number }> = [
  { id: 'pcm16', label: '16-bit PCM', bits: 16 },
  { id: 'pcm24', label: '24-bit PCM', bits: 24 },
  { id: 'float32', label: '32-bit float', bits: 32 },
];

export function bytesPerSample(f: WavFormat): number {
  return f === 'pcm16' ? 2 : f === 'pcm24' ? 3 : 4;
}

/** Largest data chunk a RIFF WAV can describe (32-bit sizes), leaving room for the header. */
export const MAX_WAV_DATA_BYTES = 0xffffffff - 128;

export function wavDataBytes(f: WavFormat, channels: number, frames: number): number {
  return frames * channels * bytesPerSample(f);
}

const GUID_TAIL = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

export function wavHeader(f: WavFormat, channels: number, sampleRate: number, frames: number): Uint8Array {
  const bps = bytesPerSample(f);
  const dataBytes = wavDataBytes(f, channels, frames);
  if (dataBytes > MAX_WAV_DATA_BYTES) throw new Error(`Too long for a WAV file (${(dataBytes / 2 ** 30).toFixed(2)} GiB of audio data; the format's limit is 4 GiB). Export a shorter range, fewer channels or 16-bit.`);
  const isFloat = f === 'float32';
  const extensible = channels > 2 || f === 'pcm24';
  const fmtSize = extensible ? 40 : isFloat ? 18 : 16;
  const factSize = isFloat ? 12 : 0;
  const total = 12 + 8 + fmtSize + factSize + 8;
  const pad = dataBytes & 1;
  const h = new DataView(new ArrayBuffer(total));
  let o = 0;
  const str = (s: string) => {
    for (let i = 0; i < 4; i++) h.setUint8(o++, s.charCodeAt(i));
  };
  const u32 = (v: number) => {
    h.setUint32(o, v, true);
    o += 4;
  };
  const u16 = (v: number) => {
    h.setUint16(o, v, true);
    o += 2;
  };
  str('RIFF');
  u32(total - 8 + dataBytes + pad);
  str('WAVE');
  str('fmt ');
  u32(fmtSize);
  u16(extensible ? 0xfffe : isFloat ? 3 : 1);
  u16(channels);
  u32(sampleRate);
  u32(sampleRate * channels * bps);
  u16(channels * bps);
  u16(bps * 8);
  if (extensible) {
    u16(22); // cbSize
    u16(bps * 8); // valid bits per sample
    u32(0); // dwChannelMask: no speaker positions (discrete channels)
    u16(isFloat ? 3 : 1); // sub-format GUID: first two bytes = format tag, then the standard tail
    for (const b of GUID_TAIL) h.setUint8(o++, b);
  } else if (isFloat) u16(0); // cbSize for WAVE_FORMAT_IEEE_FLOAT
  if (isFloat) {
    str('fact');
    u32(4);
    u32(frames);
  }
  str('data');
  u32(dataBytes);
  return new Uint8Array(h.buffer);
}

/** TPDF dither state (deterministic xorshift, so exports are reproducible). */
export class Dither {
  #s = 0x9e3779b9;
  next(): number {
    let s = this.#s;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.#s = s >>> 0;
    return this.#s / 4294967296;
  }
  tpdf(): number {
    return this.next() - this.next(); // −1..1 LSB, triangular
  }
}

/**
 * Interleave and encode `frames` frames of planar channels. PCM clips at full
 * scale (out-of-range samples counted in `clip.count`); float keeps values above
 * 0 dBFS as they are.
 */
export function encodeFrames(chans: ArrayLike<Float32Array>, frames: number, f: WavFormat, dither: Dither | null, clip: { count: number }): Uint8Array {
  const C = chans.length;
  const bps = bytesPerSample(f);
  const out = new Uint8Array(frames * C * bps);
  if (f === 'float32') {
    const dv = new DataView(out.buffer);
    let o = 0;
    for (let i = 0; i < frames; i++)
      for (let c = 0; c < C; c++) {
        const x = chans[c]![i]!;
        dv.setFloat32(o, x === x ? x : 0, true);
        o += 4;
      }
    return out;
  }
  const max = f === 'pcm16' ? 32767 : 8388607;
  const min = -max - 1;
  let o = 0;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < C; c++) {
      let x = chans[c]![i]!;
      if (x !== x) x = 0;
      let v = x * (max + 1) + (dither ? dither.tpdf() : 0);
      v = Math.round(v);
      if (v > max) {
        v = max;
        clip.count++;
      } else if (v < min) {
        v = min;
        clip.count++;
      }
      out[o++] = v & 0xff;
      out[o++] = (v >> 8) & 0xff;
      if (bps === 3) out[o++] = (v >> 16) & 0xff;
    }
  return out;
}

/** Minimal WAV reader (validation, tests and recordings re-read): PCM 16/24/32, float 32/64, extensible. */
export function parseWav(bytes: Uint8Array): { format: 'pcm' | 'float'; bits: number; channels: number; sampleRate: number; frames: number; extensible: boolean; channelMask: number; data: Float32Array[] } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  if (dv.getUint32(4, true) + 8 !== bytes.length) throw new Error(`RIFF size ${dv.getUint32(4, true) + 8} does not match the file size ${bytes.length}`);
  let o = 12;
  let fmt: { tag: number; ch: number; sr: number; bits: number; ext: boolean; mask: number; sub: number; blockAlign: number; byteRate: number } | null = null;
  let dataOff = -1;
  let dataLen = 0;
  let factFrames = -1;
  while (o + 8 <= bytes.length) {
    const id = tag(o);
    const len = dv.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'fmt ') {
      const t = dv.getUint16(body, true);
      const ext = t === 0xfffe;
      fmt = { tag: t, ch: dv.getUint16(body + 2, true), sr: dv.getUint32(body + 4, true), byteRate: dv.getUint32(body + 8, true), blockAlign: dv.getUint16(body + 12, true), bits: dv.getUint16(body + 14, true), ext, mask: ext ? dv.getUint32(body + 20, true) : 0, sub: ext ? dv.getUint16(body + 24, true) : t };
    } else if (id === 'fact') factFrames = dv.getUint32(body, true);
    else if (id === 'data') {
      dataOff = body;
      dataLen = len;
    }
    o = body + len + (len & 1);
  }
  if (!fmt) throw new Error('No fmt chunk');
  if (dataOff < 0) throw new Error('No data chunk');
  const isFloat = fmt.sub === 3;
  if (!isFloat && fmt.sub !== 1) throw new Error(`Unsupported sub-format ${fmt.sub}`);
  const bps = fmt.bits / 8;
  if (fmt.blockAlign !== fmt.ch * bps || fmt.byteRate !== fmt.sr * fmt.blockAlign) throw new Error('Inconsistent block align / byte rate');
  if (dataLen % fmt.blockAlign !== 0) throw new Error('Data length is not a whole number of frames');
  const frames = dataLen / fmt.blockAlign;
  if (isFloat && factFrames !== frames) throw new Error(`fact chunk says ${factFrames} frames, data has ${frames}`);
  const data = Array.from({ length: fmt.ch }, () => new Float32Array(frames));
  let p = dataOff;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < fmt.ch; c++) {
      let v: number;
      if (isFloat) v = bps === 4 ? dv.getFloat32(p, true) : dv.getFloat64(p, true);
      else if (bps === 2) v = dv.getInt16(p, true) / 32768;
      else if (bps === 3) v = ((bytes[p]! | (bytes[p + 1]! << 8) | (bytes[p + 2]! << 16)) << 8 >> 8) / 8388608;
      else v = dv.getInt32(p, true) / 2147483648;
      data[c]![i] = v;
      p += bps;
    }
  return { format: isFloat ? 'float' : 'pcm', bits: fmt.bits, channels: fmt.ch, sampleRate: fmt.sr, frames, extensible: fmt.ext, channelMask: fmt.mask, data };
}
