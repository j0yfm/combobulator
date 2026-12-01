/** Milestone 4 example patch: Band, Pitch, Comb and Viz in one chain, with modulation. */
import type { ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, insertModule, renameModule, renamePatch, setModuleConfig, setParam } from '../../src/core/patch/commands.ts';

export function buildSpectralLab() {
  let doc = renamePatch(defaultPatch(R), 'M4 example: spectral lab (Band → Pitch → Comb → Viz)');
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
  set(gen, { 'component[0].wave': 2, 'component[0].freq': 82.4, 'component[1].on': 1, 'component[1].wave': 6, 'component[1].amp': -24 });
  const band = add('band', 1, 'Band', { freq: 900, width: 3, inGain: 0, outGain: -30, stripes: 4, stripeDepth: 0.85, drift: 0.15, blur: 0.3 });
  const pitch = add('pitch', 2, 'Pitch', { mode: 1, transpose: 7, mix: 0.5 });
  doc = setModuleConfig(doc, R, pitch, { fftSize: 2048 });
  const comb = add('comb', 3, 'Comb', { freq: 110, voices: 4, relation: 6, stretch: 1.15, decay: 2500, damping: 6000, mix: 0.45, distribute: 0.8 });
  const viz = add('viz', 4, 'Viz');
  doc = setModuleConfig(doc, R, viz, { view: 'spectrogram' });
  const ag = add('agitation', 0, 'Drift', { mode: 4, rate: 0.4, seed: 7 });
  doc = addModulation(doc, R, ag, { moduleId: band, paramId: 'freq' as never }, { amount: 0.4 }).doc;
  doc = addModulation(doc, R, ag, { moduleId: comb, paramId: 'freq' as never }, { amount: 0.08, rateScale: 0.5 }).doc;
  doc = addModulation(doc, R, ag, { moduleId: pitch, paramId: 'fine' as never }, { amount: 0.3, rateScale: 2 }).doc;
  return { doc: doc as PatchDocument, gen, band, pitch, comb, viz };
}

export const allM4Patches = (): Array<[string, PatchDocument]> => [['m4-spectral-lab', buildSpectralLab().doc]];
