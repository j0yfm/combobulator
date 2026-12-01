/**
 * Time DSP kernel (DSP_NOTES §6).
 *
 * Per lane: circular delay line (power-of-two length) written with
 * input + feedback. Taps read with 4-point Hermite interpolation at
 * delay = time × ratio (samples). Delay-time behaviour:
 *   tape  the kernel's delay time follows the parameter through a one-pole
 *         (Glide), so changes bend pitch like a tape machine
 *   jump  a changed time triggers a 30 ms equal-power crossfade between the
 *         old and new read positions (no pitch bend)
 * Feedback path per lane: Σ(tap × send) → cross-feed → TPT high-pass and
 * low-pass → 2 allpasses (diffuse) → DC block → soft saturator
 * (y = x / (1 + (x/1.5)⁴)^¼, knee lowered by drive, |y| < 1.5) → × feedback.
 * The saturator bounds the feedback signal, so the line amplitude stays
 * bounded for any input level and any feedback ≤ 120%.
 */
import type { DspKernel, KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
import { balanceGains } from '../../../audio/dsp/distribution.ts';
import { TIME_GLOBALS, TIME_TAP_PARAMS } from './descriptor.ts';

const G = TIME_GLOBALS.length;
const K = TIME_TAP_PARAMS.length;
const P_TIME = 0;
const P_FEEDBACK = 1;
const P_LOWCUT = 2;
const P_HICUT = 3;
const P_DRIVE = 4;
const P_DIFFUSE = 5;
const P_CROSS = 6;
const P_MODE = 7;
const P_GLIDE = 8;
const P_MIX = 9;
const P_GAIN = 10;
const T_ON = 0;
const T_RATIO = 1;
const T_LEVEL = 2;
const T_POS = 3;
const T_SEND = 4;

const MEMORY_BUDGET_BYTES = 64 * 1024 * 1024;
const JUMP_XFADE_MS = 30;
const AP_DELAYS = [0.0047, 0.0113]; // seconds, mutually prime-ish
const TAP_GAIN_TAU_MS = 15;

/** Hermite read from a circular buffer (mask = length − 1) at `delay` samples behind `w`. */
function readLine(buf: Float32Array, mask: number, w: number, delay: number): number {
  const x = w - delay;
  const i = Math.floor(x);
  const t = x - i;
  const xm1 = buf[(i - 1) & mask]!;
  const x0 = buf[i & mask]!;
  const x1 = buf[(i + 1) & mask]!;
  const x2 = buf[(i + 2) & mask]!;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

/** Topology-preserving one-pole filter state (per lane), used as low-pass; high-pass = x − lp. */
class OnePole {
  z: Float64Array;
  constructor(n: number) {
    this.z = new Float64Array(n);
  }
}

export class TimeKernel implements DspKernel {
  readonly latencyFrames = 0;
  #sr = 48000;
  #lanes = 2;
  #taps = 4;
  #lines: Float32Array[] = [];
  #mask = 0;
  #maxDelay = 0;
  #w = 0; // write index (monotonic counter, masked on access)
  // Time state
  #curTime = -1; // samples (kernel's own smoothed/ jumped time)
  #oldTime = 0; // jump mode: time being faded out
  #xfadeLeft = 0;
  #xfadeLen = 1;
  // Feedback chain state
  #hp: OnePole;
  #lp: OnePole;
  #ap: Float32Array[][] = []; // [stage][lane] small allpass buffers
  #apIdx: number[] = [];
  #apLen: number[] = [];
  #dcX: Float64Array = new Float64Array(2);
  #dcY: Float64Array = new Float64Array(2);
  // Per-channel values for this quantum (M6).
  #lScale = new Float64Array(32);
  #lMix = new Float64Array(32);
  #lFb = new Float64Array(32);
  #lGain: Float32Array[] = [];
  #fbPrev: Float64Array = new Float64Array(2); // last feedback value per lane (for cross-feed)
  // Per-tap smoothed lane gains
  #tapGain: Float64Array = new Float64Array(0); // [tap * lanes + lane]
  #tapGainTarget: Float64Array = new Float64Array(0);
  #balScratch: Float32Array = new Float32Array(2);
  #tapCoef = 0.99;
  #sends: Float64Array = new Float64Array(2);

  constructor() {
    this.#hp = new OnePole(2);
    this.#lp = new OnePole(2);
  }

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.#tapCoef = Math.exp(-1 / ((TAP_GAIN_TAU_MS / 1000) * ctx.sampleRate));
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    const N = ctx.channels;
    this.#lanes = N;
    this.#taps = Math.max(1, Math.floor((ctx.layout.specs.length - G) / K));
    const maxMs = ctx.layout.specs[P_TIME]?.max ?? 10000;
    const wanted = Math.ceil((maxMs / 1000) * 2 * ctx.sampleRate) + 8; // taps may reach 2 × time
    const budget = Math.floor(MEMORY_BUDGET_BYTES / (4 * Math.max(1, N)));
    let len = 1;
    while (len < Math.min(wanted, budget)) len <<= 1;
    if (len > budget) len >>= 1;
    this.#mask = len - 1;
    this.#maxDelay = len - 8;
    this.#lines = [];
    for (let l = 0; l < N; l++) this.#lines.push(new Float32Array(len));
    this.#hp = new OnePole(N);
    this.#lp = new OnePole(N);
    this.#ap = AP_DELAYS.map(() => Array.from({ length: N }, () => new Float32Array(Math.ceil(0.012 * ctx.sampleRate) + 2)));
    this.#apLen = AP_DELAYS.map((d) => Math.max(2, Math.round(d * ctx.sampleRate)));
    this.#apIdx = AP_DELAYS.map(() => 0);
    this.#dcX = new Float64Array(N);
    this.#dcY = new Float64Array(N);
    this.#fbPrev = new Float64Array(N);
    this.#tapGain = new Float64Array(this.#taps * N);
    this.#tapGainTarget = new Float64Array(this.#taps * N);
    this.#balScratch = new Float32Array(N);
    this.#sends = new Float64Array(N);
    this.#curTime = -1;
    this.#xfadeLeft = 0;
  }

  reset(): void {
    for (const l of this.#lines) l.fill(0);
    this.#hp.z.fill(0);
    this.#lp.z.fill(0);
    for (const stage of this.#ap) for (const b of stage) b.fill(0);
    this.#dcX.fill(0);
    this.#dcY.fill(0);
    this.#fbPrev.fill(0);
    this.#xfadeLeft = 0;
  }

  /** Approximate allocation for tests and the UI: bytes held by the delay lines. */
  get memoryBytes(): number {
    return this.#lines.reduce((s, l) => s + l.byteLength, 0);
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const frames = block.frames;
    const N = Math.min(this.#lanes, out.channels);
    const p = block.params;
    const sr = this.#sr;
    const taps = this.#taps;

    // Per-quantum coefficients.
    const drive = p.value(P_DRIVE);
    const diffuse = p.value(P_DIFFUSE);
    const cross = p.value(P_CROSS);
    const tape = (p.value(P_MODE) | 0) === 0;
    const glideCoef = Math.exp(-1 / ((p.value(P_GLIDE) / 1000) * sr));
    const lpG = Math.tan((Math.PI * Math.min(p.value(P_HICUT), 0.45 * sr)) / sr);
    const lpA = lpG / (1 + lpG);
    const hpG = Math.tan((Math.PI * Math.min(p.value(P_LOWCUT), 0.45 * sr)) / sr);
    const hpA = hpG / (1 + hpG);
    const satK = 1 + drive * 4; // pre-gain into the saturator
    const dcR = 1 - (2 * Math.PI * 5) / sr;
    const apGain = 0.6 * diffuse;
    const timeBuf = p.buffer(P_TIME);

    // Tap lane-gain targets (level × equal-power position); smoothed per sample below.
    for (let k = 0; k < taps; k++) {
      const base = G + k * K;
      const on = p.value(base + T_ON) >= 0.5;
      const lvlDb = p.value(base + T_LEVEL);
      const lvl = on && lvlDb > -60 ? Math.pow(10, lvlDb / 20) : 0;
      balanceGains(p.value(base + T_POS), N, this.#balScratch);
      for (let l = 0; l < N; l++) this.#tapGainTarget[k * N + l] = lvl * this.#balScratch[l]!;
    }

    // Jump mode: start a crossfade when the target time moves noticeably.
    const targetEnd = (timeBuf[frames - 1]! / 1000) * sr;
    if (this.#curTime < 0) this.#curTime = targetEnd;
    if (!tape && this.#xfadeLeft === 0 && Math.abs(targetEnd - this.#curTime) > Math.max(1, this.#curTime * 0.002)) {
      this.#oldTime = this.#curTime;
      this.#curTime = targetEnd;
      this.#xfadeLeft = this.#xfadeLen = Math.max(1, Math.round((JUMP_XFADE_MS / 1000) * sr));
    }

    const lines = this.#lines;
    const mask = this.#mask;
    const maxD = this.#maxDelay;
    const tShared = Math.max(1e-9, p.value(P_TIME));
    for (let l = 0; l < N; l++) {
      this.#lScale[l] = p.laneValue(P_TIME, l) / tShared;
      this.#lMix[l] = p.laneValue(P_MIX, l);
      this.#lFb[l] = p.laneValue(P_FEEDBACK, l);
      this.#lGain[l] = p.buffer(P_GAIN, l);
    }
    for (let i = 0; i < frames; i++) {
      // Delay time for this sample.
      let tNow: number;
      let wOld = 0;
      if (tape) {
        const target = (timeBuf[i]! / 1000) * sr;
        this.#curTime = target + (this.#curTime - target) * glideCoef;
        tNow = this.#curTime;
      } else {
        tNow = this.#curTime;
        if (this.#xfadeLeft > 0) {
          const t = 1 - this.#xfadeLeft / this.#xfadeLen;
          wOld = Math.cos((t * Math.PI) / 2);
          this.#xfadeLeft--;
        }
      }
      const wNew = wOld > 0 ? Math.sqrt(1 - wOld * wOld) : 1;
      const w = this.#w;

      this.#sends.fill(0, 0, N);
      for (let l = 0; l < N; l++) {
        const buf = lines[l]!;
        const lsc = this.#lScale[l]!;
        let wet = 0;
        let send = 0;
        for (let k = 0; k < taps; k++) {
          const gi = k * N + l;
          const gt = this.#tapGainTarget[gi]!;
          const gc = (this.#tapGain[gi] = gt + (this.#tapGain[gi]! - gt) * this.#tapCoef);
          const base = G + k * K;
          const ratio = p.value(base + T_RATIO);
          const sendAmt = p.value(base + T_SEND);
          if (gc < 1e-6 && sendAmt === 0) continue;
          const d = Math.min(maxD, Math.max(1, tNow * ratio * lsc));
          let s = readLine(buf, mask, w, d);
          if (wOld > 0) s = s * wNew + readLine(buf, mask, w, Math.min(maxD, Math.max(1, this.#oldTime * ratio * lsc))) * wOld;
          wet += s * gc;
          // Taps that are switched off don't feed back either.
          if (gt > 0 || gc > 1e-6) send += s * sendAmt;
        }
        this.#sends[l] = send;
        const dry = inp.data[l % Math.max(1, inp.channels)]![i]!;
        const gdb = this.#lGain[l]![i]!;
        const og = gdb <= -60 ? 0 : Math.pow(10, gdb / 20);
        const mix = this.#lMix[l]!;
        out.data[l]![i] = (dry * (1 - mix) + wet * mix) * og;
      }

      // Feedback chain and write.
      for (let l = 0; l < N; l++) {
        let x = this.#sends[l]! * (1 - cross) + (N > 1 ? this.#sends[(l + N - 1) % N]! * cross : this.#sends[l]! * cross);
        // High-pass (x − one-pole LP at low cut) then low-pass at high cut.
        const vh = (x - this.#hp.z[l]!) * hpA;
        const lowHp = vh + this.#hp.z[l]!;
        this.#hp.z[l] = lowHp + vh;
        x = x - lowHp;
        const vl = (x - this.#lp.z[l]!) * lpA;
        const lp = vl + this.#lp.z[l]!;
        this.#lp.z[l] = lp + vl;
        x = lp;
        // Diffusion: two Schroeder allpasses.
        if (apGain > 0) {
          for (let st = 0; st < this.#ap.length; st++) {
            const b = this.#ap[st]![l]!;
            const len = this.#apLen[st]!;
            const idx = this.#apIdx[st]! % len;
            const delayed = b[idx]!;
            const v = x + apGain * delayed;
            b[idx] = v;
            x = delayed - apGain * v;
          }
        }
        // DC block.
        const y = x - this.#dcX[l]! + dcR * this.#dcY[l]!;
        this.#dcX[l] = x;
        this.#dcY[l] = Math.abs(y) < 1e-20 ? 0 : y;
        // Soft saturation, near-transparent at moderate levels (−0.3 dB at 0.5 with no
        // drive) and bounded: |v / (1 + (v/1.5)^4)^¼| < 1.5 for any v. Drive lowers the knee.
        const v = y * satK;
        const q = (v * v) / 2.25;
        const sat = v / Math.sqrt(Math.sqrt(1 + q * q)) / satK;
        const fbSig = sat * this.#lFb[l]!;
        const dry = inp.data[l % Math.max(1, inp.channels)]![i]!;
        let wv = dry + (fbSig === fbSig ? fbSig : 0);
        if (wv > 4) wv = 4;
        else if (wv < -4) wv = -4;
        lines[l]![w & mask] = wv;
        this.#fbPrev[l] = fbSig;
      }
      if (apGain > 0) for (let st = 0; st < this.#apIdx.length; st++) this.#apIdx[st] = (this.#apIdx[st]! + 1) % this.#apLen[st]!;
      this.#w = w + 1;
    }
    // Keep the write counter bounded (exact: the mask makes the wrap seamless).
    if (this.#w > 1e9) this.#w &= mask;
  }
}
