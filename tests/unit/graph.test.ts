import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchGraph } from '../../src/types/graph.ts';
import {
  addModule,
  autoChain,
  connectAudio,
  createGraph,
  createModuleInstance,
  moveModule,
  removeModule,
  setBypass,
  setModuleParam,
  edgeId,
  isChainEdge,
} from '../../src/core/graph/ops.ts';
import { topoSort, validateAudioGraph } from '../../src/core/graph/validate.ts';
import { compileGraph, GraphCompileError } from '../../src/core/graph/compile.ts';
import { testDescriptors, tDc, tGain } from '../helpers/testModules.ts';

const R = testDescriptors;
const mod = (type: string, id: string) => createModuleInstance(R.get(type)!, { id });
const id = (s: string) => s as ModuleId;

function chain(...specs: Array<[string, string]>): PatchGraph {
  let g = createGraph();
  for (const [type, mid] of specs) g = addModule(g, mod(type, mid));
  return autoChain(g, R);
}
const pairs = (g: PatchGraph) =>
  g.audio.map((c) => `${c.from.kind === 'module' ? c.from.moduleId : c.from.kind}>${c.to.kind === 'module' ? c.to.moduleId : c.to.kind}`).sort();

test('createModuleInstance fills defaults and a deterministic seed', () => {
  const a = createModuleInstance(tGain, { id: 'g1' });
  const b = createModuleInstance(tGain, { id: 'g1' });
  assert.equal(a.params['gain'], 0);
  assert.equal(a.params['invert'], 0);
  assert.equal(a.seed, b.seed);
  assert.notEqual(createModuleInstance(tGain, { id: 'g2' }).seed, a.seed);
});

test('autoChain: generator → processors → output', () => {
  const g = chain(['t-dc', 'src'], ['t-gain', 'a'], ['t-gain', 'b']);
  assert.deepEqual(pairs(g), ['a>b', 'b>engine-output', 'src>a']);
  assert.ok(g.audio.every(isChainEdge));
});

test('autoChain: a mid-chain generator is summed with the upstream signal', () => {
  const g = chain(['t-dc', 'src1'], ['t-gain', 'a'], ['t-dc', 'src2'], ['t-gain', 'b']);
  assert.deepEqual(pairs(g), ['a>b', 'b>engine-output', 'src1>a', 'src2>b']);
});

test('autoChain preserves explicit edges and gives stable IDs', () => {
  let g = chain(['t-dc', 'src'], ['t-gain', 'a']);
  g = { ...g, audio: [...g.audio, { id: edgeId({ kind: 'engine-input' }, { kind: 'engine-output' }), from: { kind: 'engine-input' }, to: { kind: 'engine-output' }, gainDb: -6, channelMap: null, feedback: false }] };
  const again = autoChain(g, R);
  assert.equal(again.audio.length, 3);
  assert.deepEqual(new Set(again.audio.map((c) => c.id)), new Set(g.audio.map((c) => c.id)), 'same endpoints → same IDs');
});

test('removeModule drops its connections; moveModule reorders', () => {
  let g = chain(['t-dc', 'src'], ['t-gain', 'a'], ['t-gain', 'b']);
  g = removeModule(g, id('a'));
  assert.ok(!g.audio.some((c) => JSON.stringify(c).includes('"a"')));
  g = autoChain(moveModule(chain(['t-dc', 'src'], ['t-gain', 'a'], ['t-gain', 'b']), id('b'), 1), R);
  assert.deepEqual(pairs(g), ['a>engine-output', 'b>a', 'src>b']);
});

test('setModuleParam sanitises; setBypass flags', () => {
  const g = chain(['t-gain', 'a']);
  const r = setModuleParam(g, R, id('a'), 'gain', 99);
  assert.equal(r.value, 12);
  assert.equal(r.graph.modules[0]!.params['gain'], 12);
  assert.equal(g.modules[0]!.params['gain'], 0, 'input graph not mutated');
  assert.throws(() => setModuleParam(g, R, id('a'), 'nope', 1), /Unknown parameter/);
  assert.equal(setBypass(g, id('a'), true).modules[0]!.bypass, true);
});

test('validation: unknown ports, direction, duplicates', () => {
  const g = chain(['t-dc', 'src'], ['t-gain', 'a']);
  assert.deepEqual(validateAudioGraph(g, R), { ok: true });
  const badPort = { ...g, audio: [...g.audio, { id: 'x' as never, from: { kind: 'module' as const, moduleId: id('src'), port: 'nope' }, to: { kind: 'engine-output' as const }, gainDb: 0, channelMap: null, feedback: false }] };
  assert.equal((validateAudioGraph(badPort, R) as { reason: string }).reason, 'unknown-port');
  const backwards = { ...g, audio: [{ id: 'y' as never, from: { kind: 'engine-output' as const }, to: { kind: 'module' as const, moduleId: id('a'), port: 'in' }, gainDb: 0, channelMap: null, feedback: false }] };
  assert.equal((validateAudioGraph(backwards, R) as { reason: string }).reason, 'port-direction');
  assert.throws(() => connectAudio(g, R, { from: { kind: 'module', moduleId: id('src'), port: 'out' }, to: { kind: 'module', moduleId: id('a'), port: 'in' }, gainDb: 0, channelMap: null, feedback: false }), /already connected/);
});

test('validation: cycles are rejected with their path unless an edge is flagged feedback', () => {
  const g = chain(['t-gain', 'a'], ['t-gain', 'b']);
  const loop = { from: { kind: 'module' as const, moduleId: id('b'), port: 'out' }, to: { kind: 'module' as const, moduleId: id('a'), port: 'in' }, channelMap: null };
  assert.throws(() => connectAudio(g, R, { ...loop, gainDb: 0, feedback: false }), /loop/);
  const v = validateAudioGraph({ ...g, audio: [...g.audio, { ...loop, id: 'l' as never, gainDb: 0, feedback: false }] }, R);
  assert.equal(v.ok, false);
  assert.deepEqual(new Set((v as { path: string[] }).path), new Set(['a', 'b']));
  // Same loop as an explicit feedback edge: accepted when the gain is within the cap.
  assert.doesNotThrow(() => connectAudio(g, R, { ...loop, gainDb: -6, feedback: true }));
  assert.throws(() => connectAudio(g, R, { ...loop, gainDb: 0, feedback: true }), /limited/);
});

test('topoSort: dependencies first, ties broken by index, cycles reported', () => {
  const r = topoSort(4, [[2, 1], [1, 0]]);
  assert.ok(r.ok);
  assert.deepEqual(r.order, [2, 1, 0, 3]);
  assert.deepEqual(topoSort(3, []).order, [0, 1, 2]);
  const c = topoSort(3, [[0, 1], [1, 2], [2, 0]]);
  assert.equal(c.ok, false);
  assert.deepEqual(new Set(c.cycle), new Set([0, 1, 2]));
});

test('compileGraph: topological module order, indices, nominal arrays, edge gains', () => {
  // Visual order deliberately differs from signal order: b is first visually but fed by a.
  let g = createGraph();
  for (const [t, m] of [['t-gain', 'b'], ['t-dc', 'src'], ['t-gain', 'a']] as const) g = addModule(g, mod(t, m));
  const e = (from: string, to: string | null, gainDb = 0) => ({ from: { kind: 'module' as const, moduleId: id(from), port: 'out' }, to: to ? { kind: 'module' as const, moduleId: id(to), port: 'in' } : { kind: 'engine-output' as const }, gainDb, channelMap: null, feedback: false });
  g = connectAudio(g, R, e('src', 'a'));
  g = connectAudio(g, R, e('a', 'b', -6));
  g = connectAudio(g, R, e('b', null));
  g = setModuleParam(g, R, id('a'), 'gain', -12).graph;
  const { plan, index } = compileGraph(g, R, { channels: 4 }, 7);
  assert.deepEqual(plan.modules.map((m) => m.id), ['src', 'a', 'b']);
  assert.equal(plan.revision, 7);
  assert.equal(plan.channels, 4);
  assert.equal(index.moduleIndex.get('a'), 1);
  assert.equal(plan.modules[1]!.nominal[index.layouts[1]!.indexOf['gain']!], -12);
  const ab = plan.edges.find((x) => x.fromModule === 1 && x.toModule === 2)!;
  assert.ok(Math.abs(ab.gain - 0.5011872) < 1e-6);
  assert.equal(plan.edges.find((x) => x.toModule === -1)!.fromModule, 2);
});

test('compileGraph: clamps channels and rejects invalid graphs with a typed error', () => {
  const g = chain(['t-dc', 'src']);
  assert.equal(compileGraph(g, R, { channels: 99 }, 1).plan.channels, 32);
  assert.equal(compileGraph(g, R, { channels: 0 }, 1).plan.channels, 1);
  const bad = { ...g, modules: [...g.modules, { ...g.modules[0]!, id: id('x'), type: 'does-not-exist' }] };
  assert.throws(() => compileGraph(bad, R, { channels: 2 }, 1), (e: unknown) => e instanceof GraphCompileError && e.reason === 'unknown-module');
});

test('compileGraph: unaffected by descriptor param order (lookup by id)', () => {
  const g = chain(['t-dc', 'src']);
  const { plan, index } = compileGraph(setModuleParam(g, R, id('src'), 'value', 2).graph, R, { channels: 2 }, 1);
  assert.equal(plan.modules[0]!.nominal[index.layouts[0]!.indexOf['value']!], 2);
  assert.ok(tDc.params({}).length === 1);
});
