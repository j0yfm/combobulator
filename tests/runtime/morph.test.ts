/**
 * Milestone 5: morphing heard through the real runtime. States from a morph
 * plan are applied every ~16 ms (as the MorphController does) and the audio
 * is checked for continuity, level and faults, including a structural switch.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { evaluateMorph, planMorph } from '../../src/core/patch/morph.ts';
import { randomizePatch } from '../../src/core/patch/randomize.ts';
import { rig, SEC } from '../helpers/modRig.ts';
import { assertFinite, dB, maxStep, peak, rms } from '../helpers/signal.ts';

const G = 'gen-1' as ModuleId;
const TICK = Math.round(SEC * 0.016); // quanta per morph tick

function sine(): PatchDocument {
  let d = defaultPatch(R);
  d = cmd.setParam(d, R, G, 'component[0].wave', 0).doc;
  d = cmd.setParam(d, R, G, 'component[0].freq', 220).doc;
  return d;
}

/** Run a morph from a to b over `seconds`, applying a state every tick; returns channel 0. */
function runMorph(a: PatchDocument, b: PatchDocument, seconds: number, fadeMs = 250) {
  const r = planMorph({ graph: a.graph, channels: a.audio.channels }, { graph: b.graph, channels: b.audio.channels }, R);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  const rr = rig(a);
  rr.seconds(0.3);
  const out: number[] = [];
  const ticks = Math.round((seconds * SEC) / TICK);
  let lastPhase = 'from';
  for (let k = 0; k <= ticks; k++) {
    const s = evaluateMorph(r.plan, k / ticks);
    rr.h.apply(s.graph, { fadeMs: s.phase !== lastPhase ? fadeMs : 1 });
    lastPhase = s.phase;
    for (let q = 0; q < TICK; q++) out.push(...rr.h.render(1)[0]!);
  }
  for (let q = 0; q < SEC * 0.3; q++) out.push(...rr.h.render(1)[0]!);
  assert.ok(!rr.h.reports.some((x) => x.type === 'module/fault'), 'no module faults');
  return { out: Float32Array.from(out), rr };
}

test('morph audio: a gain morph glides in dB without steps or clicks', () => {
  const a = cmd.setParam(sine(), R, G, 'gain', -30).doc;
  const b = cmd.setParam(a, R, G, 'gain', -6).doc;
  const { out } = runMorph(a, b, 1);
  assertFinite(out);
  // Level in quarters of the morph rises roughly linearly in dB.
  const q = out.length / 5;
  const levels = [1, 2, 3].map((k) => dB(rms(out, Math.round(q * k), Math.round(q * k + 2400))));
  assert.ok(levels[0]! < levels[1]! && levels[1]! < levels[2]!, `rising: ${levels.map((x) => x.toFixed(1)).join(' ')}`);
  assert.ok(Math.abs(levels[1]! - levels[0]! - (levels[2]! - levels[1]!)) < 3, 'even steps in dB');
  // A 220 Hz sine at −6 dBFS moves at most ~0.0145 per sample; a click would far exceed that.
  assert.ok(maxStep(out) < 0.03, `max step ${maxStep(out)}`);
});

test('morph audio: a frequency morph sweeps continuously', () => {
  const a = sine();
  const b = cmd.setParam(a, R, G, 'component[0].freq', 880).doc;
  const { out } = runMorph(a, b, 1);
  assertFinite(out);
  assert.ok(maxStep(out) < 0.2, `max step ${maxStep(out)}`);
  const lvl = rms(out, 0, out.length);
  assert.ok(lvl > 0.05, 'audible throughout');
});

test('morph audio: a structural morph (module added) crossfades without a burst and ends in the target', () => {
  const a = sine();
  const withComb = cmd.insertModule(a, R, 'comb', 1);
  const b = cmd.setParam(cmd.setParam(withComb.doc, R, withComb.id, 'mix', 0.6).doc, R, withComb.id, 'freq', 110).doc;
  const { out, rr } = runMorph(a, b, 1.5, 400);
  assertFinite(out);
  const before = peak(out, 0, Math.round(out.length * 0.3));
  assert.ok(peak(out) < Math.max(1, before * 3), `no burst: ${peak(out)} vs ${before}`);
  assert.ok(rr.h.index!.moduleIndex.has(withComb.id), 'target structure in the engine');
  assert.ok(rms(out, out.length - 9600) > 0.01, 'still sounding at the end');
});

test('morph audio: morphing between two randomised states of a full patch stays finite and fault-free', () => {
  let d = sine();
  for (const t of ['time', 'band', 'pitch', 'comb', 'agitation', 'peak']) d = cmd.insertModule(d, R, t).doc;
  const a = randomizePatch(d, R, { seed: 11, intensity: 0.8, modulation: { vary: true, add: 0.5 } });
  const b = randomizePatch(d, R, { seed: 12, intensity: 0.8, modulation: { vary: true, add: 0.5 } });
  const { out } = runMorph(a, b, 1);
  assertFinite(out);
  assert.ok(peak(out) <= 1.0001, 'limited output');
});

test('example patch: evolving states loads cleanly; wander legs between its snapshots all plan and play', async () => {
  const { readFileSync } = await import('node:fs');
  const { parsePatch } = await import('../../src/core/patch/serialize.ts');
  const { patchSnapshotGraph } = await import('../../src/core/patch/snapshots.ts');
  const r = parsePatch(readFileSync(new URL('../fixtures/patches/m5-evolving-states.field.json', import.meta.url), 'utf8'), R);
  assert.equal(r.warnings.length, 0, r.warnings.join('; '));
  const d = r.doc;
  assert.equal(d.snapshots.length, 3);
  assert.equal(d.settings.morphMode, 'wander');
  assert.equal(d.graph.modules.find((m) => m.type === 'comb')!.snapshots.length, 2);
  const states = d.snapshots.map((s) => ({ ...d, graph: patchSnapshotGraph(d, R, s) }));
  for (const [i, j] of [[0, 1], [1, 2], [2, 0]] as const) {
    const { out } = runMorph(states[i]!, states[j]!, 0.6, 300);
    assertFinite(out);
    assert.ok(peak(out) <= 1.0001);
    assert.ok(rms(out) > 1e-3, `audible ${i}→${j}`);
  }
});
