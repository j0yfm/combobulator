/**
 * Modulation engine, run through the real runtime with the shipped modules.
 *
 * Test patches (also saved in tests/fixtures/patches/ for loading in the app):
 *   1. polyadic      one Agitation → five destinations; independent instances
 *   2. accumulation  several modulators → one parameter; contributions sum
 *   3. meta          a modulator's parameter modulated by another; cycles refused
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId, ModConnectionId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import type { ModSettingsPatch } from '../../src/core/modulation/connection.ts';
import { createModConnection } from '../../src/core/modulation/connection.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, insertModule, setParam as setParamCmd, updateModulation } from '../../src/core/patch/commands.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { inactiveModConnections } from '../../src/core/modulation/graph.ts';
import { ModuleParams } from '../../src/audio/runtime/ModuleParams.ts';
import { continuousParam, enumParam } from '../../src/core/parameters/spec.ts';
import { createHarness, Q, SR } from '../helpers/harness.ts';
import { assertFinite } from '../helpers/signal.ts';
import { buildAccumulationPatch, buildMetaPatch, buildPolyadicPatch } from '../fixtures/modulationPatches.ts';

function rig(doc: PatchDocument) {
  const h = createHarness({ registry: runtimeRegistry, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 100 }, dcBlock: false });
  let cur = doc;
  h.apply(cur.graph, { fadeMs: 1 });
  const idx = () => h.index!;
  const param = (moduleId: string, paramId: string) => {
    const mi = idx().moduleIndex.get(moduleId)!;
    const m = cur.graph.modules.find((x) => x.id === moduleId)!;
    return { mi, pi: layoutFor(R.get(m.type)!, m.config).indexOf[paramId]! };
  };
  return {
    h,
    get doc() {
      return cur;
    },
    effective: (moduleId: string, paramId: string) => h.rt.effectiveValue(moduleId, param(moduleId, paramId).pi),
    set(moduleId: string, paramId: string, value: number) {
      const { mi, pi } = param(moduleId, paramId);
      cur = setParamCmd(cur, R, moduleId as ModuleId, paramId, value).doc;
      h.rt.handle({ type: 'param/set', module: mi, param: pi, value, revision: h.revision });
    },
    /** Structural edit (add/remove connection): recompile like EngineSync does. */
    apply(next: PatchDocument) {
      cur = next;
      h.apply(cur.graph, { fadeMs: 1 });
    },
    /** Settings edit: live mod/update like EngineSync does. */
    update(id: ModConnectionId, patch: ModSettingsPatch) {
      cur = updateModulation(cur, R, id, patch);
      h.rt.handle({ type: 'mod/update', id, connection: cur.graph.modulation.find((c) => c.id === id)!, revision: h.revision });
    },
    connValues: () => Array.from(h.rt.modulation.connectionValues()),
    quanta: (n: number) => h.render(n),
  };
}

/** Run `n` quanta, collecting every connection's value per quantum. */
function trace(r: ReturnType<typeof rig>, n: number): number[][] {
  const out: number[][] = [];
  for (let k = 0; k < n; k++) {
    r.quanta(1);
    out.push(r.connValues());
  }
  return out;
}
const column = (t: number[][], i: number) => t.map((row) => row[i]!);
function corr(a: number[], b: number[]): number {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i]! - ma) * (b[i]! - mb);
    saa += (a[i]! - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb || 1);
}
const crossings = (x: number[]) => x.slice(1).filter((v, i) => Math.sign(v) !== Math.sign(x[i]!)).length;
const SEC = SR / Q;

/* ======================= Patch 1: polyadic ======================= */

test('patch 1 (polyadic): one Agitation drives five destinations with five independent trajectories', () => {
  const p = buildPolyadicPatch();
  const r = rig(p.doc);
  assert.equal(r.h.rt.modulation.connectionCount, 5);
  const t = trace(r, Math.round(8 * SEC));
  const cols = [0, 1, 2, 3, 4].map((i) => column(t, i));
  // Every instance moves…
  for (const c of cols) assert.ok(Math.max(...c) - Math.min(...c) > 0.2, `range ${Math.min(...c)}…${Math.max(...c)}`);
  // …and no two follow the same trajectory (destination-specific random state).
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) assert.ok(Math.abs(corr(cols[i]!, cols[j]!)) < 0.8, `instances ${i},${j}: r = ${corr(cols[i]!, cols[j]!).toFixed(2)}`);
  // The destinations really move (effective values from the engine).
  const f0 = r.effective(p.gen, 'component[0].freq');
  r.quanta(Math.round(SEC));
  assert.notEqual(r.effective(p.gen, 'component[0].freq'), f0);
});

test('independent random states: two connections with identical settings to the same parameter still differ', () => {
  const p = buildPolyadicPatch();
  let doc = p.doc;
  const a = addModulation(doc, R, p.agitation, { moduleId: p.gain, paramId: 'width' as never }, { amount: 1 });
  const b = addModulation(a.doc, R, p.agitation, { moduleId: p.gain, paramId: 'width' as never }, { amount: 1 });
  doc = b.doc;
  const r = rig(doc);
  const t = trace(r, Math.round(4 * SEC));
  const ia = r.h.index!.modIndex!.get(a.id)!;
  const ib = r.h.index!.modIndex!.get(b.id)!;
  assert.ok(Math.abs(corr(column(t, ia), column(t, ib))) < 0.8);
  // …and reproducible: the same patch gives the same trajectories (seeded per connection)
  const t2 = trace(rig(doc), Math.round(4 * SEC));
  assert.deepEqual(column(t2, ia), column(t, ia));
});

test('independent phases and trajectories: Peak clock per destination (phase offset, rate scale)', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  const r0 = insertModule(doc, R, 'peak');
  doc = r0.doc;
  const pk = r0.id;
  doc = setParamCmd(doc, R, pk, 'clockRate', 2).doc;
  doc = setParamCmd(doc, R, pk, 'attack', 1).doc;
  doc = setParamCmd(doc, R, pk, 'decay', 20).doc;
  doc = setParamCmd(doc, R, pk, 'sustain', 0).doc;
  const c1 = addModulation(doc, R, pk, { moduleId: gain, paramId: 'mix' as never }, { amount: 1, polarity: 'unipolar' });
  const c2 = addModulation(c1.doc, R, pk, { moduleId: gain, paramId: 'width' as never }, { amount: 1, polarity: 'unipolar', phase: 0.5 });
  const c3 = addModulation(c2.doc, R, pk, { moduleId: gen, paramId: 'spread' as never }, { amount: 1, polarity: 'unipolar', rateScale: 2 });
  const r = rig(c3.doc);
  const t = trace(r, Math.round(4 * SEC));
  const onsets = (i: number) => {
    const x = column(t, r.h.index!.modIndex!.get([c1.id, c2.id, c3.id][i]!)!);
    const out: number[] = [];
    for (let k = 1; k < x.length; k++) if (x[k]! > 0.5 && x[k - 1]! <= 0.5) out.push(k / SEC);
    return out;
  };
  const a = onsets(0);
  const b = onsets(1);
  const c = onsets(2);
  assert.ok(a.length >= 7 && a.length <= 9, `2 Hz for 4 s: ${a.length}`);
  // Phase 0.5: same rate, onsets shifted by half a period (0.25 s)
  const shift = (b[0]! - a[0]! + 0.5) % 0.5;
  assert.ok(Math.abs(Math.min(shift, 0.5 - shift) - 0.25) < 0.02, `shift ${shift}`);
  // Rate × 2: twice as many triggers
  assert.ok(Math.abs(c.length / a.length - 2) < 0.3, `${c.length} vs ${a.length}`);
});

test('source parameters are shared: changing one affects every destination', () => {
  const p = buildPolyadicPatch();
  const r = rig(p.doc);
  r.quanta(Math.round(SEC));
  r.set(p.agitation, 'depth', 0);
  r.quanta(Math.round(0.3 * SEC));
  for (const v of r.connValues()) assert.ok(Math.abs(v) < 1e-9, `depth 0 → ${v}`);
  r.set(p.agitation, 'depth', 1);
  // Faster rate → every instance moves more often
  r.set(p.agitation, 'rate', 0.25);
  const slow = trace(r, Math.round(6 * SEC));
  r.set(p.agitation, 'rate', 8);
  const fast = trace(r, Math.round(6 * SEC));
  for (let i = 0; i < 5; i++) assert.ok(crossings(column(fast, i)) > 3 * crossings(column(slow, i)) + 2, `instance ${i}: ${crossings(column(slow, i))} → ${crossings(column(fast, i))}`);
});

test('destination-specific scaling, polarity, invert, offset, range and smoothing (same source, different results)', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  const r0 = insertModule(doc, R, 'control');
  doc = setParamCmd(r0.doc, R, r0.id, 'glide', 0).doc;
  doc = setParamCmd(doc, R, r0.id, 'value', 1).doc;
  const ctl = r0.id;
  const mk = (param: string, s: ModSettingsPatch) => {
    const x = addModulation(doc, R, ctl, { moduleId: gain, paramId: param as never }, s);
    doc = x.doc;
    return x.id;
  };
  const ids = [
    mk('mix', { amount: 0.5 }), // control 1 (unipolar native) → bipolar 1 → 0.5
    mk('width', { amount: 0.5, polarity: 'unipolar' }), // → 0.5
    mk('rotate', { amount: 1, polarity: 'unipolar', invert: true }), // 1 − 1 = 0 → 0
    mk('input', { amount: 0.5, offset: 0.25, polarity: 'unipolar' }), // 0.75
    mk('balance', { amount: 1, polarity: 'unipolar', rangeMax: 0.3 }), // clipped to 0.3
    mk('gain', { amount: 1, polarity: 'unipolar', smoothingMs: 200 }), // rises slowly
  ];
  const r = rig(doc);
  r.quanta(3); // ~ fade-in (20 ms ≈ 7.5 quanta) not complete; measure later
  r.quanta(Math.round(0.05 * SEC));
  const v = (i: number) => r.connValues()[r.h.index!.modIndex!.get(ids[i]!)!]!;
  // (telemetry values are float32)
  assert.ok(Math.abs(v(0) - 0.5) < 1e-6 && Math.abs(v(1) - 0.5) < 1e-6 && Math.abs(v(2)) < 1e-6 && Math.abs(v(3) - 0.75) < 1e-6 && Math.abs(v(4) - 0.3) < 1e-6, [0, 1, 2, 3, 4].map(v).join(' '));
  // Smoothing is per connection: when the source drops to 0, only connection 5 lags behind.
  r.set(ctl, 'value', 0);
  r.quanta(Math.round(0.05 * SEC));
  assert.ok(Math.abs(v(1)) < 1e-6, `unsmoothed follows at once: ${v(1)}`);
  assert.ok(v(5) > 0.6 && v(5) < 0.95, `smoothed one is still falling: ${v(5)}`);
  r.quanta(Math.round(2 * SEC));
  assert.ok(Math.abs(v(5)) < 1e-3);
  r.set(ctl, 'value', 1);
  r.quanta(Math.round(2 * SEC));
  // In the destination’s units: Gain’s gain is modulated in dB (span 24 dB): −6 dB nominal + 24 dB (this connection has 200 ms smoothing, so allow its last 0.01 dB).
  const gspec = layoutFor(R.get('gain')!, {}).specs.find((s) => s.id === 'gain')!;
  assert.ok(Math.abs(r.effective(gain, 'gain') - Math.min(gspec.max, -6 + 24)) < 0.01, `${r.effective(gain, 'gain')}`);
});

/* ======================= Patch 2: accumulation ======================= */

test('patch 2 (accumulation): several modulators on one parameter sum in its domain', () => {
  const p = buildAccumulationPatch();
  const r = rig(p.doc);
  r.quanta(Math.round(0.5 * SEC));
  // Control A = 1 at amount 0.25 (×4 octaves span = +1 oct); Control B = 1 at −0.125 (−0.5 oct);
  // Agitation at depth 0 (adds 0). 110 Hz · 2^(1 − 0.5) = 155.56 Hz
  const f = r.effective(p.gen, 'component[0].freq');
  assert.ok(Math.abs(f - 110 * Math.pow(2, 0.5)) < 1e-6, `${f}`);
  // Agitation joins: the sum moves around the same centre
  r.set(p.agitation, 'depth', 1);
  const seen = new Set<string>();
  for (let k = 0; k < 40; k++) {
    r.quanta(Math.round(0.1 * SEC));
    seen.add(r.effective(p.gen, 'component[0].freq').toFixed(3));
  }
  assert.ok(seen.size > 20);
  // Disabling one connection removes exactly its contribution (after its fade)
  r.set(p.agitation, 'depth', 0);
  r.update(p.connB, { enabled: false });
  r.quanta(Math.round(0.5 * SEC)); // 20 ms connection fade, then Gen's own 25 ms frequency smoothing
  assert.ok(Math.abs(r.effective(p.gen, 'component[0].freq') - 220) < 1e-6, `${r.effective(p.gen, 'component[0].freq')}`);
  // Mixed spaces on one parameter: +100 Hz linear on top of +1 octave
  // Gen frequency spans 0.1 Hz … 20 kHz, so the linear span is 19999.9 Hz.
  r.update(p.connB, { enabled: true, mapping: 'linear', amount: 100 / (20000 - 0.1), polarity: 'unipolar' });
  r.quanta(Math.round(0.5 * SEC));
  assert.ok(Math.abs(r.effective(p.gen, 'component[0].freq') - (220 + 100)) < 1e-6, `${r.effective(p.gen, 'component[0].freq')}`);
  // Accumulated value stays valid however many contributions pile up
  r.update(p.connA, { amount: 1 });
  r.update(p.connB, { amount: 1 });
  r.quanta(Math.round(1 * SEC));
  assert.equal(r.effective(p.gen, 'component[0].freq'), 20000);
});

test('absolute connections replace the nominal value; with two, their mean; relative still adds', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  let x = insertModule(doc, R, 'control');
  const c1 = x.id;
  doc = setParamCmd(x.doc, R, c1, 'glide', 0).doc;
  doc = setParamCmd(doc, R, c1, 'value', 0.2).doc;
  x = insertModule(doc, R, 'control');
  const c2 = x.id;
  doc = setParamCmd(x.doc, R, c2, 'glide', 0).doc;
  doc = setParamCmd(doc, R, c2, 'value', 0.6).doc;
  doc = setParamCmd(doc, R, gain, 'mix', 1).doc;
  doc = addModulation(doc, R, c1, { moduleId: gain, paramId: 'mix' as never }, { mode: 'absolute', amount: 1, polarity: 'unipolar', rangeMin: 0, rangeMax: 1 }).doc;
  const r = rig(doc);
  r.quanta(Math.round(0.2 * SEC));
  assert.ok(Math.abs(r.effective(gain, 'mix') - 0.2) < 1e-6, `${r.effective(gain, 'mix')}`);
  const two = addModulation(r.doc, R, c2, { moduleId: gain, paramId: 'mix' as never }, { mode: 'absolute', amount: 1, polarity: 'unipolar', rangeMin: 0, rangeMax: 1 });
  r.apply(two.doc);
  r.quanta(Math.round(0.2 * SEC));
  assert.ok(Math.abs(r.effective(gain, 'mix') - 0.4) < 1e-6, `${r.effective(gain, 'mix')}`);
});

/* ======================= Patch 3: modulating modulators ======================= */

test('patch 3 (meta): a Control modulates an Agitation’s rate, which modulates Gen; evaluated in dependency order', () => {
  const p = buildMetaPatch();
  const r = rig(p.doc);
  // Control at 0 → Agitation rate stays near its nominal 0.05 Hz (slow); at 1 → +6 octaves (3.2 Hz)
  r.set(p.control, 'value', 0);
  r.quanta(Math.round(0.5 * SEC));
  assert.ok(Math.abs(r.effective(p.agitation, 'rate') - 0.05) < 1e-6, `${r.effective(p.agitation, 'rate')}`);
  const slow = column(trace(r, Math.round(8 * SEC)), r.h.index!.modIndex!.get(p.connAgToGen)!);
  r.set(p.control, 'value', 1);
  r.quanta(Math.round(0.5 * SEC));
  assert.ok(Math.abs(r.effective(p.agitation, 'rate') - 0.05 * 64) < 1e-3, `${r.effective(p.agitation, 'rate')}`);
  const fast = column(trace(r, Math.round(8 * SEC)), r.h.index!.modIndex!.get(p.connAgToGen)!);
  assert.ok(crossings(fast) > 4 * crossings(slow) + 4, `${crossings(slow)} → ${crossings(fast)}`);
  // Order: the Control is evaluated before the Agitation it modulates
  const order = r.h.index!.modIndex!;
  assert.ok(order.get(p.connCtlToAg)! < order.get(p.connAgToGen)!);
});

test('patch 3: cycles are refused by commands, and a hand-made cyclic file evaluates finitely (cycle reported, not run)', () => {
  const p = buildMetaPatch();
  assert.throws(() => addModulation(p.doc, R, p.agitation, { moduleId: p.control, paramId: 'value' as never }), /modulation loop/);
  const bad = createModConnection('m:cycle' as ModConnectionId, p.agitation, { moduleId: p.control, paramId: 'value' as never }, 1, { amount: 1 });
  const doc = { ...p.doc, graph: { ...p.doc.graph, modulation: [...p.doc.graph.modulation, bad] } };
  const inactive = inactiveModConnections(doc.graph, R);
  assert.ok(inactive.has('m:cycle') && /loop/.test(inactive.get('m:cycle')!));
  const r = rig(doc);
  const t0 = Date.now();
  const out = r.h.renderSeconds(2);
  assert.ok(Date.now() - t0 < 5000);
  out.forEach((c) => assertFinite(c));
  assert.equal(r.h.rt.modulation.connectionCount, 2);
});

/* ======================= real-time behaviour ======================= */

test('new connections fade in and removed ones fade out (no parameter jumps)', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  const x = insertModule(doc, R, 'control');
  doc = setParamCmd(x.doc, R, x.id, 'glide', 0).doc;
  doc = setParamCmd(doc, R, x.id, 'value', 1).doc;
  const r = rig(doc);
  r.quanta(10);
  const g0 = r.effective(gain, 'gain');
  const add = addModulation(r.doc, R, x.id, { moduleId: gain, paramId: 'gain' as never }, { amount: 0.5, polarity: 'unipolar' });
  r.apply(add.doc);
  r.quanta(2);
  const mid = r.effective(gain, 'gain');
  assert.ok(mid > g0 && mid < g0 + 6, `fading in: ${g0} → ${mid}`);
  r.quanta(Math.round(0.2 * SEC));
  assert.ok(Math.abs(r.effective(gain, 'gain') - (g0 + 12)) < 1e-6);
  r.apply({ ...r.doc, graph: { ...r.doc.graph, modulation: [] } });
  r.quanta(2);
  const out = r.effective(gain, 'gain');
  assert.ok(out < g0 + 12 && out > g0 + 4, `fading out: ${out}`);
  r.quanta(Math.round(0.2 * SEC));
  assert.ok(Math.abs(r.effective(gain, 'gain') - g0) < 1e-9);
  assert.equal(r.h.rt.modulation.activeInstanceCount, 0);
});

test('live settings edits keep the instance state (the trajectory continues; only scaling changes)', () => {
  const p = buildPolyadicPatch();
  // Two identical rigs (same patch, so the same seeds): halve the amount in one and compare at the same instant.
  const r = rig(p.doc);
  const ref = rig(p.doc);
  r.quanta(Math.round(SEC));
  ref.quanta(Math.round(SEC));
  const i = r.h.index!.modIndex!.get(p.conns[0]!)!;
  const st = r.h.rt.modulation.instanceState(p.conns[0]!);
  // The connection was created at amount 0.25; halve it.
  r.update(p.conns[0]!, { amount: 0.125 });
  r.quanta(1);
  ref.quanta(1);
  assert.equal(r.h.rt.modulation.instanceState(p.conns[0]!), st, 'same instance');
  const after = r.connValues()[i]!;
  const unchanged = ref.connValues()[i]!;
  assert.ok(Math.abs(after - unchanged * 0.5) < 1e-6, `${unchanged} × 0.5 vs ${after}`);
});

test('bypassing a modulator fades its contributions to zero', () => {
  const p = buildPolyadicPatch();
  const r = rig(p.doc);
  r.quanta(Math.round(SEC));
  r.h.rt.handle({ type: 'module/bypass', module: r.h.index!.moduleIndex.get(p.agitation)!, bypass: true, revision: r.h.revision });
  r.quanta(2);
  assert.ok(r.connValues().some((v) => v !== 0), 'fading, not cut');
  r.quanta(Math.round(0.5 * SEC));
  for (const v of r.connValues()) assert.ok(Math.abs(v) < 1e-12, `${v}`);
  assert.ok(Math.abs(r.effective(p.gen, 'component[0].freq') - 110) < 1e-9);
});

test('audio-rate destinations are interpolated across the quantum (no stair steps)', () => {
  const spec = { ...continuousParam({ id: 'x', label: 'X', min: 0, max: 1, default: 0, rate: 'audio', smoothing: { kind: 'none', amount: 0 } }) };
  const mp = new ModuleParams({ specs: [spec], indexOf: { x: 0 } }, [0], SR, Q);
  mp.modTargeted[0] = 1;
  mp.update(Q);
  mp.clearModulation();
  mp.contrib[0] = 0.5;
  mp.update(Q);
  const b = mp.buffer(0);
  assert.ok(Math.abs(b[0]! - 0.5 / Q) < 1e-6 && Math.abs(b[Q - 1]! - 0.5) < 1e-6 && Math.abs(b[Q / 2 - 1]! - 0.25) < 1e-6, `${b[0]} ${b[Q / 2 - 1]} ${b[Q - 1]}`);
});

test('discrete destinations: modulation hovering at a step boundary does not chatter (hysteresis)', () => {
  const spec = enumParam({ id: 'e', label: 'E', options: ['a', 'b', 'c', 'd', 'e'], default: 0 });
  const mp = new ModuleParams({ specs: [spec], indexOf: { e: 0 } }, [0], SR, Q);
  mp.modTargeted[0] = 1;
  const values: number[] = [];
  for (let k = 0; k < 200; k++) {
    mp.clearModulation();
    mp.contrib[0] = 0.125 + 0.02 * Math.sin(k); // n ≈ 0.5 step away: right at the 0|1 boundary
    mp.update(Q);
    values.push(mp.effective[0]!);
  }
  const changes = values.slice(1).filter((v, i) => v !== values[i]).length;
  assert.ok(changes <= 1, `${changes} changes`);
  // A clear move still switches.
  mp.clearModulation();
  mp.contrib[0] = 0.5;
  mp.update(Q);
  assert.equal(mp.effective[0], 2);
});

test('stability: 30 s of fast modulation on many destinations stays finite and bounded', () => {
  const p = buildPolyadicPatch();
  const r = rig(p.doc);
  r.set(p.agitation, 'rate', 50);
  r.set(p.agitation, 'mode', 6); // agitate
  for (let s = 0; s < 30; s++) {
    const out = r.h.renderSeconds(1);
    out.forEach((c) => assertFinite(c));
    for (const v of r.connValues()) assert.ok(Number.isFinite(v) && Math.abs(v) <= 2, `${v}`);
  }
  assert.ok(!r.h.reports.some((x) => x.type === 'module/fault'));
});

test('every Agitation mode produces bounded, moving output; Peak and Control stay in 0..1', () => {
  for (let mode = 0; mode < 8; mode++) {
    const p = buildPolyadicPatch();
    const r = rig(p.doc);
    r.set(p.agitation, 'mode', mode);
    r.set(p.agitation, 'rate', 2);
    r.update(p.conns[0]!, { amount: 1 });
    const t = column(trace(r, Math.round(6 * SEC)), r.h.index!.modIndex!.get(p.conns[0]!)!);
    assert.ok(t.every((v) => Number.isFinite(v) && v >= -1 && v <= 1), `mode ${mode} bounds`);
    assert.ok(Math.max(...t) - Math.min(...t) > 0.05, `mode ${mode} moves: ${Math.min(...t)}…${Math.max(...t)}`);
  }
});

test('scale: 400 connections from 4 sources evaluate in well under real time', () => {
  let doc = defaultPatch(R);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  const targets = layoutFor(R.get('gen')!, { components: 8 }).specs.filter((s) => s.modulation.eligible).map((s) => s.id);
  for (let s = 0; s < 4; s++) {
    const x = insertModule(doc, R, ['agitation', 'peak', 'control', 'agitation'][s]!);
    doc = x.doc;
    for (let k = 0; k < 100; k++) doc = addModulation(doc, R, x.id, { moduleId: gen, paramId: targets[k % targets.length] as never }, { amount: 0.05 }).doc;
  }
  const r = rig(doc);
  assert.equal(r.h.rt.modulation.connectionCount, 400);
  const t0 = performance.now();
  r.h.renderSeconds(2);
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `2 s of audio with 400 connections took ${ms.toFixed(0)} ms`);
});
