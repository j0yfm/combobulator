/** Patch commands: module insertion, removal, duplication, reordering, bypass, connections, routing modes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AudioConnectionId, ModuleId } from '../../src/types/common.ts';
import type { AudioEndpoint, PatchGraph } from '../../src/types/graph.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch, emptyPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { isChainEdge } from '../../src/core/graph/ops.ts';

const id = (s: string) => s as ModuleId;
const mod = (m: string, port: string): AudioEndpoint => ({ kind: 'module', moduleId: id(m), port });
const OUT: AudioEndpoint = { kind: 'engine-output' };
const pairs = (g: PatchGraph) =>
  g.audio.map((c) => `${c.from.kind === 'module' ? g.modules.find((m) => m.id === (c.from as { moduleId: string }).moduleId)!.name : c.from.kind}>${c.to.kind === 'module' ? g.modules.find((m) => m.id === (c.to as { moduleId: string }).moduleId)!.name : c.to.kind}`).sort();

test('default patch: Gen → Gain → output, auto-routed', () => {
  const d = defaultPatch(R);
  assert.deepEqual(d.graph.modules.map((m) => m.type), ['gen', 'gain']);
  assert.deepEqual(pairs(d.graph), ['Gain 1>engine-output', 'Gen 1>Gain 1']);
  assert.ok(d.settings.autoRoute);
});

test('insertModule: unique names and IDs, inserted at position, auto-chained', () => {
  let d = defaultPatch(R);
  const r = cmd.insertModule(d, R, 'gain', 1);
  d = r.doc;
  assert.equal(d.graph.modules[1]!.id, r.id);
  assert.equal(d.graph.modules[1]!.name, 'Gain 2');
  assert.deepEqual(pairs(d.graph), ['Gain 1>engine-output', 'Gain 2>Gain 1', 'Gen 1>Gain 2']);
  assert.throws(() => cmd.insertModule(d, R, 'nope'), /Unknown module type/);
});

test('insertModule: a generator after a processor is summed into the output', () => {
  const d = cmd.insertModule(defaultPatch(R), R, 'gen').doc;
  assert.deepEqual(pairs(d.graph), ['Gain 1>engine-output', 'Gen 1>Gain 1', 'Gen 2>engine-output']);
});

test('removeModule: drops its connections and re-chains the neighbours', () => {
  const d = cmd.removeModule(defaultPatch(R), R, id('gain-1'));
  assert.deepEqual(d.graph.modules.map((m) => m.id), ['gen-1']);
  assert.deepEqual(pairs(d.graph), ['Gen 1>engine-output']);
});

test('duplicateModule (auto): copy placed after the original, same params, new seed, chained in series', () => {
  let d = defaultPatch(R);
  d = cmd.setParam(d, R, id('gain-1'), 'gain', -9).doc;
  const r = cmd.duplicateModule(d, R, id('gain-1'));
  const copy = r.doc.graph.modules[2]!;
  assert.equal(copy.id, r.id);
  assert.equal(copy.name, 'Gain 2');
  assert.equal(copy.params['gain'], -9);
  assert.notEqual(copy.seed, r.doc.graph.modules[1]!.seed);
  assert.deepEqual(pairs(r.doc.graph), ['Gain 1>Gain 2', 'Gain 2>engine-output', 'Gen 1>Gain 1']);
});

test('duplicateModule (manual): copy is wired in parallel with the same connections', () => {
  let d = cmd.setAutoRoute(defaultPatch(R), R, false);
  d = cmd.duplicateModule(d, R, id('gain-1')).doc;
  assert.deepEqual(pairs(d.graph), ['Gain 1>engine-output', 'Gain 2>engine-output', 'Gen 1>Gain 1', 'Gen 1>Gain 2']);
});

test('moveModule (auto): reordering changes the signal order', () => {
  let d = cmd.insertModule(defaultPatch(R), R, 'gain').doc; // Gen → Gain1 → Gain2
  d = cmd.moveModule(d, R, d.graph.modules[2]!.id, 1);
  assert.deepEqual(d.graph.modules.map((m) => m.name), ['Gen 1', 'Gain 2', 'Gain 1']);
  assert.deepEqual(pairs(d.graph), ['Gain 1>engine-output', 'Gain 2>Gain 1', 'Gen 1>Gain 2']);
});

test('moveModule (manual): only the visual position changes', () => {
  let d = cmd.setAutoRoute(defaultPatch(R), R, false);
  const before = pairs(d.graph);
  d = cmd.moveModule(d, R, id('gain-1'), 0);
  assert.deepEqual(d.graph.modules.map((m) => m.id), ['gain-1', 'gen-1']);
  assert.deepEqual(pairs(d.graph), before);
});

test('setBypass, setCollapsed, renameModule, setParam (sanitised)', () => {
  let d = defaultPatch(R);
  d = cmd.setBypass(d, id('gain-1'), true);
  assert.equal(d.graph.modules[1]!.bypass, true);
  d = cmd.setCollapsed(d, id('gen-1'), true);
  assert.equal(d.graph.modules[0]!.collapsed, true);
  d = cmd.renameModule(d, id('gen-1'), '  drone  ');
  assert.equal(d.graph.modules[0]!.name, 'drone');
  assert.throws(() => cmd.renameModule(d, id('gen-1'), '   '), /needs a name/);
  assert.equal(cmd.setParam(d, R, id('gen-1'), 'component[0].freq', 1e9).value, 20000);
});

test('connect: manual connection added and validated; duplicates, self-loops and cycles rejected', () => {
  let d = cmd.setAutoRoute(cmd.insertModule(defaultPatch(R), R, 'gain').doc, R, false); // Gen → G1 → G2 → out
  const [, g1, g2] = d.graph.modules.map((m) => m.id);
  d = cmd.connect(d, R, mod('gen-1', 'out'), OUT); // parallel dry send
  assert.ok(d.graph.audio.some((c) => c.from.kind === 'module' && c.from.moduleId === 'gen-1' && c.to.kind === 'engine-output'));
  assert.throws(() => cmd.connect(d, R, mod('gen-1', 'out'), OUT), /already connected/);
  assert.throws(() => cmd.connect(d, R, mod(g1!, 'out'), mod(g1!, 'in')), /loop/);
  assert.throws(() => cmd.connect(d, R, mod(g2!, 'out'), mod(g1!, 'in')), /loop/);
  assert.deepEqual(cmd.canConnect(d, R, mod(g2!, 'out'), mod(g1!, 'in')).ok, false);
  assert.ok(cmd.canConnect(d, R, { kind: 'engine-input' }, mod(g2!, 'in')).ok);
});

test('disconnect: manual edge removed directly', () => {
  let d = cmd.setAutoRoute(defaultPatch(R), R, false);
  const e = d.graph.audio.find((c) => c.to.kind === 'engine-output')!;
  const r = cmd.disconnect(d, R, e.id);
  assert.equal(r.switchedToManual, false);
  assert.equal(r.doc.graph.audio.length, 1);
  assert.throws(() => cmd.disconnect(r.doc, R, e.id), /no longer exists/);
});

test('disconnect: removing an auto-routed edge switches to manual and keeps the others', () => {
  const d = defaultPatch(R);
  const e = d.graph.audio.find((c) => c.to.kind === 'engine-output')!;
  assert.ok(isChainEdge(e));
  const r = cmd.disconnect(d, R, e.id);
  assert.equal(r.switchedToManual, true);
  assert.equal(r.doc.settings.autoRoute, false);
  assert.deepEqual(pairs(r.doc.graph), ['Gen 1>Gain 1']);
  assert.ok(!r.doc.graph.audio.some(isChainEdge), 'remaining edges are manual now');
  // Inserting in manual mode doesn't rewire anything.
  const ins = cmd.insertModule(r.doc, R, 'gain');
  assert.deepEqual(pairs(ins.doc.graph), ['Gen 1>Gain 1']);
});

test('auto-route on: chain never duplicates a pair the user connected manually', () => {
  let d = cmd.setAutoRoute(defaultPatch(R), R, false);
  d = cmd.setAutoRoute(d, R, true); // former chain edges are manual now; chain must not add duplicates
  assert.equal(d.graph.audio.length, 2);
});

test('auto-route on with a conflicting manual connection is refused with a clear message', () => {
  let d = cmd.setAutoRoute(cmd.insertModule(defaultPatch(R), R, 'gain').doc, R, false);
  d = { ...d, graph: { ...d.graph, audio: [] } };
  const [, g1, g2] = d.graph.modules.map((m) => m.id);
  d = cmd.connect(d, R, mod(g2!, 'out'), mod(g1!, 'in')); // backwards relative to visual order
  assert.throws(() => cmd.setAutoRoute(d, R, true), /loop/);
});

test('setModuleConfig keeps existing parameter values (Gen component count)', () => {
  let d = defaultPatch(R);
  d = cmd.setParam(d, R, id('gen-1'), 'component[1].freq', 333).doc;
  d = cmd.setModuleConfig(d, R, id('gen-1'), { components: 4 });
  const gen = d.graph.modules[0]!;
  assert.equal(gen.config['components'], 4);
  assert.equal(gen.params['component[1].freq'], 333);
  assert.equal(gen.params['component[5].freq'], undefined);
  d = cmd.setModuleConfig(d, R, id('gen-1'), { components: 99 });
  assert.equal(d.graph.modules[0]!.config['components'], 16, 'sanitised');
});

test('commands never mutate their input', () => {
  const d = defaultPatch(R);
  const frozen = JSON.stringify(d);
  cmd.insertModule(d, R, 'gain');
  cmd.removeModule(d, R, id('gain-1'));
  cmd.duplicateModule(d, R, id('gen-1'));
  cmd.moveModule(d, R, id('gain-1'), 0);
  cmd.setBypass(d, id('gen-1'), true);
  cmd.disconnect(d, R, d.graph.audio[0]!.id as AudioConnectionId);
  assert.equal(JSON.stringify(d), frozen);
});

test('setChannels clamps to 1..32', () => {
  assert.equal(cmd.setChannels(emptyPatch(), 0).audio.channels, 1);
  assert.equal(cmd.setChannels(emptyPatch(), 64).audio.channels, 32);
  assert.equal(cmd.setChannels(emptyPatch(), 8).audio.channels, 8);
});
