/**
 * Channel identification for the UI (M6): a fixed 32-colour sequence (distinct
 * hues, alternating lightness so neighbours differ for colour-blind viewers too)
 * and labels (user names, else 1-based numbers). Channels are discrete: no
 * speaker layout is implied.
 */
import type { ChannelMapSpec } from '../types/channels.ts';
import { resolveChannelMatrix } from '../core/channels/map.ts';

export function channelColor(i: number): string {
  const hue = (i * 137.508 + 200) % 360;
  const light = i % 2 === 0 ? 62 : 74;
  const sat = i % 4 < 2 ? 70 : 52;
  return `hsl(${hue.toFixed(0)} ${sat}% ${light}%)`;
}

export function channelLabel(labels: readonly string[], i: number): string {
  const l = labels[i];
  return l && l.trim() ? l.trim() : String(i + 1);
}

export const BUS_PRESETS: ReadonlyArray<{ n: number; name: string }> = [
  { n: 1, name: 'mono' },
  { n: 2, name: 'stereo' },
  { n: 4, name: 'quad' },
  { n: 6, name: '6' },
  { n: 8, name: '8' },
  { n: 16, name: '16' },
  { n: 24, name: '24' },
  { n: 32, name: '32' },
];

export function busName(n: number): string {
  return BUS_PRESETS.find((p) => p.n === n)?.name ?? `${n}`;
}

/**
 * Plain-language summary of how `from` channels reach `to` channels through a map,
 * including any source channel that reaches nothing (never hidden).
 */
export function describeMap(spec: ChannelMapSpec, from: number, to: number): { text: string; unrouted: number[] } {
  const m = resolveChannelMatrix(spec, from, to);
  const unrouted: number[] = [];
  for (let s = 0; s < from; s++) {
    let any = false;
    for (let d = 0; d < to; d++) if (m.gains[d * from + s] !== 0) any = true;
    if (!any) unrouted.push(s);
  }
  let text: string;
  if (spec.kind === 'matrix') text = `custom matrix, ${from} → ${to}`;
  else if (from === to) text = `${from} → ${to}, one to one`;
  else if (from < to)
    text =
      spec.expansion === 'duplicate'
        ? `${from} → ${to}: each channel repeated (channel i → outputs i, i+${from}, …)`
        : spec.expansion === 'distribute'
          ? `${from} → ${to}: channels spaced evenly, other outputs silent`
          : `${from} → ${to}: channel i → output i, outputs ${from + 1}–${to} silent`;
  else
    text = `${from} → ${to}: folded (channel i → output i mod ${to}${spec.reduction === 'fold' ? ', power kept' : spec.reduction === 'average' ? ', averaged' : ', summed'})`;
  return { text, unrouted };
}

/** Per-channel offset patterns (normalised units), used by the per-channel editor. */
export type ChannelPattern = 'ramp' | 'alternate' | 'random' | 'solo' | 'invert';

export function patternOffsets(kind: ChannelPattern, n: number, depth: number, current: readonly number[], seed: number, focus: number): number[] {
  const out = Array.from({ length: n }, (_, i) => current[i] ?? 0);
  switch (kind) {
    case 'ramp':
      return out.map((_, i) => (n > 1 ? (-1 + (2 * i) / (n - 1)) * depth : 0));
    case 'alternate':
      return out.map((_, i) => (i % 2 === 0 ? depth : -depth));
    case 'random': {
      let s = (seed >>> 0) || 1;
      return out.map(() => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return (((s >>> 0) / 4294967296) * 2 - 1) * depth;
      });
    }
    case 'solo':
      return out.map((_, i) => (i === focus ? 0 : -depth));
    case 'invert':
      return out.map((v) => -v);
  }
}
