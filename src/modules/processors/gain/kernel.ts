/** Gain DSP kernel. Signal path in descriptor.ts; laws in DSP_NOTES §7. */
import type { DspKernel, KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
import { balanceGains } from '../../../audio/dsp/distribution.ts';
import { GAIN_GLOBALS, GAIN_LANE_PARAMS } from './descriptor.ts';

const P_INPUT = 0;
const P_GAIN = 1;
const P_BALANCE = 2;
const P_WIDTH = 3;
const P_ROTATE = 4;
const P_INVERT = 5;
const P_MIX = 6;
const G = GAIN_GLOBALS.length;
const L = GAIN_LANE_PARAMS.length;
const XFADE_MS = 8;

export class GainKernel implements DspKernel {
  readonly latencyFrames = 0;
  #lanes = 2;
  #laneControls = 8;
  #dbMin = -60;
  #work: Float32Array[] = [];
  #mean = new Float32Array(128);
  #bal = new Float32Array(2);
  #bal0 = new Float32Array(2);
  #og = new Float32Array(128);
  #laneGain0 = new Float32Array(2); // per-lane static gain (trim × mute × invert) at quantum start
  #laneGain1 = new Float32Array(2);
  #rotate = 0;
  #prevRotate = 0;
  #rotXfade = 0;
  #xfadeLen = 384;
  #primed = false;

  init(ctx: KernelInitContext): void {
    this.#xfadeLen = Math.max(1, Math.round((XFADE_MS / 1000) * ctx.sampleRate));
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#lanes = ctx.channels;
    this.#laneControls = Math.max(1, Math.floor((ctx.layout.specs.length - G) / L));
    this.#dbMin = ctx.layout.specs[P_GAIN]?.min ?? -60;
    this.#work = [];
    for (let l = 0; l < ctx.channels; l++) this.#work.push(new Float32Array(ctx.maxFrames));
    this.#mean = new Float32Array(ctx.maxFrames);
    this.#bal = new Float32Array(ctx.channels);
    this.#bal0 = new Float32Array(ctx.channels);
    this.#og = new Float32Array(ctx.maxFrames);
    this.#laneGain0 = new Float32Array(ctx.channels);
    this.#laneGain1 = new Float32Array(ctx.channels);
    this.#primed = false;
  }

  reset(): void {
    this.#rotXfade = 0;
    this.#primed = false;
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const frames = block.frames;
    const N = Math.min(this.#lanes, out.channels);
    const p = block.params;
    const dbMin = this.#dbMin;
    const work = this.#work;

    // 1. Input gain (per sample, smoothed upstream).
    const inBuf = p.buffer(P_INPUT);
    for (let l = 0; l < N; l++) {
      const src = inp.data[l % Math.max(1, inp.channels)]!;
      const w = work[l]!;
      for (let i = 0; i < frames; i++) {
        const db = inBuf[i]!;
        w[i] = src[i]! * (db <= dbMin ? 0 : Math.pow(10, db / 20));
      }
    }

    // 2. Width: interpolate each lane toward the mean of all lanes.
    const width = p.value(P_WIDTH);
    if (width < 1 && N > 1) {
      const mean = this.#mean;
      mean.fill(0, 0, frames);
      for (let l = 0; l < N; l++) {
        const w = work[l]!;
        for (let i = 0; i < frames; i++) mean[i] = mean[i]! + w[i]!;
      }
      const k = (1 - width) / N; // mean weight
      for (let l = 0; l < N; l++) {
        const w = work[l]!;
        for (let i = 0; i < frames; i++) w[i] = w[i]! * width + mean[i]! * k;
      }
    }

    // 3–4. Per-lane static gain (trim, mute, global invert) interpolated across the quantum.
    const inv = p.value(P_INVERT) >= 0.5 ? -1 : 1;
    const g0 = this.#laneGain0;
    const g1 = this.#laneGain1;
    g0.set(g1);
    for (let l = 0; l < N; l++) {
      const c = l % this.#laneControls;
      const trimDb = p.value(G + c * L);
      const muted = p.value(G + c * L + 1) >= 0.5;
      g1[l] = muted || trimDb <= dbMin ? 0 : Math.pow(10, trimDb / 20) * inv;
    }
    if (!this.#primed) g0.set(g1);

    // Rotation: an integer lane shift, crossfaded when it changes.
    const rot = ((p.value(P_ROTATE) | 0) % Math.max(1, N) + N) % Math.max(1, N);
    if (rot !== this.#rotate) {
      this.#prevRotate = this.#primed ? this.#rotate : rot;
      this.#rotate = rot;
      this.#rotXfade = this.#primed ? this.#xfadeLen : 0;
    }

    // 5–7. Balance and output gain (per sample), written to output lane (l + rot) mod N.
    // Balance gains are interpolated across the quantum from the previous end value.
    const balBuf = p.buffer(P_BALANCE);
    const outBuf = p.buffer(P_GAIN);
    const mix = p.value(P_MIX);
    const b0 = this.#bal0;
    const b1 = this.#bal;
    b0.set(b1);
    balanceGains(balBuf[frames - 1]!, N, b1);
    if (!this.#primed) b0.set(b1);
    const og = this.#og;
    for (let i = 0; i < frames; i++) {
      const db = outBuf[i]!;
      og[i] = db <= dbMin ? 0 : Math.pow(10, db / 20);
    }
    for (let l = 0; l < out.channels; l++) out.data[l]!.fill(0, 0, frames);
    const xfStart = this.#rotXfade;
    const invF = 1 / frames;
    for (let l = 0; l < N; l++) {
      const w = work[l]!;
      const dst = out.data[(l + rot) % N]!;
      const dstPrev = out.data[(l + this.#prevRotate) % N]!;
      const gStep = (g1[l]! - g0[l]!) * invF;
      const bStep = (b1[l]! - b0[l]!) * invF;
      let gs = g0[l]!;
      let bs = b0[l]!;
      let xf = xfStart;
      for (let i = 0; i < frames; i++) {
        const v = w[i]! * gs * bs * og[i]!;
        if (xf > 0) {
          const m = xf / this.#xfadeLen;
          dst[i] = dst[i]! + v * (1 - m);
          dstPrev[i] = dstPrev[i]! + v * m;
          xf--;
        } else {
          dst[i] = dst[i]! + v;
        }
        gs += gStep;
        bs += bStep;
      }
    }
    this.#rotXfade = Math.max(0, xfStart - frames);

    // Dry/wet mix (dry = untouched input on the same lane).
    if (mix < 1) {
      for (let l = 0; l < N; l++) {
        const d = out.data[l]!;
        const src = inp.data[l % Math.max(1, inp.channels)]!;
        for (let i = 0; i < frames; i++) d[i] = d[i]! * mix + src[i]! * (1 - mix);
      }
    }
    this.#primed = true;
  }
}
