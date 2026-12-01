/**
 * Channels module placement (pure; used by the kernel and the view).
 *
 * The bus (N lanes) is first reduced to K source channels (K = Inputs, ≤ N):
 * source k = lanes i with i mod K = k, combined by the Fold rule. Every lane
 * reaches a source, so nothing is dropped. The K sources are then placed on
 * the first M lanes (M = Outputs, ≤ N; lanes ≥ M are silent):
 *   ring        source k at lane position Spread · k · M / K, continuous
 *   duplicate   source k to every lane j < M with j mod K = k
 *   distribute  source k to lane floor(k · M / K)
 *   direct      source k to lane k (k < M; with K > M the extra sources wrap)
 * Rotate (0..1 of the M-lane ring, continuous) turns every placement around the
 * ring; fractional positions use an equal-power crossfade between the two
 * neighbouring lanes, wrapping from lane M−1 to lane 0.
 */
export const CHANNEL_LAYOUTS = ['ring', 'duplicate', 'distribute', 'direct'] as const;
export const CHANNEL_FOLDS = ['fold', 'average', 'sum'] as const;

export interface Placement {
  /** gains[d * 32 + k]: source k → output lane d. */
  gains: Float32Array;
  sources: number;
  outputs: number;
}

/** Fold gain for a source made of `count` lanes. */
export function foldGain(rule: number, count: number): number {
  if (count <= 1) return 1;
  return rule === 0 ? 1 / Math.sqrt(count) : rule === 1 ? 1 / count : 1;
}

function put(g: Float32Array, M: number, k: number, pos: number, amp: number): void {
  // pos in lanes (any real); wraps around the M-lane ring.
  const p = ((pos % M) + M) % M;
  const i = Math.floor(p);
  const f = p - i;
  const j = (i + 1) % M;
  g[i * 32 + k] = g[i * 32 + k]! + amp * Math.cos((f * Math.PI) / 2);
  if (f > 0) g[j * 32 + k] = g[j * 32 + k]! + amp * Math.sin((f * Math.PI) / 2);
}

/** Fill `out.gains` (allocation-free). */
export function placeChannels(out: Placement, layout: number, sources: number, outputs: number, spread: number, rotate: number): void {
  const K = Math.max(1, Math.min(32, sources | 0));
  const M = Math.max(1, Math.min(32, outputs | 0));
  const g = out.gains;
  g.fill(0);
  out.sources = K;
  out.outputs = M;
  const rot = rotate * M;
  for (let k = 0; k < K; k++) {
    switch (layout) {
      case 0:
        put(g, M, k, (spread * k * M) / K + rot, 1);
        break;
      case 1: {
        for (let j = k; j < M; j += K) put(g, M, k, j + rot, 1);
        if (k >= M) put(g, M, k, (k % M) + rot, 1); // more sources than outputs: wrap rather than drop
        break;
      }
      case 2:
        put(g, M, k, Math.floor((k * M) / K) + rot, 1);
        break;
      default:
        put(g, M, k, (k % M) + rot, 1);
        break;
    }
  }
}

export function newPlacement(): Placement {
  return { gains: new Float32Array(32 * 32), sources: 1, outputs: 1 };
}
