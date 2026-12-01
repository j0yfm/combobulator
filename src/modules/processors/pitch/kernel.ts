/**
 * Pitch DSP kernel (DSP_NOTES §5).
 *
 * granular  delay line read by two heads half a grain apart. A phasor p moves
 *           at (1 − ratio)/grain per sample, so each head's delay changes by
 *           (1 − ratio) per sample and reads at `ratio` speed. Heads are
 *           weighted sin²(πp) and cos²(πp) (sum 1). When a head restarts (its
 *           weight is zero) its start delay is aligned with the other head by
 *           cross-correlation over a 15 ms search (WSOLA-style), so the handover
 *           is phase-continuous and the pitch is exact; with Jitter > 0 the offset
 *           is random instead (rougher, deliberately). 4-point Hermite reads.
 * spectral  STFT (hop N/4) phase vocoder with identity phase locking (pv.ts):
 *           true frequency per bin from the phase advance; each spectral peak
 *           and its region moved to k·ratio + shift (frequency scaling, duration kept).
 * shift     SSB frequency shifter: a Hilbert transformer (Niemitalo's
 *           allpass pair, 90° ± 0.7° from 30 Hz to 15 kHz at 48 kHz) and a
 *           quadrature oscillator: y = I·cos θ + Q·sin θ moves every partial up by Shift Hz
 *           (with this pair, Q lags I by 90°).
 *
 * Mode changes crossfade over 30 ms (both modes run during the fade). The
 * dry path is delayed by the active mode's latency, so Mix stays coherent.
 */
import type { DspKernel, KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
import { Stft } from '../../../audio/dsp/fft.ts';
import { Prng } from '../../../audio/dsp/prng.ts';
import { PhaseVocoder } from '../../../audio/dsp/pv.ts';
import { pitchFftSize, pitchRatio } from './descriptor.ts';

const P_MODE = 0;
const P_TRANSPOSE = 1;
const P_FINE = 2;
const P_RATIO = 3;
const P_SHIFT = 4;
const P_GRAIN = 5;
const P_JITTER = 6;
const P_MIX = 7;
const P_GAIN = 8;

const LINE = 1 << 15; // granular delay line (≥ 2 × 200 ms at 96 kHz… plus headroom at 48 kHz)
const MASK = LINE - 1;
const XFADE_MS = 30;
const SEARCH_MS = 15;
const CORR_LEN = 384;
const TWO_PI = 2 * Math.PI;
const HILBERT_A = [0.6923878, 0.9360654322959, 0.988229522686, 0.9987488452737].map((c) => c * c);
const HILBERT_B = [0.4021921162426, 0.856171088242, 0.9722909545651, 0.9952884791278].map((c) => c * c);

function hermite(buf: Float32Array, pos: number): number {
  const i = Math.floor(pos);
  const t = pos - i;
  const xm1 = buf[(i - 1) & MASK]!;
  const x0 = buf[i & MASK]!;
  const x1 = buf[(i + 1) & MASK]!;
  const x2 = buf[(i + 2) & MASK]!;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

function wrapPi(x: number): number {
  return x - TWO_PI * Math.round(x / TWO_PI);
}

/** Cascade of second-order allpass sections in z⁻² (one Hilbert path). */
class AllpassChain {
  c: number[];
  x1 = new Float64Array(4);
  x2 = new Float64Array(4);
  y1 = new Float64Array(4);
  y2 = new Float64Array(4);
  constructor(c: number[]) {
    this.c = c;
  }
  tick(x: number): number {
    for (let k = 0; k < 4; k++) {
      const y = this.c[k]! * (x + this.y2[k]!) - this.x2[k]!;
      this.x2[k] = this.x1[k]!;
      this.x1[k] = x;
      this.y2[k] = this.y1[k]!;
      this.y1[k] = y;
      x = y;
    }
    return x;
  }
  reset(): void {
    this.x1.fill(0);
    this.x2.fill(0);
    this.y1.fill(0);
    this.y2.fill(0);
  }
}

class Lane {
  line = new Float32Array(LINE);
  w = 0;
  phase = 0;
  offA = 0;
  offB = 0;
  stft: Stft;
  lastPhase: Float64Array;
  mag: Float64Array;
  freq: Float64Array;
  anPhase: Float64Array;
  synMag: Float64Array;
  synPhase: Float64Array;
  pv: PhaseVocoder;
  hA = new AllpassChain(HILBERT_A);
  hB = new AllpassChain(HILBERT_B);
  hDelay = 0;
  osc = 0;
  constructor(n: number, maxFrames: number) {
    this.stft = new Stft(n, 4, 0);
    const b = n / 2 + 1;
    this.lastPhase = new Float64Array(b);
    this.mag = new Float64Array(b);
    this.freq = new Float64Array(b);
    this.anPhase = new Float64Array(b);
    this.synMag = new Float64Array(b);
    this.synPhase = new Float64Array(b);
    this.pv = new PhaseVocoder(b);
    void maxFrames;
  }
}

export class PitchKernel implements DspKernel {
  latencyFrames = 0;
  #sr = 48000;
  #n = 2048;
  #maxFrames = 128;
  #lanes: Lane[] = [];
  #rng = new Prng(1);
  #mode = -1;
  #prevMode = 0;
  #fade = 0; // samples left in a mode crossfade
  #fadeLen = 1;
  #ratio = 1;
  #shiftHz = 0;
  #modeOut = new Float32Array(128);
  #prevOut = new Float32Array(128);

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.#maxFrames = ctx.maxFrames;
    this.#rng = new Prng(ctx.seed);
    this.#fadeLen = Math.round((XFADE_MS / 1000) * ctx.sampleRate);
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#n = pitchFftSize(ctx.config);
    this.#lanes = Array.from({ length: ctx.channels }, () => new Lane(this.#n, this.#maxFrames));
    this.#modeOut = new Float32Array(ctx.maxFrames);
    this.#prevOut = new Float32Array(ctx.maxFrames);
  }

  reset(): void {
    for (const l of this.#lanes) {
      l.line.fill(0);
      l.stft.reset();
      l.lastPhase.fill(0);
      l.pv.reset();
      l.hA.reset();
      l.hB.reset();
      l.hDelay = 0;
    }
  }

  #latencyOf(mode: number): number {
    return mode === 1 ? this.#n : 0;
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const frames = block.frames;
    const p = block.params;
    const mode = p.value(P_MODE) | 0;
    if (this.#mode < 0) this.#mode = mode;
    if (mode !== this.#mode) {
      this.#prevMode = this.#mode;
      this.#mode = mode;
      this.#fade = this.#fadeLen;
    }
    this.latencyFrames = this.#latencyOf(mode);
    const grain = Math.max(4, (p.value(P_GRAIN) / 1000) * this.#sr);
    const jitter = p.value(P_JITTER);
    const lanes = Math.min(out.channels, this.#lanes.length);
    const fade0 = this.#fade;

    for (let li = 0; li < lanes; li++) {
      const lane = this.#lanes[li]!;
      const x = inp.data[li % Math.max(1, inp.channels)]!;
      const o = out.data[li]!;
      // Per-channel values (M6): transposition, shift, mix and gain can differ per channel.
      this.#ratio = pitchRatio(p.laneValue(P_TRANSPOSE, li), p.laneValue(P_FINE, li), p.laneValue(P_RATIO, li));
      this.#shiftHz = p.laneValue(P_SHIFT, li);
      const mix = p.laneValue(P_MIX, li);
      const gainBuf = p.buffer(P_GAIN, li);
      // The granular line doubles as the dry delay, so it's always written.
      const w0 = lane.w;
      for (let i = 0; i < frames; i++) lane.line[(w0 + i) & MASK] = x[i]!;
      this.#run(this.#mode, lane, x, this.#modeOut, frames, grain, jitter, w0);
      const fading = fade0 > 0;
      if (fading) this.#run(this.#prevMode, lane, x, this.#prevOut, frames, grain, jitter, w0);
      const latNew = this.#latencyOf(this.#mode);
      const latOld = this.#latencyOf(this.#prevMode);
      let f = fade0;
      for (let i = 0; i < frames; i++) {
        const g = gainBuf[i]! <= -60 ? 0 : Math.pow(10, gainBuf[i]! / 20);
        const dryNew = latNew === 0 ? x[i]! : lane.line[(w0 + i - latNew) & MASK]!;
        let y = dryNew * (1 - mix) + this.#modeOut[i]! * mix;
        if (fading && f > 0) {
          const t = 1 - f / this.#fadeLen;
          const dryOld = latOld === 0 ? x[i]! : lane.line[(w0 + i - latOld) & MASK]!;
          const yOld = dryOld * (1 - mix) + this.#prevOut[i]! * mix;
          y = y * Math.sin((t * Math.PI) / 2) + yOld * Math.cos((t * Math.PI) / 2);
          f--;
        }
        o[i] = y * g;
      }
      lane.w = (w0 + frames) & MASK;
    }
    for (let li = lanes; li < out.channels; li++) out.data[li]!.fill(0, 0, frames);
    if (fade0 > 0) this.#fade = Math.max(0, fade0 - frames);
  }

  #run(mode: number, lane: Lane, x: Float32Array, y: Float32Array, frames: number, grain: number, jitter: number, w0: number): void {
    if (mode === 1) this.#spectral(lane, x, y, frames);
    else if (mode === 2) this.#shift(lane, x, y, frames);
    else this.#granular(lane, y, frames, grain, jitter, w0);
  }

  /**
   * Offset (samples) for a restarting head at nominal delay `base` that best
   * matches the other head (delay `other`) over the last CORR_LEN samples.
   * Searches [0, S] when the delay will grow (ratio < 1), [−S, 0] otherwise.
   */
  #align(lane: Lane, wNow: number, base: number, other: number, growing: boolean): number {
    const S = Math.round((SEARCH_MS / 1000) * this.#sr);
    const line = lane.line;
    const ref = wNow - Math.round(other);
    let eRef = 0;
    for (let k = 0; k < CORR_LEN; k += 2) {
      const v = line[(ref - k) & MASK]!;
      eRef += v * v;
    }
    if (eRef < 1e-12) return 0;
    let best = 0;
    let bestScore = -Infinity;
    const score = (o: number) => {
      const c = wNow - Math.round(base + o);
      let xy = 0;
      let yy = 0;
      for (let k = 0; k < CORR_LEN; k += 2) {
        const a = line[(ref - k) & MASK]!;
        const b = line[(c - k) & MASK]!;
        xy += a * b;
        yy += b * b;
      }
      return yy > 1e-12 ? xy / Math.sqrt(yy * eRef) : -1;
    };
    for (let o = 0; o <= S; o += 2) {
      const off = growing ? o : -o;
      const sc = score(off);
      if (sc > bestScore) {
        bestScore = sc;
        best = off;
      }
    }
    for (const off of [best - 1, best + 1]) {
      const sc = score(off);
      if (sc > bestScore) {
        bestScore = sc;
        best = off;
      }
    }
    return best;
  }

  #granular(lane: Lane, y: Float32Array, frames: number, grain: number, jitter: number, w0: number): void {
    const dp = (1 - this.#ratio) / grain;
    const growing = dp > 0;
    const rng = this.#rng;
    const S = (SEARCH_MS / 1000) * this.#sr;
    const reoffset = (base: number, other: number, wNow: number) => (jitter > 0 ? (growing ? 1 : -1) * jitter * S * rng.next() : this.#align(lane, wNow, base, other, growing));
    for (let i = 0; i < frames; i++) {
      const wNow = w0 + i;
      let ph = lane.phase + dp;
      const hbPrev = (lane.phase + 0.5) % 1;
      // A head restarts (and gets a new offset) where its weight is zero.
      if (ph >= 1 || ph < 0) {
        ph -= Math.floor(ph);
        lane.offA = reoffset(2 + S + ph * grain, 2 + S + ((ph + 0.5) % 1) * grain + lane.offB, wNow);
      }
      const hb = (ph + 0.5) % 1;
      if ((growing && hb < hbPrev) || (!growing && dp !== 0 && hb > hbPrev)) lane.offB = reoffset(2 + S + hb * grain, 2 + S + ph * grain + lane.offA, wNow);
      lane.phase = ph;
      // S samples of headroom keep both heads (with offsets of ±S) behind the write position.
      const dA = 2 + S + ph * grain + lane.offA;
      const dB = 2 + S + hb * grain + lane.offB;
      const sA = Math.sin(Math.PI * ph);
      const sB = Math.sin(Math.PI * hb);
      y[i] = hermite(lane.line, wNow - dA) * sA * sA + hermite(lane.line, wNow - dB) * sB * sB;
    }
  }

  #spectral(lane: Lane, x: Float32Array, y: Float32Array, frames: number): void {
    const N = this.#n;
    const B = N / 2 + 1;
    const expect = (TWO_PI * (N / 4)) / N;
    const ratio = this.#ratio;
    const shiftBins = (this.#shiftHz * N) / this.#sr;
    lane.stft.process(x, y, frames, (re, im) => {
      for (let k = 0; k < B; k++) {
        const m = Math.hypot(re[k]!, im[k]!);
        const ph = Math.atan2(im[k]!, re[k]!);
        const d = wrapPi(ph - lane.lastPhase[k]! - k * expect);
        lane.lastPhase[k] = ph;
        lane.anPhase[k] = ph;
        lane.mag[k] = m;
        lane.freq[k] = k + d / expect;
      }
      lane.pv.remap(lane.mag, lane.anPhase, lane.freq, lane.synMag, lane.synPhase, ratio, shiftBins, expect);
      for (let k = 0; k < B; k++) {
        re[k] = lane.synMag[k]! * Math.cos(lane.synPhase[k]!);
        im[k] = lane.synMag[k]! * Math.sin(lane.synPhase[k]!);
      }
    });
  }

  #shift(lane: Lane, x: Float32Array, y: Float32Array, frames: number): void {
    const inc = (TWO_PI * this.#shiftHz) / this.#sr;
    for (let i = 0; i < frames; i++) {
      // Path A is delayed by one sample relative to path B (the pair's design).
      const a = lane.hA.tick(x[i]!);
      const I = lane.hDelay;
      lane.hDelay = a;
      const Q = lane.hB.tick(x[i]!);
      lane.osc += inc;
      if (lane.osc > Math.PI) lane.osc -= TWO_PI;
      else if (lane.osc < -Math.PI) lane.osc += TWO_PI;
      y[i] = I * Math.cos(lane.osc) + Q * Math.sin(lane.osc);
    }
  }
}
