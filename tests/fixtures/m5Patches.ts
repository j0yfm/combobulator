/** Milestone 5 example patch: three patch snapshots (one structural) set up for an endless wandering morph. */
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, insertModule, removeModule, renameModule, renamePatch, setParam } from '../../src/core/patch/commands.ts';
import { capturePatchSnapshot, captureModuleSnapshot } from '../../src/core/patch/snapshots.ts';

export function buildEvolvingStates() {
  let doc = renamePatch(defaultPatch(R), 'M5 example: evolving states (wander morph)');
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  const set = (id: ModuleId, p: Record<string, number>) => {
    for (const [k, v] of Object.entries(p)) doc = setParam(doc, R, id, k, v).doc;
  };
  const add = (type: string, index: number, name: string, p: Record<string, number> = {}) => {
    const r = insertModule(doc, R, type, index);
    doc = renameModule(r.doc, r.id, name);
    set(r.id, p);
    return r.id;
  };
  set(gen, { 'component[0].wave': 2, 'component[0].freq': 55, 'component[1].on': 1, 'component[1].wave': 6, 'component[1].amp': -30, gain: -6 });
  const band = add('band', 1, 'Band', { freq: 700, width: 2, outGain: -24, blur: 0.4 });
  const comb = add('comb', 2, 'Comb', { freq: 110, voices: 3, relation: 1, decay: 1500, mix: 0.4 });
  const time = add('time', 3, 'Time', { time: 380, feedback: 0.55, mix: 0.3 });
  const drift = add('agitation', 0, 'Drift', { mode: 4, rate: 0.2, seed: 21 });
  doc = addModulation(doc, R, drift, { moduleId: band, paramId: 'freq' as never }, { amount: 0.25 }).doc;
  doc = captureModuleSnapshot(doc, comb, 'Plucked').doc;
  doc = capturePatchSnapshot(doc, 'Dark drone').doc;

  // Bright, stretched resonance, more modulation.
  set(gen, { 'component[1].amp': -18 });
  set(band, { freq: 3200, width: 3.5, stripes: 3, stripeDepth: 0.8, drift: 0.2 });
  set(comb, { freq: 220, voices: 6, relation: 6, stretch: 1.2, decay: 6000, damping: 12000, mix: 0.6 });
  set(time, { time: 120, feedback: 0.3 });
  doc = addModulation(doc, R, drift, { moduleId: comb, paramId: 'freq' as never }, { amount: 0.05 }).doc;
  doc = captureModuleSnapshot(doc, comb, 'Bell').doc;
  doc = capturePatchSnapshot(doc, 'Bright bells').doc;

  // Structural: no delay, a pitch shifter instead, long smeared spectrum.
  doc = removeModule(doc, R, time);
  add('pitch', 3, 'Pitch', { mode: 1, transpose: -12, mix: 0.5 });
  set(band, { freq: 400, width: 5, blur: 0.9, stripes: 0 });
  set(comb, { voices: 2, relation: 3, decay: 9000, mix: 0.35 });
  doc = capturePatchSnapshot(doc, 'Under (adds Pitch)').doc;

  // Open on the first state, set up to wander. Patch snapshots don't carry module
  // snapshot lists, so the Comb's own list is carried over to the opening graph.
  const combSnaps = doc.graph.modules.find((m) => m.id === comb)!.snapshots;
  const first = doc.snapshots[0]!.graph;
  doc = {
    ...doc,
    graph: { ...first, modules: first.modules.map((m) => (m.id === comb ? { ...m, snapshots: combSnaps } : m)) },
    settings: { ...doc.settings, morphDurationMs: 8000, morphCurve: 'smooth', morphMode: 'wander' },
    random: { ...doc.random, intensity: 0.4, locked: { [gen]: ['component[0].freq'] } },
  };
  return { doc: doc as PatchDocument, gen, band, comb };
}

export const allM5Patches = (): Array<[string, PatchDocument]> => [['m5-evolving-states', buildEvolvingStates().doc]];
