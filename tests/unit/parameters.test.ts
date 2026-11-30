import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRangePolicy,
  computeModulated,
  decibelParamToGain,
  fromDomain,
  fromNormalized,
  sanitizeValue,
  toDomain,
  toNormalized,
} from '../../src/core/parameters/mapping.ts';
import { booleanParam, checkSpec, continuousParam, decibelParam, enumParam, frequencyParam, integerParam, triggerParam } from '../../src/core/parameters/spec.ts';
import { ParameterSet, buildLayout, resolveValues } from '../../src/core/parameters/ParameterSet.ts';
import { formatValue, parseValue } from '../../src/core/parameters/format.ts';
import { descriptorRegistry } from '../../src/modules/registry.descriptors.ts';

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≉ ${b}`);

const freq = frequencyParam({ id: 'f', label: 'F', min: 20, max: 20000, default: 440 });
const lin = continuousParam({ id: 'x', label: 'X', min: -1, max: 1, default: 0 });
const pow = continuousParam({ id: 'p', label: 'P', min: 0, max: 100, default: 10, curve: 3 });
const gain = decibelParam({ id: 'g', label: 'G', min: -60, max: 12, default: 0 });
const wave = enumParam({ id: 'w', label: 'W', options: ['a', 'b', 'c', 'd'], default: 1 });
const taps = integerParam({ id: 't', label: 'T', min: 1, max: 16, default: 4 });
const flag = booleanParam({ id: 'b', label: 'B', default: true });
const trig = triggerParam({ id: 'go', label: 'Go' });
const phase = continuousParam({ id: 'ph', label: 'Phase', min: 0, max: 360, default: 0, domain: 'physical', span: 360, wrap: true });

test('every builder yields a structurally valid spec', () => {
  for (const s of [freq, lin, pow, gain, wave, taps, flag, trig, phase]) assert.deepEqual(checkSpec(s), [], s.id);
});

test('every registered module parameter is valid (metadata completeness)', () => {
  for (const d of descriptorRegistry.list()) {
    for (const s of d.params(d.defaultConfig())) {
      assert.deepEqual(checkSpec(s), [], `${d.type}.${s.id}`);
      for (const k of ['id', 'label', 'type', 'min', 'max', 'default', 'unit', 'mapping', 'smoothing', 'modulation', 'serialization', 'displayPrecision'] as const) {
        assert.ok(s[k] !== undefined, `${d.type}.${s.id} missing ${k}`);
      }
    }
  }
});

test('linear mapping: p = min + n(max − min)', () => {
  close(fromNormalized(lin, 0), -1);
  close(fromNormalized(lin, 0.5), 0);
  close(fromNormalized(lin, 1), 1);
  close(toNormalized(lin, 0.5), 0.75);
});

test('log mapping: p = min·(max/min)^n, geometric midpoint', () => {
  close(fromNormalized(freq, 0), 20);
  close(fromNormalized(freq, 1), 20000);
  close(fromNormalized(freq, 0.5), Math.sqrt(20 * 20000));
  close(toNormalized(freq, 632.4555320336759), 0.5);
});

test('round trips n → p → n for all continuous mappings', () => {
  for (const s of [freq, lin, pow, gain]) {
    for (let n = 0; n <= 1.0000001; n += 0.0625) close(toNormalized(s, fromNormalized(s, n)), n, 1e-9);
  }
});

test('discrete parameters quantise and clamp', () => {
  assert.equal(fromNormalized(wave, 0.49), 1);
  assert.equal(fromNormalized(wave, 0.51), 2);
  assert.equal(sanitizeValue(taps, 7.6), 8);
  assert.equal(sanitizeValue(taps, 99), 16);
  assert.equal(sanitizeValue(flag, 0.2), 0);
  assert.equal(sanitizeValue(freq, Number.NaN), 440, 'non-finite falls back to default');
  assert.equal(sanitizeValue(freq, 1e9), 20000);
});

test('modulation domains: octaves for frequency, dB for gain, normalised for linear', () => {
  close(toDomain(freq, 440), Math.log2(440));
  close(fromDomain(freq, Math.log2(440) + 1), 880);
  close(toDomain(gain, -6), -6);
  close(toDomain(lin, 0), 0.5);
  // +1 octave of contribution doubles the frequency; it doesn't add Hz.
  close(computeModulated(freq, 440, 1), 880, 1e-9);
  close(computeModulated(freq, 440, -2), 110, 1e-9);
  // dB contribution adds in dB.
  close(computeModulated(gain, -12, 6), -6);
  // Clamped to range.
  close(computeModulated(freq, 10000, 4), 20000);
  close(computeModulated(gain, 0, 48), 12);
  // Zero contribution is exactly the nominal value.
  assert.equal(computeModulated(freq, 440, 0), 440);
});

test('range policies: wrap for phase, fold, clamp', () => {
  close(applyRangePolicy(phase, 370), 10);
  close(applyRangePolicy(phase, -30), 330);
  const folded = { ...lin, modulation: { ...lin.modulation, range: 'fold' as const } };
  close(applyRangePolicy(folded, 1.25), 0.75);
  close(applyRangePolicy(lin, 1.5), 1);
  close(applyRangePolicy(lin, Number.NaN), 0);
});

test('decibel parameters: min means silence', () => {
  assert.equal(decibelParamToGain(gain, -60), 0);
  close(decibelParamToGain(gain, -6), 0.5011872336272722);
  close(decibelParamToGain(gain, 0), 1);
});

test('formatting is not misleading', () => {
  assert.equal(formatValue(gain, -60), '−∞ dB');
  assert.equal(formatValue(gain, -6.04), '-6.0 dB');
  assert.equal(formatValue(freq, 440), '440.0 Hz');
  assert.equal(formatValue(freq, 1500), '1.50 kHz');
  assert.equal(formatValue(wave, 2), 'c');
  assert.equal(formatValue(flag, 1), 'on');
  assert.equal(parseValue(freq, '1.2k'), 1200);
  assert.equal(parseValue(gain, '-inf'), -60);
  assert.equal(parseValue(wave, 'd'), 3);
  assert.equal(parseValue(lin, 'abc'), null);
});

test('ParameterSet: defaults, set, normalised access, reset, serialisation', () => {
  const ps = new ParameterSet(buildLayout([freq, gain, wave, trig]));
  assert.equal(ps.get('f'), 440);
  assert.equal(ps.set('f', 50000), 20000);
  close(ps.setNormalized('f', 0.5), Math.sqrt(20 * 20000));
  close(ps.getNormalized('f'), 0.5);
  assert.equal(ps.reset('f'), 440);
  assert.equal(ps.set('w', 2.7), 3);
  assert.throws(() => ps.set('nope', 1), /Unknown parameter/);
  const ser = ps.serialize();
  assert.deepEqual(Object.keys(ser).sort(), ['f', 'g', 'w'], 'triggers are not serialised');
  assert.equal(ps.toArray().length, 4);
});

test('resolveValues fills defaults, sanitises, and preserves unknown keys', () => {
  const layout = buildLayout([freq, gain]);
  const r = resolveValues(layout, { f: 1e9, legacy: 3 });
  assert.equal(r.values['f'], 20000);
  assert.equal(r.values['g'], 0);
  assert.deepEqual(r.unknown, { legacy: 3 });
});

test('buildLayout rejects duplicate ids', () => {
  assert.throws(() => buildLayout([freq, freq]), /Duplicate/);
});
