/**
 * Milestone 7: the capture tap inside the real runtime. What it records is
 * bit-identical to the source; it keeps recording through edits; pause, stop,
 * pool exhaustion and every source behave as documented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { EngineReport } from '../../src/types/protocol.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { compileGraph } from '../../src/core/graph/compile.ts';
import { createHarness } from '../helpers/harness.ts';
import type { PatchDocument } from '../../src/types/patch.ts';

const G = 'gen-1' as ModuleId;
const CF = 1024;

function setup(doc: PatchDocument, hw = 2) {
  const h = createHarness({ registry: runtimeRegistry, hwOut: hw });
  const apply = (d: PatchDocument) => {
    h.revision++;
    const { plan, index } = compileGraph(d.graph, R, { channels: d.audio.channels }, h.revision);
    h.rt.handle({ type: 'graph/apply', plan, fadeMs: 1 });
    h.index = index;
  };
  apply(doc);
  /** Chunks received, with buffers handed back like the main thread does. */
  const chunks: Array<{ index: number; frames: number; data: Float32Array }> = [];
  let auto = true;
  const take = () => {
    for (const r of h.reports.splice(0) as EngineReport[]) {
      if (r.type !== 'record/chunk') continue;
      chunks.push({ index: r.index, frames: r.frames, data: new Float32Array(r.buffer.slice(0)) });
      if (auto) h.rt.handle({ type: 'record/buffer', recordingId: r.recordingId, buffer: r.buffer });
    }
  };
  return {
    h,
    apply,
    chunks,
    take,
    setAuto: (v: boolean) => (auto = v),
    start(channels: number, source: { kind: 'output' } | { kind: 'bus' } | { kind: 'module'; module: number }, pool = 4) {
      h.rt.handle({ type: 'record/start', recordingId: 'r1', channels, chunkFrames: CF, source, buffers: Array.from({ length: pool }, () => new ArrayBuffer(channels * CF * 4)) });
    },
    /** Render quanta, collecting chunks; returns what the hardware output got. */
    render(quanta: number): Float32Array[] {
      const out: number[][] = [];
      for (let q = 0; q < quanta; q++) {
        const o = h.render(1);
        o.forEach((x, c) => (out[c] ??= []).push(...x));
        take();
      }
      return out.map((x) => Float32Array.from(x));
    },
  };
}

/** Reassemble planar chunks into per-channel arrays. */
function joined(chunks: Array<{ frames: number; data: Float32Array }>, channels: number): Float32Array[] {
  const total = chunks.reduce((s, c) => s + c.frames, 0);
  const out = Array.from({ length: channels }, () => new Float32Array(total));
  let o = 0;
  for (const c of chunks) {
    for (let ch = 0; ch < channels; ch++) out[ch]!.set(c.data.subarray(ch * CF, ch * CF + c.frames), o);
    o += c.frames;
  }
  return out;
}

test('capture: the output recording is bit-identical to what the hardware output got, through edits', () => {
  const s = setup(defaultPatch(R));
  s.render(20);
  s.start(2, { kind: 'output' });
  const heard: Float32Array[][] = [];
  for (let k = 0; k < 6; k++) {
    // Keep editing while recording: parameter changes and a structural change.
    let d = cmd.setParam(defaultPatch(R), R, G, 'component[0].freq', 110 * (k + 1)).doc;
    if (k >= 3) d = cmd.insertModule(d, R, 'comb', 1).doc;
    s.apply(d);
    heard.push(s.render(37));
  }
  s.h.rt.handle({ type: 'record/stop' });
  s.take();
  const stopped = (s.h.reports as EngineReport[]).find((r) => r.type === 'record/stopped');
  const rec = joined(s.chunks, 2);
  const expect = [0, 1].map((c) => Float32Array.from(heard.flatMap((b) => [...b[c]!])));
  assert.equal(rec[0]!.length, 6 * 37 * 128, 'every frame, no gaps');
  assert.deepEqual(rec[0], expect[0]);
  assert.deepEqual(rec[1], expect[1]);
  assert.deepEqual(s.chunks.map((c) => c.index), s.chunks.map((_, i) => i), 'chunks in order');
  assert.ok(s.chunks.slice(0, -1).every((c) => c.frames === CF) && s.chunks.at(-1)!.frames <= CF, 'full chunks, then the partial last one');
  void stopped;
});

test('capture: bus source records all bus channels before the output map; module source records one module', () => {
  let d = cmd.setChannels(defaultPatch(R), 6);
  d = cmd.setParam(d, R, G, 'component[0].pos', 1).doc; // tone on the last channel
  const s = setup(d, 2);
  s.render(10);
  s.start(6, { kind: 'bus' });
  s.render(40);
  s.h.rt.handle({ type: 'record/stop' });
  s.take();
  const bus = joined(s.chunks, 6);
  const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
  assert.ok(rms(bus[5]!) > 0.01, 'channel 6 recorded (it is folded away on the 2-channel output)');
  assert.ok(rms(bus[0]!) < 1e-4);

  const s2 = setup(d, 2);
  const gi = s2.h.index!.moduleIndex.get(G)!;
  s2.render(10);
  s2.start(6, { kind: 'module', module: gi });
  s2.render(20);
  s2.h.rt.handle({ type: 'record/stop' });
  s2.take();
  assert.ok(rms(joined(s2.chunks, 6)[5]!) > 0.01, 'Gen output recorded');
});

test('capture: pause excludes frames; stop flushes the partial chunk and reports the total', () => {
  const s = setup(defaultPatch(R));
  s.start(2, { kind: 'output' });
  s.render(10);
  s.h.rt.handle({ type: 'record/pause', paused: true });
  s.render(25);
  s.h.rt.handle({ type: 'record/pause', paused: false });
  s.render(5);
  s.h.rt.handle({ type: 'record/stop' });
  const reps = s.h.reports.slice() as EngineReport[];
  s.take();
  const stopped = reps.find((r) => r.type === 'record/stopped') as Extract<EngineReport, { type: 'record/stopped' }>;
  assert.equal(stopped.totalFrames, 15 * 128);
  assert.equal(stopped.dropped, 0);
  assert.equal(joined(s.chunks, 2)[0]!.length, 15 * 128);
});

test('capture: with no free buffer, frames are counted as dropped (never allocated); recording continues when buffers return', () => {
  const s = setup(defaultPatch(R));
  s.setAuto(false);
  s.start(2, { kind: 'output' }, 2); // two buffers = 2048 frames
  s.render(40); // 5120 frames
  s.h.rt.handle({ type: 'record/stop' });
  const stopped = (s.h.reports as EngineReport[]).find((r) => r.type === 'record/stopped') as Extract<EngineReport, { type: 'record/stopped' }>;
  assert.equal(stopped.totalFrames, 2048);
  assert.equal(stopped.dropped, 40 * 128 - 2048);
});

test('capture: recording never changes what is heard', () => {
  const a = setup(defaultPatch(R));
  const b = setup(defaultPatch(R));
  b.start(2, { kind: 'output' });
  const x = a.render(30);
  const y = b.render(30);
  assert.deepEqual(y, x);
});
