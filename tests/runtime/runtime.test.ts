/**
 * EngineRuntime behaviour, driven block by block under Node (no browser).
 * Covers audio generation, routing, parameter updates and smoothing, graph
 * edits and crossfades, bypass, output protection, panic, fault containment,
 * bus-width changes, transport and telemetry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchGraph } from '../../src/types/graph.ts';
import type { EngineReport } from '../../src/types/protocol.ts';
import { addModule, autoChain, createGraph, createModuleInstance, moveModule, removeModule, setModuleParam } from '../../src/core/graph/ops.ts';
import { createHarness, Q, SR } from '../helpers/harness.ts';
import { testDescriptors as R } from '../helpers/testModules.ts';
import { assertFinite, dB, estimateFrequency, maxStep, mean, peak, rms } from '../helpers/signal.ts';

const id = (s: string) => s as ModuleId;

function graphOf(...mods: Array<[string, string, Record<string, number>?]>): PatchGraph {
  let g = createGraph();
  for (const [type, mid, params] of mods) g = addModule(g, createModuleInstance(R.get(type)!, { id: mid, params: params ?? {} }));
  return autoChain(g, R);
}

const sine = (freq: number, levelDb: number): [string, string, Record<string, number>] => ['test-signal', 'osc', { waveform: 0, frequency: freq, level: levelDb }];

test('test signal: accurate frequency and level, finite output, both lanes', () => {
  const h = createHarness();
  h.apply(graphOf(sine(1000, -6)));
  const [l, r] = h.renderSeconds(1);
  assertFinite(l!);
  const tail = SR / 2;
  assert.ok(Math.abs(estimateFrequency(l!, SR, tail) - 1000) < 0.05, `freq ${estimateFrequency(l!, SR, tail)}`);
  assert.ok(Math.abs(dB(peak(l!, tail)) - -6) < 0.05);
  assert.ok(Math.abs(rms(l!, tail) - peak(l!, tail) / Math.SQRT2) < 1e-3);
  assert.deepEqual([...l!.subarray(tail, tail + 64)], [...r!.subarray(tail, tail + 64)]);
});

test('new graph fades in from silence (no click at start)', () => {
  const h = createHarness();
  h.apply(graphOf(sine(1000, 0)), { fadeMs: 15 });
  const [l] = h.render(10);
  assert.ok(Math.abs(l![0]!) < 1e-3, 'first sample near zero');
  assert.ok(maxStep(l!) < 0.14, `max step ${maxStep(l!)}`); // a 1 kHz 0 dB sine's own slope is ≈0.13 per sample
});

test('parameter update is smoothed: frequency glides in the log domain, level ramps without steps', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(200, -12)));
  h.render(20);
  const m = idx.moduleIndex.get('osc')!;
  const fi = idx.layouts[m]!.indexOf['frequency']!;
  const li = idx.layouts[m]!.indexOf['level']!;
  h.rt.handle({ type: 'param/set', module: m, param: fi, value: 3200, revision: h.revision });
  h.render(1);
  const f1 = h.rt.effectiveValue('osc', fi);
  assert.ok(f1 > 200 && f1 < 3200, 'not a jump');
  h.render(Math.ceil((0.6 * SR) / Q));
  assert.equal(h.rt.effectiveValue('osc', fi), 3200, 'settles exactly on the target');
  // Level jump −12 → 0 dB: output steps stay bounded by the sine slope plus a small ramp increment.
  h.rt.handle({ type: 'param/set', module: m, param: li, value: 0, revision: h.revision });
  const [l] = h.render(40);
  assert.ok(maxStep(l!) < 0.45, `max step ${maxStep(l!)}`); // 3.2 kHz sine slope at 0 dB ≈ 0.42
});

test('exponential smoothing passes the geometric midpoint (octave domain)', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(100, -12)));
  h.render(5);
  const m = idx.moduleIndex.get('osc')!;
  const fi = idx.layouts[m]!.indexOf['frequency']!;
  h.rt.handle({ type: 'param/set', module: m, param: fi, value: 1600, revision: h.revision });
  let crossedLinearMid = false;
  let sawGeometricMid = false;
  for (let i = 0; i < 400; i++) {
    h.render(1);
    const f = h.rt.effectiveValue('osc', fi);
    if (f > 390 && f < 410) sawGeometricMid = true; // √(100·1600) = 400
    if (f > 850 && !sawGeometricMid) crossedLinearMid = true;
  }
  assert.ok(sawGeometricMid && !crossedLinearMid);
});

test('stale-revision parameter messages are dropped', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(440, -12)));
  const m = idx.moduleIndex.get('osc')!;
  const fi = idx.layouts[m]!.indexOf['frequency']!;
  h.rt.handle({ type: 'param/set', module: m, param: fi, value: 880, revision: h.revision - 1 });
  h.render(200);
  assert.equal(h.rt.effectiveValue('osc', fi), 440);
});

test('routing: generator → processor chain → output, with processor gain applied', () => {
  const h = createHarness();
  h.apply(graphOf(['t-dc', 'dc', { value: 0.5 }], ['t-gain', 'g', { gain: -6.0206 }]), {});
  // The DC blocker would remove DC; disable it for this routing check.
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: false });
  const [l] = h.render(40);
  assert.ok(Math.abs(l![l!.length - 1]! - 0.25) < 1e-4, `got ${l![l!.length - 1]}`);
});

test('graph edit: removing a polarity-inverting module crossfades (no click), then the module is disposed', () => {
  const h = createHarness();
  const g = graphOf(sine(500, -6), ['t-gain', 'inv', { invert: 1 }]);
  h.apply(g);
  h.render(100);
  assert.equal(h.rt.moduleCount, 2);
  h.apply(autoChain(removeModule(g, id('inv')), R), { fadeMs: 15 });
  const [l] = h.render(40);
  // A hard switch would jump by up to 2 × 0.5. The crossfade keeps steps near the sine's own slope (≈0.033).
  assert.ok(maxStep(l!) < 0.05, `max step ${maxStep(l!)}`);
  assert.equal(h.rt.moduleCount, 1, 'removed module disposed after its fade');
  assert.deepEqual(h.rt.processingOrder, ['osc']);
});

test('graph edit: reordering modules keeps output continuous and the order updates', () => {
  const h = createHarness();
  const g = graphOf(sine(300, -6), ['t-gain', 'a', { gain: -6 }], ['t-gain', 'b', { invert: 1 }]);
  h.apply(g);
  h.render(50);
  assert.deepEqual(h.rt.processingOrder, ['osc', 'a', 'b']);
  h.apply(autoChain(moveModule(g, id('b'), 1), R));
  const [l] = h.render(60);
  assertFinite(l!);
  assert.ok(maxStep(l!) < 0.05, `max step ${maxStep(l!)}`);
  assert.deepEqual(h.rt.processingOrder, ['osc', 'b', 'a']);
});

test('graph edit: existing modules keep their DSP state across revisions', () => {
  const h = createHarness();
  const g = graphOf(sine(440, -6));
  h.apply(g);
  h.render(10);
  const before = (h.registry.kernels as unknown[]).length;
  h.apply(autoChain(addModule(g, createModuleInstance(R.get('t-gain')!, { id: 'x' })), R));
  h.render(10);
  assert.equal((h.registry.kernels as unknown[]).length, before + 1, 'only the new module got a kernel');
});

test('bypass crossfades both ways without clicks', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(500, -6), ['t-gain', 'inv', { invert: 1 }]));
  h.render(50);
  const m = idx.moduleIndex.get('inv')!;
  h.rt.handle({ type: 'module/bypass', module: m, bypass: true, revision: h.revision });
  const [a] = h.render(20);
  h.rt.handle({ type: 'module/bypass', module: m, bypass: false, revision: h.revision });
  const [b] = h.render(20);
  assert.ok(maxStep(a!) < 0.05 && maxStep(b!) < 0.05, `${maxStep(a!)} ${maxStep(b!)}`);
});

test('master gain and mute ramp; panic silences within the same quantum and resets kernels', () => {
  const h = createHarness();
  h.apply(graphOf(sine(440, -6)));
  h.render(50);
  h.rt.handle({ type: 'output/config', gainDb: -6, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: true });
  let [l] = h.render(40);
  assert.ok(Math.abs(dB(peak(l!, l!.length / 2)) - -12) < 0.1);
  h.rt.handle({ type: 'output/config', gainDb: -6, mute: true, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: true });
  [l] = h.render(40);
  assert.ok(maxStep(l!) < 0.05);
  assert.equal(peak(l!, l!.length / 2), 0);
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: true });
  h.render(40);
  const resetsBefore = (h.registry.kernels as unknown[]).length;
  h.rt.handle({ type: 'output/panic' });
  [l] = h.render(1);
  assert.equal(peak(l!), 0, 'the very next quantum is silent');
  [l] = h.render(100);
  assert.equal(peak(l!), 0, 'stays silent');
  assert.ok(h.rt.panicActive);
  assert.equal(resetsBefore, (h.registry.kernels as unknown[]).length);
  h.rt.handle({ type: 'output/panic-release', fadeMs: 20 });
  [l] = h.render(100);
  assert.ok(peak(l!) > 0.4 && maxStep(l!) < 0.06, 'fades back in smoothly');
});

test('panic resets processor state (kernel.reset called)', () => {
  const h = createHarness();
  h.apply(graphOf(sine(440, -6), ['t-gain', 'g']));
  h.render(5);
  h.rt.handle({ type: 'output/panic' });
  const gk = (h.registry.kernels as unknown[])[1] as unknown as { resets: number };
  assert.equal(gk.resets, 1);
});

test('limiter holds the ceiling; with it off, the hard clip still bounds the output', () => {
  const h = createHarness();
  h.apply(graphOf(['t-dc', 'dc', { value: 3 }]));
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -3, releaseMs: 100 }, dcBlock: false });
  let [l] = h.render(100);
  assert.ok(peak(l!) <= Math.pow(10, -3 / 20) + 1e-6, `peak ${peak(l!)}`);
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: -3, releaseMs: 100 }, dcBlock: false });
  [l] = h.render(100);
  assert.ok(peak(l!) <= 1);
  assert.equal(l![l!.length - 1], 1);
});

test('DC blocker removes offset; disabling it passes DC', () => {
  const h = createHarness();
  h.apply(graphOf(['t-dc', 'dc', { value: 0.5 }]));
  let [l] = h.renderSeconds(2);
  assert.ok(Math.abs(mean(l!, l!.length - 4800)) < 1e-3, `residual DC ${mean(l!, l!.length - 4800)}`);
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: false });
  [l] = h.render(50);
  assert.ok(Math.abs(l![l!.length - 1]! - 0.5) < 1e-4);
});

test('fault containment: NaN output quarantines one module; the rest keeps playing', () => {
  const h = createHarness();
  let g = createGraph();
  g = addModule(g, createModuleInstance(R.get('test-signal')!, { id: 'osc', params: { frequency: 440, level: -12 } }));
  g = addModule(g, createModuleInstance(R.get('t-nan')!, { id: 'bad' }));
  g = autoChain(g, R);
  const idx = h.apply(g);
  h.render(20);
  const m = idx.moduleIndex.get('bad')!;
  h.rt.handle({ type: 'param/set', module: m, param: 0, value: 1, revision: h.revision });
  const [l] = h.render(100);
  assertFinite(l!, 'engine output');
  assert.ok(h.rt.isFaulted('bad'));
  assert.ok(!h.rt.isFaulted('osc'));
  assert.ok(peak(l!, l!.length - 2400) > 0.2, 'healthy module still audible');
  const faults = h.reports.filter((r) => r.type === 'module/fault');
  assert.equal(faults.length, 1, 'reported once');
});

test('fault containment: a throwing kernel is quarantined', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(440, -12), ['t-throw', 'bad']));
  h.render(10);
  h.rt.handle({ type: 'param/set', module: idx.moduleIndex.get('bad')!, param: 0, value: 1, revision: h.revision });
  const [l] = h.render(50);
  assertFinite(l!);
  assert.ok(h.rt.isFaulted('bad'));
  assert.ok(peak(l!, l!.length - 2400) > 0.2);
});

test('unknown module type at runtime → silent placeholder plus fault report, no crash', () => {
  const h = createHarness();
  const reg = h.registry;
  const orig = reg.createKernel;
  reg.createKernel = (t) => (t === 't-gain' ? null : orig(t));
  h.apply(graphOf(sine(440, -12), ['t-gain', 'g']));
  const [l] = h.render(20);
  assertFinite(l!);
  assert.ok(h.reports.some((r) => r.type === 'module/fault'));
});

test('bus width change fades out, reallocates and fades back in', () => {
  const h = createHarness();
  const g = graphOf(sine(440, -12));
  h.apply(g, { channels: 2 });
  h.render(50);
  h.apply(g, { channels: 8 });
  const [l] = h.render(80);
  assertFinite(l!);
  assert.ok(maxStep(l!) < 0.05, `max step ${maxStep(l!)}`);
  assert.equal(h.rt.channels, 8);
  // 4 identical engine lanes fold into each hardware lane with 1/√4 → amplitude × 2.
  assert.ok(Math.abs(dB(peak(l!, l!.length - 2400)) - -6) < 0.2);
});

test('transport stop fades out, reports stopped and resets kernels; start fades back in', () => {
  const h = createHarness();
  h.apply(graphOf(sine(440, -6), ['t-gain', 'g']));
  h.render(20);
  h.rt.handle({ type: 'engine/transport', running: false, fadeMs: 20, resetOnStop: true });
  let [l] = h.render(20);
  assert.ok(maxStep(l!) < 0.05);
  assert.equal(peak(l!, l!.length - 256), 0);
  assert.ok(h.reports.some((r) => r.type === 'transport/stopped'));
  assert.equal(((h.registry.kernels as unknown[])[1] as unknown as { resets: number }).resets, 1);
  h.rt.handle({ type: 'engine/transport', running: true, fadeMs: 20, resetOnStop: false });
  [l] = h.render(40);
  assert.ok(peak(l!, l!.length - 1200) > 0.4);
});

test('telemetry: rate-limited reports with per-lane meters, clip flags and limiter reduction', () => {
  const h = createHarness();
  h.apply(graphOf(sine(440, 0)));
  h.rt.handle({ type: 'telemetry/subscribe', streams: [{ kind: 'engine', maxHz: 30 }] });
  h.rt.handle({ type: 'output/config', gainDb: 6, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: true });
  h.renderSeconds(1);
  const tel = h.reports.filter((r): r is Extract<EngineReport, { type: 'telemetry' }> => r.type === 'telemetry');
  assert.ok(tel.length >= 28 && tel.length <= 31, `${tel.length} reports in 1 s`);
  const last = tel[tel.length - 1]!;
  assert.equal(last.outPeak.length, 2);
  assert.ok(last.outPeak[0]! <= 0.892 && last.outPeak[0]! > 0.85);
  assert.equal(last.clipped & 3, 3);
  assert.ok(last.limiterReductionDb < -4);
});

test('hardware input reaches the output through an engine-input edge, mapped to the bus', () => {
  const h = createHarness();
  const g: PatchGraph = { modules: [], audio: [{ id: 'mon' as never, from: { kind: 'engine-input' }, to: { kind: 'engine-output' }, gainDb: 0, channelMap: null, feedback: false }], modulation: [] };
  h.apply(g);
  const n = 60 * Q;
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.3 * Math.sin((2 * Math.PI * 300 * i) / SR);
  const [l, r] = h.render(60, [mono]);
  assert.ok(Math.abs(peak(l!, n / 2) - 0.3) < 0.01, 'mono input duplicated to lane 0');
  assert.ok(Math.abs(peak(r!, n / 2) - 0.3) < 0.01, 'and lane 1');
});

test('parameter values outside the range are sanitised by the runtime', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(440, -12)));
  const m = idx.moduleIndex.get('osc')!;
  const fi = idx.layouts[m]!.indexOf['frequency']!;
  h.rt.handle({ type: 'param/set', module: m, param: fi, value: Number.POSITIVE_INFINITY, revision: h.revision });
  h.rt.handle({ type: 'param/set', module: m, param: 99, value: 1, revision: h.revision });
  const [l] = h.render(200);
  assertFinite(l!);
  assert.equal(h.rt.effectiveValue('osc', fi), R.get('test-signal')!.params({})[fi]!.default, 'non-finite values fall back to the default');
});

test('a modulation contribution moves the modulated value in the parameter domain (hook for Milestone 3)', () => {
  const h = createHarness();
  const idx = h.apply(graphOf(sine(440, -12)));
  const fi = idx.layouts[idx.moduleIndex.get('osc')!]!.indexOf['frequency']!;
  h.rt.setContribution('osc', fi, 1); // +1 octave
  h.render(400);
  assert.ok(Math.abs(h.rt.effectiveValue('osc', fi) - 880) < 0.01);
});

test('setModuleParam then recompile preserves state (no restart of the oscillator)', () => {
  const h = createHarness();
  let g = graphOf(sine(440, -6));
  h.apply(g);
  h.render(30);
  g = setModuleParam(g, R, id('osc'), 'level', -7).graph;
  h.apply(g);
  const [l] = h.render(10);
  assert.ok(maxStep(l!) < 0.06);
});
