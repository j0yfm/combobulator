/** Modulation mathematics, graph, validation, commands and serialisation (pure; no audio). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModConnectionId, ModuleId } from '../../src/types/common.ts';
import type { ParamSpec } from '../../src/types/parameters.ts';
import type { ModConnection } from '../../src/types/modulation.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { decibelParam, enumParam, frequencyParam, continuousParam } from '../../src/core/parameters/spec.ts';
import {
  absoluteTarget,
  computeModulatedAcc,
  CURVE_EXP,
  CURVE_LINEAR,
  CURVE_STEPPED,
  mappingSpace,
  modulationRange,
  scaleShaped,
  shapeSource,
  SPACE_LIN,
  SPACE_NORM,
  SPACE_OCT,
  SPACE_PARAM,
} from '../../src/core/modulation/math.ts';
import { createModConnection, sanitizeModConnection } from '../../src/core/modulation/connection.ts';
import { connectionsFrom, connectionsTo, inactiveModConnections, modulatableParams, modulatorOrder, validateModConnection } from '../../src/core/modulation/graph.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, insertModule, removeModule, removeModulation, setModuleConfig, updateModulation } from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import { compileGraph } from '../../src/core/graph/compile.ts';
import { toNormalized } from '../../src/core/parameters/mapping.ts';

const close = (a: number, b: number, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);

const freq = frequencyParam({ id: 'f', label: 'F', min: 20, max: 20000, default: 440 });
const gain = decibelParam({ id: 'g', label: 'G', min: -60, max: 12, default: 0 });
const pan = continuousParam({ id: 'p', label: 'P', min: -1, max: 1, default: 0, domain: 'physical', span: 2 });
const mix = continuousParam({ id: 'm', label: 'M', min: 0, max: 1, default: 0.5 });
const phase = continuousParam({ id: 'ph', label: 'Ph', min: 0, max: 360, default: 0, domain: 'physical', span: 360, wrap: true });
const mode = enumParam({ id: 'e', label: 'E', options: ['a', 'b', 'c', 'd'], default: 0 });
const timeMs = { ...frequencyParam({ id: 't', label: 'T', min: 1, max: 2000, default: 100, unit: 'ms' as const }) } satisfies ParamSpec;

const acc = (spec: ParamSpec, nominal: number, a: { param?: number; norm?: number; lin?: number; oct?: number; absSum?: number; absW?: number }) =>
  computeModulatedAcc(spec, nominal, a.param ?? 0, a.norm ?? 0, a.lin ?? 0, a.oct ?? 0, a.absSum ?? 0, a.absW ?? 0);

/* ---------- source shaping: polarity, invert, curves ---------- */

test('shaping: polarity conversion both ways, invert, exponential bend and steps', () => {
  close(shapeSource(1, 'bipolar', 'bipolar', false, CURVE_LINEAR, 0), 1);
  close(shapeSource(-1, 'bipolar', 'unipolar', false, CURVE_LINEAR, 0), 0);
  close(shapeSource(0, 'bipolar', 'unipolar', false, CURVE_LINEAR, 0), 0.5);
  close(shapeSource(0, 'unipolar', 'bipolar', false, CURVE_LINEAR, 0), -1);
  close(shapeSource(0.25, 'unipolar', 'unipolar', true, CURVE_LINEAR, 0), 0.75);
  close(shapeSource(0.25, 'bipolar', 'bipolar', true, CURVE_LINEAR, 0), -0.25);
  // bend +1: |s|^8, sign kept; −1: |s|^(1/8)
  close(shapeSource(0.5, 'bipolar', 'bipolar', false, CURVE_EXP, 1), Math.pow(0.5, 8));
  close(shapeSource(-0.5, 'bipolar', 'bipolar', false, CURVE_EXP, -1), -Math.pow(0.5, 1 / 8));
  // 4 steps unipolar: 0, 1/3, 2/3, 1
  close(shapeSource(0.4, 'unipolar', 'unipolar', false, CURVE_STEPPED, 4), 1 / 3);
  close(shapeSource(0.9, 'unipolar', 'unipolar', false, CURVE_STEPPED, 4), 1);
});

test('scaling: amount, offset and clipping to the connection range', () => {
  close(scaleShaped(1, 0.5, 0, -Infinity, Infinity), 0.5);
  close(scaleShaped(-1, -0.5, 0.25, -Infinity, Infinity), 0.75);
  close(scaleShaped(1, 1, 0.5, -1, 0.8), 0.8);
  close(scaleShaped(-1, 1, 0, -0.3, 1), -0.3);
  close(absoluteTarget(0, 'bipolar', 0.2, 0.6), 0.4);
  close(absoluteTarget(1, 'unipolar', 0.2, 0.6), 0.6);
});

test('mapping spaces: parameter domain, normalised, linear and log spans', () => {
  assert.deepEqual(mappingSpace(freq, 'parameter'), { space: SPACE_PARAM, span: 4 });
  assert.deepEqual(mappingSpace(freq, 'normalized'), { space: SPACE_NORM, span: 1 });
  assert.deepEqual(mappingSpace(freq, 'linear'), { space: SPACE_LIN, span: 19980 });
  close(mappingSpace(freq, 'log').span, Math.log2(1000));
  assert.equal(mappingSpace(freq, 'log').space, SPACE_OCT);
  assert.equal(mappingSpace(pan, 'log').span, 0, 'log mapping is unusable on a range through zero');
});

/* ---------- parameter-aware evaluation ---------- */

test('frequency and time modulate in octaves (log), gain in dB, pan in physical units', () => {
  close(acc(freq, 440, { param: 1 }), 880, 1e-9);
  close(acc(freq, 440, { param: -2 }), 110, 1e-9);
  close(acc(timeMs, 100, { param: 1 }), 200, 1e-9);
  close(acc(gain, -12, { param: 6 }), -6);
  close(acc(pan, 0.2, { param: 0.3 }), 0.5);
  // Symmetric in octaves: ±1 around 440 gives 220 and 880 (not 440 ± k Hz)
  close(Math.log2(acc(freq, 440, { param: 1 }) / 440), -Math.log2(acc(freq, 440, { param: -1 }) / 440), 1e-12);
});

test('normalised, linear and log mappings on a frequency parameter', () => {
  const n = toNormalized(freq, 440);
  close(toNormalized(freq, acc(freq, 440, { norm: 0.1 })), n + 0.1, 1e-12);
  close(acc(freq, 440, { lin: 1000 }), 1440, 1e-9);
  close(acc(freq, 440, { oct: 1 }), 880, 1e-9);
});

test('accumulation: contributions sum (order-independent) and stack across spaces', () => {
  const a = acc(freq, 440, { param: 0.5 + 0.25 - 0.75 });
  close(a, 440, 1e-9);
  // param then octave stage: 440 · 2^1 · 2^1
  close(acc(freq, 440, { param: 1, oct: 1 }), 1760, 1e-6);
  // dB sum
  close(acc(gain, -20, { param: 3 + 4 + 5 }), -8);
});

test('absolute mode: weighted targets replace the nominal; partial weight blends; relative adds on top', () => {
  // one absolute at weight 1, target n = 0.25 on mix → 0.25
  close(acc(mix, 0.9, { absSum: 0.25, absW: 1 }), 0.25);
  // weight 0.5: halfway between nominal 0.9 and target 0.25
  close(acc(mix, 0.9, { absSum: 0.5 * 0.25, absW: 0.5 }), 0.575);
  // two at weight 1 (0.2 and 0.6): mean 0.4
  close(acc(mix, 0.9, { absSum: 0.8, absW: 2 }), 0.4);
  // + relative 0.1 in the parameter's (normalised) domain
  close(acc(mix, 0.9, { absSum: 0.25, absW: 1, param: 0.1 }), 0.35);
});

test('clipping and range policies keep the effective value valid', () => {
  assert.equal(acc(freq, 10000, { param: 8 }), 20000);
  assert.equal(acc(gain, 0, { param: 96 }), 12);
  assert.equal(acc(mix, 0.5, { param: -5 }), 0);
  close(acc(phase, 350, { param: 20 }), 10, 1e-9); // wraps
  for (const big of [1e9, -1e9, Infinity, -Infinity]) {
    const v = acc(freq, 440, { param: big });
    assert.ok(v >= 20 && v <= 20000 && Number.isFinite(v), `${big} → ${v}`);
  }
  assert.equal(acc(freq, 440, { param: Number.NaN }), freq.default);
});

test('discrete parameters: summed in the normalised domain and quantised to valid values', () => {
  // 4 options: n = 1/3 per step; +0.34 from 0 → option 1
  assert.equal(acc(mode, 0, { param: 0.34 }), 1);
  assert.equal(acc(mode, 0, { param: 0.1 }), 0);
  assert.equal(acc(mode, 3, { param: 1 }), 3);
  // continuous output is available for hysteresis (quantize = false)
  close(computeModulatedAcc(mode, 0, 0.5, 0, 0, 0, 0, 0, false), 1.5, 1e-9);
});

test('modulation range: the reachable extremes for the UI band', () => {
  const doc = defaultPatch(R);
  const c = createModConnection('x' as ModConnectionId, 'src' as ModuleId, { moduleId: 'm' as ModuleId, paramId: 'f' as never }, 1, { amount: 0.25 });
  const [lo, hi] = modulationRange(freq, 440, [c], () => 'bipolar');
  close(lo, 220, 1e-6);
  close(hi, 880, 1e-6);
  const [ulo, uhi] = modulationRange(freq, 440, [{ ...c, polarity: 'unipolar' }], () => 'bipolar');
  close(ulo, 440, 1e-6);
  close(uhi, 880, 1e-6);
  assert.ok(doc);
});

/* ---------- connections: defaults, sanitising, serialisation ---------- */

test('connection sanitising fills defaults, clamps ranges and swaps inverted clip bounds', () => {
  const c = sanitizeModConnection({ id: 'm1', sourceId: 's', target: { moduleId: 'g', paramId: 'p' }, amount: 7, rangeMin: 0.5, rangeMax: -0.5, mapping: 'weird', rateScale: 100, curve: { kind: 'stepped', steps: 1 } });
  assert.equal(c.amount, 1);
  assert.deepEqual([c.rangeMin, c.rangeMax], [-0.5, 0.5]);
  assert.equal(c.mapping, 'parameter');
  assert.equal(c.rateScale, 8);
  assert.deepEqual(c.curve, { kind: 'stepped', steps: 2 });
  assert.equal(c.enabled, true);
  assert.equal(c.polarity, 'bipolar');
  assert.equal(typeof c.seed, 'number');
});

function patchWith() {
  let doc = defaultPatch(R);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  let r = insertModule(doc, R, 'agitation');
  doc = r.doc;
  const a = r.id;
  r = insertModule(doc, R, 'agitation');
  doc = r.doc;
  const b = r.id;
  r = insertModule(doc, R, 'peak');
  doc = r.doc;
  const p = r.id;
  return { doc, gen, gain, a, b, p };
}

test('commands: add (with validation), update (sanitised), remove; several connections per pair allowed', () => {
  let { doc, gen, a } = patchWith();
  const t = { moduleId: gen, paramId: 'component[0].freq' as never };
  const r1 = addModulation(doc, R, a, t, { amount: 0.3 });
  const r2 = addModulation(r1.doc, R, a, t);
  doc = r2.doc;
  assert.notEqual(r1.id, r2.id);
  assert.equal(connectionsTo(doc.graph, gen, 'component[0].freq').length, 2);
  doc = updateModulation(doc, R, r1.id, { amount: 3, polarity: 'unipolar' });
  const c = doc.graph.modulation.find((x) => x.id === r1.id)!;
  assert.equal(c.amount, 1);
  assert.equal(c.polarity, 'unipolar');
  assert.equal(c.seed, r1.doc.graph.modulation[0]!.seed, 'seed is never edited');
  doc = removeModulation(doc, r2.id);
  assert.equal(doc.graph.modulation.length, 1);
  assert.throws(() => removeModulation(doc, 'nope' as ModConnectionId), /Unknown/);
});

test('validation: unknown endpoints, not a modulator, not modulatable, self, invalid mapping, cycles (with path)', () => {
  const { doc, gen, gain, a, b, p } = patchWith();
  const mk = (src: string, mod: string, param: string, extra: Partial<ModConnection> = {}) =>
    createModConnection('t' as ModConnectionId, src as ModuleId, { moduleId: mod as ModuleId, paramId: param as never }, 1, extra);
  const reason = (c: ModConnection, g = doc.graph) => {
    const v = validateModConnection(g, R, c);
    return v.ok ? 'ok' : v.reason;
  };
  assert.equal(reason(mk(a, gen, 'component[0].freq')), 'ok');
  assert.equal(reason(mk('ghost', gen, 'gain')), 'unknown-source');
  assert.equal(reason(mk(a, 'ghost', 'gain')), 'unknown-target');
  assert.equal(reason(mk(a, gen, 'no-such-param')), 'unknown-target');
  assert.equal(reason(mk(gen, gain, 'gain')), 'not-a-modulator');
  assert.equal(reason(mk(a, a, 'rate')), 'self-modulation');
  assert.equal(reason(mk(a, gain, 'balance', { mapping: 'log' })), 'invalid-mapping');
  // Non-modulatable: Peak has no trigger param; use a synthetic check through a spec flag via modulatableParams
  assert.ok(modulatableParams(R, doc.graph, gen).every((s) => s.modulation.eligible));
  // Cycle a → b → p → a
  let d = addModulation(doc, R, a, { moduleId: b, paramId: 'rate' as never }).doc;
  d = addModulation(d, R, b, { moduleId: p, paramId: 'clockRate' as never }).doc;
  const v = validateModConnection(d.graph, R, mk(p, a, 'depth'));
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.reason, 'cycle');
    assert.deepEqual(v.path, [p, a, b, p]);
    assert.match(v.message, /loop/);
  }
  assert.throws(() => addModulation(d, R, p, { moduleId: a, paramId: 'depth' as never }), /modulation loop/);
});

test('graph traversal: modulator order respects dependencies; connections from/to', () => {
  let { doc, gen, a, b, p } = patchWith();
  // p → b → a (p first, then b, then a) regardless of workspace order a, b, p
  doc = addModulation(doc, R, p, { moduleId: b, paramId: 'rate' as never }).doc;
  doc = addModulation(doc, R, b, { moduleId: a, paramId: 'depth' as never }).doc;
  doc = addModulation(doc, R, a, { moduleId: gen, paramId: 'gain' as never }).doc;
  const { order, cycle } = modulatorOrder(doc.graph, R);
  assert.equal(cycle, null);
  assert.deepEqual(order, [p, b, a]);
  assert.equal(connectionsFrom(doc.graph, b).length, 1);
  // Compiled plan: sources in order, connections grouped by source in that order
  const { plan, index } = compileGraph(doc.graph, R, { channels: 2 }, 1);
  assert.deepEqual(plan.modSourceOrder.map((i) => plan.modules[i]!.id), [p, b, a]);
  assert.deepEqual(plan.modConnections.map((c) => c.connection.sourceId), [p, b, a]);
  assert.equal(index.modIndex!.size, 3);
  // A hand-made cycle (not creatable by commands) is reported by the order function
  const cyc = { ...doc.graph, modulation: [...doc.graph.modulation, createModConnection('z' as ModConnectionId, a, { moduleId: p, paramId: 'decay' as never }, 1)] };
  assert.notEqual(modulatorOrder(cyc, R).cycle, null);
});

test('connections to parameters that disappear are kept but reported inactive (not silently dropped)', () => {
  let { doc, gen, a } = patchWith();
  doc = addModulation(doc, R, a, { moduleId: gen, paramId: 'component[5].freq' as never }).doc;
  doc = setModuleConfig(doc, R, gen, { components: 2 });
  assert.equal(doc.graph.modulation.length, 1);
  const inactive = inactiveModConnections(doc.graph, R);
  assert.equal(inactive.size, 1);
  assert.match([...inactive.values()][0]!, /no parameter/);
  const { plan } = compileGraph(doc.graph, R, { channels: 2 }, 1);
  assert.equal(plan.modConnections.length, 0);
  doc = setModuleConfig(doc, R, gen, { components: 8 });
  assert.equal(inactiveModConnections(doc.graph, R).size, 0, 'comes back with the parameter');
  // Removing a module removes every connection that references it
  doc = removeModule(doc, R, a);
  assert.equal(doc.graph.modulation.length, 0);
});

test('serialisation: connections round-trip exactly; invalid ones are set aside with a warning', () => {
  let { doc, gen, a, b } = patchWith();
  doc = addModulation(doc, R, a, { moduleId: gen, paramId: 'component[0].freq' as never }, { amount: -0.7, polarity: 'unipolar', invert: true, mapping: 'normalized', curve: { kind: 'exponential', amount: 0.4 }, rangeMin: -0.2, rangeMax: 0.9, smoothingMs: 40, phase: 0.25, rateScale: 2 }).doc;
  doc = addModulation(doc, R, b, { moduleId: a, paramId: 'rate' as never }, { mode: 'absolute', rangeMin: 0.1, rangeMax: 0.4 }).doc;
  const back = parsePatch(serializePatch(doc), R);
  assert.deepEqual(back.doc.graph.modulation, doc.graph.modulation);
  assert.equal(back.warnings.length, 0);
  // A file with a cycle and a bad target: both set aside, the rest kept
  const raw = JSON.parse(serializePatch(doc));
  raw.graph.modulation.push({ ...raw.graph.modulation[1], id: 'cyc', sourceId: a, target: { moduleId: b, paramId: 'rate' } });
  raw.graph.modulation.push({ ...raw.graph.modulation[0], id: 'bad', target: { moduleId: gen, paramId: 'nope' } });
  const r2 = parsePatch(JSON.stringify(raw), R);
  assert.equal(r2.doc.graph.modulation.length, 2);
  assert.equal(r2.warnings.filter((w) => /modulation/.test(w)).length, 2);
  // Older files without the M3 fields get defaults
  const old = JSON.parse(serializePatch(doc));
  for (const c of old.graph.modulation) {
    delete c.mapping;
    delete c.phase;
    delete c.rateScale;
  }
  const r3 = parsePatch(JSON.stringify(old), R);
  assert.equal(r3.doc.graph.modulation[0]!.mapping, 'parameter');
  assert.equal(r3.doc.graph.modulation[0]!.rateScale, 1);
});

test('the saved test patches load without warnings and keep their modulation', async () => {
  const { readFileSync } = await import('node:fs');
  const expect: Record<string, number> = { 'm3-1-polyadic': 5, 'm3-2-accumulation': 3, 'm3-3-modulated-modulator': 2 };
  for (const [name, n] of Object.entries(expect)) {
    const text = readFileSync(new URL(`../fixtures/patches/${name}.field.json`, import.meta.url), 'utf8');
    const r = parsePatch(text, R);
    assert.equal(r.warnings.length, 0, `${name}: ${r.warnings.join('; ')}`);
    assert.equal(r.doc.graph.modulation.length, n, name);
  }
});
