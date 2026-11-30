/** AIFF decoding, waveform peaks and the asset-binding command. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeAiff, isAiff, wavSampleRate } from '../../src/audio/io/aiff.ts';
import { computePeaks, peakRange } from '../../src/core/assets/peaks.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { insertModule, removeModule, setModuleAsset } from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import type { AssetRef } from '../../src/types/patch.ts';
import type { AssetId } from '../../src/types/common.ts';

/** 80-bit extended float for the COMM sample rate (integers only, which is all AIFF needs). */
function ext80(n: number): number[] {
  const e = Math.floor(Math.log2(n));
  const mant = n / Math.pow(2, e); // 1 ≤ mant < 2
  const hi = Math.floor(mant * 2 ** 31);
  const b = [((e + 16383) >> 8) & 0x7f, (e + 16383) & 0xff, (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff, 0, 0, 0, 0];
  return b;
}

function makeAiff(opts: { rate: number; channels: number; bits: number; frames: number; aifc?: string; sample: (i: number, ch: number) => number }): ArrayBuffer {
  const { rate, channels, bits, frames, aifc, sample } = opts;
  const bps = aifc === 'fl32' ? 4 : bits / 8;
  const comm: number[] = [];
  const u16 = (a: number[], v: number) => a.push((v >> 8) & 0xff, v & 0xff);
  const u32 = (a: number[], v: number) => a.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  u16(comm, channels);
  u32(comm, frames);
  u16(comm, aifc === 'fl32' ? 32 : bits);
  comm.push(...ext80(rate));
  if (aifc) comm.push(...[...aifc].map((c) => c.charCodeAt(0)), 0, 0);
  const data = new DataView(new ArrayBuffer(frames * channels * bps));
  let o = 0;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < channels; c++) {
      const x = sample(i, c);
      if (aifc === 'fl32') data.setFloat32(o, x);
      else if (bits === 16) data.setInt16(o, Math.round(x * 32767), aifc === 'sowt');
      else if (bits === 24) {
        const v = Math.round(x * 8388607) & 0xffffff;
        data.setUint8(o, v >> 16);
        data.setUint8(o + 1, (v >> 8) & 0xff);
        data.setUint8(o + 2, v & 0xff);
      }
      o += bps;
    }
  const chunks: number[] = [];
  const pushChunk = (id: string, body: number[] | Uint8Array) => {
    chunks.push(...[...id].map((c) => c.charCodeAt(0)));
    u32(chunks, body.length);
    chunks.push(...body);
    if (body.length & 1) chunks.push(0);
  };
  pushChunk('COMM', comm);
  const ssnd = [0, 0, 0, 0, 0, 0, 0, 0, ...new Uint8Array(data.buffer)];
  pushChunk('SSND', ssnd);
  const head = [...'FORM'].map((c) => c.charCodeAt(0));
  const form: number[] = [];
  u32(form, chunks.length + 4);
  return new Uint8Array([...head, ...form, ...[...(aifc ? 'AIFC' : 'AIFF')].map((c) => c.charCodeAt(0)), ...chunks]).buffer;
}

const wave = (i: number, ch: number) => (ch === 0 ? 1 : -1) * 0.5 * Math.sin(i / 7);

test('AIFF: 16-bit and 24-bit big-endian PCM, stereo, sample rate from the extended float', () => {
  for (const bits of [16, 24]) {
    const buf = makeAiff({ rate: 44100, channels: 2, bits, frames: 300, sample: wave });
    assert.ok(isAiff(buf));
    const d = decodeAiff(buf);
    assert.equal(d.sampleRate, 44100);
    assert.equal(d.channels.length, 2);
    assert.equal(d.channels[0]!.length, 300);
    for (let i = 0; i < 300; i++) {
      assert.ok(Math.abs(d.channels[0]![i]! - wave(i, 0)) < 1e-4);
      assert.ok(Math.abs(d.channels[1]![i]! - wave(i, 1)) < 1e-4);
    }
  }
});

test('AIFF-C: sowt (little-endian) and fl32; compressed formats are refused clearly', () => {
  for (const aifc of ['sowt', 'fl32']) {
    const d = decodeAiff(makeAiff({ rate: 48000, channels: 1, bits: 16, frames: 100, aifc, sample: wave }));
    assert.equal(d.sampleRate, 48000);
    for (let i = 0; i < 100; i++) assert.ok(Math.abs(d.channels[0]![i]! - wave(i, 0)) < 1e-4, aifc);
  }
  assert.throws(() => decodeAiff(makeAiff({ rate: 48000, channels: 1, bits: 16, frames: 10, aifc: 'ima4', sample: wave })), /not supported/);
  assert.equal(isAiff(new ArrayBuffer(4)), false);
});

test('WAV header: sample rate read from the fmt chunk', () => {
  const b = new ArrayBuffer(44);
  const v = new DataView(b);
  [...'RIFF'].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
  [...'WAVEfmt '].forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
  v.setUint32(16, 16, true);
  v.setUint32(24, 96000, true);
  assert.equal(wavSampleRate(b), 96000);
  assert.equal(wavSampleRate(new ArrayBuffer(10)), null);
});

test('Peaks: min/max per bucket, range queries for zoomed views', () => {
  const d = Float32Array.from({ length: 1000 }, (_, i) => (i === 500 ? 0.9 : i === 700 ? -0.8 : 0));
  const p = computePeaks([d], 100);
  assert.equal(p.buckets, 100);
  assert.ok(Math.abs(p.channels[0]![50 * 2 + 1]! - 0.9) < 1e-6);
  assert.ok(Math.abs(p.channels[0]![70 * 2]! + 0.8) < 1e-6);
  assert.deepEqual(peakRange(p, 0, 0, 0.4), [0, 0]);
  const [lo, hi] = peakRange(p, 0, 0.45, 0.75);
  assert.ok(Math.abs(lo + 0.8) < 1e-6 && Math.abs(hi - 0.9) < 1e-6);
  assert.equal(computePeaks([new Float32Array(10)], 2048).buckets, 10); // short files: one bucket per frame
});

const ref = (id: string): AssetRef => ({ id: id as AssetId, fileName: `${id}.wav`, mimeType: 'audio/wav', byteSize: 10, sampleRate: 48000, channels: 1, frames: 5, durationSec: 5 / 48000 });

test('setModuleAsset: binds, dedupes refs, prunes unused refs, survives save/load', () => {
  let { doc, id } = insertModule(defaultPatch(R), R, 'play');
  doc = setModuleAsset(doc, R, id, 'sample', ref('a1'));
  const r2 = insertModule(doc, R, 'play');
  doc = setModuleAsset(r2.doc, R, r2.id, 'sample', ref('a1'));
  assert.equal(doc.assets.length, 1);
  assert.equal(doc.graph.modules.find((m) => m.id === id)!.assets['sample']!.assetId, 'a1');
  doc = setModuleAsset(doc, R, id, 'sample', ref('b2'));
  assert.deepEqual(doc.assets.map((a) => a.id).sort(), ['a1', 'b2']);
  doc = removeModule(doc, R, r2.id);
  doc = setModuleAsset(doc, R, id, 'sample', ref('b2'));
  assert.deepEqual(doc.assets.map((a) => a.id), ['b2']);
  const back = parsePatch(serializePatch(doc), R).doc;
  assert.equal(back.assets[0]!.fileName, 'b2.wav');
  assert.equal(back.graph.modules.find((m) => m.id === id)!.assets['sample']!.fileName, 'b2.wav');
  assert.throws(() => setModuleAsset(doc, R, id, 'nope', ref('x')), /no asset slot/);
  doc = setModuleAsset(doc, R, id, 'sample', null);
  assert.equal(doc.assets.length, 0);
});
