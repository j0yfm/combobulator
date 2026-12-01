/**
 * Streaming WAV export of a stored recording (M7): chunk by chunk → optional
 * sample-rate conversion → encode → write to a sink. The sink is either a
 * collector of Blob parts (download) or a writable file stream (File System
 * Access "Save as…", which never holds the file in memory).
 */
import type { WavFormat } from '../../types/storage.ts';
import { Dither, encodeFrames, wavHeader } from './wav.ts';
import { Resampler, resampledLength } from './resample.ts';

export interface ExportOptions {
  format: WavFormat;
  /** Output sample rate; the recording's own rate means no conversion. */
  sampleRate: number;
  /** TPDF dither (16-bit only). */
  dither: boolean;
  /** Export only these channels (0-based); default all. */
  channels?: number[];
}

export interface ExportSink {
  write(part: Uint8Array): Promise<void> | void;
}

export interface ExportResult {
  frames: number;
  channels: number;
  sampleRate: number;
  bytes: number;
  /** PCM samples clipped at full scale (0 for float). */
  clipped: number;
}

export async function exportWav(source: { sampleRate: number; channels: number; frames: number; read(): AsyncIterable<{ frames: number; channels: Float32Array[] }> }, opts: ExportOptions, sink: ExportSink, onProgress?: (done: number) => void): Promise<ExportResult> {
  const pick = opts.channels && opts.channels.length ? opts.channels.filter((c) => c >= 0 && c < source.channels) : Array.from({ length: source.channels }, (_, i) => i);
  if (!pick.length) throw new Error('No channels selected');
  const C = pick.length;
  const outRate = opts.sampleRate > 0 ? Math.round(opts.sampleRate) : source.sampleRate;
  const convert = outRate !== source.sampleRate;
  const outFrames = convert ? resampledLength(source.frames, source.sampleRate, outRate) : source.frames;
  const header = wavHeader(opts.format, C, outRate, outFrames);
  let bytes = header.length;
  await sink.write(header);
  const rs = convert ? new Resampler(source.sampleRate, outRate, C) : null;
  const dither = opts.format === 'pcm16' && opts.dither ? new Dither() : null;
  const clip = { count: 0 };
  let written = 0;
  let readFrames = 0;
  const emit = async (chans: Float32Array[], n: number) => {
    const take = Math.min(n, outFrames - written); // never exceed the header's frame count
    if (take <= 0) return;
    const part = encodeFrames(chans, take, opts.format, dither, clip);
    bytes += part.length;
    written += take;
    await sink.write(part);
  };
  for await (const ch of source.read()) {
    const sel = pick.map((c) => ch.channels[c]!);
    readFrames += ch.frames;
    if (rs) {
      const out = rs.push(sel, ch.frames);
      await emit(out, out[0]!.length);
    } else await emit(sel, ch.frames);
    onProgress?.(Math.min(1, readFrames / Math.max(1, source.frames)));
  }
  if (rs) {
    const tail = rs.finish();
    await emit(tail, tail[0]!.length);
  }
  if (written < outFrames) {
    // Fewer frames than the metadata promised (e.g. a recovered recording): pad with silence so the header stays true.
    const pad = Array.from({ length: C }, () => new Float32Array(Math.min(65536, outFrames - written)));
    while (written < outFrames) await emit(pad, Math.min(pad[0]!.length, outFrames - written));
  }
  if ((bytes - header.length) & 1) {
    await sink.write(new Uint8Array(1)); // RIFF pad byte
    bytes++;
  }
  return { frames: written, channels: C, sampleRate: outRate, bytes, clipped: clip.count };
}
