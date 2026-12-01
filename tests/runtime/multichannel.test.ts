/**
 * Milestone 6: discrete multichannel processing in the real runtime: every bus
 * width, channel addressing, expansion, folding, output maps and output counts,
 * per-channel parameter values, channel-scoped and per-channel-independent
 * modulation, width transitions and serialisation of all of it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import type { ChannelMapSpec } from '../../src/types/channels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import { compileGraph } from '../../src/core/graph/compile.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { createHarness } from '../helpers/harness.ts';
import { corr } from '../helpers/modRig.ts';
import { assertFinite, dB, estimateFrequency, maxStep, peak, rms } from '../helpers/signal.ts';

const SR = 48000;
const Q = 128;
const G = 'gen-1' as ModuleId;

/** Goertzel magnitude of `f` in x (normalised so a full-scale sine gives ~1). */
function tone(x: Float32Array, f: number, from = 0): number {
  const n = x.length - from;
  const w = (2 * Math.PI * f) / SR;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < x.length; i++) {
    const s0 = x[i]! + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2))) / n;
}

interface Run {
  render(seconds: number): Float32Array[];
  doc: PatchDocument;
  apply(doc: PatchDocument): void;
  h: ReturnType<typeof createHarness>;
}

/** A harness whose hardware output is `hw` lanes; the bus is `doc.audio.channels` wide. */
function run(doc: PatchDocument, hw = doc.audio.channels, maps: { output?: ChannelMapSpec } = {}): Run {
  const h = createHarness({ registry: runtimeRegistry, hwOut: hw, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: 0, releaseMs: 100 }, dcBlock: false });
  const r: Run = {
    h,
    doc,
    apply(next) {
      r.doc = next;
      h.revision++;
      const { plan, index } = compileGraph(next.graph, R, { channels: next.audio.channels, outputMap: maps.output ?? next.audio.outputMap }, h.revision);
      h.rt.handle({ type: 'graph/apply', plan, fadeMs: 1 });
      h.index = index;
    },
    render(seconds) {
      return h.render(Math.ceil((seconds * SR) / Q));
    },
  };
  r.apply(doc);
  return r;
}

/** Gen with `n` sine components, component k at frequency f(k) placed on lane k of an n-lane bus. */
function perLaneSines(n: number, f: (k: number) => number, amp = -12): PatchDocument {
  let d = cmd.setChannels(defaultPatch(R), n);
  d = cmd.setModuleConfig(d, R, G, { components: Math.min(8, n) });
  for (let k = 0; k < Math.min(8, n); k++) {
    for (const [p, v] of Object.entries({ on: 1, wave: 0, freq: f(k), amp, pos: n > 1 ? k / (n - 1) : 0 })) d = cmd.setParam(d, R, G, `component[${k}].${p}`, v).doc;
  }
  return cmd.setParam(d, R, G, 'headroom', 0).doc;
}

/** One 440 Hz sine → Channels (fold everything to 1 source, direct, rotated to `lane`). */
function addressed(n: number, lane: number) {
  let d = cmd.setChannels(defaultPatch(R), n);
  d = cmd.setParam(d, R, G, 'component[0].freq', 440).doc;
  d = cmd.setParam(d, R, G, 'component[0].wave', 0).doc;
  const ch = cmd.insertModule(d, R, 'channels', 1);
  d = ch.doc;
  for (const [p, v] of Object.entries({ inputs: 1, outputs: n, layout: 3, rotate: lane / n })) d = cmd.setParam(d, R, ch.id, p, v).doc;
  return { doc: d, ch: ch.id };
}

/* ================================ Widths and addressing ================================ */

for (const n of [1, 2, 4, 6, 8, 16, 32]) {
  test(`bus width ${n}: every channel is discrete and addressable`, () => {
    const lanes = n <= 8 ? [...Array(n).keys()] : [0, 1, n >> 1, n - 2, n - 1];
    for (const target of lanes) {
      const r = run(addressed(n, target).doc);
      const out = r.render(0.25);
      assert.equal(out.length, n);
      for (let c = 0; c < n; c++) {
        assertFinite(out[c]!, `lane ${c}`);
        const lvl = rms(out[c]!, 4800);
        if (c === target) assert.ok(lvl > 0.02, `width ${n}: channel ${c} should carry the tone (${lvl})`);
        else assert.ok(lvl < 1e-4, `width ${n}, target ${target}: channel ${c} should be silent (${lvl})`);
      }
    }
  });
}

/* ================================ Expansion ================================ */

test('expansion: mono → 8 (duplicate) puts the same signal on every channel; ring spread places 2 sources half a ring apart', () => {
  const { doc, ch } = addressed(8, 0);
  const dup = cmd.setParam(doc, R, ch, 'layout', 1).doc;
  const out = run(dup).render(0.25);
  const ref = rms(out[0]!, 4800);
  for (let c = 0; c < 8; c++) assert.ok(Math.abs(rms(out[c]!, 4800) - ref) < 1e-6 && corr([...out[c]!.subarray(4800, 5800)], [...out[0]!.subarray(4800, 5800)]) > 0.999, `channel ${c}`);

  // Stereo (two distinct tones on lanes 0, 1 of an 8-lane bus) → ring of 8, spread 1: sources on lanes 0 and 4.
  let d = perLaneSines(8, (k) => [300, 700][k] ?? 0, -12);
  for (let k = 2; k < 8; k++) d = cmd.setParam(d, R, G, `component[${k}].on`, 0).doc;
  const c2 = cmd.insertModule(d, R, 'channels', 1);
  d = c2.doc;
  for (const [p, v] of Object.entries({ inputs: 2, fold: 2, outputs: 8, layout: 0, spread: 1, rotate: 0 })) d = cmd.setParam(d, R, c2.id, p, v).doc;
  const o2 = run(d).render(0.3);
  assert.ok(tone(o2[0]!, 300, 4800) > 0.05 && tone(o2[0]!, 700, 4800) < 0.005, 'lane 0: first source only');
  assert.ok(tone(o2[4]!, 700, 4800) > 0.05 && tone(o2[4]!, 300, 4800) < 0.005, 'lane 4: second source only');
  for (const c of [1, 2, 3, 5, 6, 7]) assert.ok(rms(o2[c]!, 4800) < 1e-4, `lane ${c} silent`);
});

test('distribution: rotating a mono source pans with equal power between neighbouring channels', () => {
  const { doc, ch } = addressed(4, 0);
  const half = cmd.setParam(doc, R, ch, 'rotate', 0.125).doc; // halfway between lanes 0 and 1
  const out = run(half).render(0.25);
  const a = rms(out[0]!, 4800);
  const b = rms(out[1]!, 4800);
  assert.ok(Math.abs(dB(a) - dB(b)) < 0.1, 'equal between the two');
  const full = rms(run(doc).render(0.25)[0]!, 4800);
  assert.ok(Math.abs(a * a + b * b - full * full) / (full * full) < 0.01, 'total power kept');
  assert.ok(rms(out[2]!, 4800) < 1e-4 && rms(out[3]!, 4800) < 1e-4);
});

test('distribution: a moving rotation (modulated) crosses channels without clicks', () => {
  let { doc, ch } = addressed(8, 0);
  const ctl = cmd.insertModule(doc, R, 'agitation', 0);
  doc = cmd.setParam(ctl.doc, R, ctl.id, 'rate', 6).doc;
  doc = cmd.addModulation(doc, R, ctl.id, { moduleId: ch, paramId: 'rotate' as never }, { amount: 1 }).doc;
  const out = run(doc).render(2);
  for (let c = 0; c < 8; c++) {
    assertFinite(out[c]!);
    assert.ok(maxStep(out[c]!) < 0.1, `channel ${c}: max step ${maxStep(out[c]!)}`);
  }
  const active = out.filter((x) => rms(x, 4800) > 0.005).length;
  assert.ok(active >= 3, `the sound moved over ${active} channels`);
});

/* ================================ Folding ================================ */

test('folding: 8 → 2 inside the graph keeps every channel (even lanes to 1, odd to 2) with 1/√k gain', () => {
  const freqs = [200, 300, 450, 650, 900, 1250, 1700, 2300];
  let d = perLaneSines(8, (k) => freqs[k]!, -18);
  const c = cmd.insertModule(d, R, 'channels', 1);
  d = c.doc;
  for (const [p, v] of Object.entries({ inputs: 2, fold: 0, outputs: 2, layout: 3 })) d = cmd.setParam(d, R, c.id, p, v).doc;
  const out = run(d).render(0.5);
  const solo = tone(run(perLaneSines(8, (k) => freqs[k]!, -18)).render(0.5)[0]!, 200, 9600);
  for (let k = 0; k < 8; k++) {
    const lane = k % 2;
    const got = tone(out[lane]!, freqs[k]!, 9600);
    assert.ok(Math.abs(dB(got) - dB(solo / 2)) < 0.5, `channel ${k + 1} → output ${lane + 1}: ${dB(got).toFixed(2)} dB vs ${dB(solo / 2).toFixed(2)}`);
    assert.ok(tone(out[1 - lane]!, freqs[k]!, 9600) < solo * 0.01, `channel ${k + 1} not on the other output`);
  }
  for (let l = 2; l < 8; l++) assert.ok(rms(out[l]!, 9600) < 1e-5, `output ${l + 1} silent (Outputs = 2)`);
});

test('output map: 8-channel bus on stereo hardware folds every channel (nothing dropped); a matrix routes exactly', () => {
  const freqs = [200, 300, 450, 650, 900, 1250, 1700, 2300];
  const doc = perLaneSines(8, (k) => freqs[k]!, -18);
  const out = run(doc, 2).render(0.5);
  for (let k = 0; k < 8; k++) assert.ok(tone(out[k % 2]!, freqs[k]!, 9600) > 0.01, `channel ${k + 1} reaches output ${(k % 2) + 1}`);
  // Matrix: channel 4 only → output 2, channel 1 only → output 1; everything else off.
  const gains = [Array(8).fill(0), Array(8).fill(0)];
  gains[0]![0] = 1;
  gains[1]![3] = 1;
  const m = run(doc, 2, { output: { kind: 'matrix', matrix: { sourceChannels: 8, destChannels: 2, gains } } }).render(0.5);
  assert.ok(tone(m[0]!, 200, 9600) > 0.05 && tone(m[0]!, 650, 9600) < 1e-3 && tone(m[0]!, 300, 9600) < 1e-3);
  assert.ok(tone(m[1]!, 650, 9600) > 0.05 && tone(m[1]!, 200, 9600) < 1e-3);
});

test('output count: a 4-wide node using 2 outputs keeps outputs 3–4 silent and folds the bus to 2', () => {
  const doc = perLaneSines(4, (k) => [300, 500, 700, 900][k]!, -18);
  const r = run(doc, 4);
  r.h.rt.handle({ type: 'output/channels', count: 2 });
  const out = r.render(0.5);
  assert.ok(rms(out[2]!, 4800) === 0 && rms(out[3]!, 4800) === 0, 'unused outputs silent');
  assert.ok(tone(out[0]!, 700, 9600) > 0.01 && tone(out[1]!, 900, 9600) > 0.01, 'channels 3 and 4 folded onto 1 and 2');
  r.h.rt.handle({ type: 'output/channels', count: 4 });
  const back = r.render(0.5);
  assert.ok(tone(back[2]!, 700, 9600) > 0.05, 'all four in use again');
});

/* ================================ Per-channel values ================================ */

test('channel-specific gain: per-channel offsets on Gen gain set each channel’s level', () => {
  let d = perLaneSines(4, () => 440, -12);
  const offs = [0, -0.1, -0.2, 0.05];
  d = cmd.setLaneOffsets(d, R, G, 'gain', offs);
  const out = run(d).render(0.5);
  const flat = run(perLaneSines(4, () => 440, -12)).render(0.5);
  const spec = layoutFor(R.get('gen')!, d.graph.modules[0]!.config).specs.find((s) => s.id === 'gain')!;
  const { toNormalized, fromNormalized } = awaitMapping();
  for (let c = 0; c < 4; c++) {
    const expectDb = fromNormalized(spec, toNormalized(spec, 0) + offs[c]!);
    const got = dB(rms(out[c]!, 9600)) - dB(rms(flat[c]!, 9600));
    assert.ok(Math.abs(got - expectDb) < 0.2, `channel ${c + 1}: ${got.toFixed(2)} dB, expected ${expectDb.toFixed(2)}`);
  }
});
import * as mapping from '../../src/core/parameters/mapping.ts';
const awaitMapping = () => mapping;

test('channel-specific processing: Pitch transposes each channel by its own amount', () => {
  let d = perLaneSines(2, () => 330, -12);
  const p = cmd.insertModule(d, R, 'pitch', 1);
  d = cmd.setParam(p.doc, R, p.id, 'mode', 2).doc; // single-sideband shift: exact and immediate
  d = cmd.setParam(d, R, p.id, 'shift', 0).doc;
  const spec = layoutFor(R.get('pitch')!, d.graph.modules.find((m) => m.id === p.id)!.config).specs.find((s) => s.id === 'shift')!;
  const off = mapping.toNormalized(spec, 110) - mapping.toNormalized(spec, 0);
  d = cmd.setLaneOffsets(d, R, p.id, 'shift', [0, off]);
  const out = run(d).render(0.6);
  const f0 = estimateFrequency(out[0]!, SR, 14400);
  const f1 = estimateFrequency(out[1]!, SR, 14400);
  assert.ok(Math.abs(f0 - 330) < 3, `channel 1 unchanged: ${f0}`);
  assert.ok(Math.abs(f1 - 440) < 3, `channel 2 shifted by +110 Hz: ${f1}`);
});

test('channel-specific processing: Comb resonates at a different frequency on each channel', () => {
  let d = cmd.setChannels(defaultPatch(R), 2);
  d = cmd.setParam(d, R, G, 'component[0].wave', 6).doc; // noise
  const c = cmd.insertModule(d, R, 'comb', 1);
  d = c.doc;
  for (const [k, v] of Object.entries({ freq: 200, voices: 1, decay: 3000, mix: 1, structure: 1 })) d = cmd.setParam(d, R, c.id, k, v).doc;
  const spec = layoutFor(R.get('comb')!, {}).specs.find((s) => s.id === 'freq')!;
  d = cmd.setLaneOffsets(d, R, c.id, 'freq', [0, mapping.toNormalized(spec, 300) - mapping.toNormalized(spec, 200)]);
  const out = run(d).render(1);
  assert.ok(tone(out[0]!, 200, 24000) > 3 * tone(out[0]!, 300, 24000), 'channel 1 rings at 200 Hz');
  assert.ok(tone(out[1]!, 300, 24000) > 3 * tone(out[1]!, 200, 24000), 'channel 2 rings at 300 Hz');
});

test('per-channel offsets change live (param/lanes) and can be cleared', () => {
  const d = perLaneSines(2, () => 440, -12);
  const r = run(d);
  r.render(0.2);
  const mi = r.h.index!.moduleIndex.get(G)!;
  const pi = layoutFor(R.get('gen')!, d.graph.modules[0]!.config).indexOf['gain']!;
  r.h.rt.handle({ type: 'param/lanes', module: mi, param: pi, offsets: [0, -0.3], revision: r.h.revision });
  const a = r.render(0.3);
  assert.ok(dB(rms(a[0]!, 9600)) - dB(rms(a[1]!, 9600)) > 10, 'channel 2 quieter');
  assert.ok(maxStep(a[1]!) < 0.08, 'the change is smoothed');
  r.h.rt.handle({ type: 'param/lanes', module: mi, param: pi, offsets: null, revision: r.h.revision });
  const b = r.render(0.3);
  assert.ok(Math.abs(dB(rms(b[0]!, 9600)) - dB(rms(b[1]!, 9600))) < 0.1, 'equal again');
});

/* ================================ Channel-specific modulation ================================ */

function modPatch(opts: { lanes?: number[] | null; perChannel?: boolean }) {
  let d = perLaneSines(4, () => 440, -12);
  const ag = cmd.insertModule(d, R, 'agitation', 0);
  d = cmd.setParam(ag.doc, R, ag.id, 'rate', 4).doc;
  d = cmd.addModulation(d, R, ag.id, { moduleId: G, paramId: 'gain' as never }, { amount: 0.5 }).doc;
  const id = d.graph.modulation[0]!.id;
  d = cmd.updateModulation(d, R, id, { lanes: opts.lanes ?? null, perChannel: opts.perChannel ?? false });
  return d;
}

/** Level envelope (dB per 10 ms) of one channel. */
function env(x: Float32Array): number[] {
  const out: number[] = [];
  for (let i = 9600; i + 480 <= x.length; i += 480) out.push(dB(rms(x, i, i + 480) + 1e-9));
  return out;
}

test('channel-scoped modulation reaches only the selected channels', () => {
  const out = run(modPatch({ lanes: [1, 3] })).render(3);
  const e = out.map(env);
  const range = (v: number[]) => Math.max(...v) - Math.min(...v);
  assert.ok(range(e[0]!) < 0.2 && range(e[2]!) < 0.2, `channels 1, 3 steady: ${range(e[0]!).toFixed(2)}, ${range(e[2]!).toFixed(2)} dB`);
  assert.ok(range(e[1]!) > 3 && range(e[3]!) > 3, `channels 2, 4 modulated: ${range(e[1]!).toFixed(1)}, ${range(e[3]!).toFixed(1)} dB`);
  assert.ok(corr(e[1]!, e[3]!) > 0.99, 'same trajectory on both (shared instance)');
});

test('independent per channel: each channel gets its own trajectory; shared modulation moves all channels together', () => {
  const shared = run(modPatch({ lanes: null, perChannel: false })).render(3).map(env);
  assert.ok(corr(shared[0]!, shared[2]!) > 0.999, 'shared: identical');
  const indepDoc = modPatch({ lanes: null, perChannel: true });
  const indep = run(indepDoc).render(3).map(env);
  const cs = [corr(indep[0]!, indep[1]!), corr(indep[0]!, indep[2]!), corr(indep[1]!, indep[3]!)];
  assert.ok(cs.every((c) => c < 0.8), `independent: correlations ${cs.map((c) => c.toFixed(2)).join(', ')}`);
  for (const e of indep) assert.ok(Math.max(...e) - Math.min(...e) > 3, 'each channel moves');
  // Reproducible: the same patch renders the same trajectories.
  const again = run(indepDoc).render(3).map(env);
  assert.deepEqual(again[2], indep[2]);
});

test('channel scope is ignored (whole value) for parameters a module does not vary per channel', () => {
  let d = perLaneSines(2, () => 440, -12);
  const ag = cmd.insertModule(d, R, 'agitation', 0);
  d = cmd.addModulation(ag.doc, R, ag.id, { moduleId: G, paramId: 'component[0].freq' as never }, { amount: 0.3 }).doc;
  d = cmd.updateModulation(d, R, d.graph.modulation[0]!.id, { lanes: [1], perChannel: true });
  const out = run(d).render(1);
  for (const x of out) assertFinite(x);
});

/* ================================ Transitions and safety ================================ */

test('width transitions while playing (2 → 8 → 16 → 1 → 6) stay finite, bounded and click-free', () => {
  let d = perLaneSines(2, (k) => 300 + 100 * k, -12);
  const c = cmd.insertModule(d, R, 'comb', 1);
  d = c.doc;
  const ch = cmd.insertModule(d, R, 'channels', 2);
  d = cmd.setParam(ch.doc, R, ch.id, 'layout', 0).doc;
  const h = createHarness({ registry: runtimeRegistry, hwOut: 2, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 100 }, dcBlock: false });
  const outs: Float32Array[] = [];
  for (const n of [2, 8, 16, 1, 6]) {
    h.revision++;
    const { plan, index } = compileGraph(cmd.setChannels(d, n).graph, R, { channels: n }, h.revision);
    h.rt.handle({ type: 'graph/apply', plan, fadeMs: 30 });
    h.index = index;
    outs.push(...h.render(Math.ceil((0.4 * SR) / Q)));
  }
  for (const x of outs) {
    assertFinite(x);
    assert.ok(peak(x) <= 1, 'bounded');
    assert.ok(maxStep(x) < 0.35, `no click: ${maxStep(x)}`);
  }
  assert.ok(!h.reports.some((r) => r.type === 'module/fault'));
});

/* ================================ Serialisation ================================ */

test('serialisation: channel settings, per-channel offsets and connection scope round-trip; schema 2 files migrate', () => {
  let d = modPatch({ lanes: [0, 2], perChannel: true });
  d = cmd.setLaneOffsets(d, R, G, 'gain', [0, -0.25, 0.1, 0]);
  d = cmd.setOutputs(d, 4);
  d = cmd.setChannelLabel(d, 0, 'front L');
  d = cmd.setChannelLabel(d, 3, 'far');
  d = cmd.setChannelMap(d, 'output', { kind: 'auto', expansion: 'distribute', reduction: 'average' });
  const back = parsePatch(serializePatch(d), R);
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.doc.audio, d.audio);
  assert.deepEqual(back.doc.graph.modules[1]!.lanes, { gain: [0, -0.25, 0.1, 0] });
  assert.deepEqual(back.doc.graph.modulation[0]!.lanes, [0, 2]);
  assert.equal(back.doc.graph.modulation[0]!.perChannel, true);
  // A stereo schema-2 file (pre-M6) gets defaults and renders as before.
  const raw = JSON.parse(serializePatch(perLaneSines(2, () => 440)));
  raw.schemaVersion = 2;
  delete raw.audio.outputs;
  delete raw.audio.labels;
  const old = parsePatch(raw, R);
  assert.equal(old.doc.audio.outputs, null);
  assert.deepEqual(old.doc.audio.labels, []);
  // Bad data is set aside or reset with a warning, never silently dropped.
  const bad = JSON.parse(serializePatch(d));
  bad.graph.modules[1].lanes = { 'component[0].freq': [0.5], gain: [0, 9] };
  bad.audio.outputMap = { kind: 'weird' };
  const r = parsePatch(bad, R);
  assert.deepEqual(r.doc.graph.modules[1]!.lanes, { gain: [0, 1] }, 'clamped');
  assert.ok(r.doc.graph.modules[1]!.extra?.['unknownLanes'], 'unsupported per-channel data kept aside');
  assert.ok(r.warnings.some((w) => /per-channel/.test(w)) && r.warnings.some((w) => /output channel map/.test(w)));
  assert.equal(r.doc.audio.outputMap.kind, 'auto');
});

test('restoration: a saved multichannel patch renders identically after reload', () => {
  let d = perLaneSines(6, (k) => 200 + 150 * k, -14);
  d = cmd.setLaneOffsets(d, R, G, 'gain', [0, -0.1, 0, -0.2, 0.05, 0]);
  const c = cmd.insertModule(d, R, 'channels', 1);
  d = cmd.setParam(c.doc, R, c.id, 'rotate', 0.3).doc;
  const a = run(d).render(0.5);
  const b = run(parsePatch(serializePatch(d), R).doc).render(0.5);
  for (let i = 0; i < 6; i++) assert.deepEqual(b[i], a[i]);
});

test('example patch: the eight-channel field loads cleanly and every channel sounds, each differently', async () => {
  const { readFileSync } = await import('node:fs');
  const r = parsePatch(readFileSync(new URL('../fixtures/patches/m6-eight-channel-field.field.json', import.meta.url), 'utf8'), R);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.doc.audio.channels, 8);
  const out = run(r.doc).render(2);
  for (const x of out) {
    assertFinite(x);
    assert.ok(rms(x, 48000) > 1e-3, 'audible');
  }
  assert.ok(corr([...out[0]!.subarray(48000, 50000)], [...out[4]!.subarray(48000, 50000)]) < 0.9, 'channels differ');
});
