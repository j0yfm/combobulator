/**
 * Milestone 4: Band, Pitch, Comb and Viz through the real runtime, plus the
 * FFT/STFT building blocks. Output protection is off so module output is
 * measured directly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PatchGraph } from '../../src/types/graph.ts';
import type { ModuleId } from '../../src/types/common.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { addModule, autoChain, createGraph, createModuleInstance } from '../../src/core/graph/ops.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { FFT, Stft } from '../../src/audio/dsp/fft.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, duplicateModule, insertModule, setBypass, setModuleConfig, setParam } from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import { modulatableParams } from '../../src/core/modulation/graph.ts';
import { VizKernel } from '../../src/modules/analysis/viz/kernel.ts';
import { VIZ_HEADER, VIZ_SCOPE_POINTS, VIZ_SPEC_BINS } from '../../src/modules/analysis/viz/descriptor.ts';
import { createHarness, Q, SR } from '../helpers/harness.ts';
import { assertFinite, maxStep, peak, rms } from '../helpers/signal.ts';
import { bandPower, peakFrequency } from '../helpers/fft.ts';
import { rig } from '../helpers/modRig.ts';

type Mod = [type: string, id: string, params?: Record<string, number>, config?: Record<string, number | string>];

function graphOf(...mods: Mod[]): PatchGraph {
  let g = createGraph();
  for (const [type, id, params, config] of mods) g = addModule(g, createModuleInstance(R.get(type)!, { id, params: params ?? {}, config: config ?? {} }));
  return autoChain(g, R);
}

function render(g: PatchGraph, seconds: number, opts: { telemetry?: boolean; subscribe?: string[] } = {}) {
  const h = createHarness({ registry: runtimeRegistry, hwOut: 2, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: 0, releaseMs: 100 }, dcBlock: false });
  if (opts.telemetry) h.rt.handle({ type: 'telemetry/subscribe', streams: [{ kind: 'engine', maxHz: 30 }] });
  for (const id of opts.subscribe ?? []) h.rt.handle({ type: 'analysis/subscribe', moduleId: id, on: true });
  h.apply(g, { fadeMs: 1 });
  return { h, out: h.renderSeconds(seconds) };
}

const tone = (freq: number, amp = -6, wave = 0): Mod => ['gen', 'g', { 'component[0].freq': freq, 'component[0].amp': amp, 'component[0].wave': wave, 'component[0].pos': 0 }, { components: 1 }];
const noise = (amp = -12): Mod => ['gen', 'g', { 'component[0].wave': 5, 'component[0].amp': amp }, { components: 1 }];
const tail = (x: Float32Array, s = 0.5) => x.subarray(x.length - Math.floor(s * SR));
const db = (x: number) => 20 * Math.log10(x);

/* ============================== FFT / STFT ============================== */

test('FFT: inverse(forward(x)) = x and Parseval holds', () => {
  for (const n of [8, 256, 4096]) {
    const f = new FFT(n);
    const x = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + ((i * 7919) % 13) / 13 - 0.5);
    const re = x.slice();
    const im = new Float64Array(n);
    f.forward(re, im);
    let et = 0;
    let ef = 0;
    for (let i = 0; i < n; i++) {
      et += x[i]! ** 2;
      ef += re[i]! ** 2 + im[i]! ** 2;
    }
    assert.ok(Math.abs(ef / n - et) < 1e-9 * et);
    f.inverse(re, im);
    for (let i = 0; i < n; i++) assert.ok(Math.abs(re[i]! / n - x[i]!) < 1e-12);
  }
  assert.throws(() => new FFT(100), /power of two/);
});

test('STFT: exact reconstruction (latency = N) for every window and size', () => {
  for (const w of [0, 1, 2, 3, 4])
    for (const N of [256, 1024, 4096]) {
      const s = new Stft(N, 4, w);
      const n = 3 * N + 5000;
      const x = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.05) + 0.3 * Math.sin(i * 0.31) + 0.1 * Math.sin(i * 1.7));
      const y = new Float32Array(n);
      for (let o = 0; o < n; o += Q) s.process(x.subarray(o, o + Q), y.subarray(o, o + Q), Math.min(Q, n - o), () => {});
      let err = 0;
      for (let i = 2 * N; i < n; i++) err = Math.max(err, Math.abs(y[i]! - x[i - s.latency]!));
      assert.ok(err < 1e-6, `window ${w}, N ${N}: ${err}`);
      assert.equal(s.latency, N);
    }
});

/* ============================== Band ============================== */

test('Band: identity settings reconstruct the input exactly (delayed by the FFT size)', () => {
  const g = graphOf(tone(440, -6, 2), ['band', 'b', { inGain: 0, outGain: 0 }, { fftSize: 1024 }]);
  const ref = render(graphOf(tone(440, -6, 2)), 0.6).out[0]!;
  const out = render(g, 0.6).out[0]!;
  let err = 0;
  for (let i = 4096; i < out.length; i++) err = Math.max(err, Math.abs(out[i]! - ref[i - 1024]!));
  assert.ok(err < 1e-5, `max error ${err}`);
  // Mix 0.5 with identity: the delayed dry path lines up with the wet (no comb filtering).
  const half = render(graphOf(tone(440, -6, 2), ['band', 'b', { inGain: 0, outGain: 0, mix: 0.5 }, { fftSize: 1024 }]), 0.6).out[0]!;
  let e2 = 0;
  for (let i = 4096; i < half.length; i++) e2 = Math.max(e2, Math.abs(half[i]! - ref[i - 1024]!));
  assert.ok(e2 < 1e-5, `mix 0.5 error ${e2}`);
});

test('Band: frequency selection (in-band passes, out-of-band at Out gain) and tilt', () => {
  const level = (params: Record<string, number>, f: number) => rms(tail(render(graphOf(tone(f)), 1).out[0]!)) && rms(tail(render(graphOf(tone(f), ['band', 'b', params]), 1).out[0]!)) / rms(tail(render(graphOf(tone(f)), 1).out[0]!));
  assert.ok(Math.abs(db(level({ freq: 1000, width: 1, inGain: 0, outGain: -24, soft: 0 }, 1000))) < 0.5, 'in band: unity');
  assert.ok(Math.abs(db(level({ freq: 1000, width: 1, inGain: 0, outGain: -24, soft: 0 }, 250)) + 24) < 1, 'out of band: −24 dB');
  assert.ok(level({ freq: 1000, width: 1, inGain: 0, outGain: -60, soft: 0 }, 250) < 1e-3, 'Out at minimum removes it');
  assert.ok(Math.abs(db(level({ inGain: 0, outGain: 0, tilt: -6 }, 4000)) + 12) < 1, 'tilt −6 dB/oct: −12 dB two octaves above 1 kHz');
});

test('Band: spectral movement: shift (Hz), stretch (ratio), keeping the level', () => {
  const run = (p: Record<string, number>) => tail(render(graphOf(tone(440), ['band', 'b', { inGain: 0, outGain: 0, ...p }]), 1.2).out[0]!);
  const ref = rms(tail(render(graphOf(tone(440)), 1.2).out[0]!));
  for (const [p, f] of [[{ shift: 200 }, 640], [{ shift: -150 }, 290], [{ stretch: 2 }, 880], [{ stretch: 0.5 }, 220]] as const) {
    const y = run(p);
    assert.ok(Math.abs(peakFrequency(y, SR) - f) < 1.5, `${JSON.stringify(p)}: ${peakFrequency(y, SR)}`);
    assert.ok(Math.abs(db(rms(y) / ref)) < 1.5, `${JSON.stringify(p)} level ${db(rms(y) / ref)}`);
  }
});

test('Band: freeze holds the spectrum after the input stops; blur sustains', () => {
  const g = graphOf(tone(660), ['band', 'b', { inGain: 0, outGain: 0 }]);
  const { h } = render(g, 0.5);
  const idx = h.index!;
  const set = (m: string, p: string, v: number) => h.rt.handle({ type: 'param/set', module: idx.moduleIndex.get(m)!, param: idx.layouts[idx.moduleIndex.get(m)!]!.indexOf[p]!, value: v, revision: h.revision });
  set('b', 'freeze', 1);
  h.renderSeconds(0.2);
  set('g', 'gain', -60); // input stops
  const held = tail(h.renderSeconds(1.5)[0]!, 1);
  assert.ok(rms(held) > 0.1, `frozen sound continues: ${rms(held)}`);
  assert.ok(Math.abs(peakFrequency(held, SR) - 660) < 2);
  set('b', 'freeze', 0);
  h.renderSeconds(0.3);
  assert.ok(rms(tail(h.renderSeconds(0.3)[0]!, 0.2)) < 1e-4, 'released: silence');
});

test('Band: spectral gate keeps the loud partial (or only the quiet one)', () => {
  const two = graphOf(['gen', 'g', { 'component[0].freq': 440, 'component[0].amp': 0, 'component[1].on': 1, 'component[1].freq': 3000, 'component[1].amp': -30 }, { components: 2 }], ['band', 'b', { inGain: 0, outGain: 0, gate: -20 }]);
  const y = tail(render(two, 1).out[0]!);
  assert.ok(bandPower(y, 2900, 3100, SR) < bandPower(y, 400, 480, SR) * 1e-6, 'quiet partial gated');
  const q = graphOf(['gen', 'g', { 'component[0].freq': 440, 'component[0].amp': 0, 'component[1].on': 1, 'component[1].freq': 3000, 'component[1].amp': -30 }, { components: 2 }], ['band', 'b', { inGain: 0, outGain: 0, gate: -20, gateMode: 1 }]);
  const z = tail(render(q, 1).out[0]!);
  const open = tail(render(graphOf(['gen', 'g', { 'component[0].freq': 440, 'component[0].amp': 0, 'component[1].on': 1, 'component[1].freq': 3000, 'component[1].amp': -30 }, { components: 2 }], ['band', 'b', { inGain: 0, outGain: 0 }]), 1).out[0]!);
  // "quiet" mode removes the loud partial's main lobe (its low sidelobes, below the threshold, remain).
  assert.ok(bandPower(z, 430, 450, SR) < bandPower(open, 430, 450, SR) * 1e-2, 'loud partial removed in "quiet" mode');
  assert.ok(bandPower(z, 2990, 3010, SR) > bandPower(open, 2990, 3010, SR) * 0.5, 'quiet partial kept');
});

test('Band: spectral parameter modulation (a Control sweeps the band across a tone)', () => {
  let doc = defaultPatch(R);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  doc = setParam(doc, R, gen, 'component[0].freq', 1000).doc;
  let x = insertModule(doc, R, 'band', 1);
  const band = x.id;
  doc = x.doc;
  for (const [k, v] of Object.entries({ freq: 1000, width: 0.5, soft: 0, inGain: 0, outGain: -40 })) doc = setParam(doc, R, band, k, v).doc;
  x = insertModule(doc, R, 'control', 0);
  doc = setParam(x.doc, R, x.id, 'glide', 0).doc;
  doc = setParam(doc, R, x.id, 'value', 0).doc;
  doc = addModulation(doc, R, x.id, { moduleId: band, paramId: 'freq' as never }, { amount: 0.5, polarity: 'unipolar' }).doc; // up to +2 octaves
  const r = rig(doc);
  const lvl = () => rms(tail(r.h.renderSeconds(0.6)[0]!, 0.3));
  const inside = lvl();
  r.set(x.id, 'value', 1);
  const moved = lvl();
  assert.ok(Math.abs(r.effective(band, 'freq') - 4000) < 1e-6);
  assert.ok(db(moved / inside) < -30, `band moved off the tone: ${db(moved / inside)} dB`);
});

test('Band: analysis frames only while subscribed; the spectrum peak is where the tone is', () => {
  const g = graphOf(tone(1000), ['band', 'b', { inGain: 0, outGain: 0 }]);
  const none = render(g, 0.5, { telemetry: true });
  assert.equal(none.h.reports.filter((r) => r.type === 'analysis').length, 0);
  const { h } = render(g, 0.5, { telemetry: true, subscribe: ['b'] });
  const frames = h.reports.filter((r) => r.type === 'analysis');
  assert.ok(frames.length >= 10, `${frames.length} frames`);
  const d = (frames.at(-1) as { data: Float32Array }).data;
  const bins = (d.length - 2) / 2;
  let best = 0;
  for (let i = 0; i < bins; i++) if (d[bins + i]! > d[bins + best]!) best = i;
  const f = 20 * Math.pow(SR / 2 / 20, (best + 0.5) / bins);
  assert.ok(Math.abs(Math.log2(f / 1000)) < 0.1, `peak bin at ${f.toFixed(0)} Hz`);
});

/* ============================== Pitch ============================== */

test('Pitch: granular and spectral transposition are exact and keep the level; shift mode moves by Hz', () => {
  const ref = rms(tail(render(graphOf(tone(440)), 1.5).out[0]!));
  for (const mode of [0, 1])
    for (const st of [-12, -5, 7, 12]) {
      const y = tail(render(graphOf(tone(440), ['pitch', 'p', { mode, transpose: st }]), 1.5).out[0]!);
      const want = 440 * Math.pow(2, st / 12);
      assert.ok(Math.abs(peakFrequency(y, SR) - want) < want * 0.002, `mode ${mode} ${st} st: ${peakFrequency(y, SR)} vs ${want}`);
      assert.ok(Math.abs(db(rms(y) / ref)) < 1.5, `mode ${mode} ${st} st level ${db(rms(y) / ref)}`);
    }
  for (const hz of [100, -150, 1000]) {
    const y = tail(render(graphOf(tone(440), ['pitch', 'p', { mode: 2, shift: hz }]), 1).out[0]!);
    assert.ok(Math.abs(peakFrequency(y, SR) - (440 + hz)) < 0.5, `shift ${hz}: ${peakFrequency(y, SR)}`);
    // Single sideband: the mirror image (440 − hz) is suppressed.
    assert.ok(bandPower(y, 440 - hz - 5, 440 - hz + 5, SR) < bandPower(y, 440 + hz - 5, 440 + hz + 5, SR) * 1e-3);
  }
  // Ratio and fine combine with transpose: ×1.5 and +100 ct (= +1 st) → 440·1.5·2^(1/12)
  const y = tail(render(graphOf(tone(440), ['pitch', 'p', { mode: 1, ratio: 1.5, fine: 100 }]), 1.5).out[0]!);
  assert.ok(Math.abs(peakFrequency(y, SR) - 440 * 1.5 * Math.pow(2, 1 / 12)) < 1.5);
});

test('Pitch: modulation (Control → transpose) moves the pitch; mode switches crossfade without clicks', () => {
  let doc = defaultPatch(R);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  doc = setParam(doc, R, gen, 'component[0].freq', 440).doc;
  let x = insertModule(doc, R, 'pitch', 1);
  const pitch = x.id;
  doc = x.doc;
  x = insertModule(doc, R, 'control', 0);
  doc = setParam(x.doc, R, x.id, 'glide', 0).doc;
  doc = setParam(doc, R, x.id, 'value', 0).doc;
  doc = addModulation(doc, R, x.id, { moduleId: pitch, paramId: 'transpose' as never }, { amount: 1, polarity: 'unipolar' }).doc; // +12 st
  const r = rig(doc);
  r.seconds(0.5);
  r.set(x.id, 'value', 1);
  r.seconds(0.4);
  const y = tail(r.h.renderSeconds(0.6)[0]!, 0.5);
  assert.ok(Math.abs(peakFrequency(y, SR) - 880) < 2, `${peakFrequency(y, SR)}`);
  // Mode changes: granular → spectral → shift, all while playing.
  const all: number[] = [];
  for (const mode of [1, 2, 0]) {
    r.set(pitch, 'mode', mode);
    all.push(...r.h.renderSeconds(0.3)[0]!);
  }
  assertFinite(Float32Array.from(all));
  const natural = 0.5 * 2 * Math.PI * (1800 / SR); // the largest step of the highest partial present
  assert.ok(maxStep(Float32Array.from(all)) < natural * 3, `max step ${maxStep(Float32Array.from(all))}`);
});

test('Pitch: granular jitter stays in tune; extreme ratios stay finite', () => {
  const y = tail(render(graphOf(tone(440), ['pitch', 'p', { mode: 0, transpose: 7, jitter: 0.5 }]), 1.5).out[0]!);
  assert.ok(Math.abs(peakFrequency(y, SR) - 659.26) < 659.26 * 0.004, `${peakFrequency(y, SR)}`);
  for (const ratio of [0.125, 8]) for (const mode of [0, 1]) assertFinite(render(graphOf(noise(), ['pitch', 'p', { mode, ratio, transpose: ratio > 1 ? 48 : -48 }]), 1).out[0]!);
});

/* ============================== Comb ============================== */

test('Comb: feedback comb resonates at multiples of the frequency (positive) or odd half-multiples (negative)', () => {
  const y = tail(render(graphOf(noise(), ['comb', 'c', { freq: 200, voices: 1, relation: 0, spread: 0, decay: 2000, damping: 20000, mix: 1 }]), 2).out[0]!, 1.5);
  const at = (f: number) => bandPower(y, f - 4, f + 4, SR);
  for (const k of [1, 2, 3, 5]) assert.ok(at(k * 200) > 30 * at(k * 200 + 100), `peak at ${k * 200}`);
  const n = tail(render(graphOf(noise(), ['comb', 'c', { freq: 200, voices: 1, relation: 0, spread: 0, decay: 2000, damping: 20000, mix: 1, polarity: 1 }]), 2).out[0]!, 1.5);
  const atN = (f: number) => bandPower(n, f - 4, f + 4, SR);
  for (const f of [100, 300, 500]) assert.ok(atN(f) > 30 * atN(f + 100), `negative: peak at ${f}`);
});

test('Comb: feedforward structure makes notches (spectral shaper)', () => {
  const y = tail(render(graphOf(noise(), ['comb', 'c', { freq: 200, voices: 1, relation: 0, spread: 0, structure: 0, mix: 1 }]), 1.5).out[0]!, 1);
  const at = (f: number) => bandPower(y, f - 4, f + 4, SR);
  for (const f of [100, 300, 500]) assert.ok(at(f) < at(f + 100) / 50, `notch at ${f}: ${at(f)} vs ${at(f + 100)}`);
});

test('Comb: Decay sets the ring time (T60) and voices follow the frequency relationship', () => {
  const ring = (decay: number) => {
    const { h } = render(graphOf(tone(200, 0, 0), ['comb', 'c', { freq: 200, voices: 1, relation: 0, spread: 0, decay, damping: 20000, mix: 1 }]), 1);
    const idx = h.index!;
    h.rt.handle({ type: 'param/set', module: idx.moduleIndex.get('g')!, param: idx.layouts[idx.moduleIndex.get('g')!]!.indexOf['gain']!, value: -60, revision: h.revision });
    const out = h.renderSeconds(3)[0]!;
    const win = (t: number) => rms(out.subarray(Math.floor(t * SR), Math.floor(t * SR) + 2400));
    const ref = win(0.05);
    for (let t = 0.05; t < 2.9; t += 0.01) if (db(win(t) / ref) < -30) return (t - 0.05) * 2; // −30 dB × 2 ≈ T60
    return Infinity;
  };
  const t = ring(1000);
  assert.ok(Math.abs(t - 1.0) < 0.25, `T60 ≈ ${t} s for Decay 1000 ms`);
  assert.ok(ring(300) < t / 2);
  // Harmonic relation with 3 voices: resonances at f, 2f, 3f only reinforce the harmonic series;
  // the 'fifths' relation adds 1.5f, which the harmonic series lacks.
  const y = tail(render(graphOf(noise(), ['comb', 'c', { freq: 200, voices: 2, relation: 4, spread: 0, decay: 2000, damping: 20000, mix: 1 }]), 2).out[0]!, 1.5);
  assert.ok(bandPower(y, 296, 304, SR) > 10 * bandPower(y, 246, 254, SR), 'voice 2 at 1.5 × 200 = 300 Hz');
});

test('Comb: stable under extreme settings and fast delay modulation', () => {
  const { out } = render(graphOf(noise(0), ['comb', 'c', { freq: 40, voices: 8, relation: 6, decay: 30000, drive: 24, damping: 20000, structure: 1, mix: 1, gain: 12 }]), 20);
  for (const ch of out) {
    assertFinite(ch);
    assert.ok(peak(ch) < 8, `peak ${peak(ch)}`);
  }
  let doc = defaultPatch(R);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  doc = setParam(doc, R, gen, 'component[0].wave', 5).doc;
  let x = insertModule(doc, R, 'comb', 1);
  const comb = x.id;
  doc = setParam(x.doc, R, comb, 'decay', 5000).doc;
  doc = setParam(doc, R, comb, 'mix', 1).doc;
  x = insertModule(doc, R, 'agitation', 0);
  doc = setParam(x.doc, R, x.id, 'rate', 20).doc;
  doc = setParam(doc, R, x.id, 'mode', 6).doc;
  doc = addModulation(doc, R, x.id, { moduleId: comb, paramId: 'freq' as never }, { amount: 0.6 }).doc;
  doc = addModulation(doc, R, x.id, { moduleId: comb, paramId: 'decay' as never }, { amount: 0.5 }).doc;
  const r = rig(doc);
  for (let s = 0; s < 10; s++) for (const ch of r.h.renderSeconds(1)) {
    assertFinite(ch);
    assert.ok(peak(ch) < 8);
  }
});

test('Comb: Distribute places voices across channels; Spread detunes channels', () => {
  const y = render(graphOf(noise(), ['comb', 'c', { freq: 200, voices: 2, relation: 3, spread: 0, decay: 2000, damping: 20000, mix: 1, distribute: 1 }]), 2).out;
  const l = tail(y[0]!, 1.5);
  const rr = tail(y[1]!, 1.5);
  // Voice 1 (200 Hz series) on the left only, voice 2 (400 Hz series) on the right only: 600 Hz is only voice 1's.
  assert.ok(bandPower(l, 596, 604, SR) > 20 * bandPower(rr, 596, 604, SR));
  const s = render(graphOf(noise(), ['comb', 'c', { freq: 300, voices: 1, relation: 1, spread: 100, decay: 3000, damping: 20000, mix: 1, distribute: 0 }]), 2).out;
  const lo = bandPower(tail(s[0]!, 1.5), 280, 289, SR);
  const hi = bandPower(tail(s[1]!, 1.5), 311, 320, SR);
  assert.ok(lo > bandPower(tail(s[1]!, 1.5), 280, 289, SR) * 10 && hi > bandPower(tail(s[0]!, 1.5), 311, 320, SR) * 10, 'left −100 ct, right +100 ct');
});

/* ============================== Viz ============================== */

test('Viz: passes audio through bit-exactly', () => {
  const ref = render(graphOf(noise()), 0.3).out;
  const out = render(graphOf(noise(), ['viz', 'v']), 0.3).out;
  // After the 1 ms connection fade-ins (two connections here, one in the reference), identical.
  for (let c = 0; c < 2; c++) for (let i = SR / 100; i < out[c]!.length; i++) assert.equal(out[c]![i], ref[c]![i]);
});

function vizFrames(g: PatchGraph, seconds = 0.6, setup?: (h: ReturnType<typeof render>['h']) => void) {
  const h = createHarness({ registry: runtimeRegistry, hwOut: 2, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: 0, releaseMs: 100 }, dcBlock: false });
  h.rt.handle({ type: 'telemetry/subscribe', streams: [{ kind: 'engine', maxHz: 30 }] });
  h.rt.handle({ type: 'analysis/subscribe', moduleId: 'v', on: true });
  h.apply(g, { fadeMs: 1 });
  setup?.(h);
  h.renderSeconds(seconds);
  return h.reports.filter((r) => r.type === 'analysis').map((r) => (r as { data: Float32Array }).data);
}

test('Viz: analysis accuracy: peak, RMS, spectrum peak and level, triggered scope', () => {
  // 1 kHz sine at −6 dB on the first channel only (Gen position 0 = first channel): amplitude 0.5
  const frames = vizFrames(graphOf(tone(1000, -6), ['viz', 'v', { channel: 3 }]));
  const d = frames.at(-1)!;
  assert.equal(d[0], 1);
  const amp = 0.5;
  const pk = d[VIZ_HEADER]!;
  const r = d[VIZ_HEADER + 1]!;
  assert.ok(Math.abs(pk - amp) < 0.01 && Math.abs(r - amp / Math.SQRT2) < 0.01, `peak ${pk}, rms ${r}`);
  const specAt = VIZ_HEADER + 4 + VIZ_SCOPE_POINTS;
  let best = 0;
  for (let b = 0; b < VIZ_SPEC_BINS; b++) if (d[specAt + b]! > d[specAt + best]!) best = b;
  const f = 20 * Math.pow(SR / 2 / 20, (best + 0.5) / VIZ_SPEC_BINS);
  assert.ok(Math.abs(Math.log2(f / 1000)) < 0.05, `spectrum peak ${f} Hz`);
  assert.ok(Math.abs(d[specAt + best]! - db(amp)) < 1.5, `spectrum level ${d[specAt + best]} vs ${db(amp)}`);
  // Scope triggered on a rising zero crossing: it starts near 0 and rises.
  const sc = VIZ_HEADER + 4;
  assert.equal(d[7], 1);
  assert.ok(Math.abs(d[sc]!) < 0.05 && d[sc + 3]! > d[sc]!);
});

test('Viz: channel analysis (all, sum, side, single channel) and correlation', () => {
  // Gen position: 0 = first channel, 0.5 = centre, 1 = last.
  const pan = (p: number): Mod => ['gen', 'g', { 'component[0].freq': 300, 'component[0].amp': -6, 'component[0].pos': p }, { components: 1 }];
  const all = vizFrames(graphOf(pan(0), ['viz', 'v', { channel: 0 }])).at(-1)!;
  assert.equal(all[0], 2);
  assert.ok(all[VIZ_HEADER]! > 0.4 && all[VIZ_HEADER + 4]! < 1e-6, 'all: lane 1 loud, lane 2 silent');
  const second = vizFrames(graphOf(pan(0), ['viz', 'v', { channel: 4 }])).at(-1)!;
  assert.ok(second[0] === 1 && second[VIZ_HEADER]! < 1e-6, 'channel 2 alone: silent');
  const sum = vizFrames(graphOf(pan(0), ['viz', 'v', { channel: 1 }])).at(-1)!;
  assert.ok(Math.abs(sum[VIZ_HEADER]! - all[VIZ_HEADER]! / 2) < 0.01, 'sum = average of lanes');
  const centre = vizFrames(graphOf(pan(0.5), ['viz', 'v', { channel: 2 }])).at(-1)!;
  assert.ok(centre[VIZ_HEADER]! < 1e-6, 'side of a centred source: 0');
  assert.ok(Math.abs(vizFrames(graphOf(pan(0.5), ['viz', 'v'])).at(-1)![4]! - 1) < 1e-6, 'correlation of identical lanes: +1');
  // Gain's Invert flips every lane, so invert only via width −… instead: a hard-left and a hard-right source in antiphase.
  const anti = graphOf(['gen', 'g', { 'component[0].freq': 300, 'component[0].amp': -6, 'component[0].pos': 0, 'component[1].on': 1, 'component[1].freq': 300, 'component[1].phase': 180, 'component[1].amp': -6, 'component[1].pos': 1 }, { components: 2 }], ['viz', 'v']);
  assert.ok(Math.abs(vizFrames(anti).at(-1)![4]! + 1) < 1e-3, 'antiphase lanes: −1');
});

test('Viz: frames only while subscribed; Freeze stops them; analysis cost is small', () => {
  const g = graphOf(noise(), ['viz', 'v']);
  const h = createHarness({ registry: runtimeRegistry, hwOut: 2, outputDefaults: false });
  h.rt.handle({ type: 'telemetry/subscribe', streams: [{ kind: 'engine', maxHz: 30 }] });
  h.apply(g, { fadeMs: 1 });
  h.renderSeconds(0.5);
  assert.equal(h.reports.filter((r) => r.type === 'analysis').length, 0, 'no subscription, no frames');
  h.rt.handle({ type: 'analysis/subscribe', moduleId: 'v', on: true });
  h.renderSeconds(0.5);
  const n1 = h.reports.filter((r) => r.type === 'analysis').length;
  assert.ok(n1 >= 13 && n1 <= 16, `≈ 15 frames in 0.5 s at 30 Hz: ${n1}`);
  const vi = h.index!.moduleIndex.get('v')!;
  h.rt.handle({ type: 'param/set', module: vi, param: 0, value: 1, revision: h.revision });
  h.renderSeconds(0.5);
  assert.equal(h.reports.filter((r) => r.type === 'analysis').length, n1, 'frozen: no new frames');
  // Cost of one analysis frame (2 lanes: scope, 4096-point FFT, meters) on this machine.
  const k = new VizKernel();
  const layout = layoutFor(R.get('viz')!, {});
  k.init({ sampleRate: SR, maxFrames: Q, channels: 2, seed: 1 as never, layout, config: {} });
  const bus = { channels: 2, data: [new Float32Array(Q).map(() => Math.random() - 0.5), new Float32Array(Q).map(() => Math.random() - 0.5)] };
  const params = { value: (i: number) => [0, 0, 20, 1, 0.6][i] ?? 0, laneValue: () => 0, buffer: () => new Float32Array(Q), changed: () => false };
  for (let q = 0; q < 400; q++) k.process({ frames: Q, currentFrame: 0, inputs: [bus], outputs: [{ channels: 2, data: [new Float32Array(Q), new Float32Array(Q)] }], params, events: null as never, emit: null as never });
  let bytes = 0;
  const sink = { analysis: true, scalar: () => {}, frame: (_k: number, v: Float32Array, len: number) => (bytes = len * 4) };
  const t0 = performance.now();
  for (let i = 0; i < 60; i++) k.writeTelemetry(sink);
  const ms = (performance.now() - t0) / 60;
  assert.ok(ms < 3, `analysis frame takes ${ms.toFixed(2)} ms (budget: well under the 33 ms frame interval)`);
  assert.ok(bytes < 8000, `frame size ${bytes} bytes`);
});

/* ============================== Module interaction ============================== */

test('all four: insert, parameters exposed to modulation, bypass (dry through), duplicate, serialise and restore', () => {
  for (const type of ['band', 'pitch', 'comb', 'viz']) {
    let doc = defaultPatch(R);
    const r = insertModule(doc, R, type, 1);
    doc = r.doc;
    const desc = R.get(type)!;
    const specs = layoutFor(desc, doc.graph.modules.find((m) => m.id === r.id)!.config).specs;
    const mod = modulatableParams(R, doc.graph, r.id);
    assert.ok(mod.length >= specs.length - 1, `${type}: ${mod.length} of ${specs.length} parameters modulatable`);
    // Serialise with changed values and config.
    const first = specs.find((s) => s.type === 'continuous')!;
    doc = setParam(doc, R, r.id, first.id, (first.min + first.max) / 2).doc;
    if (type === 'band' || type === 'pitch') doc = setModuleConfig(doc, R, r.id, { fftSize: 1024 });
    const back = parsePatch(serializePatch(doc), R);
    assert.equal(back.warnings.length, 0);
    assert.deepEqual(back.doc.graph.modules.find((m) => m.id === r.id)!.params, doc.graph.modules.find((m) => m.id === r.id)!.params);
    assert.deepEqual(back.doc.graph.modules.find((m) => m.id === r.id)!.config, doc.graph.modules.find((m) => m.id === r.id)!.config);
    // Duplicate and run: both copies process, finite.
    const dup = duplicateModule(doc, R, r.id);
    const out = rig(dup.doc).h.renderSeconds(0.5);
    out.forEach((c) => assertFinite(c));
    // Bypass: the module passes its input through (the patch without it).
    const by = setBypass(doc, r.id, true);
    const ref = rig(defaultPatch(R)).h.renderSeconds(0.6)[0]!;
    const bo = rig(by).h.renderSeconds(0.6)[0]!;
    assert.ok(Math.abs(rms(tail(bo, 0.3)) - rms(tail(ref, 0.3))) < 1e-4, `${type} bypassed: ${rms(tail(bo, 0.3))} vs ${rms(tail(ref, 0.3))}`);
  }
});

test('example patch: the spectral lab loads cleanly and runs (finite, no faults)', async () => {
  const { readFileSync } = await import('node:fs');
  const r = parsePatch(readFileSync(new URL('../fixtures/patches/m4-spectral-lab.field.json', import.meta.url), 'utf8'), R);
  assert.equal(r.warnings.length, 0, r.warnings.join('; '));
  const rr = rig(r.doc);
  for (let s = 0; s < 4; s++) for (const ch of rr.h.renderSeconds(1)) assertFinite(ch);
  assert.ok(rms(tail(rr.h.renderSeconds(0.5)[0]!, 0.4)) > 1e-3, 'audible');
  assert.ok(!rr.h.reports.some((x) => x.type === 'module/fault'));
});
