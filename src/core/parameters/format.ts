import type { ParamSpec } from '../../types/parameters.ts';

/** Human-readable value with unit. Never misleading: dB at the silence floor shows "−∞ dB". */
export function formatValue(spec: ParamSpec, value: number): string {
  if (spec.type === 'enum' || spec.type === 'boolean') {
    return spec.options?.[Math.round(value) - spec.min] ?? String(Math.round(value));
  }
  if (spec.display === 'db-with-inf') {
    if (spec.mapping.kind === 'decibel' && spec.mapping.silenceBelowMin && value <= spec.min) return '−∞ dB';
    return `${value.toFixed(spec.displayPrecision)} dB`;
  }
  if (spec.display === 'hz-or-khz' && spec.unit === 'Hz') {
    if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 1 : 2)} kHz`;
    const precision = value < 10 ? 3 : value < 100 ? 2 : 1;
    return `${value.toFixed(precision)} Hz`;
  }
  if (spec.display === 'ratio') return `×${value < 10 ? value.toFixed(3) : value.toFixed(2)}`;
  if (spec.display === 'percent') return `${(value * 100).toFixed(Math.max(0, spec.displayPrecision - 2))}%`;
  const text = value.toFixed(spec.displayPrecision);
  return spec.unit ? `${text} ${spec.unit}` : text;
}

/** Parse user-typed text back into a physical value. Accepts "1.2k", "-inf" and bare numbers. Returns null if unparsable. */
export function parseValue(spec: ParamSpec, text: string): number | null {
  const t = text.trim().toLowerCase();
  if (spec.type === 'enum' || spec.type === 'boolean') {
    const i = spec.options?.findIndex((o) => o.toLowerCase() === t) ?? -1;
    if (i >= 0) return spec.min + i;
  }
  if (t === '-inf' || t === '−∞' || t === '-∞') return spec.min;
  const m = /^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*(k|%)?/.exec(t);
  if (!m || m[1] === undefined) return null;
  const v = Number(m[1]) * (m[2] === 'k' ? 1000 : m[2] === '%' || spec.display === 'percent' ? 0.01 : 1);
  return Number.isFinite(v) ? v : null;
}
