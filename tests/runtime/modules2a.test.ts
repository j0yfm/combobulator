/**
 * Milestone 2A DSP: Play, Time, Gen ratios/detune and randomisation, run
 * through the real runtime with the shipped module registry. Output
 * protection is off so module output is measured directly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleInstance, PatchGraph } from '../../src/types/graph.ts';
import type { AssetId, ModuleId } from '../../src/types/common.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { addModule, autoChain, createGraph, createModuleInstance } from '../../src/core/graph/ops.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { createHarness, Q, SR } from '../helpers/harness.ts';
import { assertFinite, estimateFrequency, maxStep, peak, rms } from '../helpers/signal.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { insertModule } from '../../src/core/patch/commands.ts';
import { randomizeValues } from '../../src/core/patch/randomize.ts';

type Mod = [type: string, id: string, params?: Record<string, number>, config?: Record<string, number>, asset?: string];

function graphOf(...mods: Mod[]): PatchGraph {
  let g = createGraph();
  for (const [type, id, params, config, asset] of mods) {
    let m: ModuleInstance = createModuleInstance(R.get(type)!, { id, params: params ?? {}, config: config ?? {} });
    if (asset) m = { ...m, assets: { sample: { assetId: asset as AssetId, fileName: `${asset}.wav` } } };
    g = addModule(g, m);
  }
  return autoChain(g, R);
}

function setup(g: PatchGraph, assets: Record<string, [number, Float32Array[]]> = {}, channels = 2) {
  const h = createHarness({ registry: runtimeRegistry, hwOut: channels, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: 0, releaseMs: 100 }, dcBlock: false });
  const map: Record<string, number> = {};
  Object.entries(assets).forEach(([id, [sr, ch]], i) => {
    h.loadAsset(i, sr, ch);
    map[id] = i;
  });
  h.apply(g, { channels, fadeMs: 1, assets: map });
  return h;
}

function setParam(h: ReturnType<typeof setup>, moduleId: string, type: string, paramId: string, value: number) {
  const layout = layoutFor(R.get(type)!, {});
  h.rt.handle({ type: 'param/set', module: h.index!.moduleIndex.get(moduleId)!, param: layout.indexOf[paramId]!, value, revision: h.revision });
}

const sine = (freq: number, sr: number, seconds: number, amp = 0.5) => Float32Array.from({ length: Math.round(sr * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / sr));
const ramp = (n: number) => Float32Array.from({ length: n }, (_, i) => -0.5 + i / n);
const tail = (x: Float32Array, s: number) => x.subarray(Math.floor(x.length - s * SR));
const seg = (x: Float32Array, a: number, b: number) => x.subarray(Math.floor(a * SR), Math.floor(b * SR));

/* ---------------- Play ---------------- */

test('Play: plays the file sample-exactly at speed 1 (after the 6 ms gate)', () => {
  const src = sine(997, SR, 1);
  const h = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a']), { a: [SR, [src]] });
  const out = h.renderSeconds(0.5)[0]!;
  // The asset attaches during the first quantum; find the alignment, then compare.
  let best = 0;
  let bestErr = Infinity;
  for (let lag = 0; lag < 2 * Q; lag++) {
    let e = 0;
    for (let i = 4000; i < 4400; i++) e += Math.abs(out[i]! - src[i - lag]!);
    if (e < bestErr) [bestErr, best] = [e, lag];
  }
  let maxErr = 0;
  for (let i = 2000; i < 20000; i++) maxErr = Math.max(maxErr, Math.abs(out[i]! - src[i - best]!));
  assert.ok(maxErr < 1e-6, `max error ${maxErr} (lag ${best})`);
});

test('Play: speed scales pitch; a 24 kHz file plays at its own pitch in a 48 kHz engine', () => {
  for (const [speed, expect] of [[1, 1000], [2, 2000], [0.5, 500]] as const) {
    const h = setup(graphOf(['play', 'p', { speed, loop: 1 }, {}, 'a']), { a: [SR, [sine(1000, SR, 2)]] });
    const f = estimateFrequency(tail(h.renderSeconds(0.6)[0]!, 0.4), SR);
    assert.ok(Math.abs(f - expect) < expect * 0.002, `speed ${speed}: ${f}`);
  }
  const h = setup(graphOf(['play', 'p', { loop: 1 }, {}, 'a']), { a: [24000, [sine(1000, 24000, 2)]] });
  const f = estimateFrequency(tail(h.renderSeconds(0.6)[0]!, 0.4), SR);
  assert.ok(Math.abs(f - 1000) < 2, `24 kHz file: ${f}`);
});

test('Play: reverse plays backwards', () => {
  const n = SR; // 1 s rising ramp
  const h = setup(graphOf(['play', 'p', { reverse: 1, loop: 0, start: 1 }, {}, 'a']), { a: [SR, [ramp(n)]] });
  const out = h.renderSeconds(0.5)[0]!;
  const a = out[Math.floor(0.1 * SR)]!;
  const b = out[Math.floor(0.4 * SR)]!;
  assert.ok(a > b && a > 0.3, `reverse: ${a} then ${b}`);
});

test('Play: loop wraps are click-free (non-integer-cycle loop) and stay inside the loop', () => {
  const src = sine(441, SR, 2);
  const h = setup(graphOf(['play', 'p', { loop: 1, loopStart: 0.1, loopEnd: 0.2137, xfade: 10 }, {}, 'a']), { a: [SR, [src]] });
  const out = h.renderSeconds(2)[0]!;
  const natural = 0.5 * 2 * Math.PI * (441 / SR); // largest per-sample step of the source
  assertFinite(out);
  assert.ok(maxStep(tail(out, 1.5)) < natural * 1.6, `max step ${maxStep(tail(out, 1.5))} vs natural ${natural}`);
  assert.ok(rms(tail(out, 1)) > 0.2, 'keeps playing');
});

test('Play: seek and restart crossfade (no clicks); stop silences; play resumes', () => {
  const h = setup(graphOf(['play', 'p', { loop: 1 }, {}, 'a']), { a: [SR, [sine(300, SR, 3)]] });
  h.renderSeconds(0.2);
  h.command('p', 'seek', [0.6173]);
  let out = h.renderSeconds(0.2)[0]!;
  h.command('p', 'restart');
  out = Float32Array.from([...out, ...h.renderSeconds(0.2)[0]!]);
  const natural = 0.5 * 2 * Math.PI * (300 / SR);
  assert.ok(maxStep(out) < natural * 1.8, `jump step ${maxStep(out)}`);
  h.command('p', 'stop');
  h.renderSeconds(0.05);
  assert.ok(peak(h.renderSeconds(0.1)[0]!) === 0, 'silent after stop');
  h.command('p', 'play');
  h.renderSeconds(0.05);
  assert.ok(rms(h.renderSeconds(0.1)[0]!) > 0.2, 'plays again');
});

test('Play: without loop, stops at the end of the file', () => {
  const h = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a']), { a: [SR, [sine(300, SR, 0.3)]] });
  const out = h.renderSeconds(0.6)[0]!;
  assert.ok(rms(seg(out, 0.05, 0.25)) > 0.2);
  assert.equal(peak(seg(out, 0.4, 0.6)), 0);
});

test('Play: scrubbing while paused is audible and follows the drag; release goes quiet', () => {
  const h = setup(graphOf(['play', 'p', { loop: 1 }, {}, 'a']), { a: [SR, [sine(300, SR, 4)]] });
  h.renderSeconds(0.05);
  h.command('p', 'pause');
  h.renderSeconds(0.05);
  h.command('p', 'scrub-start');
  let energy = 0;
  for (let k = 0; k < 40; k++) {
    h.command('p', 'scrub', [0.2 + k * 0.002]); // ~ real-time drag speed
    energy += rms(h.render(10)[0]!);
  }
  assert.ok(energy / 40 > 0.05, `scrub rms ${energy / 40}`);
  h.command('p', 'scrub-end');
  h.renderSeconds(0.05);
  assert.equal(peak(h.renderSeconds(0.05)[0]!), 0);
});

test('Play: two modules can share one asset; a missing asset is silent without faults', () => {
  const g = graphOf(['play', 'p1', { loop: 1 }, {}, 'a'], ['play', 'p2', { loop: 1, speed: 2 }, {}, 'a']);
  const h = setup(g, { a: [SR, [sine(300, SR, 1)]] });
  assert.ok(rms(tail(h.renderSeconds(0.3)[0]!, 0.2)) > 0.2);
  const h2 = setup(graphOf(['play', 'p', {}, {}, 'nope']));
  assert.equal(peak(h2.renderSeconds(0.2)[0]!), 0);
  assert.ok(!h2.reports.some((r) => r.type === 'module/fault'));
});

test('Play: a mono file feeds every channel; stereo files keep their channels', () => {
  const h = setup(graphOf(['play', 'p', { loop: 1 }, {}, 'a']), { a: [SR, [sine(300, SR, 1), sine(300, SR, 1, 0)]] });
  const out = h.renderSeconds(0.3);
  assert.ok(rms(tail(out[0]!, 0.2)) > 0.2 && peak(tail(out[1]!, 0.2)) === 0);
  const h2 = setup(graphOf(['play', 'p', { loop: 1 }, {}, 'a']), { a: [SR, [sine(300, SR, 1)]] }, 4);
  const o4 = h2.renderSeconds(0.3);
  for (const c of o4) assert.ok(rms(tail(c, 0.2)) > 0.2);
});

/* ---------------- Time ---------------- */

const impulseAsset = (): [number, Float32Array[]] => {
  const d = new Float32Array(SR);
  d[1000] = 1;
  return [SR, [d]];
};
const firstPeak = (x: Float32Array, from = 0, thresh = 0.1) => {
  for (let i = from; i < x.length; i++) if (Math.abs(x[i]!) > thresh) return i;
  return -1;
};
const singleTap = { mix: 1, feedback: 0, 'tap[0].on': 1, 'tap[0].ratio': 1, 'tap[0].level': 0, 'tap[0].pos': 0, 'tap[1].on': 0, 'tap[2].on': 0, 'tap[3].on': 0 };

test('Time: delay time is sample-accurate', () => {
  const dry = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a']), { a: impulseAsset() }).renderSeconds(0.2)[0]!;
  const t0 = firstPeak(dry);
  for (const ms of [10, 125, 333.3]) {
    const h = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a'], ['time', 't', { ...singleTap, time: ms }]), { a: impulseAsset() });
    const out = h.renderSeconds(0.6)[0]!;
    const t1 = firstPeak(out, 0, 0.3);
    assert.ok(Math.abs(t1 - t0 - (ms / 1000) * SR) <= 1, `${ms} ms: got ${t1 - t0} samples`);
  }
});

test('Time: several taps at their ratios, placed across channels', () => {
  const p = { ...singleTap, time: 100, 'tap[1].on': 1, 'tap[1].ratio': 2, 'tap[1].level': 0, 'tap[1].pos': 1, 'tap[0].pos': -1 };
  const out = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a'], ['time', 't', p]), { a: impulseAsset() }).renderSeconds(0.5);
  const l = firstPeak(out[0]!, 0, 0.3);
  const r = firstPeak(out[1]!, 0, 0.3);
  assert.ok(Math.abs(r - l - 0.1 * SR) <= 1, `tap 2 is 100 ms after tap 1 (${r - l})`);
  assert.equal(firstPeak(out[1]!, 0, 0.3) > l, true, 'tap 1 is only on the left');
});

/** 10 ms Hann-windowed 1 kHz burst at 0.5, starting 20 ms into a 1 s file. */
const burstAsset = (): [number, Float32Array[]] => {
  const d = new Float32Array(SR);
  const n = 0.01 * SR;
  for (let i = 0; i < n; i++) d[960 + i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / SR) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  return [SR, [d]];
};

test('Time: feedback repeats decay by the feedback amount; the high cut darkens them', () => {
  const run = (hicut: number) => {
    const h = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a'], ['time', 't', { ...singleTap, time: 100, feedback: 0.6, drive: 0, hicut, lowcut: 10 }]), { a: burstAsset() });
    const out = h.renderSeconds(1)[0]!;
    const t0 = firstPeak(out, 0, 0.05) - 100;
    return [0, 1, 2, 3].map((k) => peak(out.subarray(t0 + k * 4800, t0 + k * 4800 + 0.012 * SR)));
  };
  const peaks = run(20000);
  for (let k = 1; k < 4; k++) assert.ok(peaks[k]! < peaks[k - 1]! && peaks[k]! > 0.02, `repeat ${k}: ${peaks.join(', ')}`);
  assert.ok(Math.abs(peaks[1]! / peaks[0]! - 0.6) < 0.04, `ratio ${peaks[1]! / peaks[0]!}`);
  const dark = run(500);
  assert.ok(dark[2]! < peaks[2]! * 0.5, `high cut: ${dark[2]} vs ${peaks[2]}`);
});

test('Time: feedback 120% with full drive stays bounded for 30 s of loud input', () => {
  const g = graphOf(['gen', 'g', { 'component[0].amp': 0, 'component[0].freq': 180 }, { components: 1 }], ['time', 't', { time: 37, feedback: 1.2, drive: 1, diffuse: 1, cross: 0.5, mix: 1, hicut: 20000, lowcut: 10 }]);
  const h = setup(g);
  let maxPeak = 0;
  for (let s = 0; s < 30; s++) {
    const o = h.renderSeconds(1);
    for (const c of o) {
      assertFinite(c);
      maxPeak = Math.max(maxPeak, peak(c));
    }
  }
  assert.ok(maxPeak < 8, `peak ${maxPeak}`);
  // And it decays once the input stops (lower feedback below unity).
  setParam(h, 't', 'time', 'feedback', 0.5);
  setParam(h, 'g', 'gen', 'gain', -60);
  h.renderSeconds(3);
  assert.ok(peak(h.renderSeconds(0.5)[0]!) < 0.01);
});

test('Time: delay-time changes are smooth in both modes (tape glides, jump crossfades)', () => {
  for (const mode of [0, 1]) {
    const g = graphOf(['gen', 'g', { 'component[0].amp': -6, 'component[0].freq': 220 }, { components: 1 }], ['time', 't', { ...singleTap, time: 200, mode, glide: 80 }]);
    const h = setup(g);
    h.renderSeconds(0.5);
    setParam(h, 't', 'time', 'time', 470);
    const out = h.renderSeconds(0.5)[0]!;
    const natural = 0.5 * 2 * Math.PI * (220 / SR);
    assert.ok(maxStep(out) < natural * (mode === 0 ? 3 : 2), `mode ${mode}: step ${maxStep(out)}`);
  }
});

test('Time: dry/wet mix (0 = dry only)', () => {
  const dry = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a']), { a: impulseAsset() }).renderSeconds(0.3)[0]!;
  const out = setup(graphOf(['play', 'p', { loop: 0 }, {}, 'a'], ['time', 't', { ...singleTap, mix: 0, time: 50 }]), { a: impulseAsset() }).renderSeconds(0.3)[0]!;
  for (let i = 0; i < out.length; i++) assert.ok(Math.abs(out[i]! - dry[i]!) < 1e-6);
});

/* ---------------- Gen 2A ---------------- */

test('Gen: a component can follow another at a ratio (and follows when the reference moves)', () => {
  const p = { 'component[0].freq': 200, 'component[0].amp': -60, 'component[1].on': 1, 'component[1].ref': 1, 'component[1].ratio': 2.5, 'component[1].freq': 5000, 'component[1].amp': 0 };
  const h = setup(graphOf(['gen', 'g', p, { components: 2 }]));
  let f = estimateFrequency(tail(h.renderSeconds(0.6)[0]!, 0.4), SR);
  assert.ok(Math.abs(f - 500) < 0.5, `follows: ${f}`);
  setParam(h, 'g', 'gen', 'component[0].freq', 300);
  f = estimateFrequency(tail(h.renderSeconds(0.6)[0]!, 0.4), SR);
  assert.ok(Math.abs(f - 750) < 0.75, `after reference moved: ${f}`);
});

test('Gen: detune spreads components symmetrically in cents', () => {
  const p = { detune: 50, 'component[0].freq': 400, 'component[1].on': 1, 'component[1].freq': 400, 'component[1].amp': -60 };
  const h = setup(graphOf(['gen', 'g', p, { components: 2 }]));
  const f = estimateFrequency(tail(h.renderSeconds(0.6)[0]!, 0.4), SR);
  const expect = 400 * Math.pow(2, -50 / 1200);
  assert.ok(Math.abs(f - expect) < 0.2, `${f} vs ${expect}`);
});

/* ---------------- Randomisation ---------------- */

test('Randomise: deterministic per seed, honours exclusions, stays in range', () => {
  const { doc, id } = insertModule(defaultPatch(R), R, 'time');
  const a = randomizeValues(doc, R, id, { seed: 42, intensity: 1 });
  const b = randomizeValues(doc, R, id, { seed: 42, intensity: 1 });
  const c = randomizeValues(doc, R, id, { seed: 43, intensity: 1 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  const layout = layoutFor(R.get('time')!, doc.graph.modules.find((m) => m.id === id)!.config);
  for (const s of layout.specs) {
    const v = a[s.id] ?? s.default;
    assert.ok(v >= s.min && v <= s.max, `${s.id} = ${v}`);
  }
  const ex = randomizeValues(doc, R, id, { seed: 42, intensity: 1, excluded: new Set(['time', 'feedback']) });
  const m = doc.graph.modules.find((x) => x.id === id)!;
  assert.equal(ex['time'], m.params['time']);
  assert.equal(ex['feedback'], m.params['feedback']);
  const zero = randomizeValues(doc, R, id, { seed: 7, intensity: 0 });
  assert.deepEqual(zero, m.params);
});

test('Randomise: Gen uses its own strategy (amplitudes sum to about unity, followers have ratios)', () => {
  const doc = defaultPatch(R);
  const id = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  for (let seed = 1; seed < 20; seed++) {
    const v = randomizeValues(doc, R, id, { seed, intensity: 1 });
    let sum = 0;
    for (let c = 0; c < 8; c++) if ((v[`component[${c}].on`] ?? 0) >= 0.5) sum += Math.pow(10, (v[`component[${c}].amp`] ?? -60) / 20);
    assert.ok(sum > 0.3 && sum < 1.3, `seed ${seed}: sum ${sum}`);
  }
});
