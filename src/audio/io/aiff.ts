/**
 * AIFF / AIFF-C decoder (Governing Spec §13: AIFF must be supported; most
 * browsers' decodeAudioData does not read it).
 *
 * Supported: AIFF PCM 8/16/24/32-bit big-endian; AIFF-C with compression
 * NONE (big-endian PCM), sowt (little-endian PCM), fl32 / FL32 and fl64 / FL64
 * (big-endian float). Compressed AIFF-C (ima4, ulaw, alaw…) is reported as
 * unsupported rather than decoded wrongly.
 */

export interface DecodedPcm {
  sampleRate: number;
  channels: Float32Array[];
}

export class AiffError extends Error {}

export function isAiff(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 12) return false;
  const v = new DataView(bytes);
  const id = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  return id(0) === 'FORM' && (id(8) === 'AIFF' || id(8) === 'AIFC');
}

/** 80-bit IEEE 754 extended (big-endian) → number. */
function readExtended(v: DataView, o: number): number {
  const expon = v.getUint16(o) & 0x7fff;
  const sign = v.getUint16(o) & 0x8000 ? -1 : 1;
  const hi = v.getUint32(o + 2);
  const lo = v.getUint32(o + 6);
  if (expon === 0 && hi === 0 && lo === 0) return 0;
  if (expon === 0x7fff) return NaN;
  return sign * (hi * Math.pow(2, expon - 16383 - 31) + lo * Math.pow(2, expon - 16383 - 63));
}

export function decodeAiff(bytes: ArrayBuffer): DecodedPcm {
  if (!isAiff(bytes)) throw new AiffError('Not an AIFF file');
  const v = new DataView(bytes);
  const id = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  const aifc = id(8) === 'AIFC';
  let numCh = 0;
  let frames = 0;
  let bits = 0;
  let rate = 0;
  let comp = 'NONE';
  let dataStart = -1;
  let o = 12;
  while (o + 8 <= bytes.byteLength) {
    const ck = id(o);
    const size = v.getUint32(o + 4);
    const body = o + 8;
    if (ck === 'COMM') {
      numCh = v.getUint16(body);
      frames = v.getUint32(body + 2);
      bits = v.getUint16(body + 6);
      rate = readExtended(v, body + 8);
      if (aifc && size >= 22) comp = id(body + 18);
    } else if (ck === 'SSND') {
      const offset = v.getUint32(body);
      dataStart = body + 8 + offset;
    }
    o = body + size + (size & 1);
  }
  if (!numCh || !rate || dataStart < 0) throw new AiffError('AIFF file is missing its COMM or SSND chunk');
  const c = comp.toLowerCase();
  let kind: 'int-be' | 'int-le' | 'f32' | 'f64';
  if (c === 'none' || c === 'twos') kind = 'int-be';
  else if (c === 'sowt') kind = 'int-le';
  else if (c === 'fl32') kind = 'f32';
  else if (c === 'fl64') kind = 'f64';
  else throw new AiffError(`Compressed AIFF-C ("${comp}") is not supported; please convert to PCM AIFF or WAV`);
  if (kind === 'f32') bits = 32;
  if (kind === 'f64') bits = 64;
  const bps = Math.ceil(bits / 8);
  const avail = Math.floor((bytes.byteLength - dataStart) / (bps * numCh));
  frames = Math.min(frames, avail);
  const out = Array.from({ length: numCh }, () => new Float32Array(frames));
  const le = kind === 'int-le';
  const scale = 1 / Math.pow(2, bps * 8 - 1);
  let p = dataStart;
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      let s: number;
      if (kind === 'f32') s = v.getFloat32(p);
      else if (kind === 'f64') s = v.getFloat64(p);
      else if (bps === 1) s = v.getInt8(p) * scale;
      else if (bps === 2) s = v.getInt16(p, le) * scale;
      else if (bps === 3) {
        const b0 = v.getUint8(p), b1 = v.getUint8(p + 1), b2 = v.getUint8(p + 2);
        let x = le ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
        if (x & 0x800000) x -= 0x1000000;
        s = x * scale;
      } else s = v.getInt32(p, le) * scale;
      out[ch]![i] = s;
      p += bps;
    }
  }
  return { sampleRate: rate, channels: out };
}

/** Reads a WAV file's sample rate from its fmt chunk (used to decode without resampling). */
export function wavSampleRate(bytes: ArrayBuffer): number | null {
  if (bytes.byteLength < 28) return null;
  const v = new DataView(bytes);
  const id = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (id(0) !== 'RIFF' || id(8) !== 'WAVE') return null;
  let o = 12;
  while (o + 8 <= bytes.byteLength) {
    const size = v.getUint32(o + 4, true);
    if (id(o) === 'fmt ' && o + 16 <= bytes.byteLength) return v.getUint32(o + 12, true);
    o += 8 + size + (size & 1);
  }
  return null;
}
