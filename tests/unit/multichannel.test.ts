/** Milestone 6: channel placement, map descriptions, patterns, channel commands and engine sync. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { newPlacement, placeChannels, foldGain } from '../../src/modules/processors/channels/placement.ts';
import { describeMap, channelColor, channelLabel } from '../../src/ui/channels.ts';
import { patternOffsets } from '../../src/ui/channels.ts';
import { PatchStore } from '../../src/app/store/PatchStore.ts';
import { EngineSync, type EngineTarget } from '../../src/app/store/EngineSync.ts';
import { planMorph, evaluateMorph } from '../../src/core/patch/morph.ts';
import { capturePatchSnapshot, captureModuleSnapshot, applyModuleSnapshot } from '../../src/core/patch/snapshots.ts';

const G = 'gen-1' as ModuleId;

test('placement: every source reaches the outputs with unit power, for every layout and width', () => {
  const p = newPlacement();
  for (const layout of [0, 1, 2, 3])
    for (const K of [1, 2, 3, 8, 16])
      for (const M of [1, 2, 4, 6, 8, 16, 32])
        for (const rot of [0, 0.13, 0.5]) {
          placeChannels(p, layout, K, M, 1, rot);
          for (let k = 0; k < K; k++) {
            let pw = 0;
            for (let d = 0; d < M; d++) pw += p.gains[d * 32 + k]! ** 2;
            const copies = layout === 1 ? Math.max(1, Math.ceil((M - k) / K)) + (k >= M ? 0 : 0) : 1;
            assert.ok(pw > 0.999 * (layout === 1 && k < M ? Math.floor((M - 1 - k) / K) + 1 : 1) - 1e-6, `layout ${layout} K${K} M${M} rot ${rot}: source ${k} power ${pw} (copies ${copies})`);
            for (let d = M; d < 32; d++) assert.equal(p.gains[d * 32 + k], 0, 'nothing beyond Outputs');
          }
        }
  assert.equal(foldGain(0, 4), 0.5);
  assert.equal(foldGain(1, 4), 0.25);
  assert.equal(foldGain(2, 4), 1);
});

test('map descriptions: every rule names what happens; channels that reach nothing are listed', () => {
  assert.match(describeMap({ kind: 'auto', expansion: 'duplicate', reduction: 'fold' }, 2, 8).text, /repeated/);
  assert.match(describeMap({ kind: 'auto', expansion: 'direct', reduction: 'fold' }, 2, 8).text, /outputs 3–8 silent/);
  assert.match(describeMap({ kind: 'auto', expansion: 'duplicate', reduction: 'fold' }, 8, 2).text, /folded/);
  assert.deepEqual(describeMap({ kind: 'auto', expansion: 'duplicate', reduction: 'sum' }, 16, 2).unrouted, [], 'rules never drop a channel');
  const m = describeMap({ kind: 'matrix', matrix: { sourceChannels: 4, destChannels: 2, gains: [[1, 0, 0, 0], [0, 1, 0, 0]] } }, 4, 2);
  assert.deepEqual(m.unrouted, [2, 3]);
  assert.equal(channelLabel(['L', '', ' '], 0), 'L');
  assert.equal(channelLabel(['L', '', ' '], 1), '2');
  assert.equal(channelLabel([], 15), '16');
  assert.equal(new Set(Array.from({ length: 32 }, (_, i) => channelColor(i))).size, 32, '32 distinct colours');
});

test('patterns: ramp, alternate, random (seeded), solo, invert', () => {
  assert.deepEqual(patternOffsets('ramp', 3, 0.5, [], 1, 0), [-0.5, 0, 0.5]);
  assert.deepEqual(patternOffsets('alternate', 4, 0.2, [], 1, 0), [0.2, -0.2, 0.2, -0.2]);
  const a = patternOffsets('random', 8, 0.3, [], 42, 0);
  assert.deepEqual(a, patternOffsets('random', 8, 0.3, [], 42, 0));
  assert.ok(a.every((v) => Math.abs(v) <= 0.3) && new Set(a).size === 8);
  assert.deepEqual(patternOffsets('solo', 4, 0.4, [], 1, 2), [-0.4, -0.4, 0, -0.4]);
  assert.deepEqual(patternOffsets('invert', 3, 0, [0.1, -0.2, 0], 1, 0), [-0.1, 0.2, -0]);
});

test('commands: per-channel offsets are clamped, cleared when flat, refused for parameters not varied per channel', () => {
  let d = defaultPatch(R);
  d = cmd.setLaneOffsets(d, R, G, 'gain', [0.5, -3, Number.NaN]);
  assert.deepEqual(d.graph.modules[0]!.lanes, { gain: [0.5, -1, 0] });
  d = cmd.setLaneOffsets(d, R, G, 'gain', [0, 0]);
  assert.equal(d.graph.modules[0]!.lanes, undefined);
  assert.throws(() => cmd.setLaneOffsets(d, R, G, 'component[0].freq', [0.1]), /per channel/);
  d = cmd.setOutputs(d, 99);
  assert.equal(d.audio.outputs, 32);
  d = cmd.setChannelLabel(cmd.setChannelLabel(d, 2, 'top'), 5, 'x');
  assert.deepEqual(d.audio.labels, ['', '', 'top', '', '', 'x']);
  d = cmd.setChannelLabel(d, 5, '');
  assert.deepEqual(d.audio.labels, ['', '', 'top']);
});

test('snapshots and morphs carry per-channel offsets', () => {
  let d = cmd.setChannels(defaultPatch(R), 4);
  d = cmd.setLaneOffsets(d, R, G, 'gain', [0, -0.2, 0, 0]);
  const cap = captureModuleSnapshot(d, G);
  d = cmd.setLaneOffsets(cap.doc, R, G, 'gain', [0.4, 0, 0, 0]);
  const back = applyModuleSnapshot(d, R, G, cap.id).doc;
  assert.deepEqual(back.graph.modules[0]!.lanes, { gain: [0, -0.2, 0, 0] });
  const a = capturePatchSnapshot(back).doc;
  const plan = planMorph({ graph: back.graph, channels: 4 }, { graph: d.graph, channels: 4 }, R);
  assert.ok(plan.ok);
  const mid = evaluateMorph(plan.plan, 0.5).graph.modules[0]!.lanes!['gain']!;
  assert.ok(Math.abs(mid[0]! - 0.2) < 1e-9 && Math.abs(mid[1]! - -0.1) < 1e-9);
  assert.equal(a.snapshots.length, 1);
});

test('engine sync: offsets, outputs and maps reach the engine through the cheapest path', () => {
  const calls: string[] = [];
  const engine: EngineTarget = {
    setGraph: () => (calls.push('graph'), { ok: true, revision: 1 }),
    setParam: (_m, _p, v) => (calls.push('param'), v),
    setBypass: () => true,
    setChannels: () => calls.push('channels'),
    updateModulation: () => calls.push('mod'),
    setOutputChannels: (n) => void calls.push(`outputs:${n}`),
    setChannelMaps: () => calls.push('maps'),
    setLaneOffsets: (_m, p, o) => (calls.push(`lanes:${p}:${o ? o.join(',') : 'null'}`), true),
  };
  const store = new PatchStore(cmd.setChannels(defaultPatch(R), 4));
  new EngineSync(store, engine);
  calls.length = 0;
  store.commit(cmd.setLaneOffsets(store.getDoc(), R, G, 'gain', [0, 0.1]));
  store.commit(cmd.setOutputs(store.getDoc(), 2));
  store.commit(cmd.setChannelMap(store.getDoc(), 'output', { kind: 'auto', expansion: 'direct', reduction: 'sum' }));
  store.commit(cmd.setLaneOffsets(store.getDoc(), R, G, 'gain', null));
  assert.deepEqual(calls, ['lanes:gain:0,0.1', 'outputs:2', 'maps', 'lanes:gain:null']);
});
