/**
 * The three Milestone 3 test patches, built with the same commands the UI
 * uses. `npm run fixtures` writes them to tests/fixtures/patches/*.field.json
 * so they can be loaded in the app (Import).
 */
import type { ModConnectionId, ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, insertModule, renameModule, renamePatch, setParam } from '../../src/core/patch/commands.ts';

function base(name: string) {
  let doc = renamePatch(defaultPatch(R), name);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  doc = setParam(doc, R, gen, 'component[0].freq', 110).doc;
  return { doc, gen, gain };
}

/** 1. One Agitation → five destinations on two modules. */
export function buildPolyadicPatch() {
  let { doc, gen, gain } = base('M3 test 1: polyadic (one modulator, five destinations)');
  const x = insertModule(doc, R, 'agitation', 0);
  doc = renameModule(x.doc, x.id, 'Agitation');
  doc = setParam(doc, R, x.id, 'rate', 1.5).doc;
  doc = setParam(doc, R, x.id, 'smooth', 0.2).doc;
  const conns: ModConnectionId[] = [];
  const add = (moduleId: ModuleId, paramId: string, amount: number) => {
    const r = addModulation(doc, R, x.id, { moduleId, paramId: paramId as never }, { amount });
    doc = r.doc;
    conns.push(r.id);
  };
  add(gen, 'component[0].freq', 0.25);
  add(gen, 'spread', 0.5);
  add(gen, 'detune', 0.4);
  add(gain, 'balance', 0.8);
  add(gain, 'gain', 0.15);
  return { doc, gen, gain, agitation: x.id, conns };
}

/** 2. Two Controls and an Agitation → the same parameter (Gen component 1 frequency). */
export function buildAccumulationPatch() {
  let { doc, gen, gain } = base('M3 test 2: accumulation (three modulators, one parameter)');
  let x = insertModule(doc, R, 'control', 0);
  const a = x.id;
  doc = renameModule(x.doc, a, 'Control A');
  doc = setParam(doc, R, a, 'value', 1).doc;
  doc = setParam(doc, R, a, 'glide', 0).doc;
  x = insertModule(doc, R, 'control', 1);
  const b = x.id;
  doc = renameModule(x.doc, b, 'Control B');
  doc = setParam(doc, R, b, 'value', 1).doc;
  doc = setParam(doc, R, b, 'glide', 0).doc;
  x = insertModule(doc, R, 'agitation', 2);
  const ag = x.id;
  doc = renameModule(x.doc, ag, 'Agitation');
  doc = setParam(doc, R, ag, 'depth', 0).doc;
  doc = setParam(doc, R, ag, 'rate', 2).doc;
  const t = { moduleId: gen, paramId: 'component[0].freq' as never };
  const ca = addModulation(doc, R, a, t, { amount: 0.25, polarity: 'unipolar' });
  const cb = addModulation(ca.doc, R, b, t, { amount: -0.125, polarity: 'unipolar' });
  const cg = addModulation(cb.doc, R, ag, t, { amount: 0.25 });
  return { doc: cg.doc, gen, gain, controlA: a, controlB: b, agitation: ag, connA: ca.id, connB: cb.id, connAg: cg.id };
}

/** 3. Control → Agitation.rate → Gen frequency (a modulator's parameter modulated). */
export function buildMetaPatch() {
  let { doc, gen, gain } = base('M3 test 3: modulated modulator (Control → Agitation rate → Gen)');
  let x = insertModule(doc, R, 'control', 0);
  const ctl = x.id;
  doc = renameModule(x.doc, ctl, 'Control');
  doc = setParam(doc, R, ctl, 'glide', 0).doc;
  x = insertModule(doc, R, 'agitation', 1);
  const ag = x.id;
  doc = renameModule(x.doc, ag, 'Agitation');
  doc = setParam(doc, R, ag, 'rate', 0.05).doc;
  doc = setParam(doc, R, ag, 'mode', 0).doc;
  // +6 octaves at full: Agitation rate's span is 4 octaves, so amount 1.5 is out of range → use the log mapping:
  // log mapping span = log2(50 / 0.01) ≈ 12.3 octaves; amount 6 / 12.29 gives +6 octaves.
  const c1 = addModulation(doc, R, ctl, { moduleId: ag, paramId: 'rate' as never }, { amount: 6 / Math.log2(50 / 0.01), polarity: 'unipolar', mapping: 'log' });
  const c2 = addModulation(c1.doc, R, ag, { moduleId: gen, paramId: 'component[0].freq' as never }, { amount: 0.3 });
  return { doc: c2.doc, gen, gain, control: ctl, agitation: ag, connCtlToAg: c1.id, connAgToGen: c2.id };
}

export const allModulationPatches = (): Array<[string, PatchDocument]> => [
  ['m3-1-polyadic', buildPolyadicPatch().doc],
  ['m3-2-accumulation', buildAccumulationPatch().doc],
  ['m3-3-modulated-modulator', buildMetaPatch().doc],
];
