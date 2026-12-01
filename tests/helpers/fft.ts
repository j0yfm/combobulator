/** Test-only radix-2 FFT and helpers for spectral assertions. */
export function powerSpectrum(x: ArrayLike<number>, n: number): Float64Array {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  // 4-term Blackman–Harris window (sidelobes ≈ −92 dB), so leakage doesn't mask aliasing.
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / (n - 1);
    re[i] = (x[i] ?? 0) * (0.35875 - 0.48829 * Math.cos(a) + 0.14128 * Math.cos(2 * a) - 0.01168 * Math.cos(3 * a));
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
  const p = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) p[i] = re[i]! * re[i]! + im[i]! * im[i]!;
  return p;
}

/**
 * Ratio (dB) of spectral power away from the harmonics of f0 (aliases and
 * leakage) to power at the harmonics. Lower is cleaner.
 */
export function aliasRatioDb(x: ArrayLike<number>, f0: number, sr: number, n = 16384): number {
  const p = powerSpectrum(x, n);
  const binHz = sr / n;
  let harm = 0;
  let other = 0;
  for (let i = 1; i < p.length; i++) {
    const f = i * binHz;
    const k = Math.round(f / f0);
    const nearHarmonic = k >= 1 && Math.abs(f - k * f0) <= 6 * binHz;
    if (nearHarmonic) harm += p[i]!;
    else other += p[i]!;
  }
  return 10 * Math.log10(other / harm);
}

/** Average power in a frequency band (linear). */
export function bandPower(x: ArrayLike<number>, lo: number, hi: number, sr: number, n = 16384): number {
  const p = powerSpectrum(x, n);
  const binHz = sr / n;
  let s = 0;
  let c = 0;
  for (let i = Math.max(1, Math.floor(lo / binHz)); i <= Math.min(p.length - 1, Math.ceil(hi / binHz)); i++) {
    s += p[i]!;
    c++;
  }
  return s / Math.max(1, c);
}

/** Frequency of the strongest spectral peak (Blackman–Harris, parabolic interpolation on dB). */
export function peakFrequency(x: ArrayLike<number>, sr: number, n = 16384): number {
  const p = powerSpectrum(x, n);
  let k = 1;
  for (let i = 2; i < p.length - 1; i++) if (p[i]! > p[k]!) k = i;
  const a = 10 * Math.log10(p[k - 1]! + 1e-30);
  const b = 10 * Math.log10(p[k]! + 1e-30);
  const c = 10 * Math.log10(p[k + 1]! + 1e-30);
  const d = (0.5 * (a - c)) / (a - 2 * b + c || 1);
  return ((k + d) * sr) / n;
}
