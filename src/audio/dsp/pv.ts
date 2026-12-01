/**
 * Phase-vocoder bin remapping with identity phase locking (Laroche & Dolson
 * 1999), shared by Pitch (spectral mode) and Band (shift / stretch / freeze).
 *
 * Every spectral peak takes its whole region (bins between the neighbouring
 * minima) with it as one contiguous block: the peak moves to round(k·ratio +
 * shift), the region keeps its shape, and each bin keeps its analysis phase
 * offset from the peak. Only peaks accumulate synthesis phase (true frequency ×
 * hop). This keeps a partial's main lobe intact, so levels are preserved and
 * phasiness is much lower than with independent per-bin remapping.
 */
export class PhaseVocoder {
  readonly bins: number;
  /** Accumulated synthesis phase per output bin (only peak bins are meaningful). */
  readonly synPhase: Float64Array;
  #peaks: Int32Array;
  constructor(bins: number) {
    this.bins = bins;
    this.synPhase = new Float64Array(bins);
    this.#peaks = new Int32Array(bins);
  }

  reset(): void {
    this.synPhase.fill(0);
  }

  /**
   * mag/phase/freq: analysis magnitude, phase and true frequency (in bins).
   * Writes outMag/outPhase. `expect` = 2π·hop/N (phase advance per bin per hop).
   */
  remap(mag: Float64Array, phase: Float64Array, freq: Float64Array, outMag: Float64Array, outPhase: Float64Array, ratio: number, shiftBins: number, expect: number): void {
    const B = this.bins;
    outMag.fill(0);
    // Peaks: local maxima above a small floor relative to the frame maximum.
    let max = 0;
    for (let k = 0; k < B; k++) if (mag[k]! > max) max = mag[k]!;
    const floor = max * 1e-6;
    let np = 0;
    for (let k = 1; k < B - 1; k++) if (mag[k]! > floor && mag[k]! > mag[k - 1]! && mag[k]! >= mag[k + 1]!) this.#peaks[np++] = k;
    if (np === 0) return;
    const syn = this.synPhase;
    for (let i = 0; i < np; i++) {
      const kp = this.#peaks[i]!;
      // Region: from the minimum after the previous peak to the minimum before the next.
      let a = i === 0 ? 0 : this.#peaks[i - 1]!;
      for (let k = a; k < kp; k++) if (mag[k]! < mag[a]!) a = k;
      if (i > 0) a++;
      let b = i === np - 1 ? B - 1 : this.#peaks[i + 1]!;
      for (let k = kp; k <= b; k++) if (mag[k]! < mag[b]!) b = k;
      if (i < np - 1) b--;
      const jp = Math.round(kp * ratio + shiftBins);
      if (jp < 0 || jp >= B) continue;
      syn[jp] = syn[jp]! + (freq[kp]! * ratio + shiftBins) * expect;
      const off = jp - kp;
      const base = syn[jp]!;
      for (let k = a; k <= b; k++) {
        const j = k + off;
        if (j < 0 || j >= B) continue;
        // Overlapping regions (when compressing) add; the louder bin's phase wins.
        if (mag[k]! > outMag[j]!) outPhase[j] = base + phase[k]! - phase[kp]!;
        outMag[j] = outMag[j]! + mag[k]!;
      }
    }
  }
}
