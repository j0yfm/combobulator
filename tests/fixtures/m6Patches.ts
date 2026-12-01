/** Milestone 6 example patch: an 8-channel field with per-channel tuning, independent per-channel modulation and a rotating distribution. */
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, insertModule, renameModule, renamePatch, setChannelLabel, setChannels, setLaneOffsets, setParam, updateModulation } from '../../src/core/patch/commands.ts';

export function buildEightChannelField() {
  let doc = setChannels(renamePatch(defaultPatch(R), 'M6 example: eight-channel field'), 8);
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
  set(gen, { 'component[0].wave': 6, 'component[0].amp': -6, 'component[1].on': 1, 'component[1].wave': 2, 'component[1].freq': 55, 'component[1].amp': -9, spread: 1, headroom: 0 });
  // Two sources (noise and a low saw) alternate around all eight channels, slowly turning.
  const route = add('channels', 1, 'Spread', { inputs: 2, outputs: 8, layout: 1 });
  // Each channel resonates on its own pitch: a rising series across the ring.
  const comb = add('comb', 2, 'Comb', { freq: 110, voices: 2, relation: 1, decay: 2500, mix: 0.7 });
  doc = setLaneOffsets(doc, R, comb, 'freq', [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14]);
  const band = add('band', 3, 'Band', { freq: 1200, width: 2.5, outGain: -9 });
  const drift = add('agitation', 0, 'Drift', { mode: 4, rate: 0.3, seed: 8 });
  doc = addModulation(doc, R, drift, { moduleId: route, paramId: 'rotate' as never }, { amount: 0.5 }).doc;
  // Band's frequency wanders independently on every channel.
  doc = addModulation(doc, R, drift, { moduleId: band, paramId: 'freq' as never }, { amount: 0.3 }).doc;
  const bandConn = doc.graph.modulation[doc.graph.modulation.length - 1]!.id;
  doc = updateModulation(doc, R, bandConn, { perChannel: true });
  ['ring 1', 'ring 2', 'ring 3', 'ring 4', 'ring 5', 'ring 6', 'ring 7', 'ring 8'].forEach((l, i) => (doc = setChannelLabel(doc, i, l)));
  return { doc: doc as PatchDocument, gen, route, comb, band };
}

export const allM6Patches = (): Array<[string, PatchDocument]> => [['m6-eight-channel-field', buildEightChannelField().doc]];
