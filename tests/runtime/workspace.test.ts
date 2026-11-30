/**
 * Workspace-level integration: patch commands → PatchStore → EngineSync →
 * live EngineRuntime with the shipped modules. Every edit happens while audio
 * runs; the test checks levels and that no transition clicks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchGraph } from '../../src/types/graph.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import { PatchStore } from '../../src/app/store/PatchStore.ts';
import { EngineSync, type EngineTarget } from '../../src/app/store/EngineSync.ts';
import type { ModConnection } from '../../src/types/modulation.ts';
import { createHarness, type Harness } from '../helpers/harness.ts';
import { assertFinite, dB, maxStep, peak } from '../helpers/signal.ts';

/** EngineTarget that drives a runtime harness synchronously (what AudioEngine does over the port). */
class RuntimeTarget implements EngineTarget {
  channels = 2;
  graph: PatchGraph | null = null;
  readonly h: Harness;
  constructor(h: Harness) {
    this.h = h;
  }
  setGraph(g: PatchGraph) {
    this.graph = g;
    this.h.apply(g, { channels: this.channels });
    return { ok: true as const, revision: this.h.revision };
  }
  setParam(m: string, p: string, v: number) {
    const i = this.h.index!.moduleIndex.get(m);
    const pi = i === undefined ? undefined : this.h.index!.layouts[i]!.indexOf[p];
    if (i === undefined || pi === undefined) return null;
    this.h.rt.handle({ type: 'param/set', module: i, param: pi, value: v, revision: this.h.revision });
    return v;
  }
  setBypass(m: string, b: boolean) {
    const i = this.h.index!.moduleIndex.get(m);
    if (i === undefined) return false;
    this.h.rt.handle({ type: 'module/bypass', module: i, bypass: b, revision: this.h.revision });
    return true;
  }
  setChannels(n: number) {
    this.channels = n;
    if (this.graph) this.h.apply(this.graph, { channels: n });
  }
  updateModulation(c: ModConnection) {
    this.h.rt.handle({ type: 'mod/update', id: c.id, connection: c, revision: this.h.revision });
  }
}

function rig(doc: PatchDocument = defaultPatch(R)) {
  const h = createHarness({ registry: runtimeRegistry, outputDefaults: false });
  h.rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: false, ceilingDb: 0, releaseMs: 100 }, dcBlock: false });
  const store = new PatchStore(doc);
  new EngineSync(store, new RuntimeTarget(h));
  const run = (s = 0.15) => h.renderSeconds(s);
  /** Render through a change and return [transition audio, steady level in dB]. */
  const step = (fn: () => void) => {
    fn();
    const [l] = run(0.25);
    assertFinite(l!);
    return { jump: maxStep(l!), level: dB(peak(l!, l!.length - 4800)) };
  };
  return { h, store, run, step, edit: (f: (d: PatchDocument) => PatchDocument) => store.commit(f(store.getDoc())) };
}

// Gen default: component 1, 110 Hz sine at −12 dB, centre pan (−3 dB) → −15 dB per lane; Gain 1 at −6 dB in the default patch.
const BASE = -12 - 3.0103 - 6;
const SMOOTH = 0.02; // a 110 Hz sine at these levels moves < 0.005 per sample; any click is far larger
const near = (a: number, b: number, tol = 0.1) => Math.abs(a - b) < tol;

test('default patch produces Gen → Gain audio at the expected level', () => {
  const r = rig();
  r.run(0.2);
  const [l] = r.run(0.2);
  assert.ok(near(dB(peak(l!)), BASE), `${dB(peak(l!))}`);
});

test('editing the graph while audio runs: levels follow and nothing clicks', () => {
  const r = rig();
  r.run(0.2);
  const gain1 = 'gain-1' as ModuleId;

  // Insert a second Gain (default 0 dB) after Gain 1, then set it to −6 dB.
  let s = r.step(() => r.edit((d) => cmd.insertModule(d, R, 'gain').doc));
  assert.ok(s.jump < SMOOTH && near(s.level, BASE), `insert: jump ${s.jump} level ${s.level}`);
  const gain2 = r.store.getDoc().graph.modules[2]!.id;
  s = r.step(() => r.edit((d) => cmd.setParam(d, R, gain2, 'gain', -6).doc));
  assert.ok(s.jump < SMOOTH && near(s.level, BASE - 6), `param: ${s.level}`);

  // Duplicate Gain 2 (also −6 dB) → another −6 dB in series.
  s = r.step(() => r.edit((d) => cmd.duplicateModule(d, R, gain2).doc));
  assert.ok(s.jump < SMOOTH && near(s.level, BASE - 12), `duplicate: ${s.level}`);

  // Reorder: move Gain 1 to the end; series gains commute, so the level is unchanged and continuous.
  s = r.step(() => r.edit((d) => cmd.moveModule(d, R, gain1, 3)));
  assert.ok(s.jump < SMOOTH && near(s.level, BASE - 12), `reorder: ${s.level}`);
  assert.deepEqual(r.h.rt.processingOrder.slice(-1), [gain1]);

  // Bypass Gain 1 (−6 dB) → level up by 6.
  s = r.step(() => r.edit((d) => cmd.setBypass(d, gain1, true)));
  assert.ok(s.jump < SMOOTH && near(s.level, BASE - 6), `bypass: ${s.level}`);

  // Remove one Gain → +6 dB.
  s = r.step(() => r.edit((d) => cmd.removeModule(d, R, gain2)));
  assert.ok(s.jump < SMOOTH && near(s.level, BASE), `remove: ${s.level}`);

  // Undo everything back to the default patch level.
  for (let i = 0; i < 6; i++) r.store.undo();
  r.run(0.2);
  const [l] = r.run(0.1);
  assert.ok(near(dB(peak(l!)), BASE), `after undo: ${dB(peak(l!))}`);
  assert.equal(r.store.getSnapshot().canUndo, false);
});

test('connections: removing the output connection silences; a manual parallel path adds; removing it restores', () => {
  const r = rig();
  r.run(0.2);
  const outEdge = r.store.getDoc().graph.audio.find((c) => c.to.kind === 'engine-output')!;
  let s = r.step(() => r.edit((d) => cmd.disconnect(d, R, outEdge.id).doc));
  assert.ok(s.level < -100 && s.jump < SMOOTH, `disconnected: ${s.level}`);
  assert.equal(r.store.getDoc().settings.autoRoute, false);

  // Manual: Gen → OUT directly (dry, −15 dB) and Gain → OUT (−21 dB): in-phase sum.
  s = r.step(() => r.edit((d) => cmd.connect(d, R, { kind: 'module', moduleId: 'gen-1' as ModuleId, port: 'out' }, { kind: 'engine-output' })));
  assert.ok(near(s.level, -12 - 3.0103), `dry only: ${s.level}`);
  s = r.step(() => r.edit((d) => cmd.connect(d, R, { kind: 'module', moduleId: 'gain-1' as ModuleId, port: 'out' }, { kind: 'engine-output' })));
  const expected = dB(Math.pow(10, (-12 - 3.0103) / 20) * (1 + Math.pow(10, -6 / 20)));
  assert.ok(near(s.level, expected), `dry + gain: ${s.level} vs ${expected}`);
  assert.ok(s.jump < SMOOTH);
});

test('bus width change through the store keeps audio going', () => {
  const r = rig();
  r.run(0.2);
  const s = r.step(() => r.edit((d) => cmd.setChannels(d, 4)));
  assert.ok(s.jump < SMOOTH, `jump ${s.jump}`);
  assert.ok(s.level > -40, 'still sounding');
});

test('graph restoration: a serialised and restored patch renders identical audio', () => {
  let d = defaultPatch(R);
  d = cmd.insertModule(d, R, 'gain').doc;
  d = cmd.setParam(d, R, 'gen-1' as ModuleId, 'component[1].on', 1).doc;
  d = cmd.setParam(d, R, 'gen-1' as ModuleId, 'component[1].wave', 2).doc;
  d = cmd.setParam(d, R, 'gen-1' as ModuleId, 'component[2].on', 1).doc;
  d = cmd.setParam(d, R, 'gen-1' as ModuleId, 'component[2].wave', 5).doc; // seeded noise
  const restored = parsePatch(serializePatch(d), R).doc;
  const a = rig(d).run(0.3);
  const b = rig(restored).run(0.3);
  assert.deepEqual([...b[0]!], [...a[0]!]);
  assert.deepEqual([...b[1]!], [...a[1]!]);
});
