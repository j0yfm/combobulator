import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mixThroughMatrix, resolveChannelMatrix } from '../../src/core/channels/map.ts';

const auto = (expansion: 'duplicate' | 'distribute' | 'direct', reduction: 'fold' | 'average' | 'sum') => ({ kind: 'auto' as const, expansion, reduction });
const row = (m: ReturnType<typeof resolveChannelMatrix>, d: number) => [...m.gains.slice(d * m.sourceChannels, (d + 1) * m.sourceChannels)];

/** Every source lane must reach at least one destination lane (no silent drops). */
function everySourceRouted(m: ReturnType<typeof resolveChannelMatrix>) {
  for (let s = 0; s < m.sourceChannels; s++) {
    let any = false;
    for (let d = 0; d < m.destChannels; d++) if (m.gains[d * m.sourceChannels + s] !== 0) any = true;
    assert.ok(any, `source lane ${s} dropped`);
  }
}

test('equal widths → identity', () => {
  const m = resolveChannelMatrix(auto('duplicate', 'fold'), 4, 4);
  assert.ok(m.identity);
  assert.deepEqual(row(m, 2), [0, 0, 1, 0]);
});

test('expansion rules', () => {
  const dup = resolveChannelMatrix(auto('duplicate', 'fold'), 2, 6);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((d) => row(dup, d)), [[1, 0], [0, 1], [1, 0], [0, 1], [1, 0], [0, 1]]);
  const dist = resolveChannelMatrix(auto('distribute', 'fold'), 2, 8);
  assert.deepEqual(row(dist, 0), [1, 0]);
  assert.deepEqual(row(dist, 4), [0, 1]);
  assert.deepEqual(row(dist, 1), [0, 0]);
  const direct = resolveChannelMatrix(auto('direct', 'fold'), 2, 4);
  assert.deepEqual([0, 1, 2, 3].map((d) => row(direct, d)), [[1, 0], [0, 1], [0, 0], [0, 0]]);
  for (const m of [dup, dist, direct]) everySourceRouted(m);
});

test('reduction rules: fold is power-preserving (1/√k), average 1/k, sum 1', () => {
  const fold = resolveChannelMatrix(auto('duplicate', 'fold'), 8, 2);
  assert.ok(Math.abs(row(fold, 0)[0]! - 0.5) < 1e-7); // 4 lanes fold into each → 1/√4
  assert.deepEqual(row(fold, 0).map((g) => (g > 0 ? 1 : 0)), [1, 0, 1, 0, 1, 0, 1, 0]);
  const avg = resolveChannelMatrix(auto('duplicate', 'average'), 8, 2);
  assert.ok(Math.abs(row(avg, 1)[1]! - 0.25) < 1e-7);
  const sum = resolveChannelMatrix(auto('duplicate', 'sum'), 3, 2);
  assert.deepEqual(row(sum, 0), [1, 0, 1]);
  for (const m of [fold, avg, sum]) everySourceRouted(m);
});

test('mono → stereo and stereo → mono', () => {
  everySourceRouted(resolveChannelMatrix(auto('duplicate', 'fold'), 1, 2));
  const down = resolveChannelMatrix(auto('duplicate', 'average'), 2, 1);
  assert.deepEqual([...down.gains], [0.5, 0.5]);
});

test('explicit matrix', () => {
  const m = resolveChannelMatrix({ kind: 'matrix', matrix: { sourceChannels: 2, destChannels: 2, gains: [[0, 1], [1, 0]] } }, 2, 2);
  assert.deepEqual(row(m, 0), [0, 1]);
  assert.ok(!m.identity);
});

test('mixThroughMatrix accumulates with gain', () => {
  const m = resolveChannelMatrix(auto('duplicate', 'sum'), 2, 1);
  const src = [new Float32Array([1, 1]), new Float32Array([2, 2])];
  const dst = [new Float32Array([0.5, 0.5])];
  mixThroughMatrix(m, src, dst, 2, 0.5);
  assert.deepEqual([...dst[0]!], [2, 2]);
});
