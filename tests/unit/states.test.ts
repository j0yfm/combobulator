/**
 * Milestone 5: snapshots (module and patch), randomisation (strategies, seeds,
 * constraints, modulation) and morphing (interpolation, gates, structural
 * changes, the MorphController), plus schema validation of snapshot data.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId, SnapshotId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import type { ParamSpec } from '../../src/types/parameters.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { validateAudioGraph } from '../../src/core/graph/validate.ts';
import { validateModConnection } from '../../src/core/modulation/graph.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import * as S from '../../src/core/patch/snapshots.ts';
import { randomizeModulation, randomizeModule, randomizePatch, randomizeValues } from '../../src/core/patch/randomize.ts';
import { evaluateMorph, interpolateParam, planMorph, shapePosition, type MorphState } from '../../src/core/patch/morph.ts';
import { PatchStore } from '../../src/app/store/PatchStore.ts';
import { EngineSync, type EngineTarget } from '../../src/app/store/EngineSync.ts';
import { MorphController, type MorphClock } from '../../src/app/morph.ts';
import { createActions } from '../../src/app/actions.ts';
import type { PatchGraph } from '../../src/types/graph.ts';

const G = 'gen-1' as ModuleId;
const quiet = () => {};

function lab() {
  let d = defaultPatch(R);
  const time = cmd.insertModule(d, R, 'time', 2);
  d = time.doc;
  const comb = cmd.insertModule(d, R, 'comb', 3);
  d = comb.doc;
  const ag = cmd.insertModule(d, R, 'agitation', 0);
  d = ag.doc;
  d = cmd.addModulation(d, R, ag.id, { moduleId: comb.id, paramId: 'freq' as never }, { amount: 0.3 }).doc;
  return { doc: d, time: time.id, comb: comb.id, ag: ag.id };
}

const spec = (type: string, id: string): ParamSpec => {
  const d = R.get(type)!;
  const l = layoutFor(d, d.defaultConfig());
  return l.specs[l.indexOf[id]!]!;
};

function assertValidGraph(g: PatchGraph, label: string) {
  const v = validateAudioGraph(g, R);
  assert.ok(v.ok, `${label}: ${v.ok ? '' : v.message}`);
  for (const c of g.modulation) {
    const mv = validateModConnection({ ...g, modulation: g.modulation.filter((x) => x.id !== c.id) }, R, c);
    assert.ok(mv.ok, `${label}: modulation ${c.id}: ${mv.ok ? '' : mv.message}`);
  }
}

/* ================================ Module snapshots ================================ */

test('module snapshot: captures params, config, state and incoming modulation; recall restores them', () => {
  const { doc, comb, ag } = lab();
  const cap = S.captureModuleSnapshot(doc, comb);
  let d = cap.doc;
  const snap = d.graph.modules.find((m) => m.id === comb)!.snapshots[0]!;
  assert.equal(snap.name, 'Snapshot 1');
  assert.equal(snap.modulation.length, 1);
  // Change everything the snapshot covers.
  d = cmd.setParam(d, R, comb, 'freq', 777).doc;
  d = cmd.setParam(d, R, comb, 'voices', 7).doc;
  d = cmd.removeModulation(d, d.graph.modulation[0]!.id);
  const r = S.applyModuleSnapshot(d, R, comb, cap.id);
  assert.deepEqual(r.warnings, []);
  const m = r.doc.graph.modules.find((x) => x.id === comb)!;
  assert.equal(m.params['freq'], doc.graph.modules.find((x) => x.id === comb)!.params['freq']);
  assert.equal(m.params['voices'], doc.graph.modules.find((x) => x.id === comb)!.params['voices']);
  assert.equal(r.doc.graph.modulation.length, 1, 'modulation restored');
  assert.equal(r.doc.graph.modulation[0]!.sourceId, ag);
  // Other modules untouched.
  assert.deepEqual(r.doc.graph.modules.find((x) => x.id === G)!.params, d.graph.modules.find((x) => x.id === G)!.params);
});

test('module snapshot: modulation from a removed modulator is skipped with a warning, not left invalid', () => {
  const { doc, comb, ag } = lab();
  const cap = S.captureModuleSnapshot(doc, comb);
  const d = cmd.removeModule(cap.doc, R, ag);
  const r = S.applyModuleSnapshot(d, R, comb, cap.id);
  assert.equal(r.doc.graph.modulation.length, 0);
  assert.equal(r.warnings.length, 1);
  assertValidGraph(r.doc.graph, 'after recall');
});

test('module snapshot: rename, duplicate, update, delete; names are unique', () => {
  const { doc, comb } = lab();
  let d = doc;
  const a = S.captureModuleSnapshot(d, comb);
  d = S.captureModuleSnapshot(a.doc, comb).doc;
  const names = () => d.graph.modules.find((m) => m.id === comb)!.snapshots.map((s) => s.name);
  assert.deepEqual(names(), ['Snapshot 1', 'Snapshot 2']);
  d = S.renameModuleSnapshot(d, comb, a.id, '  Bright  ');
  const dup = S.duplicateModuleSnapshot(d, comb, a.id);
  d = dup.doc;
  assert.deepEqual(names(), ['Bright', 'Bright copy', 'Snapshot 2'], 'copy placed after its original');
  d = cmd.setParam(d, R, comb, 'decay', 4321).doc;
  d = S.updateModuleSnapshot(d, comb, dup.id);
  const updated = d.graph.modules.find((m) => m.id === comb)!.snapshots.find((s) => s.id === dup.id)!;
  assert.equal(updated.params['decay'], 4321);
  assert.equal(updated.name, 'Bright copy');
  d = S.deleteModuleSnapshot(d, comb, a.id);
  assert.deepEqual(names(), ['Bright copy', 'Snapshot 2']);
  assert.throws(() => S.deleteModuleSnapshot(d, comb, a.id), /no snapshot/);
});

test('module snapshot: export and import into another module of the same type; other types refused', () => {
  const { doc, comb } = lab();
  let d = cmd.setParam(doc, R, comb, 'freq', 333).doc;
  const cap = S.captureModuleSnapshot(d, comb, 'Low');
  d = cap.doc;
  const text = S.serializeModuleSnapshot(d, comb, cap.id);
  assert.match(text, /"format": "atelier-field\/module-snapshot"/);
  const second = cmd.insertModule(d, R, 'comb');
  d = second.doc;
  const imp = S.importModuleSnapshot(d, R, second.id, text);
  const s = imp.doc.graph.modules.find((m) => m.id === second.id)!.snapshots[0]!;
  assert.equal(s.name, 'Low');
  assert.equal(s.params['freq'], 333);
  assert.ok(s.modulation.every((c) => c.target.moduleId === second.id), 'modulation re-pointed at the new module');
  assert.throws(() => S.importModuleSnapshot(d, R, G, text), /comb module/);
  assert.throws(() => S.importModuleSnapshot(d, R, comb, '{"format":"x"}'), /Not a Combobulator/);
  assert.throws(() => S.importModuleSnapshot(d, R, comb, 'nope'), /Not valid JSON/);
});

/* ================================ Patch snapshots ================================ */

test('patch snapshot: recall restores modules, connections, modulation and channels; module snapshot lists stay', () => {
  const { doc, comb, time } = lab();
  let d = S.captureModuleSnapshot(doc, comb).doc;
  const cap = S.capturePatchSnapshot(d, 'Full');
  d = cap.doc;
  assert.equal(d.snapshots[0]!.graph.modules.every((m) => m.snapshots.length === 0), true, 'no nesting');
  d = cmd.removeModule(d, R, time);
  d = cmd.setParam(d, R, comb, 'freq', 999).doc;
  d = cmd.setChannels(d, 4);
  d = S.captureModuleSnapshot(d, comb, 'later').doc;
  const back = S.recallPatchSnapshot(d, R, cap.id);
  assert.deepEqual(back.graph.modules.map((m) => m.id), doc.graph.modules.map((m) => m.id));
  assert.equal(back.graph.modules.find((m) => m.id === comb)!.params['freq'], doc.graph.modules.find((m) => m.id === comb)!.params['freq']);
  assert.deepEqual(back.graph.audio, doc.graph.audio);
  assert.deepEqual(back.graph.modulation, doc.graph.modulation);
  assert.equal(back.audio.channels, 2);
  assert.deepEqual(back.graph.modules.find((m) => m.id === comb)!.snapshots.map((s) => s.name), ['Snapshot 1', 'later'], "the module's own list is kept");
  assertValidGraph(back.graph, 'recalled');
});

test('patch snapshot: rename, duplicate, update, move, delete, export as a patch', () => {
  const { doc, comb } = lab();
  let d = doc;
  const a = S.capturePatchSnapshot(d);
  const b = S.capturePatchSnapshot(a.doc);
  d = b.doc;
  assert.deepEqual(d.snapshots.map((s) => s.name), ['State 1', 'State 2']);
  d = S.renamePatchSnapshot(d, a.id, 'Calm');
  d = S.duplicatePatchSnapshot(d, a.id).doc;
  d = S.movePatchSnapshot(d, b.id, 0);
  assert.deepEqual(d.snapshots.map((s) => s.name), ['State 2', 'Calm', 'Calm copy']);
  d = cmd.setParam(d, R, comb, 'freq', 1234).doc;
  d = S.updatePatchSnapshot(d, a.id);
  assert.equal(d.snapshots.find((s) => s.id === a.id)!.graph.modules.find((m) => m.id === comb)!.params['freq'], 1234);
  const asPatch = S.patchSnapshotAsPatch(d, a.id, 'patch-x');
  assert.equal(asPatch.id, 'patch-x');
  assert.equal(asPatch.snapshots.length, 0);
  assert.match(asPatch.name, /Calm/);
  assert.equal(parsePatch(serializePatch(asPatch), R).warnings.length, 0);
  d = S.deletePatchSnapshot(d, b.id);
  assert.equal(d.snapshots.length, 2);
});

test('schema: snapshots survive serialisation; malformed or foreign snapshot data is set aside with a warning, not discarded', () => {
  const { doc, comb } = lab();
  let d = S.captureModuleSnapshot(doc, comb).doc;
  d = S.capturePatchSnapshot(d).doc;
  const round = parsePatch(serializePatch(d), R);
  assert.deepEqual(round.warnings, []);
  assert.deepEqual(round.doc.snapshots, d.snapshots);
  assert.deepEqual(round.doc.graph.modules.find((m) => m.id === comb)!.snapshots, d.graph.modules.find((m) => m.id === comb)!.snapshots);

  const raw = JSON.parse(serializePatch(d));
  const combRaw = raw.graph.modules.find((m: { id: string }) => m.id === comb);
  combRaw.snapshots.push({ id: 'snap-alien', name: 'from a gen', moduleType: 'gen', params: {} });
  combRaw.snapshots[0].params.mysteryParam = 5;
  raw.snapshots[0].graph.modules.push({ id: 'zz', type: 'no-such-module', params: {} });
  raw.snapshots.push('garbage');
  const r = parsePatch(raw, R);
  const m = r.doc.graph.modules.find((x) => x.id === comb)!;
  assert.equal(m.snapshots.length, 1);
  assert.equal((m.extra!['unsupportedSnapshots'] as unknown[]).length, 1, 'foreign snapshot kept aside');
  assert.equal((m.snapshots[0]!.extra!['unknownParams'] as Record<string, number>)['mysteryParam'], 5);
  assert.ok(r.doc.snapshots[0]!.extra!['unsupportedModules'], 'unknown module in a patch snapshot kept aside');
  assert.ok(r.warnings.length >= 3);
  // And it saves back out with the set-aside data intact.
  assert.match(serializePatch(r.doc), /no-such-module/);
  assert.match(serializePatch(r.doc), /snap-alien/);
});

test('schema: invalid settings values are clamped, unknown enum values fall back', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.settings.morphDurationMs = 1e12;
  raw.settings.morphCurve = 'wobbly';
  raw.random.intensity = 7;
  raw.random.locked = { [G]: ['gain', 3, null] };
  const { doc } = parsePatch(raw, R);
  assert.equal(doc.settings.morphDurationMs, 600000);
  assert.equal(doc.settings.morphCurve, 'smooth');
  assert.equal(doc.random.intensity, 1);
  assert.deepEqual(doc.random.locked, { [G]: ['gain'] });
});

test('assets: a file used only by a snapshot keeps its reference when the module switches file', () => {
  let d = cmd.insertModule(defaultPatch(R), R, 'play', 0);
  const play = d.id;
  const ref = (id: string, name: string) => ({ id: id as never, fileName: name, mimeType: 'audio/wav', byteSize: 1, sampleRate: 48000, channels: 1, frames: 1, durationSec: 0 });
  let doc = cmd.setModuleAsset(d.doc, R, play, 'sample', ref('a_1', 'one.wav'));
  doc = S.captureModuleSnapshot(doc, play).doc;
  doc = cmd.setModuleAsset(doc, R, play, 'sample', ref('a_2', 'two.wav'));
  assert.deepEqual(doc.assets.map((a) => a.id).sort(), ['a_1', 'a_2']);
  assert.deepEqual([...S.referencedAssetIds(doc)].sort(), ['a_1', 'a_2']);
  const snapId = doc.graph.modules.find((m) => m.id === play)!.snapshots[0]!.id;
  const r = S.applyModuleSnapshot(doc, R, play, snapId);
  assert.equal(r.doc.graph.modules.find((m) => m.id === play)!.assets['sample']!.assetId, 'a_1', 'recall rebinds the file');
});

/* ================================ Randomisation ================================ */

test('randomise: same seed and state give the same result; different seeds differ', () => {
  const { doc } = lab();
  const a = randomizePatch(doc, R, { seed: 42, intensity: 0.7 });
  const b = randomizePatch(doc, R, { seed: 42, intensity: 0.7 });
  const c = randomizePatch(doc, R, { seed: 43, intensity: 0.7 });
  assert.deepEqual(a.graph, b.graph);
  assert.notDeepEqual(a.graph.modules, c.graph.modules);
  assert.equal(a.random.lastSeed, 42);
});

test('randomise: a module result does not depend on the other modules or their order', () => {
  const { doc, comb } = lab();
  const alone = randomizeModule(doc, R, comb, { seed: 9, intensity: 1 });
  const all = randomizePatch(doc, R, { seed: 9, intensity: 1, modulation: { vary: false, add: 0 } });
  assert.deepEqual(all.graph.modules.find((m) => m.id === comb)!.params, alone.graph.modules.find((m) => m.id === comb)!.params);
  const moved = cmd.moveModule(doc, R, comb, 1);
  const allMoved = randomizePatch(moved, R, { seed: 9, intensity: 1, modulation: { vary: false, add: 0 } });
  assert.deepEqual(allMoved.graph.modules.find((m) => m.id === comb)!.params, alone.graph.modules.find((m) => m.id === comb)!.params);
});

test('randomise: intensity scales the distance moved; 0 changes nothing', () => {
  const { doc } = lab();
  assert.deepEqual(randomizePatch(doc, R, { seed: 1, intensity: 0, modulation: { vary: false, add: 0 } }).graph, doc.graph);
  const dist = (k: number) => {
    let total = 0;
    for (let s = 0; s < 20; s++) {
      const out = randomizePatch(doc, R, { seed: s, intensity: k, modulation: { vary: false, add: 0 } });
      for (const m of out.graph.modules) {
        const desc = R.get(m.type)!;
        const before = doc.graph.modules.find((x) => x.id === m.id)!;
        for (const sp of layoutFor(desc, m.config).specs) {
          if (sp.type === 'enum' || sp.type === 'boolean' || sp.type === 'integer' || sp.id === 'seed') continue;
          total += Math.abs(toN(sp, m.params[sp.id]!) - toN(sp, before.params[sp.id]!));
        }
      }
    }
    return total;
  };
  const low = dist(0.15);
  const high = dist(0.9);
  assert.ok(low > 0 && high > low * 3, `distance at 0.15: ${low.toFixed(2)}, at 0.9: ${high.toFixed(2)}`);
});
import { toNormalized as toN } from '../../src/core/parameters/mapping.ts';

test('randomise: locks, skipped modules and levels are left alone', () => {
  const { doc, comb, time } = lab();
  let d: PatchDocument = { ...doc, random: { ...doc.random, locked: { [comb]: ['freq', 'decay'] }, skipModules: [time] } };
  for (let s = 0; s < 30; s++) {
    const out = randomizePatch(d, R, { seed: s, intensity: 1 });
    const c = out.graph.modules.find((m) => m.id === comb)!;
    const c0 = d.graph.modules.find((m) => m.id === comb)!;
    assert.equal(c.params['freq'], c0.params['freq']);
    assert.equal(c.params['decay'], c0.params['decay']);
    assert.equal(c.params['gain'], c0.params['gain'], 'output level not randomised');
    assert.deepEqual(out.graph.modules.find((m) => m.id === time)!.params, d.graph.modules.find((m) => m.id === time)!.params, 'skipped module untouched');
    for (const m of out.graph.modules) {
      const m0 = d.graph.modules.find((x) => x.id === m.id)!;
      if (m.type === 'gain') for (const k of ['input', 'gain', 'mix']) assert.equal(m.params[k], m0.params[k], `gain module ${k}`);
    }
  }
  // Module randomisation honours locks too.
  d = randomizeModule(d, R, comb, { seed: 5, intensity: 1 });
  assert.equal(d.graph.modules.find((m) => m.id === comb)!.params['freq'], doc.graph.modules.find((m) => m.id === comb)!.params['freq']);
});

test('randomise: selected parameters only — including ones not randomised by default', () => {
  const { doc, comb } = lab();
  const only = new Set(['gain', 'damping']);
  let changedGain = 0;
  for (let s = 0; s < 20; s++) {
    const out = randomizeModule(doc, R, comb, { seed: s, intensity: 1, only });
    const c = out.graph.modules.find((m) => m.id === comb)!;
    const c0 = doc.graph.modules.find((m) => m.id === comb)!;
    for (const [k, v] of Object.entries(c.params)) if (!only.has(k)) assert.equal(v, c0.params[k], `${k} changed`);
    if (c.params['gain'] !== c0.params['gain']) changedGain++;
  }
  assert.ok(changedGain > 10, 'explicitly selected gain is randomised');
});

test('randomise: every module strategy stays in range, respects its constraints, and the patch stays valid', () => {
  let d = defaultPatch(R);
  for (const type of ['play', 'time', 'band', 'pitch', 'comb', 'viz', 'agitation', 'control', 'peak']) d = cmd.insertModule(d, R, type).doc;
  for (let s = 0; s < 40; s++) {
    const out = randomizePatch(d, R, { seed: s * 7919, intensity: 1, modulation: { vary: true, add: 0.5 } });
    assertValidGraph(out.graph, `seed ${s}`);
    for (const m of out.graph.modules) {
      const desc = R.get(m.type)!;
      for (const sp of layoutFor(desc, m.config).specs) {
        const v = m.params[sp.id]!;
        assert.ok(Number.isFinite(v) && v >= sp.min - 1e-9 && v <= sp.max + 1e-9, `${m.type}.${sp.id} = ${v}`);
      }
      const p = m.params;
      if (m.type === 'time') assert.ok(p['hicut']! >= p['lowcut']! * 2 - 1e-6, `time cut order ${p['lowcut']} / ${p['hicut']}`);
      if (m.type === 'play') assert.ok(p['loopEnd']! > p['loopStart']!, 'play loop order');
      if (m.type === 'comb' && p['voices']! > 4) assert.ok(p['decay']! <= 3000 + 1e-6 || p['decay'] === d.graph.modules.find((x) => x.id === m.id)!.params['decay'], 'many voices, shorter decay');
    }
    const changed = out.graph.modules.filter((m) => JSON.stringify(m.params) !== JSON.stringify(d.graph.modules.find((x) => x.id === m.id)!.params)).map((m) => m.type);
    for (const t of ['time', 'band', 'pitch', 'comb', 'agitation', 'peak']) assert.ok(changed.includes(t), `${t} was randomised (seed ${s})`);
  }
});

test('randomise: modulation vary keeps sources and targets; add creates valid connections only to unlocked parameters', () => {
  const { doc, comb } = lab();
  const varied = randomizeModulation(doc, R, { seed: 3, intensity: 0.5, vary: true, add: 0 });
  assert.equal(varied.graph.modulation.length, 1);
  const [a, b] = [doc.graph.modulation[0]!, varied.graph.modulation[0]!];
  assert.equal(b.sourceId, a.sourceId);
  assert.deepEqual(b.target, a.target);
  assert.notEqual(b.amount, a.amount);
  assert.equal(Math.sign(b.amount), Math.sign(a.amount), 'sign kept at moderate intensity');

  const locked: PatchDocument = { ...doc, random: { ...doc.random, locked: { [comb]: ['freq'] } } };
  assert.deepEqual(randomizeModulation(locked, R, { seed: 3, intensity: 1, vary: true, add: 0 }).graph.modulation, doc.graph.modulation, 'locked target: connection untouched');

  // Add: two modulators, several passes; each new connection is valid and never targets a locked parameter.
  let d = cmd.insertModule(locked, R, 'peak').doc;
  for (let s = 0; s < 25; s++) {
    const out = randomizeModulation(d, R, { seed: s, intensity: 1, vary: false, add: 1 });
    assertValidGraph(out.graph, `add seed ${s}`);
    assert.ok(out.graph.modulation.length >= d.graph.modulation.length);
    for (const c of out.graph.modulation.slice(d.graph.modulation.length)) {
      assert.ok(!(c.target.moduleId === comb && c.target.paramId === 'freq'), 'locked parameter targeted');
      assert.ok(Math.abs(c.amount) >= 0.1 && Math.abs(c.amount) <= 0.4);
    }
    d = out;
  }
  assert.ok(d.graph.modulation.length > 5, 'connections were added');
});

test('randomise: actions record one undo step per pass and the seed used', () => {
  const store = new PatchStore(lab().doc);
  const actions = createActions(store, R, quiet);
  const d0 = store.getDoc();
  assert.ok(actions.randomizePatch({ seed: 77 }));
  assert.equal(store.getDoc().random.lastSeed, 77);
  store.undo();
  assert.equal(store.getDoc(), d0);
  actions.setRandomSettings({ intensity: 0.2 });
  actions.toggleLock(G, 'gain');
  assert.deepEqual(store.getDoc().random.locked, { [G]: ['gain'] });
  actions.toggleLock(G, 'gain');
  assert.deepEqual(store.getDoc().random.locked, {});
  actions.toggleSkip(G);
  assert.deepEqual(store.getDoc().random.skipModules, [G]);
});

/* ================================ Morph: interpolation ================================ */

test('interpolation: frequency and time move geometrically, gain in dB, linear parameters linearly', () => {
  const f = spec('comb', 'freq');
  assert.ok(Math.abs(interpolateParam(f, 100, 1600, 0.5) - 400) < 0.5, 'frequency midpoint is the geometric mean');
  assert.ok(Math.abs(interpolateParam(f, 100, 1600, 0.25) - 200) < 0.5);
  const t = spec('time', 'time');
  const tm = interpolateParam(t, 10, 1000, 0.5);
  assert.ok(Math.abs(tm - 100) / 100 < 0.02, `time midpoint ${tm}`);
  const g = spec('gain', 'gain');
  assert.ok(Math.abs(interpolateParam(g, -24, 0, 0.5) - -12) < 1e-6, 'gain midpoint in dB');
  const mix = spec('comb', 'mix');
  assert.ok(Math.abs(interpolateParam(mix, 0.2, 0.8, 0.25) - 0.35) < 1e-9, 'linear');
  // Ends are exact.
  for (const s of [f, t, g, mix]) {
    assert.equal(interpolateParam(s, s.min, s.max, 0), s.min);
    assert.equal(interpolateParam(s, s.min, s.max, 1), s.max);
  }
  // Monotonic in between.
  let prev = -Infinity;
  for (let k = 0; k <= 50; k++) {
    const v = interpolateParam(f, 50, 5000, k / 50);
    assert.ok(v >= prev);
    prev = v;
  }
});

test('interpolation: discrete parameters switch (start, midpoint or end), never take in-between values', () => {
  const mode = spec('pitch', 'mode');
  const voices = spec('comb', 'voices');
  for (const s of [mode, voices]) {
    for (let k = 1; k < 20; k++) {
      const v = interpolateParam(s, s.min, s.max, k / 20);
      assert.ok(v === s.min || v === s.max, `${s.id} at ${k / 20}: ${v}`);
    }
  }
  assert.equal(interpolateParam(voices, 1, 8, 0.3, 'step-at-midpoint'), 1);
  assert.equal(interpolateParam(voices, 1, 8, 0.6, 'step-at-midpoint'), 8);
  assert.equal(interpolateParam(voices, 1, 8, 0.01, 'step-at-start'), 8);
  assert.equal(interpolateParam(voices, 1, 8, 0.99, 'step-at-end'), 1);
});

test('morph curves: linear, smooth and exponential are monotonic and hit both ends', () => {
  for (const c of ['linear', 'smooth', 'exponential'] as const) {
    assert.equal(shapePosition(c, 0), 0);
    assert.ok(Math.abs(shapePosition(c, 1) - 1) < 1e-12);
    let prev = -1;
    for (let k = 0; k <= 100; k++) {
      const v = shapePosition(c, k / 100);
      assert.ok(v >= prev);
      prev = v;
    }
  }
  assert.ok(shapePosition('smooth', 0.1) < 0.1 && shapePosition('exponential', 0.5) < 0.25);
});

/* ================================ Morph: plans ================================ */

const state = (d: PatchDocument): MorphState => ({ graph: d.graph, channels: d.audio.channels });

test('morph plan: parameters only (non-structural); ends equal the two states', () => {
  const { doc, comb } = lab();
  const b = cmd.setParam(cmd.setParam(doc, R, comb, 'freq', 880).doc, R, comb, 'mix', 0.9).doc;
  const r = planMorph(state(doc), state(b), R);
  assert.ok(r.ok);
  assert.equal(r.plan.structural, false);
  assert.equal(r.plan.summary.params, 2);
  assert.equal(evaluateMorph(r.plan, 0).graph, doc.graph);
  assert.equal(evaluateMorph(r.plan, 1).graph, b.graph);
  const mid = evaluateMorph(r.plan, 0.5).graph;
  const f0 = doc.graph.modules.find((m) => m.id === comb)!.params['freq']!;
  assert.ok(Math.abs(mid.modules.find((m) => m.id === comb)!.params['freq']! - Math.sqrt(f0 * 880)) < 0.5);
  // Modules that don't change keep their identity (minimal engine updates).
  assert.equal(mid.modules.find((m) => m.id === G), doc.graph.modules.find((m) => m.id === G));
});

test('morph plan: a switched-on component fades in from silence instead of appearing at once', () => {
  const a = defaultPatch(R);
  const b = cmd.setParam(cmd.setParam(a, R, G, 'component[1].on', 1).doc, R, G, 'component[1].amp', -6).doc;
  const r = planMorph(state(a), state(b), R);
  assert.ok(r.ok);
  const at = (p: number) => evaluateMorph(r.plan, p).graph.modules.find((m) => m.id === G)!.params;
  assert.equal(at(0)['component[1].on'], 0);
  assert.equal(at(0.01)['component[1].on'], 1, 'switched on as soon as the morph starts');
  const amps = [0.01, 0.25, 0.5, 0.75, 0.99].map((p) => at(p)['component[1].amp']!);
  for (let i = 1; i < amps.length; i++) assert.ok(amps[i]! > amps[i - 1]!, `amp rises: ${amps.join(', ')}`);
  assert.ok(amps[0]! < -40, 'starts near silence');
  assert.equal(at(1)['component[1].amp'], -6);
});

test('morph plan: structural differences switch once at the midpoint and every state is a valid graph', () => {
  const { doc, time, comb, ag } = lab();
  let b = cmd.removeModule(doc, R, time);
  b = cmd.insertModule(b, R, 'pitch', 2).doc;
  b = cmd.setParam(b, R, comb, 'freq', 1500).doc;
  b = cmd.updateModulation(b, R, b.graph.modulation[0]!.id, { amount: -0.6 });
  const peak = cmd.insertModule(b, R, 'peak');
  b = cmd.addModulation(peak.doc, R, peak.id, { moduleId: comb, paramId: 'decay' as never }, { amount: 0.5 }).doc;
  b = cmd.setChannels(b, 4);
  const r = planMorph(state(doc), state(b), R);
  assert.ok(r.ok);
  const p = r.plan;
  assert.equal(p.structural, true);
  assert.deepEqual(p.summary.channels, [2, 4]);
  assert.ok(p.summary.modulesIn.length === 2 && p.summary.modulesOut.length === 1);
  let switches = 0;
  let prevPhase = 'from';
  let prevFreq = 0;
  for (let k = 0; k <= 100; k++) {
    const s = evaluateMorph(p, k / 100);
    assertValidGraph(s.graph, `p=${k / 100}`);
    const ids = s.graph.modules.map((m) => m.id);
    if (k / 100 < p.switchAt) assert.ok(ids.includes(time), 'source structure before the switch');
    else assert.ok(!ids.includes(time), 'target structure after it');
    if (s.phase !== prevPhase) switches++;
    prevPhase = s.phase;
    const f = s.graph.modules.find((m) => m.id === comb)!.params['freq']!;
    assert.ok(f >= prevFreq, 'shared module keeps gliding across the switch');
    prevFreq = f;
    // The modulation shared by both sides glides; the one only in B fades in after the switch.
    const shared = s.graph.modulation.find((c) => c.sourceId === ag)!;
    assert.ok(shared.amount <= 0.3 + 1e-9 && shared.amount >= -0.6 - 1e-9);
    const added = s.graph.modulation.find((c) => c.sourceId === peak.id);
    if (added) assert.ok(Math.abs(added.amount) <= 0.5 + 1e-9);
    if (k === 51) assert.ok(Math.abs(added!.amount) < 0.05, 'new connection starts from zero');
  }
  assert.equal(switches, 1, 'exactly one structural switch');
});

test('morph plan: refuses states that are not valid graphs (nothing invalid reaches the engine)', () => {
  const { doc } = lab();
  const broken: PatchDocument = { ...doc, graph: { ...doc.graph, modules: [...doc.graph.modules, { ...doc.graph.modules[0]!, id: 'x' as ModuleId, type: 'no-such' }] } };
  const r = planMorph(state(doc), state(broken), R);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /no-such/);
  // A modulation cycle in the target is refused too.
  const { doc: d2, ag } = lab();
  const ag2 = cmd.insertModule(d2, R, 'agitation');
  let cyc = cmd.addModulation(ag2.doc, R, ag, { moduleId: ag2.id, paramId: 'rate' as never }, {}).doc;
  cyc = { ...cyc, graph: { ...cyc.graph, modulation: [...cyc.graph.modulation, { ...cyc.graph.modulation[cyc.graph.modulation.length - 1]!, id: 'loop' as never, sourceId: ag2.id, target: { moduleId: ag, paramId: 'rate' } as never }] } };
  assert.equal(planMorph(state(d2), state(cyc), R).ok, false);
});

/* ================================ MorphController ================================ */

function fakeClock() {
  let now = 0;
  const q: Array<{ at: number; fn: () => void; id: number }> = [];
  let seq = 0;
  const c: MorphClock & { run(ms: number): void } = {
    now: () => now,
    schedule: (fn, ms) => {
      const id = ++seq;
      q.push({ at: now + ms, fn, id });
      return id;
    },
    cancel: (h) => {
      const i = q.findIndex((x) => x.id === h);
      if (i >= 0) q.splice(i, 1);
    },
    run(ms) {
      const end = now + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at);
        const n = q[0];
        if (!n || n.at > end) break;
        q.shift();
        now = n.at;
        n.fn();
      }
      now = end;
    },
  };
  return c;
}

function morphRig(doc: PatchDocument) {
  const store = new PatchStore(doc);
  const calls: string[] = [];
  const engine: EngineTarget = {
    setGraph: (g: PatchGraph, fadeMs?: number) => {
      calls.push(`graph:${g.modules.length}:${fadeMs ?? '-'}`);
      return { ok: true, revision: calls.length };
    },
    updateModulation: () => void calls.push('mod'),
    setParam: (_m: string, _p: string, v: number) => {
      calls.push('param');
      return v;
    },
    setBypass: () => void calls.push('bypass'),
    setChannels: () => void calls.push('channels'),
  } as unknown as EngineTarget;
  const sync = new EngineSync(store, engine, { onError: (m) => assert.fail(m) });
  const clock = fakeClock();
  const notes: string[] = [];
  const mc = new MorphController(store, R, (t) => void notes.push(t), clock);
  return { store, calls, sync, clock, mc, notes };
}

test('MorphController: morph to a snapshot over the duration; one undo step; params streamed, no graph rebuilds', () => {
  const { doc, comb } = lab();
  let d = S.capturePatchSnapshot(cmd.setParam(doc, R, comb, 'freq', 1200).doc, 'Target');
  const snapId = d.id;
  const start = cmd.setParam(d.doc, R, comb, 'freq', 100).doc;
  const r = morphRig({ ...start, settings: { ...start.settings, morphDurationMs: 2000, morphCurve: 'linear' } });
  r.calls.length = 0;
  assert.ok(r.mc.morphTo({ kind: 'patch', id: snapId }));
  r.clock.run(1000);
  const mid = r.store.getDoc().graph.modules.find((m) => m.id === comb)!.params['freq']!;
  assert.ok(Math.abs(mid - Math.sqrt(100 * 1200)) / Math.sqrt(100 * 1200) < 0.05, `halfway (geometric): ${mid}`);
  assert.equal(r.mc.getStatus().running, true);
  r.clock.run(1200);
  assert.equal(r.mc.getStatus().running, false);
  assert.equal(r.mc.getStatus().position, 1);
  assert.equal(r.store.getDoc().graph.modules.find((m) => m.id === comb)!.params['freq'], 1200);
  assert.ok(r.mc.commits > 50 && r.mc.commits < 200, `commits: ${r.mc.commits}`);
  assert.equal(r.calls.filter((c) => c.startsWith('graph')).length, 0, 'no graph rebuilds for a parameter morph');
  assert.ok(r.calls.filter((c) => c === 'param').length > 50);
  r.store.undo();
  assert.equal(r.store.getDoc().graph.modules.find((m) => m.id === comb)!.params['freq'], 100, 'the whole morph is one undo step');
});

test('MorphController: a structural morph rebuilds the graph exactly once, crossfaded', () => {
  const { doc, time } = lab();
  const target = S.capturePatchSnapshot(cmd.removeModule(doc, R, time), 'No delay');
  const start: PatchDocument = { ...target.doc, graph: doc.graph, settings: { ...target.doc.settings, morphDurationMs: 4000 } };
  const r = morphRig(start);
  r.calls.length = 0;
  r.mc.morphTo({ kind: 'patch', id: target.id });
  r.clock.run(5000);
  const graphs = r.calls.filter((c) => c.startsWith('graph'));
  assert.equal(graphs.length, 1, graphs.join(' '));
  assert.equal(graphs[0], `graph:${doc.graph.modules.length - 1}:1000`, 'crossfade = a quarter of the duration');
});

test('MorphController: scrub sets the position directly; ping-pong goes back and forth; stop holds the state', () => {
  const { doc, comb } = lab();
  const a = S.capturePatchSnapshot(cmd.setParam(doc, R, comb, 'mix', 0).doc, 'dry');
  const b = S.capturePatchSnapshot(cmd.setParam(a.doc, R, comb, 'mix', 1).doc, 'wet');
  const r = morphRig({ ...b.doc, settings: { ...b.doc.settings, morphDurationMs: 1000, morphCurve: 'linear', morphMode: 'pingpong' } });
  assert.ok(r.mc.setPair({ kind: 'patch', id: a.id }, { kind: 'patch', id: b.id }));
  r.mc.scrub(0.3);
  assert.ok(Math.abs(r.store.getDoc().graph.modules.find((m) => m.id === comb)!.params['mix']! - 0.3) < 1e-9);
  r.mc.scrub(0);
  r.mc.play();
  r.clock.run(1500); // one leg plus half the way back
  const mix = r.store.getDoc().graph.modules.find((m) => m.id === comb)!.params['mix']!;
  assert.ok(mix > 0.4 && mix < 0.6, `on the way back: ${mix}`);
  assert.equal(r.mc.getStatus().legs, 1);
  r.mc.stop();
  const held = r.store.getDoc();
  r.clock.run(3000);
  assert.equal(r.store.getDoc(), held, 'stopped: nothing changes');
});

test('MorphController: wander walks between snapshots until stopped; editing the patch stops a running morph', () => {
  const { doc, comb } = lab();
  let d = doc;
  for (const f of [100, 400, 1600]) d = S.capturePatchSnapshot(cmd.setParam(d, R, comb, 'freq', f).doc).doc;
  const r = morphRig({ ...d, settings: { ...d.settings, morphDurationMs: 500, morphMode: 'wander' } });
  r.mc.setPair({ kind: 'current' }, { kind: 'patch', id: d.snapshots[0]!.id });
  r.mc.play();
  r.clock.run(2600);
  assert.equal(r.mc.getStatus().running, true);
  assert.ok(r.mc.getStatus().legs >= 4);
  // A user edit halts it.
  r.store.commit(cmd.setParam(r.store.getDoc(), R, G, 'gain', -3).doc);
  r.clock.run(100);
  assert.equal(r.mc.getStatus().running, false);
  assert.match(r.mc.getStatus().message ?? '', /changed/);
});

test('MorphController: module morph moves only that module, toward its snapshot', () => {
  const { doc, comb, time } = lab();
  const cap = S.captureModuleSnapshot(cmd.setParam(doc, R, comb, 'decay', 8000).doc, comb);
  const start = cmd.setParam(cmd.setParam(cap.doc, R, comb, 'decay', 100).doc, R, time, 'feedback', 0.1).doc;
  const r = morphRig({ ...start, settings: { ...start.settings, morphDurationMs: 300 } });
  r.mc.morphTo({ kind: 'module', moduleId: comb, id: cap.id as SnapshotId });
  r.clock.run(400);
  const after = r.store.getDoc();
  assert.equal(after.graph.modules.find((m) => m.id === comb)!.params['decay'], 8000);
  assert.equal(after.graph.modules.find((m) => m.id === time)!.params['feedback'], 0.1, 'other modules untouched');
});

test('MorphController: an impossible pair is refused with a message', () => {
  const r = morphRig(defaultPatch(R));
  assert.equal(r.mc.setPair({ kind: 'current' }, { kind: 'patch', id: 'missing' as SnapshotId }), false);
  assert.ok(r.notes.length === 1);
  assert.equal(r.mc.play(), false);
});

test('MorphController: a run is its own undo step, separate from slider moves just before it', () => {
  const { doc, comb } = lab();
  const a = S.capturePatchSnapshot(cmd.setParam(doc, R, comb, 'mix', 0).doc, 'dry');
  const b = S.capturePatchSnapshot(cmd.setParam(a.doc, R, comb, 'mix', 1).doc, 'wet');
  const r = morphRig({ ...b.doc, settings: { ...b.doc.settings, morphDurationMs: 500, morphCurve: 'linear' } });
  const mix = () => r.store.getDoc().graph.modules.find((m) => m.id === comb)!.params['mix'];
  r.mc.setPair({ kind: 'patch', id: a.id }, { kind: 'patch', id: b.id });
  r.mc.scrub(0.5);
  r.mc.scrub(0.2);
  r.mc.play();
  r.clock.run(600);
  assert.equal(mix(), 1);
  r.store.undo();
  assert.ok(Math.abs(mix()! - 0.2) < 1e-9, `undo returns to where the run started: ${mix()}`);
  r.store.undo();
  assert.equal(mix(), 1, 'then to before the slider moves (one step for both)');
});
