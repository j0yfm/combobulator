/**
 * Gen and Gain DSP, run through the real runtime with the shipped module
 * registry. Output protection is disabled so the module output is measured
 * directly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PatchGraph } from '../../src/types/graph.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { addModule, autoChain, createGraph, createModuleInstance } from '../../src/core/graph/ops.ts';
import { createHarness, Q, SR } from '../helpers/harness.ts';
import { assertFinite, dB, estimateFrequency, maxStep, mean, peak, rms } from '../helpers/signal.ts';
import { aliasRatioDb, bandPower } from '../helpers/fft.ts';
import { naive } from '../../src/audio/dsp/oscillators.ts';

type Mod = [type: string, id: string, params?: Record<string, number>, config?: Record<string, number>];

function graphOf(...mods: Mod[]): PatchGraph {
  let g = createGraph();
  for (const [type, id, params, config] of mods) g = addModule(g, createModuleInstance(R.get(type)!, { id, params: params ?? {}, config: config ?? {} }));
  return autoChain(g, R);
}

function render(g: PatchGraph, seconds: number, opts: { channels?: number; hwOut?: number } = {}) {
  const h = createHarness({ registry: runtimeRegistry, hwOut: opts.hwOut ?? opts.channels ?? 2, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: 0, releaseMs: 100 }, dcBlock: false });
  h.apply(g, { channels: opts.channels ?? 2, fadeMs: 1 });
  return { h, out: h.renderSeconds(seconds) };
}

const c0 = (p: Record<string, number>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [`component[0].${k}`, v]));
const tail = (x: Float32Array, s = 0.25) => x.subarray(Math.floor(x.length - s * SR));

/* ---------------- Gen ---------------- */

test('Gen: frequency accuracy for every periodic waveform', () => {
  for (const wave of [0, 1, 2, 3, 4]) {
    const { out } = render(graphOf(['gen', 'g', c0({ wave, freq: 440, amp: 0 })]), 0.6);
    const f = estimateFrequency(tail(out[0]!, 0.5), SR);
    assert.ok(Math.abs(f - 440) < 0.05, `wave ${wave}: ${f} Hz`);
  }
});

test('Gen: waveform RMS matches the ideal shape (sine 1/√2, triangle and saw 1/√3, square 1) at the centre pan of −3 dB', () => {
  const expect = [Math.SQRT1_2, 1 / Math.sqrt(3), 1 / Math.sqrt(3), 1, 1];
  [0, 1, 2, 3, 4].forEach((wave, i) => {
    const { out } = render(graphOf(['gen', 'g', c0({ wave, freq: 220, amp: 0 })]), 0.6);
    const r = rms(tail(out[0]!, 0.5)) / Math.SQRT1_2; // remove the equal-power pan
    assert.ok(Math.abs(r - expect[i]!) < 0.01, `wave ${wave}: rms ${r} vs ${expect[i]}`);
  });
});

test('Gen: no DC on any waveform, including asymmetric pulse widths', () => {
  for (const [wave, width] of [[0, 0.5], [1, 0.5], [2, 0.5], [3, 0.5], [4, 0.1], [4, 0.85], [5, 0.5], [6, 0.5]] as const) {
    // −6 dB keeps narrow pulses (peak 1 + |2·width − 1|) clear of the output's ±1 safety clip.
    const { out } = render(graphOf(['gen', 'g', c0({ wave, freq: 100, amp: -6, width })]), 1.2);
    assert.ok(Math.abs(mean(tail(out[0]!, 1))) < 0.01, `wave ${wave} width ${width}: mean ${mean(tail(out[0]!, 1))}`);
  }
});

test('Gen: band-limited saw and square alias far less than naive versions', () => {
  const f0 = 4567;
  for (const [wave, ref] of [
    [2, (t: number) => naive.saw(t)],
    [3, (t: number) => naive.pulse(t, 0.5)],
  ] as const) {
    const { out } = render(graphOf(['gen', 'g', c0({ wave, freq: f0, amp: 0, pos: 0 })]), 0.6);
    const blep = aliasRatioDb(tail(out[0]!, 0.35), f0, SR);
    const n = new Float32Array(16384);
    let ph = 0;
    for (let i = 0; i < n.length; i++) {
      ph = (ph + f0 / SR) % 1;
      n[i] = ref(ph);
    }
    const nv = aliasRatioDb(n, f0, SR);
    assert.ok(blep < nv - 10, `wave ${wave}: band-limited ${blep.toFixed(1)} dB vs naive ${nv.toFixed(1)} dB`);
    assert.ok(blep < -25, `wave ${wave}: alias ratio ${blep.toFixed(1)} dB`);
  }
});

test('Gen: band-limited triangle (PolyBLAMP) is at least as clean as naive, measurably cleaner at mid frequencies', () => {
  for (const [f0, minGain] of [[2011, 2], [997, 2]] as const) {
    const { out } = render(graphOf(['gen', 'g', c0({ wave: 1, freq: f0, amp: 0, pos: 0 })]), 0.6);
    const t = aliasRatioDb(tail(out[0]!, 0.35), f0, SR);
    const n = new Float32Array(16384);
    let ph = 0;
    for (let i = 0; i < n.length; i++) {
      ph = (ph + f0 / SR) % 1;
      n[i] = naive.triangle(ph);
    }
    const nv = aliasRatioDb(n, f0, SR);
    assert.ok(t < nv - minGain, `triangle at ${f0} Hz: ${t.toFixed(1)} dB vs naive ${nv.toFixed(1)} dB`);
  }
});

test('Gen: white noise is flat, pink noise falls about 3 dB per octave', () => {
  const white = render(graphOf(['gen', 'g', c0({ wave: 5, amp: 0 })]), 1).out[0]!;
  const pink = render(graphOf(['gen', 'g', c0({ wave: 6, amp: 0 })]), 1).out[0]!;
  const ratio = (x: Float32Array) => 10 * Math.log10(bandPower(x, 400, 800, SR) / bandPower(x, 3200, 6400, SR));
  assert.ok(Math.abs(ratio(white)) < 1.5, `white ${ratio(white)} dB`);
  assert.ok(Math.abs(ratio(pink) - 9) < 2, `pink ${ratio(pink)} dB over 3 octaves (expected ≈ 9)`);
});

test('Gen: noise is reproducible from the module seed and differs between seeds', () => {
  const a = render(graphOf(['gen', 'g', c0({ wave: 5, amp: 0 })]), 0.1).out[0]!;
  const b = render(graphOf(['gen', 'g', c0({ wave: 5, amp: 0 })]), 0.1).out[0]!;
  const c = render(graphOf(['gen', 'other-id', c0({ wave: 5, amp: 0 })]), 0.1).out[0]!;
  assert.deepEqual([...a.subarray(2000, 2050)], [...b.subarray(2000, 2050)]);
  assert.notDeepEqual([...a.subarray(2000, 2050)], [...c.subarray(2000, 2050)]);
});

test('Gen: amplitude in dB is accurate; minimum is silence', () => {
  const p = (amp: number) => peak(tail(render(graphOf(['gen', 'g', c0({ amp, pos: 0 })]), 0.4).out[0]!));
  assert.ok(Math.abs(dB(p(-6)) - -6) < 0.05);
  assert.ok(Math.abs(dB(p(-24)) - -24) < 0.05);
  assert.equal(p(-60), 0);
});

test('Gen: lane distribution: equal-power pan on 2 lanes; positions across 4 lanes', () => {
  let { out } = render(graphOf(['gen', 'g', c0({ amp: 0, pos: 0 })]), 0.3);
  assert.ok(peak(tail(out[0]!)) > 0.99 && peak(tail(out[1]!)) < 1e-6);
  ({ out } = render(graphOf(['gen', 'g', c0({ amp: 0, pos: 0.5 })]), 0.3));
  assert.ok(Math.abs(peak(tail(out[0]!)) - Math.SQRT1_2) < 0.01 && Math.abs(peak(tail(out[1]!)) - Math.SQRT1_2) < 0.01);
  ({ out } = render(graphOf(['gen', 'g', c0({ amp: 0, pos: 2 / 3 })]), 0.3, { channels: 4 }));
  assert.deepEqual(out.map((l) => (peak(tail(l)) > 0.99 ? 1 : peak(tail(l)) < 1e-6 ? 0 : 0.5)), [0, 0, 1, 0]);
});

test('Gen: spread distributes components evenly across lanes', () => {
  const params: Record<string, number> = { spread: 1, headroom: 0 };
  for (let c = 0; c < 4; c++) Object.assign(params, { [`component[${c}].on`]: 1, [`component[${c}].amp`]: -12, [`component[${c}].freq`]: 200 * (c + 1) });
  const { out } = render(graphOf(['gen', 'g', params, { components: 4 }]), 0.4, { channels: 4 });
  out.forEach((lane, i) => {
    const f = estimateFrequency(tail(lane, 0.3), SR);
    assert.ok(Math.abs(f - 200 * (i + 1)) < 1, `lane ${i}: ${f} Hz`);
  });
});

test('Gen: automatic headroom keeps 8 full-scale components unclipped; disabling it lets them clip', () => {
  const params: Record<string, number> = {};
  for (let c = 0; c < 8; c++) Object.assign(params, { [`component[${c}].on`]: 1, [`component[${c}].amp`]: 0, [`component[${c}].pos`]: 0 });
  const pinned = (x: Float32Array) => x.reduce((n, v) => n + (Math.abs(v) >= 1 ? 1 : 0), 0);
  const on = tail(render(graphOf(['gen', 'g', params]), 0.5).out[0]!);
  assert.ok(peak(on) < 1 && pinned(on) === 0, `peak with headroom ${peak(on)}`);
  const off = tail(render(graphOf(['gen', 'g', { ...params, headroom: 0 }]), 0.5).out[0]!);
  assert.ok(pinned(off) > 100, `samples pinned at the safety clip without headroom: ${pinned(off)}`);
});

test('Gen: enabling a component, switching waveform and moving parameters are click-free', () => {
  const { h } = render(graphOf(['gen', 'g', { ...c0({ amp: -6, freq: 300 }), 'component[1].freq': 450, 'component[1].amp': -6 }]), 0.2);
  const idx = h.index!;
  const m = idx.moduleIndex.get('g')!;
  const P = (id: string) => idx.layouts[m]!.indexOf[id]!;
  const set = (id: string, v: number) => h.rt.handle({ type: 'param/set', module: m, param: P(id), value: v, revision: h.revision });
  set('component[1].on', 1);
  let [l] = h.render(40);
  assert.ok(maxStep(l!) < 0.08, `enable: ${maxStep(l!)}`);
  set('component[0].wave', 2);
  [l] = h.render(40);
  assert.ok(maxStep(l!) < 0.45, `wave switch: ${maxStep(l!)}`); // a saw's own band-limited edge is ≈0.35 here; a naive jump would be 0.71
  set('component[0].wave', 0);
  set('component[0].freq', 2000);
  set('component[0].pos', 0);
  [l] = h.render(60);
  assert.ok(maxStep(l!) < 0.2, `freq and pos moves: ${maxStep(l!)}`);
  assertFinite(l!);
});

test('Gen: phase offset shifts the waveform (phase modulation path)', () => {
  const a = render(graphOf(['gen', 'g', c0({ amp: 0, pos: 0, freq: 100 })]), 0.2).out[0]!;
  const b = render(graphOf(['gen', 'g', c0({ amp: 0, pos: 0, freq: 100, phase: 180 })]), 0.2).out[0]!;
  const i = a.length - 100;
  assert.ok(Math.abs(a[i]! + b[i]!) < 1e-3, 'a 180° offset inverts the sine');
});

test('Gen: state serialises and restores the phase', async () => {
  const { GenKernel } = await import('../../src/modules/generators/gen/kernel.ts');
  const k = new GenKernel();
  const desc = R.get('gen')!;
  const { buildLayout } = await import('../../src/core/parameters/ParameterSet.ts');
  const layout = buildLayout(desc.params(desc.defaultConfig()));
  k.init({ sampleRate: SR, maxFrames: Q, channels: 2, seed: 1, layout, config: desc.defaultConfig() });
  k.restoreState({ phase: [0.25, 0.5] });
  const st = k.serializeState() as { phase: number[] };
  assert.deepEqual(st.phase.slice(0, 2), [0.25, 0.5]);
});

/* ---------------- Gain ---------------- */

const src = (extra: Record<string, number> = {}): Mod => ['gen', 'src', { ...c0({ amp: -6, pos: 0.5, freq: 300 }), ...extra }];

test('Gain: unity settings pass the signal through exactly', () => {
  const a = render(graphOf(src()), 0.3).out;
  const b = render(graphOf(src(), ['gain', 'gn']), 0.3).out;
  for (let c = 0; c < 2; c++) for (let i = a[c]!.length - 2000; i < a[c]!.length; i++) assert.ok(Math.abs(a[c]![i]! - b[c]![i]!) < 1e-6);
});

test('Gain: input and output gain are accurate in dB; minimum output gain is silence', () => {
  const ref = peak(tail(render(graphOf(src()), 0.3).out[0]!));
  const p = (params: Record<string, number>) => peak(tail(render(graphOf(src(), ['gain', 'gn', params]), 0.3).out[0]!));
  assert.ok(Math.abs(dB(p({ gain: -12 }) / ref) - -12) < 0.05);
  assert.ok(Math.abs(dB(p({ input: 6 }) / ref) - 6) < 0.05);
  assert.ok(Math.abs(dB(p({ input: -3, gain: -3 }) / ref) - -6) < 0.05);
  assert.equal(p({ gain: -60 }), 0);
});

test('Gain: gain changes are smoothed (no zipper steps)', () => {
  const { h } = render(graphOf(src(), ['gain', 'gn']), 0.2);
  const m = h.index!.moduleIndex.get('gn')!;
  h.rt.handle({ type: 'param/set', module: m, param: h.index!.layouts[m]!.indexOf['gain']!, value: -40, revision: h.revision });
  const [l] = h.render(30);
  assert.ok(maxStep(l!) < 0.04, `${maxStep(l!)}`);
});

test('Gain: per-channel trim and mute; channels beyond the controls reuse them (mod count)', () => {
  let { out } = render(graphOf(src(), ['gain', 'gn', { 'lane[1].trim': -6, 'lane[0].mute': 1 }]), 0.3);
  assert.equal(peak(tail(out[0]!)), 0);
  assert.ok(Math.abs(dB(peak(tail(out[1]!)) / (0.5 * Math.SQRT1_2)) - -6) < 0.1);
  ({ out } = render(graphOf(src(), ['gain', 'gn', { 'lane[0].mute': 1, width: 0 }, { laneControls: 2 }]), 0.3, { channels: 4 })); // width 0: every channel carries signal before the mutes
  assert.deepEqual(out.map((l) => peak(tail(l)) === 0), [true, false, true, false]);
});

test('Gain: equal-power pan/balance law (+1 silences channel 1; centre unity; half travel −5.3 dB)', () => {
  let { out } = render(graphOf(src(), ['gain', 'gn', { balance: 1 }]), 0.3);
  assert.ok(peak(tail(out[0]!)) < 1e-6 && peak(tail(out[1]!)) > 0.3);
  ({ out } = render(graphOf(src(), ['gain', 'gn', { balance: -0.5 }]), 0.3));
  const expected = Math.SQRT2 * Math.cos((3 * Math.PI) / 8);
  assert.ok(Math.abs(peak(tail(out[1]!)) / peak(tail(out[0]!)) - expected) < 0.01, `${peak(tail(out[1]!)) / peak(tail(out[0]!))}`);
});

test('Gain: width 0 sends the mean to every channel; rotate moves channels', () => {
  // Source hard-left only.
  let { out } = render(graphOf(src({ 'component[0].pos': 0 }), ['gain', 'gn', { width: 0 }]), 0.3);
  assert.ok(Math.abs(peak(tail(out[0]!)) - peak(tail(out[1]!))) < 1e-6);
  assert.ok(Math.abs(peak(tail(out[0]!)) - 0.25) < 0.01, 'half of the left signal on each');
  ({ out } = render(graphOf(src({ 'component[0].pos': 0 }), ['gain', 'gn', { rotate: 1 }]), 0.3));
  assert.ok(peak(tail(out[0]!)) < 1e-6 && peak(tail(out[1]!)) > 0.4, 'left moved to right');
});

test('Gain: invert flips polarity; mix blends with the dry input', () => {
  const dry = render(graphOf(src()), 0.3).out[0]!;
  const inv = render(graphOf(src(), ['gain', 'gn', { invert: 1 }]), 0.3).out[0]!;
  const i = dry.length - 77;
  assert.ok(Math.abs(dry[i]! + inv[i]!) < 1e-6);
  const half = render(graphOf(src(), ['gain', 'gn', { invert: 1, mix: 0.5 }]), 0.3).out[0]!;
  assert.ok(peak(tail(half)) < 1e-6, 'inverted 50/50 with dry cancels');
});
