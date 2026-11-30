/** Signal assertion helpers (TESTING.md §2). */
import assert from 'node:assert/strict';

export function peak(buf: ArrayLike<number>, from = 0, to = buf.length): number {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(buf[i]!));
  return p;
}

export function rms(buf: ArrayLike<number>, from = 0, to = buf.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += buf[i]! * buf[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
}

export function mean(buf: ArrayLike<number>, from = 0, to = buf.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += buf[i]!;
  return s / Math.max(1, to - from);
}

/** Largest absolute sample-to-sample difference. */
export function maxStep(buf: ArrayLike<number>, from = 1, to = buf.length): number {
  let m = 0;
  for (let i = Math.max(1, from); i < to; i++) m = Math.max(m, Math.abs(buf[i]! - buf[i - 1]!));
  return m;
}

/** Frequency estimate from rising zero crossings with linear interpolation. */
export function estimateFrequency(buf: ArrayLike<number>, sampleRate: number, from = 0, to = buf.length): number {
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = from + 1; i < to; i++) {
    const a = buf[i - 1]!;
    const b = buf[i]!;
    if (a < 0 && b >= 0) {
      const t = i - 1 + a / (a - b);
      if (first < 0) first = t;
      else count++;
      last = t;
    }
  }
  return count > 0 ? (count * sampleRate) / (last - first) : 0;
}

export function assertFinite(buf: ArrayLike<number>, label = 'signal'): void {
  for (let i = 0; i < buf.length; i++) {
    if (!Number.isFinite(buf[i]!)) assert.fail(`${label}: non-finite sample ${buf[i]} at ${i}`);
  }
}

export const dB = (x: number) => 20 * Math.log10(x);
