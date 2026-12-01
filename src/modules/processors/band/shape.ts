/**
 * Band's spectral gain curve (shared by the kernel and the view, so the
 * display is exactly what the DSP applies). Pure, allocation-free.
 *
 *   region   a band around Freq, Width octaves wide: inside gets In gain, outside
 *            Out gain, with a raised-cosine edge whose width is set by Softness
 *   tilt     dB per octave around 1 kHz
 *   stripes  a periodic mask in log frequency (Stripes per octave, Depth, Phase):
 *            combs of peaks and notches that move when Phase or Drift moves
 */
export interface BandShape {
  freq: number;
  width: number;
  inDb: number;
  outDb: number;
  soft: number;
  tilt: number;
  stripes: number;
  stripeDepth: number;
  /** Stripe phase in cycles (includes drift). */
  stripePhase: number;
}

const dbToLin = (db: number) => (db <= -120 ? 0 : Math.pow(10, db / 20));

/** 0..1: how much frequency `f` is inside the band. */
export function bandWeight(f: number, freq: number, width: number, soft: number): number {
  if (f <= 0) return 0;
  const d = Math.abs(Math.log2(f / freq));
  const half = Math.max(1e-3, width / 2);
  const lo = half * (1 - soft);
  const hi = half * (1 + soft);
  if (d <= lo) return 1;
  if (d >= hi) return 0;
  return 0.5 + 0.5 * Math.cos((Math.PI * (d - lo)) / (hi - lo));
}

/** Linear gain applied to frequency `f` (Hz). */
export function bandGain(f: number, s: BandShape): number {
  const w = bandWeight(f, s.freq, s.width, s.soft);
  let db = s.outDb + (s.inDb - s.outDb) * w;
  if (s.tilt !== 0 && f > 0) db += s.tilt * Math.log2(f / 1000);
  let g = dbToLin(db);
  if (s.stripes > 0 && s.stripeDepth > 0 && f > 0) {
    const c = 0.5 + 0.5 * Math.cos(2 * Math.PI * (s.stripes * Math.log2(f / s.freq) + s.stripePhase));
    g *= 1 - s.stripeDepth * (1 - c);
  }
  return g;
}
