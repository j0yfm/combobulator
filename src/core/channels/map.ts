/**
 * Channel mapping (Governing Spec §11; Module Reference §17.3).
 * Resolves a ChannelMapSpec into a dense gain matrix, row-major [dest][src].
 * Every rule routes every source lane somewhere, so no channel is ever dropped silently.
 *
 * Rules
 *   equal widths, auto      identity
 *   expansion  duplicate    dest i ← src (i mod S)
 *              distribute   src j → dest floor(j·D/S); the other dest lanes are silent
 *              direct       src j → dest j; the extra dest lanes are silent
 *   reduction  fold         dest j ← Σ src i (i mod D = j), × 1/√k  (k = lanes folded into j; power-preserving for uncorrelated lanes)
 *              average      … × 1/k
 *              sum          … × 1
 *   matrix                  explicit gains; missing entries are 0; extra rows and columns are ignored
 */
import type { ChannelMapSpec } from '../../types/channels.ts';

export interface ResolvedChannelMatrix {
  sourceChannels: number;
  destChannels: number;
  /** gains[d * sourceChannels + s] */
  gains: Float32Array;
  /** True when this is an identity map (callers may use a fast copy path). */
  identity: boolean;
}

export const DEFAULT_MAP: ChannelMapSpec = { kind: 'auto', expansion: 'duplicate', reduction: 'fold' };

export function resolveChannelMatrix(spec: ChannelMapSpec, sourceChannels: number, destChannels: number): ResolvedChannelMatrix {
  const S = Math.max(0, sourceChannels | 0);
  const D = Math.max(0, destChannels | 0);
  const gains = new Float32Array(S * D);
  const set = (d: number, s: number, g: number) => {
    gains[d * S + s] = (gains[d * S + s] ?? 0) + g;
  };

  if (spec.kind === 'matrix') {
    for (let d = 0; d < D; d++) {
      const row = spec.matrix.gains[d];
      if (!row) continue;
      for (let s = 0; s < S; s++) {
        const g = row[s];
        if (g !== undefined && Number.isFinite(g)) set(d, s, g);
      }
    }
    return { sourceChannels: S, destChannels: D, gains, identity: false };
  }

  if (S === 0 || D === 0) return { sourceChannels: S, destChannels: D, gains, identity: false };

  if (S === D) {
    for (let i = 0; i < S; i++) set(i, i, 1);
    return { sourceChannels: S, destChannels: D, gains, identity: true };
  }

  if (S < D) {
    switch (spec.expansion) {
      case 'duplicate':
        for (let d = 0; d < D; d++) set(d, d % S, 1);
        break;
      case 'distribute':
        for (let s = 0; s < S; s++) set(Math.floor((s * D) / S), s, 1);
        break;
      case 'direct':
        for (let s = 0; s < S; s++) set(s, s, 1);
        break;
    }
    return { sourceChannels: S, destChannels: D, gains, identity: false };
  }

  // S > D: reduction
  const counts = new Array<number>(D).fill(0);
  for (let s = 0; s < S; s++) counts[s % D] = (counts[s % D] ?? 0) + 1;
  for (let s = 0; s < S; s++) {
    const d = s % D;
    const k = counts[d] ?? 1;
    const g = spec.reduction === 'fold' ? 1 / Math.sqrt(k) : spec.reduction === 'average' ? 1 / k : 1;
    set(d, s, g);
  }
  return { sourceChannels: S, destChannels: D, gains, identity: false };
}

/**
 * Accumulate `src` lanes into `dst` lanes through the matrix, times a scalar
 * gain. Allocation-free; safe on the audio thread.
 */
export function mixThroughMatrix(
  m: ResolvedChannelMatrix,
  src: readonly Float32Array[],
  dst: readonly Float32Array[],
  frames: number,
  gain: number,
): void {
  const S = Math.min(m.sourceChannels, src.length);
  const D = Math.min(m.destChannels, dst.length);
  if (m.identity) {
    for (let c = 0; c < D && c < S; c++) {
      const a = src[c]!;
      const b = dst[c]!;
      for (let i = 0; i < frames; i++) b[i]! += a[i]! * gain;
    }
    return;
  }
  for (let d = 0; d < D; d++) {
    const b = dst[d]!;
    for (let s = 0; s < S; s++) {
      const g = m.gains[d * m.sourceChannels + s]! * gain;
      if (g === 0) continue;
      const a = src[s]!;
      for (let i = 0; i < frames; i++) b[i]! += a[i]! * g;
    }
  }
}

/** Same as mixThroughMatrix but with a per-sample gain ramp (edge crossfades). */
export function mixThroughMatrixRamped(
  m: ResolvedChannelMatrix,
  src: readonly Float32Array[],
  dst: readonly Float32Array[],
  frames: number,
  gainStart: number,
  gainStep: number,
): void {
  const S = Math.min(m.sourceChannels, src.length);
  const D = Math.min(m.destChannels, dst.length);
  for (let d = 0; d < D; d++) {
    const b = dst[d]!;
    for (let s = 0; s < S; s++) {
      const mg = m.gains[d * m.sourceChannels + s]!;
      if (mg === 0) continue;
      const a = src[s]!;
      let g = gainStart;
      for (let i = 0; i < frames; i++) {
        b[i]! += a[i]! * mg * g;
        g += gainStep;
      }
    }
  }
}
