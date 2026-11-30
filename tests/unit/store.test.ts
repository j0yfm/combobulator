/** PatchStore undo/redo and EngineSync's minimal-update diffing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchGraph } from '../../src/types/graph.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { PatchStore } from '../../src/app/store/PatchStore.ts';
import { EngineSync, type EngineTarget } from '../../src/app/store/EngineSync.ts';

const G = 'gen-1' as ModuleId;

test('undo and redo walk the history; a new change clears redo', () => {
  const s = new PatchStore(defaultPatch(R));
  const d0 = s.getDoc();
  s.commit(cmd.insertModule(d0, R, 'gain').doc);
  const d1 = s.getDoc();
  s.commit(cmd.setBypass(d1, G, true));
  assert.ok(s.getSnapshot().canUndo);
  s.undo();
  assert.equal(s.getDoc(), d1);
  s.undo();
  assert.equal(s.getDoc(), d0);
  assert.equal(s.undo(), false);
  s.redo();
  assert.equal(s.getDoc(), d1);
  s.commit(cmd.setBypass(d1, G, false));
  assert.equal(s.getSnapshot().canRedo, false);
});

test('a continuous gesture (same coalesce key, close in time) is one undo step', () => {
  let t = 0;
  const s = new PatchStore(defaultPatch(R), { now: () => t });
  const d0 = s.getDoc();
  for (let i = 0; i < 20; i++) {
    t += 30;
    s.commit(cmd.setParam(s.getDoc(), R, G, 'gain', -i).doc, { coalesceKey: 'param:gen-1:gain' });
  }
  s.undo();
  assert.equal(s.getDoc(), d0);
});

test('endGesture or a pause starts a new undo step', () => {
  let t = 0;
  const s = new PatchStore(defaultPatch(R), { now: () => t });
  s.commit(cmd.setParam(s.getDoc(), R, G, 'gain', -3).doc, { coalesceKey: 'k' });
  s.endGesture();
  s.commit(cmd.setParam(s.getDoc(), R, G, 'gain', -6).doc, { coalesceKey: 'k' });
  t += 5000;
  s.commit(cmd.setParam(s.getDoc(), R, G, 'gain', -9).doc, { coalesceKey: 'k' });
  s.undo();
  assert.equal(s.getDoc().graph.modules[0]!.params['gain'], -6);
  s.undo();
  assert.equal(s.getDoc().graph.modules[0]!.params['gain'], -3);
});

test('load replaces the document and clears history', () => {
  const s = new PatchStore(defaultPatch(R));
  s.commit(cmd.setBypass(s.getDoc(), G, true));
  s.load(defaultPatch(R));
  assert.equal(s.getSnapshot().canUndo, false);
});

test('subscribers are notified once per change and snapshots are stable between changes', () => {
  const s = new PatchStore(defaultPatch(R));
  let n = 0;
  s.subscribe(() => n++);
  const a = s.getSnapshot();
  assert.equal(s.getSnapshot(), a);
  s.commit(cmd.setBypass(s.getDoc(), G, true));
  assert.equal(n, 1);
  assert.notEqual(s.getSnapshot(), a);
});

function fakeEngine() {
  const calls: string[] = [];
  const engine: EngineTarget = {
    setGraph: (g: PatchGraph) => {
      calls.push(`graph:${g.modules.length}`);
      return { ok: true, revision: calls.length };
    },
    updateModulation: (c) => {
      calls.push(`mod:${c.id}:${c.amount}`);
    },
    setParam: (m, p, v) => {
      calls.push(`param:${m}:${p}:${v}`);
      return v;
    },
    setBypass: (m, b) => {
      calls.push(`bypass:${m}:${b}`);
      return true;
    },
    setChannels: (n) => calls.push(`channels:${n}`),
  };
  return { engine, calls };
}

test('EngineSync: initial sync sends channels and the graph', () => {
  const { engine, calls } = fakeEngine();
  new EngineSync(new PatchStore(defaultPatch(R)), engine);
  assert.deepEqual(calls, ['channels:2', 'graph:2']);
});

test('EngineSync: parameter-only changes use the fast path (no graph rebuild)', () => {
  const { engine, calls } = fakeEngine();
  const s = new PatchStore(defaultPatch(R));
  new EngineSync(s, engine);
  calls.length = 0;
  s.commit(cmd.setParam(s.getDoc(), R, G, 'component[0].freq', 220).doc);
  assert.deepEqual(calls, ['param:gen-1:component[0].freq:220']);
});

test('EngineSync: bypass-only changes use setBypass; names and collapse send nothing', () => {
  const { engine, calls } = fakeEngine();
  const s = new PatchStore(defaultPatch(R));
  new EngineSync(s, engine);
  calls.length = 0;
  s.commit(cmd.setBypass(s.getDoc(), G, true));
  s.commit(cmd.renameModule(s.getDoc(), G, 'x'));
  s.commit(cmd.setCollapsed(s.getDoc(), G, true));
  assert.deepEqual(calls, ['bypass:gen-1:true']);
});

test('EngineSync: structural changes rebuild the graph; undo of a parameter uses setParam', () => {
  const { engine, calls } = fakeEngine();
  const s = new PatchStore(defaultPatch(R));
  new EngineSync(s, engine);
  calls.length = 0;
  s.commit(cmd.insertModule(s.getDoc(), R, 'gain').doc);
  assert.deepEqual(calls, ['graph:3']);
  s.commit(cmd.setParam(s.getDoc(), R, G, 'gain', -3).doc);
  calls.length = 0;
  s.undo();
  assert.deepEqual(calls, ['param:gen-1:gain:0']);
  calls.length = 0;
  s.undo();
  assert.deepEqual(calls, ['graph:2']);
});

test('EngineSync: channel change sends setChannels without an extra graph rebuild', () => {
  const { engine, calls } = fakeEngine();
  const s = new PatchStore(defaultPatch(R));
  new EngineSync(s, engine);
  calls.length = 0;
  s.commit(cmd.setChannels(s.getDoc(), 8));
  assert.deepEqual(calls, ['channels:8']);
});
