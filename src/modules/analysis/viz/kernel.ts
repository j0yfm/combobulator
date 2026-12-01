/**
 * Viz kernel (DSP_NOTES §9). process() passes audio through unchanged and
 * writes each lane into a ring buffer; nothing else happens per sample. The
 * analysis is done in writeTelemetry (≤ 30 Hz) and only while the view is
 * subscribed (sink.analysis), and only for the selected channel(s):
 *
 * Frame layout (Float32Array, transferred):
 *   [0] channels C   [1] scope points S   [2] spectrum bins B   [3] sample rate
 *   [4] correlation of channels 1 and 2 (−1..1, NaN if not applicable)
 *   [5] FFT size     [6] scope window (samples)   [7] 1 if the scope is triggered
 *   then per channel c: peak, rms, min, max (since the last frame)
 *   then C × S scope samples, then C × B spectrum values (dB re full-scale sine,
 *   log-spaced 20 Hz … Nyquist, peak-hold within each bin, smoothed between frames)
 */
import type { DspKernel, KernelInitContext, ProcessBlock, TelemetrySink } from '../../../types/dsp.ts';
import { FFT, makeWindow } from '../../../audio/dsp/fft.ts';
import { VIZ_FFT, VIZ_HEADER, VIZ_SCOPE_POINTS, VIZ_SPEC_BINS } from './descriptor.ts';

const P_FREEZE = 0;
const P_CHANNEL = 1;
const P_TIMEBASE = 2;
const P_TRIGGER = 3;
const P_SMOOTHING = 4;
/** Channels shown side by side in 'all' mode (frames grow with it; single channels go up to 32). */
const MAX_C = 16;

export class VizKernel implements DspKernel {
  readonly latencyFrames = 0;
  #sr = 48000;
  #lanes = 2;
  #rings: Float32Array[] = [];
  #mask = 0;
  #w = 0;
  #elapsed = 0; // samples since the last frame
  #fft = new FFT(VIZ_FFT);
  #win = makeWindow(0, VIZ_FFT);
  #re = new Float64Array(VIZ_FFT);
  #im = new Float64Array(VIZ_FFT);
  #smooth: Float64Array[] = Array.from({ length: MAX_C }, () => new Float64Array(VIZ_SPEC_BINS).fill(Number.NaN));
  #sig: Float32Array[] = []; // derived analysis signals (sum / side / lanes), length = ring
  #frame = new Float32Array(VIZ_HEADER + MAX_C * (4 + VIZ_SCOPE_POINTS + VIZ_SPEC_BINS));
  #binEdges = new Int32Array(VIZ_SPEC_BINS + 1);
  // Parameters (read in process, used in writeTelemetry)
  #freeze = false;
  #channel = 0;
  #timebase = 20;
  #trigger = true;
  #smoothing = 0.6;
  /** Frames built (tests and profiling). */
  framesBuilt = 0;

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    let len = 1;
    while (len < ctx.sampleRate * 1.05 + VIZ_FFT) len <<= 1; // 2 × the longest scope window, plus an FFT
    this.#mask = len - 1;
    const f0 = 20;
    const f1 = ctx.sampleRate / 2;
    for (let i = 0; i <= VIZ_SPEC_BINS; i++) this.#binEdges[i] = Math.max(1, Math.round((f0 * Math.pow(f1 / f0, i / VIZ_SPEC_BINS) * VIZ_FFT) / ctx.sampleRate));
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#lanes = ctx.channels;
    this.#rings = Array.from({ length: ctx.channels }, () => new Float32Array(this.#mask + 1));
    this.#sig = Array.from({ length: 2 }, () => new Float32Array(this.#mask + 1));
  }

  reset(): void {
    for (const r of this.#rings) r.fill(0);
    for (const s of this.#smooth) s.fill(Number.NaN);
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const frames = block.frames;
    const mask = this.#mask;
    for (let l = 0; l < out.channels; l++) {
      const src = inp.data[l % Math.max(1, inp.channels)]!;
      out.data[l]!.set(src.subarray(0, frames));
      const ring = this.#rings[l];
      if (ring) for (let i = 0; i < frames; i++) ring[(this.#w + i) & mask] = src[i]!;
    }
    this.#w = (this.#w + frames) & mask;
    this.#elapsed = Math.min(mask, this.#elapsed + frames);
    const p = block.params;
    this.#freeze = p.value(P_FREEZE) >= 0.5;
    this.#channel = p.value(P_CHANNEL) | 0;
    this.#timebase = p.value(P_TIMEBASE);
    this.#trigger = p.value(P_TRIGGER) >= 0.5;
    this.#smoothing = p.value(P_SMOOTHING);
  }

  /** The analysis signals for the selected channel mode (rings, or derived sum/side). */
  #signals(): Float32Array[] {
    const L = this.#lanes;
    const ch = this.#channel;
    if (ch === 0) return this.#rings.slice(0, Math.min(MAX_C, L));
    if (ch === 1 || ch === 2) {
      const dst = this.#sig[0]!;
      const mask = this.#mask;
      // Only the region the frame reads needs computing: the scope (≤ 2 windows) or the FFT, whichever is longer.
      const need = Math.min(mask, Math.max(VIZ_FFT, Math.ceil((2 * this.#timebase * this.#sr) / 1000) + 2, this.#elapsed));
      for (let k = 1; k <= need; k++) {
        const i = (this.#w - k) & mask;
        if (ch === 1) {
          let s = 0;
          for (let l = 0; l < L; l++) s += this.#rings[l]![i]!;
          dst[i] = s / L;
        } else dst[i] = L > 1 ? (this.#rings[0]![i]! - this.#rings[1]![i]!) * 0.5 : 0;
      }
      return [dst];
    }
    const lane = ch - 3;
    return lane < L ? [this.#rings[lane]!] : [];
  }

  writeTelemetry(sink: TelemetrySink): void {
    if (!sink.analysis) {
      this.#elapsed = 0;
      return;
    }
    if (this.#freeze) {
      this.#elapsed = 0;
      return; // the view keeps showing the last frame
    }
    const sigs = this.#signals();
    const C = sigs.length;
    const S = VIZ_SCOPE_POINTS;
    const B = VIZ_SPEC_BINS;
    const mask = this.#mask;
    const w = this.#w;
    const f = this.#frame;
    const n = Math.max(1, this.#elapsed);
    const W = Math.max(8, Math.min(mask >> 1, Math.round((this.#timebase / 1000) * this.#sr)));

    // Scope trigger (on the first signal): latest rising zero crossing such that a full window follows it.
    let start = (w - W) & mask;
    let triggered = false;
    if (this.#trigger && C > 0) {
      const s0 = sigs[0]!;
      for (let k = W; k < 2 * W; k++) {
        const i = (w - k) & mask;
        const prev = s0[(i - 1) & mask]!;
        if (prev < 0 && s0[i]! >= 0) {
          start = i;
          triggered = true;
          break;
        }
      }
    }

    // Correlation of the first two lanes over the last frame interval.
    let corr = Number.NaN;
    if (this.#lanes >= 2) {
      const a = this.#rings[0]!;
      const b = this.#rings[1]!;
      let xy = 0;
      let xx = 0;
      let yy = 0;
      for (let k = 1; k <= n; k++) {
        const i = (w - k) & mask;
        xy += a[i]! * b[i]!;
        xx += a[i]! * a[i]!;
        yy += b[i]! * b[i]!;
      }
      corr = xx > 1e-12 && yy > 1e-12 ? xy / Math.sqrt(xx * yy) : Number.NaN;
    }

    f[0] = C;
    f[1] = S;
    f[2] = B;
    f[3] = this.#sr;
    f[4] = corr;
    f[5] = VIZ_FFT;
    f[6] = W;
    f[7] = triggered ? 1 : 0;
    const stats = VIZ_HEADER;
    const scope = stats + C * 4;
    const spec = scope + C * S;
    const alpha = this.#smoothing;
    const N = VIZ_FFT;
    const scale = 4 / N;

    for (let c = 0; c < C; c++) {
      const s = sigs[c]!;
      // Meters over the samples since the last frame.
      let pk = 0;
      let sum = 0;
      let mn = Infinity;
      let mx = -Infinity;
      for (let k = 1; k <= n; k++) {
        const v = s[(w - k) & mask]!;
        const a = v < 0 ? -v : v;
        if (a > pk) pk = a;
        sum += v * v;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      f[stats + c * 4] = pk;
      f[stats + c * 4 + 1] = Math.sqrt(sum / n);
      f[stats + c * 4 + 2] = mn === Infinity ? 0 : mn;
      f[stats + c * 4 + 3] = mx === -Infinity ? 0 : mx;
      // Scope: W samples from `start`, resampled to S points (linear).
      for (let j = 0; j < S; j++) {
        const x = (j * (W - 1)) / (S - 1);
        const i0 = Math.floor(x);
        const t = x - i0;
        const v0 = s[(start + i0) & mask]!;
        const v1 = s[(start + i0 + 1) & mask]!;
        f[scope + c * S + j] = v0 + (v1 - v0) * t;
      }
      // Spectrum of the latest N samples.
      for (let k = 0; k < N; k++) {
        this.#re[k] = s[(w - N + k) & mask]! * this.#win[k]!;
        this.#im[k] = 0;
      }
      this.#fft.forward(this.#re, this.#im);
      const sm = this.#smooth[c]!;
      for (let b = 0; b < B; b++) {
        const a = this.#binEdges[b]!;
        const e = Math.max(a + 1, this.#binEdges[b + 1]!);
        let m = 0;
        for (let k = a; k < e && k <= N / 2; k++) {
          const mag = Math.hypot(this.#re[k]!, this.#im[k]!);
          if (mag > m) m = mag;
        }
        const db = 20 * Math.log10(m * scale + 1e-9);
        const prev = sm[b]!;
        const v = prev !== prev ? db : alpha * prev + (1 - alpha) * db; // NaN: first frame
        sm[b] = v;
        f[spec + c * B + b] = v;
      }
    }
    this.#elapsed = 0;
    this.framesBuilt++;
    sink.frame(0, f, spec + C * B);
  }
}
