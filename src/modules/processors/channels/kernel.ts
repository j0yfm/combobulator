/**
 * Channels kernel (see placement.ts). Per quantum: fold the N input lanes into K
 * sources, compute the placement for the quantum's end (Rotate is audio-rate but
 * the placement is evaluated per quantum and interpolated per sample from the
 * previous one, so moving rotations are click-free), mix to the M output lanes,
 * then per-channel gain and dry/wet. Allocation-free.
 */
import type { DspKernel, KernelInitContext, ProcessBlock, TelemetrySink } from '../../../types/dsp.ts';
import { foldGain, newPlacement, placeChannels, type Placement } from './placement.ts';
import { CHANNELS_LEVELS } from './descriptor.ts';

const P_INPUTS = 0;
const P_FOLD = 1;
const P_OUTPUTS = 2;
const P_LAYOUT = 3;
const P_SPREAD = 4;
const P_ROTATE = 5;
const P_GAIN = 6;
const P_MIX = 7;

export class ChannelsKernel implements DspKernel {
  latencyFrames = 0;
  #src: Float32Array[] = [];
  #a: Placement = newPlacement();
  #b: Placement = newPlacement();
  #primed = false;
  #inPeak = new Float32Array(32);
  #outPeak = new Float32Array(32);
  #levels = new Float32Array(CHANNELS_LEVELS);
  #lanes = 2;

  init(ctx: KernelInitContext): void {
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#lanes = ctx.channels;
    this.#src = Array.from({ length: 32 }, () => new Float32Array(ctx.maxFrames));
    this.#primed = false;
  }

  reset(): void {
    this.#primed = false;
    this.#inPeak.fill(0);
    this.#outPeak.fill(0);
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const p = block.params;
    const frames = block.frames;
    const N = out.channels;
    const NI = Math.max(1, inp.channels);
    const K = Math.max(1, Math.min(N, p.value(P_INPUTS) | 0));
    const M = Math.max(1, Math.min(N, p.value(P_OUTPUTS) | 0));
    const rule = p.value(P_FOLD) | 0;

    // 1. Fold N lanes → K sources (lane i joins source i mod K).
    for (let k = 0; k < K; k++) this.#src[k]!.fill(0, 0, frames);
    for (let i = 0; i < N; i++) {
      const x = inp.data[i % NI]!;
      const k = i % K;
      const count = Math.floor((N - 1 - k) / K) + 1;
      const g = foldGain(rule, count);
      const s = this.#src[k]!;
      let pk = this.#inPeak[i]!;
      for (let n = 0; n < frames; n++) {
        const v = x[n]!;
        s[n] = s[n]! + v * g;
        const a = v < 0 ? -v : v;
        if (a > pk) pk = a;
      }
      this.#inPeak[i] = pk;
    }

    // 2. Placement for the end of this quantum; interpolate from the previous one.
    const prev = this.#a;
    const next = this.#b;
    const rot = p.buffer(P_ROTATE);
    placeChannels(next, p.value(P_LAYOUT) | 0, K, M, p.value(P_SPREAD), rot[frames - 1]!);
    if (!this.#primed || prev.sources !== K || prev.outputs !== M) {
      prev.gains.set(next.gains);
      prev.sources = K;
      prev.outputs = M;
      this.#primed = true;
    }
    const inv = 1 / frames;
    for (let d = 0; d < N; d++) {
      const o = out.data[d]!;
      o.fill(0, 0, frames);
      if (d >= M) continue;
      for (let k = 0; k < K; k++) {
        const g0 = prev.gains[d * 32 + k]!;
        const g1 = next.gains[d * 32 + k]!;
        if (g0 === 0 && g1 === 0) continue;
        const s = this.#src[k]!;
        const dg = (g1 - g0) * inv;
        for (let n = 0; n < frames; n++) o[n] = o[n]! + s[n]! * (g0 + dg * (n + 1));
      }
    }
    // Swap: the end placement becomes the next quantum's start.
    this.#a = next;
    this.#b = prev;

    // 3. Per-channel gain and dry/wet.
    for (let d = 0; d < N; d++) {
      const o = out.data[d]!;
      const dry = inp.data[d % NI]!;
      const gb = p.buffer(P_GAIN, d);
      const mix = p.laneValue(P_MIX, d);
      let pk = this.#outPeak[d]!;
      for (let n = 0; n < frames; n++) {
        const db = gb[n]!;
        const g = db <= -60 ? 0 : Math.pow(10, db / 20);
        const v = (dry[n]! * (1 - mix) + o[n]! * mix) * g;
        o[n] = v;
        const a = v < 0 ? -v : v;
        if (a > pk) pk = a;
      }
      this.#outPeak[d] = pk;
    }
    for (let d = N; d < out.channels; d++) out.data[d]!.fill(0, 0, frames);
  }

  writeTelemetry(sink: TelemetrySink): void {
    if (!sink.analysis) return;
    const L = this.#levels;
    L.fill(0);
    for (let i = 0; i < 32; i++) {
      L[i] = this.#inPeak[i]!;
      L[32 + i] = this.#outPeak[i]!;
    }
    this.#inPeak.fill(0);
    this.#outPeak.fill(0);
    sink.frame(0, L, CHANNELS_LEVELS);
  }
}
