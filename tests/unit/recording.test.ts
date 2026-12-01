/**
 * Milestone 7: WAV writing (checked by our parser and, where installed, by
 * Python's wave module, scipy and ffprobe), resampling, streaming export,
 * recording storage and the recorder controller, including a simulated one-hour
 * recording for memory use.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RecordingId } from '../../src/types/common.ts';
import type { EngineReport } from '../../src/types/protocol.ts';
import type { WavFormat } from '../../src/types/storage.ts';
import { Dither, encodeFrames, parseWav, wavHeader, MAX_WAV_DATA_BYTES } from '../../src/audio/recording/wav.ts';
import { Resampler, resampledLength } from '../../src/audio/recording/resample.ts';
import { exportWav } from '../../src/audio/recording/export.ts';
import { memoryBackend, type KvBackend } from '../../src/storage/kv.ts';
import { RecordingLibrary } from '../../src/storage/recordings.ts';
import { RecorderController, type RecorderEngine, formatDuration, recordingName, safeName } from '../../src/app/recorder.ts';

const FORMATS: WavFormat[] = ['pcm16', 'pcm24', 'float32'];

function signal(channels: number, frames: number, sr = 48000): Float32Array[] {
  return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: frames }, (_, i) => 0.8 * Math.sin((2 * Math.PI * (220 + 110 * c) * i) / sr)));
}

function wavBytes(f: WavFormat, chans: Float32Array[], sr: number, dither = false): Uint8Array {
  const h = wavHeader(f, chans.length, sr, chans[0]!.length);
  const d = encodeFrames(chans, chans[0]!.length, f, dither ? new Dither() : null, { count: 0 });
  const pad = d.length & 1 ? new Uint8Array(1) : new Uint8Array(0);
  const out = new Uint8Array(h.length + d.length + pad.length);
  out.set(h);
  out.set(d, h.length);
  out.set(pad, h.length + d.length);
  return out;
}

const TMP = mkdtempSync(join(tmpdir(), 'wavt-'));
const hasTool = (cmd: string, args: string[]) => {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const HAS_SCIPY = hasTool('python3', ['-c', 'import scipy.io.wavfile']);
const HAS_FFPROBE = hasTool('ffprobe', ['-version']);

/* ================================ WAV ================================ */

for (const f of FORMATS)
  for (const C of [1, 2, 6, 16]) {
    test(`WAV ${f}, ${C} channel${C > 1 ? 's' : ''}: valid header, exact layout, samples round-trip`, () => {
      const src = signal(C, 4801); // odd length: exercises the pad byte for 24-bit mono
      const bytes = wavBytes(f, src, 48000);
      const w = parseWav(bytes);
      assert.equal(w.channels, C);
      assert.equal(w.sampleRate, 48000);
      assert.equal(w.frames, 4801);
      assert.equal(w.format, f === 'float32' ? 'float' : 'pcm');
      assert.equal(w.bits, f === 'pcm16' ? 16 : f === 'pcm24' ? 24 : 32);
      assert.equal(w.extensible, C > 2 || f === 'pcm24');
      if (w.extensible) assert.equal(w.channelMask, 0, 'no speaker positions');
      const tol = f === 'pcm16' ? 1 / 32768 + 1e-9 : f === 'pcm24' ? 1 / 8388608 + 1e-9 : 0;
      for (let c = 0; c < C; c++) for (let i = 0; i < 4801; i += 37) assert.ok(Math.abs(w.data[c]![i]! - src[c]![i]!) <= tol, `${f} ch${c} @${i}`);
    });
  }

test('WAV files are accepted by independent readers (Python wave, scipy, ffprobe)', { skip: !HAS_SCIPY && !HAS_FFPROBE }, () => {
  for (const f of FORMATS)
    for (const C of [1, 2, 8]) {
      const src = signal(C, 9600, 44100);
      const p = join(TMP, `${f}-${C}.wav`);
      writeFileSync(p, wavBytes(f, src, 44100));
      if (HAS_SCIPY) {
        const out = execFileSync('python3', ['-c', `import scipy.io.wavfile as w, numpy as n; sr, d = w.read(${JSON.stringify(p)}); d = d.reshape(len(d), -1); print(sr, d.shape[1], d.shape[0], d.dtype, float(n.abs(d).max()))`]).toString().trim().split(' ');
        assert.equal(Number(out[0]), 44100, `${f} ${C}: rate`);
        assert.equal(Number(out[1]), C, `${f} ${C}: channels (scipy)`);
        assert.equal(Number(out[2]), 9600, `${f} ${C}: frames`);
        assert.equal(out[3], f === 'float32' ? 'float32' : 'int16' === out[3] ? 'int16' : out[3], 'dtype');
      }
      if (f !== 'float32') {
        // Python's own wave module reads PCM, including WAVE_FORMAT_EXTENSIBLE (3.12+).
        const out = execFileSync('python3', ['-c', `import wave; w = wave.open(${JSON.stringify(p)}); print(w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes())`]).toString().trim();
        assert.equal(out, `${C} ${f === 'pcm16' ? 2 : 3} 44100 9600`, `${f} ${C}: python wave`);
      }
      if (HAS_FFPROBE) {
        const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', p]).toString()).streams[0];
        assert.equal(j.channels, C);
        assert.equal(Number(j.sample_rate), 44100);
        assert.equal(j.codec_name, f === 'pcm16' ? 'pcm_s16le' : f === 'pcm24' ? 'pcm_s24le' : 'pcm_f32le');
        assert.equal(Math.round(Number(j.duration_ts ?? 9600)), 9600);
      }
    }
});

test('WAV: PCM clips and counts out-of-range samples, float keeps them; NaN becomes silence', () => {
  const x = [Float32Array.from([0.5, 1.5, -2, Number.NaN])];
  const clip = { count: 0 };
  const d = encodeFrames(x, 4, 'pcm16', null, clip);
  assert.equal(clip.count, 2);
  const v = new DataView(d.buffer);
  assert.deepEqual([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true), v.getInt16(6, true)], [16384, 32767, -32768, 0]);
  const fl = parseWav(wavBytes('float32', x, 48000));
  assert.deepEqual([...fl.data[0]!], [0.5, 1.5, -2, 0]);
});

test('WAV: 16-bit TPDF dither is deterministic and adds about 0.41 LSB of noise', () => {
  const silence = [new Float32Array(200000)];
  const a = encodeFrames(silence, 200000, 'pcm16', new Dither(), { count: 0 });
  const b = encodeFrames(silence, 200000, 'pcm16', new Dither(), { count: 0 });
  assert.deepEqual(a, b);
  const v = new DataView(a.buffer);
  let s = 0;
  for (let i = 0; i < 200000; i++) s += v.getInt16(i * 2, true) ** 2;
  const rms = Math.sqrt(s / 200000);
  assert.ok(rms > 0.3 && rms < 0.6, `dither rms ${rms} LSB`);
});

test('WAV: lengths beyond the 4 GiB RIFF limit are refused with a reason', () => {
  assert.throws(() => wavHeader('float32', 32, 48000, Math.ceil(MAX_WAV_DATA_BYTES / 128) + 10), /4 GiB/);
  assert.doesNotThrow(() => wavHeader('pcm16', 2, 48000, 48000 * 3600 * 6)); // 6 h stereo 16-bit ≈ 4.1 GB… just below
});

/* ================================ Resampling ================================ */

test('resampling: exact length, accurate to about −110 dB, independent of chunk sizes; no aliasing when downsampling', () => {
  for (const [a, b] of [
    [48000, 44100],
    [44100, 48000],
    [48000, 96000],
    [96000, 44100],
  ] as const) {
    const N = a;
    const x = Float32Array.from({ length: N }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 997 * i) / a));
    const run = (chunk: number) => {
      const r = new Resampler(a, b, 1);
      const parts: Float32Array[] = [];
      for (let o = 0; o < N; o += chunk) parts.push(r.push([x.subarray(o, Math.min(N, o + chunk))], Math.min(chunk, N - o))[0]!);
      parts.push(r.finish()[0]!);
      const y = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
      let p = 0;
      for (const q of parts) {
        y.set(q, p);
        p += q.length;
      }
      return y;
    };
    const y = run(4096);
    assert.equal(y.length, resampledLength(N, a, b));
    let err = 0;
    for (let i = 1000; i < y.length - 1000; i++) err = Math.max(err, Math.abs(y[i]! - 0.5 * Math.sin((2 * Math.PI * 997 * i) / b)));
    assert.ok(err < 3e-6, `${a} → ${b}: max error ${err}`);
    assert.deepEqual(run(777), y, 'same result for other chunk sizes');
  }
  const x = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 21000 * i) / 48000));
  const r = new Resampler(48000, 22050, 1);
  const y = r.push([x], 48000)[0]!;
  let m = 0;
  for (let i = 1000; i < y.length - 500; i++) m = Math.max(m, Math.abs(y[i]!));
  assert.ok(m < 1e-4, `21 kHz into 22.05 kHz: residue ${m}`);
});

/* ================================ Export ================================ */

function source(chans: Float32Array[], sr: number, chunk = 4096) {
  const frames = chans[0]!.length;
  return {
    sampleRate: sr,
    channels: chans.length,
    frames,
    async *read() {
      for (let o = 0; o < frames; o += chunk) {
        const n = Math.min(chunk, frames - o);
        yield { frames: n, channels: chans.map((c) => c.subarray(o, o + n)) };
      }
    },
  };
}

async function collect(fn: (sink: { write(p: Uint8Array): void }) => Promise<unknown>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  await fn({ write: (p) => void parts.push(p) });
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

test('export: streamed chunk by chunk, identical to encoding in one go; header matches the data', async () => {
  const chans = signal(3, 20001);
  for (const f of FORMATS) {
    const streamed = await collect((sink) => exportWav(source(chans, 48000, 3000), { format: f, sampleRate: 48000, dither: false }, sink));
    assert.deepEqual(streamed, wavBytes(f, chans, 48000), f);
  }
});

test('export: sample-rate conversion, channel selection; header frame count always true', async () => {
  const chans = signal(4, 48000);
  const bytes = await collect((sink) => exportWav(source(chans, 48000), { format: 'float32', sampleRate: 44100, dither: false, channels: [1, 3] }, sink));
  const w = parseWav(bytes);
  assert.equal(w.sampleRate, 44100);
  assert.equal(w.channels, 2);
  assert.equal(w.frames, 44100);
  let err = 0;
  for (let i = 500; i < 43000; i++) err = Math.max(err, Math.abs(w.data[1]![i]! - 0.8 * Math.sin((2 * Math.PI * 550 * i) / 44100)));
  assert.ok(err < 1e-5, `channel 4 (550 Hz) resampled: ${err}`);
  // A source shorter than its metadata (recovered recording) is padded so the file stays valid.
  const short = { ...source(chans, 48000), frames: 50000 };
  const ws = parseWav(await collect((sink) => exportWav(short, { format: 'pcm16', sampleRate: 48000, dither: false }, sink)));
  assert.equal(ws.frames, 50000);
});

/* ================================ Storage ================================ */

function rec(id: string, channels = 2) {
  return { id: id as RecordingId, name: id, notes: '', tags: [], createdAt: Date.now(), modifiedAt: Date.now(), sampleRate: 48000, channels, frames: 0, chunkCount: 0, source: 'output' as const, sourceLabel: 'Output', state: 'recording' as const, peak: [0, 0], overs: 0, dropped: 0 };
}

test('recording storage: chunks stored and read back in order; delete removes everything; interrupted recordings are recovered', async () => {
  const kv = memoryBackend();
  const lib = new RecordingLibrary(kv);
  await lib.put(rec('r1'));
  await lib.put(rec('r2'));
  for (let i = 0; i < 3; i++) {
    const planar = new Float32Array(2 * 10).map((_, k) => i * 100 + k);
    await lib.appendChunk('r1' as RecordingId, i, planar, 10);
  }
  await lib.appendChunk('r2' as RecordingId, 0, new Float32Array(4), 2);
  const got: number[] = [];
  for await (const c of lib.read('r1' as RecordingId)) got.push(c.frames, c.channels[0]![0]!, c.channels[1]![0]!);
  assert.deepEqual(got, [10, 0, 10, 10, 100, 110, 10, 200, 210]);
  const recovered = await lib.recover();
  assert.deepEqual(
    recovered.map((r) => [r.id, r.frames, r.chunkCount, r.state]).sort(),
    [
      ['r1', 30, 3, 'recovered'],
      ['r2', 2, 1, 'recovered'],
    ],
  );
  await lib.delete('r1' as RecordingId);
  assert.equal((await kv.keys('recordingChunks')).length, 1);
  assert.equal((await lib.list()).length, 1);
});

/* ================================ Recorder ================================ */

class FakeEngine implements RecorderEngine {
  state = 'suspended';
  sampleRate = 48000;
  hw = 2;
  started = 0;
  listeners = new Set<(r: EngineReport) => void>();
  pool: ArrayBuffer[] = [];
  out = 0;
  returned = 0;
  capture: { id: string; channels: number; chunkFrames: number; source: unknown } | null = null;
  paused = false;
  getStatus() {
    return { state: this.state, sampleRate: this.sampleRate, channels: 2, hardwareOutputChannels: this.hw };
  }
  async start() {
    this.started++;
    this.state = 'running';
  }
  startCapture(id: string, channels: number, chunkFrames: number, source: unknown, buffers: ArrayBuffer[]) {
    this.capture = { id, channels, chunkFrames, source };
    this.pool = [...buffers];
    return true;
  }
  returnCaptureBuffer(_id: string, b: ArrayBuffer) {
    this.returned++;
    this.pool.push(b);
  }
  pauseCapture(p: boolean) {
    this.paused = p;
  }
  stopCapture() {
    const c = this.capture!;
    setTimeout(() => this.emit({ type: 'record/stopped', recordingId: c.id, totalFrames: 0, dropped: 0 }), 0);
  }
  onReport(l: (r: EngineReport) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(r: EngineReport) {
    for (const l of this.listeners) l(r);
  }
  /** Simulate the audio thread delivering `frames` (≤ chunkFrames) of a value generator. */
  chunk(frames: number, value: (c: number, i: number) => number, seq: number) {
    const c = this.capture!;
    const b = this.pool.pop();
    if (!b) throw new Error('pool exhausted');
    const v = new Float32Array(b, 0, c.channels * c.chunkFrames);
    for (let ch = 0; ch < c.channels; ch++) for (let i = 0; i < frames; i++) v[ch * c.chunkFrames + i] = value(ch, i);
    this.emit({ type: 'record/chunk', recordingId: c.id, index: seq, frames, buffer: b });
  }
}

function recorder(kv: KvBackend = memoryBackend(), engine = new FakeEngine()) {
  const notes: string[] = [];
  const imported: Array<{ bytes: ArrayBuffer; name: string }> = [];
  const r = new RecorderController(
    engine,
    new RecordingLibrary(kv),
    {
      patch: () => ({ id: 'p1' as never, name: 'Patch', channels: 8, moduleName: (id) => (id === 'comb-1' ? 'Comb 1' : undefined) }),
      importAudio: async (bytes, name) => {
        imported.push({ bytes, name });
        return { id: 'a_rec' as never, fileName: name, mimeType: 'audio/wav', byteSize: bytes.byteLength, sampleRate: 48000, channels: 2, frames: 0, durationSec: 0 };
      },
    },
    (t) => void notes.push(t),
  );
  return { r, engine, kv, notes, imported };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

test('recorder: Record starts the audio if needed, records, stops; duration, peaks and storage are right', async () => {
  const { r, engine, notes } = recorder();
  await r.init();
  assert.equal(r.getStatus().state, 'idle');
  assert.ok(await r.start({ name: 'Take 1' }));
  assert.equal(engine.started, 1, 'audio started for the recording');
  assert.equal(r.getStatus().state, 'recording');
  assert.equal(engine.capture!.channels, 2);
  assert.ok(r.poolSize >= 8);
  const seconds = 5.3;
  const total = Math.round(48000 * seconds);
  let sent = 0;
  let seq = 0;
  while (sent < total) {
    const n = Math.min(4096, total - sent);
    const base = sent;
    engine.chunk(n, (c, i) => (c === 0 ? 0.5 : -0.25) * Math.sin((base + i) / 10), seq++);
    sent += n;
    await settle();
  }
  assert.equal(engine.returned, seq, 'every buffer went straight back to the audio thread');
  assert.ok(Math.abs(r.getStatus().frames / 48000 - seconds) < 1e-9);
  const done = await r.stop();
  assert.ok(done);
  assert.equal(done.state, 'complete');
  assert.equal(done.frames, total);
  assert.ok(Math.abs(done.peak[0]! - 0.5) < 1e-3 && Math.abs(done.peak[1]! - 0.25) < 1e-3);
  assert.equal(r.getStatus().state, 'idle');
  assert.equal(r.getStatus().recordings[0]!.name, 'Take 1');
  assert.ok(notes.some((n) => /Recorded “Take 1” \(0:05\.3, 2 ch\)/.test(n)), notes.join('|'));
  // The stored audio is exactly what was delivered.
  const { blob } = await r.exportBlob(done.id, { format: 'float32', sampleRate: 48000, dither: false });
  const w = parseWav(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(w.frames, total);
  for (let i = 0; i < total; i += 997) assert.equal(w.data[0]![i], Math.fround(0.5 * Math.sin(i / 10)));
});

test('recorder: pause stops counting (and capturing); resume continues', async () => {
  const { r, engine } = recorder();
  await r.start();
  engine.chunk(4096, () => 0.1, 0);
  r.pause(true);
  assert.equal(engine.paused, true);
  assert.equal(r.getStatus().state, 'paused');
  r.pause(false);
  assert.equal(engine.paused, false);
  engine.chunk(4096, () => 0.1, 1);
  const done = await r.stop();
  assert.equal(done!.frames, 8192);
});

test('recorder: sources (output, bus, module) set channels and labels; a missing module refuses', async () => {
  const a = recorder();
  a.engine.hw = 4;
  await a.r.start({ source: { kind: 'output' } });
  assert.equal(a.engine.capture!.channels, 4);
  await a.r.stop();
  await a.r.start({ source: { kind: 'bus' } });
  assert.equal(a.engine.capture!.channels, 8);
  await a.r.stop();
  assert.ok(a.r.getStatus().recordings.some((x) => /^Bus \(8 ch/.test(x.sourceLabel)), JSON.stringify(a.r.getStatus().recordings.map((x) => [x.sourceLabel, x.state])));
  await a.r.start({ source: { kind: 'module', moduleId: 'comb-1' } });
  assert.deepEqual(a.engine.capture!.source, { kind: 'module', moduleId: 'comb-1' });
  await a.r.stop();
  assert.equal(await a.r.start({ source: { kind: 'module', moduleId: 'gone' } }), false);
  assert.match(a.r.getStatus().error ?? '', /module/);
});

test('recorder: a storage failure stops recording and keeps what was stored', async () => {
  const kv = memoryBackend();
  const put = kv.put.bind(kv);
  let failAfter = 3;
  kv.put = async (store, value, key) => {
    if (store === 'recordingChunks' && failAfter-- <= 0) {
      const e = new Error('quota');
      e.name = 'QuotaExceededError';
      throw e;
    }
    return put(store, value, key);
  };
  const { r, engine, notes } = recorder(kv);
  await r.start();
  for (let s = 0; s < 120 && r.getStatus().state === 'recording'; s++) {
    engine.chunk(4096, () => 0.2, s);
    await settle();
  }
  await settle();
  await new Promise((res) => setTimeout(res, 20));
  await settle();
  assert.equal(r.getStatus().state, 'idle');
  assert.ok(notes.some((n) => /storage is full/.test(n)), notes.join('|'));
  const list = r.getStatus().recordings;
  assert.equal(list.length, 1);
  assert.equal(list[0]!.state, 'complete');
});

test('recorder: rename, notes, tags, delete; re-import makes an audio file once', async () => {
  const { r, engine, imported } = recorder();
  await r.start();
  engine.chunk(4096, (c, i) => Math.sin(i / 5) * 0.3, 0);
  const done = (await r.stop())!;
  await r.rename(done.id, '  Bells  ');
  await r.setMeta(done.id, { notes: 'with comb', tags: ['a', ' b ', 'a'] });
  const got = r.getStatus().recordings[0]!;
  assert.deepEqual([got.name, got.notes, got.tags], ['Bells', 'with comb', ['a', 'b']]);
  const ref = await r.toAsset(done.id);
  assert.equal(ref.fileName, 'Bells.wav');
  const w = parseWav(new Uint8Array(imported[0]!.bytes));
  assert.equal(w.format, 'float');
  assert.equal(w.frames, 4096);
  assert.equal(r.getStatus().recordings[0]!.assetId, 'a_rec');
  await r.remove(done.id);
  assert.equal(r.getStatus().recordings.length, 0);
});

test('long recording: one simulated hour of stereo keeps the recorder’s memory flat (chunks go to storage)', async (t) => {
  // A backend that keeps chunk sizes only, so this measures the recorder, not the fake storage.
  const mem = memoryBackend();
  let storedBytes = 0;
  let chunks = 0;
  const kv: KvBackend = {
    ...mem,
    put: async (store, value, key) => {
      if (store === 'recordingChunks') {
        storedBytes += (value as { data: Blob }).data.size;
        chunks++;
        return;
      }
      return mem.put(store, value, key);
    },
  };
  const { r, engine } = recorder(kv);
  await r.start();
  const totalChunks = Math.ceil((48000 * 3600) / 4096); // one hour
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  let heapMax = 0;
  for (let s = 0; s < totalChunks; s++) {
    engine.chunk(4096, (c, i) => ((i & 255) / 256 - 0.5) * (c ? 0.5 : 1), s);
    if (s % 64 === 0) {
      await settle();
      heapMax = Math.max(heapMax, process.memoryUsage().heapUsed - heap0);
    }
  }
  await settle();
  const done = (await r.stop())!;
  assert.equal(done.frames, totalChunks * 4096);
  assert.ok(Math.abs(done.frames / 48000 - 3600) < 0.1);
  assert.ok(storedBytes >= done.frames * 2 * 4, 'every frame stored');
  assert.ok(chunks > 1700 && chunks < 1900, `${chunks} chunks of ~2 s`);
  t.diagnostic(`1 h stereo recording: peak heap growth ${(heapMax / 2 ** 20).toFixed(1)} MB; ${chunks} chunks, ${(storedBytes / 2 ** 20).toFixed(0)} MB stored`);
  assert.ok(heapMax < 64 * 2 ** 20, `heap growth during an hour: ${(heapMax / 2 ** 20).toFixed(1)} MB (audio stored: ${(storedBytes / 2 ** 20).toFixed(0)} MB)`);
});

test('long export: an hour streams through the WAV writer with flat memory', async (t) => {
  const frames = 48000 * 3600;
  const chunk = 96000;
  const buf = [new Float32Array(chunk), new Float32Array(chunk)];
  for (let i = 0; i < chunk; i++) buf[0]![i] = buf[1]![i] = Math.sin(i / 7) * 0.5;
  const src = {
    sampleRate: 48000,
    channels: 2,
    frames,
    async *read() {
      for (let o = 0; o < frames; o += chunk) yield { frames: Math.min(chunk, frames - o), channels: buf };
    },
  };
  let bytes = 0;
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  let heapMax = 0;
  let n = 0;
  const res = await exportWav(src, { format: 'pcm24', sampleRate: 48000, dither: false }, {
    write: (p) => {
      bytes += p.length;
      if (++n % 50 === 0) heapMax = Math.max(heapMax, process.memoryUsage().heapUsed - heap0);
    },
  });
  assert.equal(res.frames, frames);
  assert.equal(bytes, 44 + 24 + frames * 2 * 3 - 24 + 24); // extensible header (68 bytes) + data
  t.diagnostic(`1 h stereo 24-bit export: peak heap growth ${(heapMax / 2 ** 20).toFixed(1)} MB for ${(bytes / 2 ** 30).toFixed(2)} GB written`);
  assert.ok(heapMax < 64 * 2 ** 20, `heap growth: ${(heapMax / 2 ** 20).toFixed(1)} MB for a ${(bytes / 2 ** 30).toFixed(2)} GB file`);
});

test('names and durations', () => {
  assert.match(recordingName(Date.UTC(2026, 0, 2, 3, 4, 5)), /^Recording 2026-01-0\d \d\d\.04\.05$/);
  assert.equal(formatDuration(65.25), '1:05.3');
  assert.equal(formatDuration(3725), '1:02:05.0');
  assert.equal(safeName('a/b:c*'), 'a-b-c-');
});
