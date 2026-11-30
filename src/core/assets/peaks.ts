/**
 * Waveform overview: min/max per bucket for each channel, computed once at
 * import and cached, so the waveform display never needs the decoded audio
 * (which lives only in the engine).
 */
export interface Peaks {
  buckets: number;
  /** Per channel: interleaved [min0, max0, min1, max1, …]. */
  channels: Float32Array[];
}

export const PEAK_BUCKETS = 2048;

export function computePeaks(channels: readonly Float32Array[], buckets = PEAK_BUCKETS): Peaks {
  const frames = channels[0]?.length ?? 0;
  const n = Math.max(1, Math.min(buckets, frames || 1));
  const out = channels.map((d) => {
    const mm = new Float32Array(n * 2);
    for (let b = 0; b < n; b++) {
      const s = Math.floor((b * frames) / n);
      const e = Math.max(s + 1, Math.floor(((b + 1) * frames) / n));
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = s; i < e && i < frames; i++) {
        const x = d[i]!;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      mm[b * 2] = lo === Infinity ? 0 : lo;
      mm[b * 2 + 1] = hi === -Infinity ? 0 : hi;
    }
    return mm;
  });
  return { buckets: n, channels: out };
}

/** Peak range [min, max] for a fractional window [from, to) of the file, for zoomed drawing. */
export function peakRange(p: Peaks, ch: number, from: number, to: number): [number, number] {
  const mm = p.channels[ch];
  if (!mm) return [0, 0];
  const a = Math.max(0, Math.floor(from * p.buckets));
  const b = Math.min(p.buckets, Math.max(a + 1, Math.ceil(to * p.buckets)));
  let lo = 0;
  let hi = 0;
  for (let i = a; i < b; i++) {
    if (mm[i * 2]! < lo) lo = mm[i * 2]!;
    if (mm[i * 2 + 1]! > hi) hi = mm[i * 2 + 1]!;
  }
  return [lo, hi];
}
