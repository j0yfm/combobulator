/** Milestone 3B: Agitation, Control and Peak as modulation sources, through the real runtime. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModConnectionId, ModuleId } from '../../src/types/common.ts';
import type { PatchDocument } from '../../src/types/patch.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import { addModulation, connect, insertModule, setModuleConfig, setParam } from '../../src/core/patch/commands.ts';
import { controlMap } from '../../src/modules/modulators/control/map.ts';
import { instanceSeed } from '../../src/modules/modulators/agitation/kernel.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import { readFileSync } from 'node:fs';
import { SR } from '../helpers/harness.ts';
import { corr, mean, onsets, rig, sd, SEC } from '../helpers/modRig.ts';
import { buildAgitationPatch, buildMacroPatch, buildPeakPatch } from '../fixtures/modulatorPatches.ts';

/** Default patch plus one modulator of `type` with `params`. */
function withSource(type: string, params: Record<string, number> = {}) {
  let doc = defaultPatch(R);
  const gen = doc.graph.modules.find((m) => m.type === 'gen')!.id as ModuleId;
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  const r = insertModule(doc, R, type, 0);
  doc = r.doc;
  for (const [k, v] of Object.entries(params)) doc = setParam(doc, R, r.id, k, v).doc;
  const conns: ModConnectionId[] = [];
  const api = {
    get doc() {
      return doc;
    },
    gen,
    gain,
    src: r.id,
    conns,
    mod(dst: ModuleId, param: string, s = {}) {
      const x = addModulation(doc, R, r.id, { moduleId: dst, paramId: param as never }, s);
      doc = x.doc;
      conns.push(x.id);
      return x.id;
    },
    setDoc(d: PatchDocument) {
      doc = d;
    },
  };
  return api;
}

/* ============================== Agitation ============================== */

test('Agitation: a fixed Seed reproduces every destination’s trajectory exactly (across runs and after Restart)', () => {
  const s = withSource('agitation', { mode: 2, rate: 3, seed: 77 });
  const a = s.mod(s.gen, 'component[0].freq');
  const b = s.mod(s.gain, 'balance');
  const r1 = rig(s.doc);
  const ta = r1.rawTrace(a, 2);
  const r2 = rig(s.doc);
  assert.deepEqual(r2.rawTrace(a, 2), ta, 'same patch, same trajectory');
  // Restart replays from the seed (instances re-seeded at the next step).
  r1.command(s.src, 'restart');
  const again = r1.rawTrace(a, 2);
  assert.deepEqual(again, ta);
  // …while each destination keeps its own trajectory (10 s ≈ 30 random targets, enough to tell them apart).
  const r3 = rig(s.doc);
  const both: number[][] = [];
  for (let k = 0; k < Math.round(10 * SEC); k++) {
    r3.quanta(1);
    both.push([r3.raw()[r3.index(a)]!, r3.raw()[r3.index(b)]!]);
  }
  assert.ok(Math.abs(corr(both.map((x) => x[0]!), both.map((x) => x[1]!))) < 0.8);
});

test('Agitation: changing Seed changes every trajectory; Seed 0 is free (different every start)', () => {
  const s = withSource('agitation', { mode: 0, rate: 2, seed: 77 });
  const a = s.mod(s.gen, 'component[0].freq');
  const base = rig(s.doc).rawTrace(a, 1.5);
  const r = rig(s.doc);
  r.set(s.src, 'seed', 78);
  r.quanta(1);
  const other = r.rawTrace(a, 1.5);
  assert.ok(Math.abs(corr(base.slice(1), other.slice(0, base.length - 1))) < 0.9);
  const free = withSource('agitation', { mode: 0, rate: 2, seed: 0 });
  const fa = free.mod(free.gen, 'component[0].freq');
  assert.notDeepEqual(rig(free.doc).rawTrace(fa, 1), rig(free.doc).rawTrace(fa, 1));
});

test('Agitation: every mode stays in range, keeps moving, and never repeats a period', () => {
  for (let mode = 0; mode < 8; mode++) {
    const s = withSource('agitation', { mode, rate: 2, seed: 3 });
    const a = s.mod(s.gen, 'spread');
    const t = rig(s.doc).rawTrace(a, 12);
    assert.ok(t.every((v) => v >= -1 && v <= 1 && Number.isFinite(v)), `mode ${mode} range`);
    assert.ok(sd(t) > 0.02, `mode ${mode} moves (sd ${sd(t)})`);
    // Aperiodic: the second half isn't a copy of the first (autocorrelation at every lag below 1).
    const half = Math.floor(t.length / 2);
    assert.ok(Math.abs(corr(t.slice(0, half), t.slice(half, 2 * half))) < 0.95, `mode ${mode} not periodic`);
  }
});

test('Agitation: Variability makes interval lengths irregular (0 = even timing)', () => {
  const intervals = (variability: number) => {
    const s = withSource('agitation', { mode: 2, rate: 4, variability, seed: 11 });
    const a = s.mod(s.gen, 'spread');
    const r = rig(s.doc);
    // Record each interval's length whenever a new target is drawn.
    const durs: number[] = [];
    let lastTo = Number.NaN;
    for (let k = 0; k < Math.round(20 * SEC); k++) {
      r.quanta(1);
      const st = r.h.rt.modulation.instanceState(a) as { dur: number; to: number };
      if (st.to !== lastTo) {
        lastTo = st.to;
        durs.push(st.dur);
      }
    }
    return durs.slice(2);
  };
  const even = intervals(0);
  const wild = intervals(1);
  assert.ok(sd(even) / mean(even) < 1e-6, `variability 0: cv ${sd(even) / mean(even)}`);
  assert.ok(sd(wild) / mean(wild) > 0.25, `variability 1: cv ${sd(wild) / mean(wild)}`);
  assert.ok(Math.abs(mean(even) - 0.25) < 0.01, `rate 4 Hz → 0.25 s intervals (${mean(even)})`);
});

test('Agitation: Randomness sets the step size, Shape pushes toward the centre or the extremes, Range and Amplitude bound the output', () => {
  const steps = (randomness: number) => {
    const s = withSource('agitation', { mode: 2, rate: 8, smooth: 0, randomness, seed: 4 });
    const a = s.mod(s.gen, 'spread');
    const r = rig(s.doc);
    const deltas: number[] = [];
    for (let k = 0; k < Math.round(15 * SEC); k++) {
      r.quanta(1);
      const st = r.h.rt.modulation.instanceState(a) as { from: number; to: number };
      deltas.push(Math.abs(st.to - st.from));
    }
    return mean(deltas);
  };
  assert.ok(steps(0.15) < steps(1) * 0.3, `${steps(0.15)} vs ${steps(1)}`);
  const level = (bias: number) => {
    const s = withSource('agitation', { mode: 2, rate: 4, bias, seed: 6 });
    const a = s.mod(s.gen, 'spread');
    return mean(rig(s.doc).rawTrace(a, 10).map(Math.abs));
  };
  assert.ok(level(1) > level(0) + 0.1 && level(-1) < level(0) - 0.1, `${level(-1)} ${level(0)} ${level(1)}`);
  for (const [range, ok] of [[1, (v: number) => v >= 0], [2, (v: number) => v <= 0]] as const) {
    const s = withSource('agitation', { mode: 0, rate: 3, range, depth: 0.5, seed: 8 });
    const a = s.mod(s.gen, 'spread');
    const t = rig(s.doc).rawTrace(a, 6);
    assert.ok(t.every(ok) && t.every((v) => Math.abs(v) <= 0.5 + 1e-9) && sd(t) > 0.01, `range ${range}`);
  }
});

test('Agitation: instance seeds mix the Seed with each connection’s own seed', () => {
  assert.notEqual(instanceSeed(1, 100), instanceSeed(1, 101));
  assert.notEqual(instanceSeed(1, 100), instanceSeed(2, 100));
  assert.equal(instanceSeed(5, 9), instanceSeed(5, 9));
});

/* ============================== Control ============================== */

test('Control: mapping curves (linear/power, exponential, logarithmic, S-curve, steps)', () => {
  for (let m = 0; m < 5; m++) {
    assert.ok(Math.abs(controlMap(m, 0, 0)) < 1e-9 && Math.abs(controlMap(m, 0, 1) - 1) < 1e-9, `mapping ${m} ends`);
    let prev = -1;
    for (let u = 0; u <= 1; u += 0.01) {
      const v = controlMap(m, 0, u);
      assert.ok(v >= prev - 1e-12, `mapping ${m} monotonic`);
      prev = v;
    }
  }
  assert.equal(controlMap(0, 0, 0.3), 0.3);
  assert.ok(Math.abs(controlMap(0, 0.5, 0.5) - 0.25) < 1e-9, 'power bend');
  assert.ok(controlMap(1, 0, 0.5) < 0.3, 'exponential: slow start');
  assert.ok(controlMap(2, 0, 0.5) > 0.7, 'logarithmic: fast start');
  assert.ok(Math.abs(controlMap(3, 0, 0.5) - 0.5) < 1e-9 && controlMap(3, 0, 0.6) - 0.5 > 0.1, 'S-curve: steep centre');
  const levels = new Set<number>();
  for (let u = 0; u <= 1; u += 0.001) levels.add(controlMap(4, -1, u));
  assert.equal(levels.size, 2, 'steps at scaling −1: two levels');
  levels.clear();
  for (let u = 0; u <= 1; u += 0.001) levels.add(controlMap(4, 1, u));
  assert.equal(levels.size, 16);
});

test('Control: range (min/max, including inverted), polarity and offset', () => {
  const s = withSource('control', { value: 0.25, min: 0.2, max: 0.6, glide: 0 });
  const c = s.mod(s.gen, 'spread');
  const r = rig(s.doc);
  const out = () => {
    r.quanta(20); // Control's own parameters have 20 ms smoothing
    return r.raw()[r.index(c)]!;
  };
  assert.ok(Math.abs(out() - 0.3) < 1e-6);
  r.set(s.src, 'polarity', 1);
  assert.ok(Math.abs(out() - -0.4) < 1e-6, 'bipolar: 2·0.3 − 1');
  r.set(s.src, 'offset', 0.5);
  assert.ok(Math.abs(out() - 0.1) < 1e-6, 'offset');
  r.set(s.src, 'polarity', 0);
  r.set(s.src, 'offset', 1);
  assert.equal(out(), 1, 'kept in range: 0.3 + 1 → 1');
  r.set(s.src, 'offset', 0);
  r.set(s.src, 'min', 0.9);
  r.set(s.src, 'max', 0.1);
  assert.ok(Math.abs(out() - 0.7) < 1e-6, 'min > max inverts');
});

test('Control: smoothing glides the shared macro (every destination together)', () => {
  const s = withSource('control', { value: 0, glide: 200 });
  const a = s.mod(s.gen, 'spread');
  const b = s.mod(s.gain, 'width');
  const r = rig(s.doc);
  r.seconds(0.1);
  r.set(s.src, 'value', 1);
  r.seconds(0.1);
  const va = r.raw()[r.index(a)]!;
  assert.ok(va > 0.2 && va < 0.6, `gliding: ${va}`);
  assert.equal(va, r.raw()[r.index(b)]!, 'shared');
  r.seconds(2);
  assert.ok(Math.abs(r.raw()[r.index(a)]! - 1) < 1e-4);
});

test('Control: one macro drives frequency, amplitude, delay time, filter, modulation rate and playback rate, each in its own units', () => {
  const p = buildMacroPatch();
  const r = rig(p.doc);
  r.set(p.control, 'mapping', 0);
  r.set(p.control, 'glide', 0);
  r.set(p.agitation, 'depth', 0); // the patch's Agitation also moves the frequency; still it for exact checks
  r.set(p.control, 'value', 1);
  r.seconds(1.5);
  const close = (a: number, b: number, rel = 1e-6, what = '') => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${what}: ${a} vs ${b}`);
  close(r.effective(p.gen, 'component[0].freq'), 110 * Math.pow(2, 0.5 * 4), 1e-6, 'frequency +2 octaves');
  close(r.effective(p.gen, 'component[0].amp'), -12 + 0.25 * 24, 1e-6, 'amplitude +6 dB');
  close(r.effective(p.time, 'time'), 375 * Math.pow(2, -0.5 * 2), 1e-6, 'delay time −1 octave');
  close(r.effective(p.time, 'hicut'), 9000 * Math.pow(2, -0.6 * 4), 1e-6, 'filter cutoff (bent curve at full = linear end)');
  close(r.effective(p.agitation, 'rate'), 0.3 * Math.pow(2, 0.75 * 4), 1e-6, 'modulation rate');
  close(r.effective(p.play, 'speed'), Math.pow(2, 0.5 * 2), 1e-6, 'playback rate (stepped curve at full)');
  // Destination-specific scaling at half the macro: the stepped speed connection snaps to a step.
  r.set(p.control, 'value', 0.5);
  r.seconds(1.5);
  close(r.effective(p.time, 'time'), 375 * Math.pow(2, -0.5 * 2 * 0.5), 1e-6, 'delay time at half');
  close(r.effective(p.play, 'speed'), Math.pow(2, 0.5 * 2 * 0.5), 1e-6, 'stepped speed at half (step 2 of 4)');
});

/* ============================== Peak ============================== */

function peakRig(params: Record<string, number>, settings = {}) {
  const s = withSource('peak', { clock: 0, ...params });
  const c = s.mod(s.gen, 'spread', { amount: 1, polarity: 'unipolar', ...settings });
  return { s, c, r: rig(s.doc) };
}
const at = (t: number[], sec: number) => t[Math.round(sec * SEC)]!;

test('Peak: envelope stages (attack, hold, decay to sustain, gate, release), shape and peak level', () => {
  const { s, c, r } = peakRig({ attack: 50, hold: 50, decay: 100, sustain: 0.5, gate: 100, release: 100, curve: 0, level: 0.8 });
  r.quanta(2);
  r.command(s.src, 'trigger');
  const t = r.rawTrace(c, 0.6);
  const near = (sec: number, v: number, tol = 0.03) => assert.ok(Math.abs(at(t, sec) - v) < tol, `t = ${sec}s: ${at(t, sec)} vs ${v}`);
  near(0.025, 0.4);
  near(0.075, 0.8); // hold at the peak level
  near(0.15, 0.6); // halfway through the decay from 1 to 0.5 (×0.8)
  near(0.25, 0.4); // sustain
  near(0.35, 0.2); // halfway through the release
  near(0.45, 0, 0.001);
  // Shape bends the contour: exponential (+) is lower halfway up the attack.
  const k = peakRig({ attack: 100, decay: 100, sustain: 0, gate: 1, release: 10, curve: 0.5 });
  k.r.quanta(2);
  k.r.command(k.s.src, 'trigger');
  const tk = k.r.rawTrace(k.c, 0.2);
  assert.ok(Math.abs(at(tk, 0.05) - 0.25) < 0.04, `${at(tk, 0.05)}`);
});

test('Peak: retrigger restart (drops to zero), legato (continues from the current level), ignore (keeps the running envelope)', () => {
  const run = (retrigger: number) => {
    const { s, c, r } = peakRig({ attack: 40, hold: 0, decay: 400, sustain: 0, gate: 1, release: 10, retrigger });
    r.quanta(2);
    r.command(s.src, 'trigger');
    r.seconds(0.2);
    const before = r.raw()[r.index(c)]!;
    r.command(s.src, 'trigger');
    r.quanta(1);
    const just = r.raw()[r.index(c)]!;
    const later = r.rawTrace(c, 0.5);
    return { before, just, end: later[later.length - 1]!, peakAgain: Math.max(...later) };
  };
  const restart = run(0);
  assert.ok(restart.just < 0.1 && restart.peakAgain > 0.99, JSON.stringify(restart));
  const legato = run(1);
  assert.ok(legato.just >= legato.before - 0.01 && legato.peakAgain > 0.99, JSON.stringify(legato));
  const ignore = run(2);
  assert.ok(ignore.just < ignore.before && ignore.peakAgain < ignore.before, `ignored: ${JSON.stringify(ignore)}`);
});

/** Bursts of a 300 Hz sine at `amp`, each `len` s long, starting at the given times, in a file of `total` s. */
function bursts(times: number[], amp: number, len = 0.03, total = 2): Float32Array {
  const d = new Float32Array(Math.round(total * SR));
  for (const t0 of times) for (let i = 0; i < len * SR; i++) d[Math.round(t0 * SR) + i] = amp * Math.sin((2 * Math.PI * 300 * i) / SR);
  return d;
}

function audioPeak(file: Float32Array, params: Record<string, number>) {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  let x = insertModule(doc, R, 'play', 0);
  const play = x.id;
  doc = x.doc;
  doc = { ...doc, graph: { ...doc.graph, modules: doc.graph.modules.map((m) => (m.id === play ? { ...m, assets: { sample: { assetId: 'burst' as never, fileName: 'b.wav' } } } : m)) } };
  doc = setParam(doc, R, play, 'loop', 0).doc;
  x = insertModule(doc, R, 'peak', 0);
  const pk = x.id;
  doc = x.doc;
  for (const [k, v] of Object.entries({ clock: 0, attack: 1, hold: 0, decay: 20, sustain: 0, gate: 1, release: 5, ...params })) doc = setParam(doc, R, pk, k, v).doc;
  doc = connect(doc, R, { kind: 'module', moduleId: play, port: 'out' }, { kind: 'module', moduleId: pk, port: 'trig' });
  const r1 = addModulation(doc, R, pk, { moduleId: gain, paramId: 'width' as never }, { amount: 1, polarity: 'unipolar' });
  const r = rig(r1.doc, { assets: { burst: [SR, [file]] } });
  return onsets(r.rawTrace(r1.id, 2), 0.5).length;
}

test('Peak: audio trigger input with sensitivity (threshold), hysteresis and hold-off', () => {
  const loud = bursts([0.2, 0.6, 1.0, 1.4], 0.5);
  assert.equal(audioPeak(loud, { sensitivity: 0.5 }), 4, 'four loud bursts, four triggers');
  const quiet = bursts([0.2, 0.6, 1.0, 1.4], 0.02); // −34 dBFS
  assert.equal(audioPeak(quiet, { sensitivity: 0.3 }), 0, 'threshold −18 dBFS: too quiet');
  assert.equal(audioPeak(quiet, { sensitivity: 0.8 }), 4, 'threshold −48 dBFS: triggers');
  const fast = bursts([0.2, 0.3, 0.4, 0.5, 0.6], 0.5, 0.02);
  assert.equal(audioPeak(fast, { sensitivity: 0.5, holdoff: 5 }), 5);
  assert.equal(audioPeak(fast, { sensitivity: 0.5, holdoff: 250 }), 2, 'hold-off 250 ms skips the bursts in between');
  assert.equal(audioPeak(loud, { sensitivity: 0.5, audio: 0 }), 0, 'audio triggering off');
});

test('Peak: triggers from another module’s events (Play loop wraps)', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  let x = insertModule(doc, R, 'play', 0);
  const play = x.id;
  doc = x.doc;
  doc = { ...doc, graph: { ...doc.graph, modules: doc.graph.modules.map((m) => (m.id === play ? { ...m, assets: { sample: { assetId: 'tone' as never, fileName: 't.wav' } } } : m)) } };
  doc = setParam(doc, R, play, 'loop', 1).doc;
  doc = setParam(doc, R, play, 'loopEnd', 0.25).doc; // 0.25 s loop of a 1 s file
  x = insertModule(doc, R, 'peak', 0);
  const pk = x.id;
  doc = x.doc;
  for (const [k, v] of Object.entries({ clock: 0, attack: 1, decay: 30, sustain: 0, gate: 1, release: 5 })) doc = setParam(doc, R, pk, k, v).doc;
  doc = setModuleConfig(doc, R, pk, { listen: play, listenEvent: 'loop-wrap' });
  const c = addModulation(doc, R, pk, { moduleId: gain, paramId: 'width' as never }, { amount: 1, polarity: 'unipolar' });
  const tone = Float32Array.from({ length: SR }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 200 * i) / SR));
  const r = rig(c.doc, { assets: { tone: [SR, [tone]] } });
  const n = onsets(r.rawTrace(c.id, 2.1), 0.5).length;
  assert.ok(n >= 7 && n <= 9, `loop wraps every 0.25 s for 2 s: ${n}`);
  // Listening to a different event kind: none.
  const other = setModuleConfig(c.doc, R, pk, { listen: play, listenEvent: 'play-stop' });
  const r2 = rig(other, { assets: { tone: [SR, [tone]] } });
  assert.equal(onsets(r2.rawTrace(c.id, 1.1), 0.5).length, 0);
});

test('Peak: Trig in fires on rising crossings from another modulator (modulation as a trigger source)', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  let x = insertModule(doc, R, 'control', 0);
  const ctl = x.id;
  doc = setParam(x.doc, R, ctl, 'glide', 0).doc;
  doc = setParam(doc, R, ctl, 'value', 0).doc;
  x = insertModule(doc, R, 'peak', 1);
  const pk = x.id;
  doc = x.doc;
  for (const [k, v] of Object.entries({ clock: 0, attack: 1, decay: 30, sustain: 0, gate: 1, release: 5 })) doc = setParam(doc, R, pk, k, v).doc;
  doc = addModulation(doc, R, ctl, { moduleId: pk, paramId: 'trigIn' as never }, { amount: 1, polarity: 'unipolar' }).doc;
  const c = addModulation(doc, R, pk, { moduleId: gain, paramId: 'width' as never }, { amount: 1, polarity: 'unipolar' });
  const r = rig(c.doc);
  let fired = 0;
  const watch = (s: number) => (fired += onsets(r.rawTrace(c.id, s), 0.5).length);
  watch(0.2);
  for (const v of [1, 0, 0.55, 0.45, 1, 0.7, 1]) {
    r.set(ctl, 'value', v);
    watch(0.2);
  }
  // Fires when it rises through 0.6 after having been below 0.4:
  // 0→1 fires; →0 re-arms; 0.55 and 0.45 don't fire (and stay armed); →1 fires; 0.7 and 1 don't (no re-arm in between).
  assert.equal(fired, 2, `fired ${fired}`);
  r.set(ctl, 'value', 0);
  watch(0.2);
  r.set(ctl, 'value', 1);
  watch(0.2);
  assert.equal(fired, 3);
});

test('Peak: its parameters can be modulated (Control → attack time)', () => {
  let doc = defaultPatch(R);
  const gain = doc.graph.modules.find((m) => m.type === 'gain')!.id as ModuleId;
  let x = insertModule(doc, R, 'control', 0);
  const ctl = x.id;
  doc = setParam(x.doc, R, ctl, 'glide', 0).doc;
  doc = setParam(doc, R, ctl, 'value', 0).doc;
  x = insertModule(doc, R, 'peak', 1);
  const pk = x.id;
  doc = x.doc;
  for (const [k, v] of Object.entries({ clock: 0, attack: 20, decay: 30, sustain: 0, gate: 1, release: 5 })) doc = setParam(doc, R, pk, k, v).doc;
  doc = addModulation(doc, R, ctl, { moduleId: pk, paramId: 'attack' as never }, { amount: 1, polarity: 'unipolar' }).doc; // up to +3 octaves
  const c = addModulation(doc, R, pk, { moduleId: gain, paramId: 'width' as never }, { amount: 1, polarity: 'unipolar' });
  const r = rig(c.doc);
  const rise = () => {
    r.command(pk, 'trigger');
    const t = r.rawTrace(c.id, 0.4);
    return t.findIndex((v) => v >= 0.99) / SEC;
  };
  r.quanta(2);
  const fast = rise();
  r.set(ctl, 'value', 1);
  r.seconds(0.2);
  const slow = rise();
  assert.ok(Math.abs(fast - 0.02) < 0.006 && Math.abs(slow - 0.16) < 0.01, `${fast} → ${slow}`);
  assert.ok(Math.abs(r.effective(pk, 'attack') - 160) < 1e-6);
});

test('Peak: Probability and Variation are drawn per destination (independent rhythms from shared triggers)', () => {
  const { s, r } = peakRig({ attack: 1, decay: 20, sustain: 0, gate: 1, release: 5, probability: 0.5, clock: 1, clockRate: 10 });
  const a = s.conns[0]!;
  const b2 = addModulation(s.doc, R, s.src, { moduleId: s.gain, paramId: 'width' as never }, { amount: 1, polarity: 'unipolar' });
  r.apply(b2.doc);
  const ta: number[] = [];
  const tb: number[] = [];
  for (let k = 0; k < Math.round(5 * SEC); k++) {
    r.quanta(1);
    ta.push(r.raw()[r.index(a)]!);
    tb.push(r.raw()[r.index(b2.id)]!);
  }
  const na = onsets(ta, 0.5).length;
  const nb = onsets(tb, 0.5).length;
  assert.ok(na > 12 && na < 38 && nb > 12 && nb < 38, `≈ half of 50 ticks: ${na}, ${nb}`);
  assert.notDeepEqual(onsets(ta, 0.5), onsets(tb, 0.5));
});

/* ============================== Example patches ============================== */

test('example patches: build, save and load cleanly, and run with independent movement', () => {
  for (const name of ['m3b-1-agitation-field', 'm3b-2-macro', 'm3b-3-peak-triggers']) {
    const r = parsePatch(readFileSync(new URL(`../fixtures/patches/${name}.field.json`, import.meta.url), 'utf8'), R);
    assert.equal(r.warnings.length, 0, `${name}: ${r.warnings.join('; ')}`);
  }
  const p = buildAgitationPatch();
  assert.deepEqual(parsePatch(serializePatch(p.doc), R).doc.graph.modulation, p.doc.graph.modulation);
  const r = rig(p.doc);
  // The patch moves slowly (0.6 Hz, some destinations at ¼ rate); speed it up so 10 s holds many
  // independent movements (module IDs, and so seeds, differ on every build).
  r.set(p.agitation, 'rate', 6);
  const traces = p.conns.map(() => [] as number[]);
  for (let k = 0; k < Math.round(10 * SEC); k++) {
    r.quanta(1);
    const raw = r.raw();
    p.conns.forEach((c, i) => traces[i]!.push(raw[r.index(c)]!));
  }
  // Six independent trajectories: no two alike (slow ones can drift together briefly, so check distance and average correlation).
  const cs: number[] = [];
  for (let i = 0; i < traces.length; i++)
    for (let j = i + 1; j < traces.length; j++) {
      assert.ok(Math.max(...traces[i]!.map((v, k) => Math.abs(v - traces[j]![k]!))) > 0.05, `${i},${j} differ`);
      cs.push(Math.abs(corr(traces[i]!, traces[j]!)));
    }
  assert.ok(mean(cs) < 0.35, `mean |r| ${mean(cs)}`);
  // The Peak example runs (audio, events and Trig in), stays finite, and the audio Peak follows the Pulse bursts.
  const pk = buildPeakPatch();
  const rp = rig(pk.doc);
  const fb = rp.doc.graph.modulation.find((c) => c.sourceId === pk.peakA && c.target.paramId === 'feedback')!.id;
  const pulse = rp.doc.graph.modulation.find((c) => c.sourceId === pk.burst)!.id;
  const tA: number[] = [];
  const tP: number[] = [];
  for (let k = 0; k < Math.round(6 * SEC); k++) {
    const out = rp.h.render(1);
    for (const ch of out) assert.ok(ch.every((v) => Number.isFinite(v)));
    tA.push(rp.raw()[rp.index(fb)]!);
    tP.push(rp.raw()[rp.index(pulse)]!);
  }
  const pulses = onsets(tP, 0.5).length;
  const followed = onsets(tA, 0.5).length;
  assert.ok(pulses >= 3 && Math.abs(followed - pulses) <= 1, `pulses ${pulses}, audio triggers ${followed}`);
  assert.ok(!rp.h.reports.some((x) => x.type === 'module/fault'));
});
