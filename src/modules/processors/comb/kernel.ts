/**
 * Comb DSP kernel (DSP_NOTES §8).
 *
 * Per channel, per voice v (frequency f_v = Freq × relation ratio × detune):
 *   delay d_v = sr / f_v samples (fractional, 4-point Hermite), recomputed per
 *   sample from the audio-rate Freq buffer, so frequency modulation is smooth
 *
 *   feedback comb:   y = x + p·g·LP(y[n − d])        (resonator: peaks at k·f_v)
 *   feedforward comb: y = x + p·x[n − d]             (notches: spectral shaper)
 *   out_v = Structure·y·√(1 − g²) + (1 − Structure)·½·ff
 *
 *   g = 10^(−3·d / (T60·sr)), capped at 0.9995, so every loop decays (|g·LP| < 1);
 *   LP is a one-pole (Damping); p = ±1 (Polarity); a soft limit (linear below 1,
 *   bounded at ±2) on the loop write keeps loud input from running away.
 * √(1 − g²) normalises each resonator's broadband gain. Voices are weighted
 * by Voice tilt and placed across channels with an equal-power law
 * (Distribute); Spread detunes channels against each other.
 */
import type { DspKernel, KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
import { balanceGains } from '../../../audio/dsp/distribution.ts';
import { COMB_MAX_VOICES, combVoiceRatio } from './descriptor.ts';

const P_FREQ = 0;
const P_VOICES = 1;
const P_RELATION = 2;
const P_INTERVAL = 3;
const P_STRETCH = 4;
const P_DECAY = 5;
const P_POLARITY = 6;
const P_DAMPING = 7;
const P_STRUCTURE = 8;
const P_SPREAD = 9;
const P_DISTRIBUTE = 10;
const P_TILT = 11;
const P_DRIVE = 12;
const P_MIX = 13;
const P_GAIN = 14;

const V = COMB_MAX_VOICES;

function hermite(buf: Float32Array, mask: number, pos: number): number {
  const i = Math.floor(pos);
  const t = pos - i;
  const xm1 = buf[(i - 1) & mask]!;
  const x0 = buf[i & mask]!;
  const x1 = buf[(i + 1) & mask]!;
  const x2 = buf[(i + 2) & mask]!;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

/** Linear below 1, then a smooth approach to ±2. */
function soft(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 1) return x;
  const y = 1 + Math.tanh(a - 1);
  return x < 0 ? -y : y;
}

class Lane {
  lines: Float32Array[];
  input: Float32Array;
  lp = new Float64Array(V);
  w = 0;
  dcX = 0;
  dcY = 0;
  constructor(len: number) {
    this.lines = Array.from({ length: V }, () => new Float32Array(len));
    this.input = new Float32Array(len);
  }
}

export class CombKernel implements DspKernel {
  readonly latencyFrames = 0;
  #sr = 48000;
  #mask = 4095;
  #lanes: Lane[] = [];
  #ratio = new Float64Array(V); // voice ratio × unison detune
  #vGain = new Float64Array(V);
  #pan: Float32Array[] = []; // [voice] → per-lane gains
  #laneDetune = new Float64Array(0);
  #panScratch = new Float32Array(1);

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    let len = 1;
    while (len < ctx.sampleRate / 20 + 8) len <<= 1;
    this.#mask = len - 1;
    this.#lanes = Array.from({ length: ctx.channels }, () => new Lane(len));
    this.#pan = Array.from({ length: V }, () => new Float32Array(ctx.channels));
    this.#laneDetune = new Float64Array(ctx.channels);
    this.#panScratch = new Float32Array(ctx.channels);
  }

  reset(): void {
    for (const l of this.#lanes) {
      for (const line of l.lines) line.fill(0);
      l.input.fill(0);
      l.lp.fill(0);
      l.dcX = l.dcY = 0;
    }
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const frames = block.frames;
    const p = block.params;
    const sr = this.#sr;
    const N = Math.min(out.channels, this.#lanes.length);
    const voices = Math.max(1, Math.min(V, p.value(P_VOICES) | 0));
    const relation = p.value(P_RELATION) | 0;
    const interval = p.value(P_INTERVAL);
    const stretch = p.value(P_STRETCH);
    const pol = (p.value(P_POLARITY) | 0) === 1 ? -1 : 1;
    const spread = p.value(P_SPREAD);
    const distribute = p.value(P_DISTRIBUTE);
    const tilt = p.value(P_TILT);
    const drive = Math.pow(10, p.value(P_DRIVE) / 20);

    // Per-quantum voice tables: ratios (unison voices detuned by Spread), gains, pan.
    let gSum = 0;
    for (let v = 0; v < voices; v++) {
      const pos = voices > 1 ? -1 + (2 * v) / (voices - 1) : 0;
      const uni = relation === 0 ? Math.pow(2, (spread * pos) / 1200) : 1;
      this.#ratio[v] = combVoiceRatio(relation, v, interval, stretch) * uni;
      const g = Math.pow(10, (tilt * v) / 20);
      this.#vGain[v] = g;
      gSum += g * g;
      balanceGains(distribute * pos, N, this.#panScratch);
      this.#pan[v]!.set(this.#panScratch.subarray(0, N));
    }
    const norm = 1 / Math.sqrt(Math.max(1e-9, gSum));
    for (let l = 0; l < N; l++) {
      const lp = N > 1 ? -1 + (2 * l) / (N - 1) : 0;
      this.#laneDetune[l] = relation === 0 ? 1 : Math.pow(2, (spread * lp) / 1200);
    }
    const mask = this.#mask;
    const maxD = mask - 4;
    const dcR = 1 - (2 * Math.PI * 5) / sr;

    for (let l = 0; l < N; l++) {
      const lane = this.#lanes[l]!;
      const x = inp.data[l % Math.max(1, inp.channels)]!;
      const o = out.data[l]!;
      const det = this.#laneDetune[l]!;
      // Per-channel values (M6): equal to the shared ones unless the channel has an offset or its own modulation.
      const freqBuf = p.buffer(P_FREQ, l);
      const gainBuf = p.buffer(P_GAIN, l);
      const t60 = p.laneValue(P_DECAY, l) / 1000;
      const damp = 1 - Math.exp((-2 * Math.PI * Math.min(p.laneValue(P_DAMPING, l), 0.45 * sr)) / sr);
      const structure = p.laneValue(P_STRUCTURE, l);
      const mix = p.laneValue(P_MIX, l);
      for (let i = 0; i < frames; i++) {
        const w = lane.w;
        const xi = x[i]! * drive;
        lane.input[w & mask] = xi;
        const f0 = freqBuf[i]! * det;
        let wet = 0;
        for (let v = 0; v < voices; v++) {
          const f = f0 * this.#ratio[v]!;
          if (f >= 0.45 * sr) continue; // above the usable range: silent
          const d = Math.min(maxD, Math.max(2, sr / f));
          const g = Math.min(0.9995, Math.pow(10, (-3 * d) / (t60 * sr)));
          const line = lane.lines[v]!;
          const yd = hermite(line, mask, w - d);
          const z = (lane.lp[v] = lane.lp[v]! + damp * (yd - lane.lp[v]!));
          const y = soft(xi + pol * g * z);
          line[w & mask] = y;
          const ff = xi + pol * hermite(lane.input, mask, w - d);
          const vo = structure * y * Math.sqrt(1 - g * g) + (1 - structure) * 0.5 * ff;
          wet += vo * this.#vGain[v]! * this.#pan[v]![l]!;
        }
        wet *= norm;
        // DC block on the wet path.
        const yDc = wet - lane.dcX + dcR * lane.dcY;
        lane.dcX = wet;
        lane.dcY = Math.abs(yDc) < 1e-20 ? 0 : yDc;
        const g = gainBuf[i]! <= -60 ? 0 : Math.pow(10, gainBuf[i]! / 20);
        o[i] = (x[i]! * (1 - mix) + yDc * mix) * g;
        lane.w = w + 1;
      }
      if (lane.w > 1e9) lane.w &= mask;
    }
    for (let l = N; l < out.channels; l++) out.data[l]!.fill(0, 0, frames);
  }
}
