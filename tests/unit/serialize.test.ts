/** Graph and patch serialisation and restoration. */
import { PATCH_SCHEMA_VERSION } from '../../src/types/patch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { parsePatch, PatchParseError, serializePatch } from '../../src/core/patch/serialize.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { compileGraph } from '../../src/core/graph/compile.ts';

function busy() {
  let d = defaultPatch(R);
  d = cmd.insertModule(d, R, 'gain', 1).doc;
  d = cmd.setParam(d, R, 'gen-1' as ModuleId, 'component[2].on', 1).doc;
  d = cmd.setParam(d, R, 'gen-1' as ModuleId, 'component[2].freq', 777).doc;
  d = cmd.setBypass(d, 'gain-1' as ModuleId, true);
  d = cmd.renameModule(d, 'gen-1' as ModuleId, 'Drone');
  d = cmd.setModuleConfig(d, R, 'gen-1' as ModuleId, { components: 4 });
  return cmd.setChannels(d, 6);
}

test('round trip: serialize → parse gives an identical document with no warnings', () => {
  const d = busy();
  const { doc, warnings } = parsePatch(serializePatch(d), R);
  assert.deepEqual(warnings, []);
  assert.deepEqual(doc, d);
});

test('round trip preserves compiled audio behaviour (same compiled plan)', () => {
  const d = busy();
  const { doc } = parsePatch(serializePatch(d), R);
  const a = compileGraph(d.graph, R, { channels: d.audio.channels }, 1).plan;
  const b = compileGraph(doc.graph, R, { channels: doc.audio.channels }, 1).plan;
  assert.deepEqual(JSON.stringify(b), JSON.stringify(a));
});

test('the file format is human-readable and versioned', () => {
  const text = serializePatch(defaultPatch(R));
  assert.match(text, /"format": "atelier-field\/patch"/);
  assert.match(text, new RegExp(`"schemaVersion": ${PATCH_SCHEMA_VERSION}`));
  assert.match(text, /\n {2}"graph"/, 'pretty-printed');
});

test('rejects non-patches with a clear error', () => {
  assert.throws(() => parsePatch('{not json', R), PatchParseError);
  assert.throws(() => parsePatch('[]', R), /JSON object/);
  assert.throws(() => parsePatch('{"format":"something-else"}', R), /Not a Combobulator patch/);
});

test('unknown top-level fields are preserved in extra (never discarded)', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.futureFeature = { a: 1 };
  const { doc } = parsePatch(raw, R);
  assert.deepEqual(doc.extra?.['futureFeature'], { a: 1 });
  assert.match(serializePatch(doc), /futureFeature/, 'written back out');
});

test('unknown module types are set aside with a warning, with their connections, and the rest loads', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.graph.modules.splice(1, 0, { id: 'x1', type: 'granulator-9000', name: 'Mystery', params: {} });
  raw.graph.audio.push({ id: 'e-x', from: { kind: 'module', moduleId: 'gen-1', port: 'out' }, to: { kind: 'module', moduleId: 'x1', port: 'in' }, gainDb: 0, channelMap: null, feedback: false });
  const { doc, warnings } = parsePatch(raw, R);
  assert.deepEqual(doc.graph.modules.map((m) => m.id), ['gen-1', 'gain-1']);
  assert.ok(warnings.some((w) => /granulator-9000/.test(w)));
  assert.equal((doc.extra?.['unsupportedModules'] as unknown[]).length, 1);
  assert.equal((doc.extra?.['unsupportedConnections'] as unknown[]).length, 1);
});

test('unknown parameters are kept on the module; out-of-range values are adjusted with a warning', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.graph.modules[1].params.legacyKnob = 0.3;
  raw.graph.modules[1].params.gain = 400;
  const { doc, warnings } = parsePatch(raw, R);
  assert.equal(doc.graph.modules[1]!.params['gain'], 24);
  assert.deepEqual(doc.graph.modules[1]!.extra?.['unknownParams'], { legacyKnob: 0.3 });
  assert.ok(warnings.some((w) => /out of range/.test(w)));
});

test('missing parameters are filled with defaults', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.graph.modules[1].params = {};
  const { doc } = parsePatch(raw, R);
  assert.equal(doc.graph.modules[1]!.params['gain'], 0);
  assert.equal(doc.graph.modules[1]!.params['mix'], 1);
});

test('migration: schema 0 (no autoRoute) upgrades step by step to the current schema', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.schemaVersion = 0;
  delete raw.settings;
  const { doc } = parsePatch(raw, R);
  assert.equal(doc.schemaVersion, PATCH_SCHEMA_VERSION);
  assert.equal(doc.settings.autoRoute, true);
});

test('newer schema versions load best-effort with a warning', () => {
  const raw = JSON.parse(serializePatch(defaultPatch(R)));
  raw.schemaVersion = 99;
  const { doc, warnings } = parsePatch(raw, R);
  assert.equal(doc.graph.modules.length, 2);
  assert.ok(warnings.some((w) => /newer version/.test(w)));
});

test('invalid graphs are repaired: cyclic or dangling connections are set aside with warnings', () => {
  const raw = JSON.parse(serializePatch(cmd.setAutoRoute(defaultPatch(R), R, false)));
  raw.graph.audio.push({ id: 'loop', from: { kind: 'module', moduleId: 'gain-1', port: 'out' }, to: { kind: 'module', moduleId: 'gen-1', port: 'in' }, gainDb: 0, channelMap: null, feedback: false });
  raw.graph.audio.push({ id: 'dangling', from: { kind: 'module', moduleId: 'ghost', port: 'out' }, to: { kind: 'engine-output' }, gainDb: 0, channelMap: null, feedback: false });
  const { doc, warnings } = parsePatch(raw, R);
  assert.equal(doc.graph.audio.length, 2);
  assert.ok(warnings.length >= 1);
  assert.doesNotThrow(() => compileGraph(doc.graph, R, { channels: 2 }, 1));
});
