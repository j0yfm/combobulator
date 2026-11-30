/**
 * Milestone 3B example patches (also written to tests/fixtures/patches/ by
 * `npm run fixtures`; load them in the app with Import).
 */
import type { ModConnectionId, ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import type { ModSettingsPatch } from '../../src/core/modulation/connection.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, connect, insertModule, renameModule, renamePatch, setModuleConfig, setParam } from '../../src/core/patch/commands.ts';

class Builder {
  doc: PatchDocument;
  constructor(name: string) {
    this.doc = renamePatch(defaultPatch(R), name);
  }
  get gen(): ModuleId {
    return this.doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  }
  get gain(): ModuleId {
    return this.doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  }
  insert(type: string, index: number, name: string, params: Record<string, number> = {}): ModuleId {
    const r = insertModule(this.doc, R, type, index);
    this.doc = renameModule(r.doc, r.id, name);
    for (const [k, v] of Object.entries(params)) this.doc = setParam(this.doc, R, r.id, k, v).doc;
    return r.id;
  }
  set(id: ModuleId, params: Record<string, number>): void {
    for (const [k, v] of Object.entries(params)) this.doc = setParam(this.doc, R, id, k, v).doc;
  }
  mod(src: ModuleId, dst: ModuleId, param: string, s: ModSettingsPatch = {}): ModConnectionId {
    const r = addModulation(this.doc, R, src, { moduleId: dst, paramId: param as never }, s);
    this.doc = r.doc;
    return r.id;
  }
}

/** 1. Agitation field: one seeded Agitation, six destinations, each with its own rate, phase and range of motion. */
export function buildAgitationPatch() {
  const b = new Builder('M3B example 1: Agitation field (seeded, six independent destinations)');
  b.set(b.gen, { 'component[0].freq': 110, 'component[1].on': 1, 'component[1].ref': 1, 'component[1].ratio': 1.5, 'component[2].on': 1, 'component[2].ref': 1, 'component[2].ratio': 2.01, spread: 0.6 });
  const ag = b.insert('agitation', 0, 'Agitation', { mode: 2, rate: 0.6, smooth: 0.8, variability: 0.6, randomness: 0.7, seed: 23 });
  const conns = [
    b.mod(ag, b.gen, 'component[0].freq', { amount: 0.12 }),
    b.mod(ag, b.gen, 'component[1].ratio', { amount: 0.05, rateScale: 0.5 }),
    b.mod(ag, b.gen, 'component[2].amp', { amount: 0.4, rateScale: 2, phase: 0.5 }),
    b.mod(ag, b.gen, 'spread', { amount: 0.4, rateScale: 0.25 }),
    b.mod(ag, b.gain, 'balance', { amount: 0.9, rateScale: 1.5, smoothingMs: 80 }),
    b.mod(ag, b.gain, 'gain', { amount: 0.25, polarity: 'unipolar', invert: true }),
  ];
  return { doc: b.doc, gen: b.gen, gain: b.gain, agitation: ag, conns };
}

/** 2. Macro: one Control transforms the patch (pitch, level, delay time, delay tone, modulation rate, playback rate). */
export function buildMacroPatch() {
  const b = new Builder('M3B example 2: Macro (one Control, six kinds of destination)');
  const play = b.insert('play', 1, 'Play', { loop: 1 });
  const time = b.insert('time', 3, 'Time', { mix: 0.35, feedback: 0.5 });
  const ag = b.insert('agitation', 0, 'Agitation', { rate: 0.3 });
  const ctl = b.insert('control', 0, 'Macro', { value: 0, glide: 200, mapping: 3 });
  const c = {
    freq: b.mod(ctl, b.gen, 'component[0].freq', { amount: 0.5, polarity: 'unipolar' }), // up to +2 octaves
    amp: b.mod(ctl, b.gen, 'component[0].amp', { amount: 0.25, polarity: 'unipolar' }), // up to +6 dB
    time: b.mod(ctl, time, 'time', { amount: -0.5, polarity: 'unipolar' }), // shorter delays as it rises
    hicut: b.mod(ctl, time, 'hicut', { amount: -0.6, polarity: 'unipolar', curve: { kind: 'exponential', amount: 0.5 } }), // darker
    rate: b.mod(ctl, ag, 'rate', { amount: 0.75, polarity: 'unipolar' }), // modulation speeds up
    speed: b.mod(ctl, play, 'speed', { amount: 0.5, polarity: 'unipolar', curve: { kind: 'stepped', steps: 5 } }), // octave steps
  };
  b.mod(ag, b.gen, 'component[0].freq', { amount: 0.05 });
  return { doc: b.doc, gen: b.gen, gain: b.gain, play, time, agitation: ag, control: ctl, conns: c };
}

/**
 * 3. Peak triggers: audio (a Pulse Peak makes Gen burst; a second Peak follows those bursts
 *    from its Trig input), module events (Play loop wraps), modulation (Agitation into Trig in).
 */
export function buildPeakPatch() {
  const b = new Builder('M3B example 3: Peak triggers (audio, events, modulation)');
  b.set(b.gen, { 'component[0].freq': 220, 'component[0].wave': 2, gain: -24 });
  const time = b.insert('time', 2, 'Time', { mix: 0.4, feedback: 0.3 });
  const play = b.insert('play', 0, 'Play', { loop: 1, loopStart: 0, loopEnd: 0.25 });
  const burst = b.insert('peak', 0, 'Pulse', { clock: 1, clockRate: 2.5, probability: 0.75, jitter: 0.3, attack: 2, decay: 120, sustain: 0, gate: 1, release: 30 });
  b.mod(burst, b.gen, 'gain', { amount: 1, polarity: 'unipolar' }); // −24 dB at rest, 0 dB at each pulse
  const peakA = b.insert('peak', 1, 'Peak (audio)', { clock: 0, sensitivity: 0.5, attack: 2, decay: 180, sustain: 0, gate: 1, release: 60 });
  b.doc = connect(b.doc, R, { kind: 'module', moduleId: b.gen, port: 'out' }, { kind: 'module', moduleId: peakA, port: 'trig' });
  b.mod(peakA, time, 'feedback', { amount: 0.6, polarity: 'unipolar' });
  b.mod(peakA, b.gen, 'component[0].freq', { amount: 0.25, polarity: 'unipolar' });
  const peakB = b.insert('peak', 2, 'Peak (events)', { clock: 0, attack: 1, decay: 120, sustain: 0, gate: 1, release: 30 });
  b.doc = setModuleConfig(b.doc, R, peakB, { listen: play, listenEvent: 'loop-wrap' });
  b.mod(peakB, b.gain, 'balance', { amount: 0.8 });
  const peakC = b.insert('peak', 3, 'Peak (Trig in)', { clock: 0, attack: 30, decay: 300, sustain: 0, gate: 1, release: 50 });
  const trigSrc = b.insert('agitation', 3, 'Trigger source', { mode: 0, rate: 3, range: 1, seed: 9 });
  b.mod(trigSrc, peakC, 'trigIn', { amount: 1, polarity: 'unipolar' });
  b.mod(peakC, time, 'time', { amount: 0.2, polarity: 'unipolar' });
  return { doc: b.doc, gen: b.gen, gain: b.gain, time, play, burst, peakA, peakB, peakC };
}

export const allModulatorPatches = (): Array<[string, PatchDocument]> => [
  ['m3b-1-agitation-field', buildAgitationPatch().doc],
  ['m3b-2-macro', buildMacroPatch().doc],
  ['m3b-3-peak-triggers', buildPeakPatch().doc],
];
