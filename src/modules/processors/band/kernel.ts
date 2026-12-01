/**
 * Band DSP kernel (DSP_NOTES §4). Per lane: a streaming STFT (hop N/4, WOLA,
 * exact reconstruction) and a per-frame spectral chain:
 *
 *   analysis   magnitude, phase, true frequency (phase-vocoder: phase advance per hop)
 *   gate       bins below (or above) a threshold relative to the frame's loudest bin are removed
 *   blur       magnitude recursion M = α·M_prev + (1 − α)·M (α → 1 is a freeze)
 *   freeze     magnitudes and true frequencies held; phases keep advancing
 *   remap      peaks (with their regions) moved to k·stretch + shift, phase-locked (pv.ts)
 *   shape      per-bin gain (shape.ts: band, tilt, stripes with drift)
 *   diffuse    random phase offsets
 *   synthesis  identity phases when nothing moves (exact), accumulated phases otherwise
 *
 * Parameters are read once per frame (every hop), so they're modulatable at
 * hop rate (~94 Hz at 2048/48 kHz). The dry path is delayed by the STFT
 * latency (N samples) so Mix is phase-coherent.
 */
import type { DspKernel, KernelInitContext, ProcessBlock, TelemetrySink } from '../../../types/dsp.ts';
import { Stft } from '../../../audio/dsp/fft.ts';
import { Prng } from '../../../audio/dsp/prng.ts';
import { PhaseVocoder } from '../../../audio/dsp/pv.ts';
import { bandGain, type BandShape } from './shape.ts';
import { BAND_SPECTRUM_BINS, bandFftSize } from './descriptor.ts';

const P = { freq: 0, width: 1, inGain: 2, outGain: 3, soft: 4, tilt: 5, shift: 6, stretch: 7, blur: 8, freeze: 9, gate: 10, gateMode: 11, stripes: 12, stripeDepth: 13, stripePhase: 14, drift: 15, diffuse: 16, mix: 17, gain: 18, window: 19 } as const;
const TWO_PI = 2 * Math.PI;
/** Parameters Band reads per channel (layout indices); matches BAND_CHANNEL_PARAMS in the descriptor. */
const BAND_LANE_PARAMS = [P.freq, P.width, P.inGain, P.outGain, P.tilt, P.shift, P.stretch, P.blur, P.stripePhase, P.mix];

function wrapPi(x: number): number {
  return x - TWO_PI * Math.round(x / TWO_PI);
}

class Lane {
  stft: Stft;
  lastPhase: Float64Array;
  mag: Float64Array;
  freq: Float64Array; // true frequency in bins
  heldMag: Float64Array; // blur / freeze memory
  heldFreq: Float64Array;
  heldPhase: Float64Array;
  outMag: Float64Array;
  outPhase: Float64Array;
  pv: PhaseVocoder;
  wet: Float32Array;
  dry: Float32Array; // delay ring for the dry path
  dryPos = 0;
  primed = false;
  constructor(n: number, window: number, maxFrames: number) {
    this.stft = new Stft(n, 4, window);
    const b = n / 2 + 1;
    this.lastPhase = new Float64Array(b);
    this.mag = new Float64Array(b);
    this.freq = new Float64Array(b);
    this.heldMag = new Float64Array(b);
    this.heldFreq = new Float64Array(b);
    this.heldPhase = new Float64Array(b);
    this.outMag = new Float64Array(b);
    this.outPhase = new Float64Array(b);
    this.pv = new PhaseVocoder(b);
    this.wet = new Float32Array(maxFrames);
    this.dry = new Float32Array(n + maxFrames);
  }
}

export class BandKernel implements DspKernel {
  latencyFrames = 2048;
  #sr = 48000;
  #n = 2048;
  #maxFrames = 128;
  #lanes: Lane[] = [];
  #laneCurve = false;
  #window = 0;
  #rng = new Prng(1);
  #shape: BandShape = { freq: 1000, width: 2, inDb: 0, outDb: -24, soft: 0.5, tilt: 0, stripes: 0, stripeDepth: 0.8, stripePhase: 0 };
  #gains = new Float64Array(0);
  #driftPhase = 0;
  // Per-frame parameter snapshot
  #p = new Float64Array(20);
  // Analysis for the view: summed input and output magnitudes of the latest frames
  #specIn = new Float64Array(0);
  #specOut = new Float64Array(0);
  #frameOut = new Float32Array(BAND_SPECTRUM_BINS * 2 + 2);

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.#maxFrames = ctx.maxFrames;
    this.#rng = new Prng(ctx.seed);
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#n = bandFftSize(ctx.config);
    this.latencyFrames = this.#n;
    this.#lanes = Array.from({ length: ctx.channels }, () => new Lane(this.#n, this.#window, this.#maxFrames));
    this.#gains = new Float64Array(this.#n / 2 + 1);
    this.#specIn = new Float64Array(this.#n / 2 + 1);
    this.#specOut = new Float64Array(this.#n / 2 + 1);
  }

  reset(): void {
    for (const l of this.#lanes) {
      l.stft.reset();
      l.lastPhase.fill(0);
      l.heldMag.fill(0);
      l.pv.reset();
      l.dry.fill(0);
      l.primed = false;
    }
  }

  process(block: ProcessBlock): void {
    const inp = block.inputs[0];
    const out = block.outputs[0];
    if (!inp || !out) return;
    const frames = block.frames;
    const p = block.params;
    for (let i = 0; i < 20; i++) this.#p[i] = p.value(i);
    const win = this.#p[P.window]! | 0;
    if (win !== this.#window) {
      this.#window = win;
      for (const l of this.#lanes) l.stft.setWindow(win);
    }
    const lanes = Math.min(out.channels, this.#lanes.length);
    const N = this.#n;
    for (let li = 0; li < lanes; li++) {
      const lane = this.#lanes[li]!;
      // Per-channel values (M6): shared unless the channel has an offset or its own modulation.
      if (li === 0) {
        this.#laneCurve = false;
        for (let k = 0; k < 6; k++) if (p.isLaneActive?.(BAND_LANE_PARAMS[k]!)) this.#laneCurve = true;
        if (p.isLaneActive?.(P.stripePhase)) this.#laneCurve = true;
      }
      for (let k = 0; k < BAND_LANE_PARAMS.length; k++) {
        const i = BAND_LANE_PARAMS[k]!;
        this.#p[i] = p.laneValue(i, li);
      }
      const mix = this.#p[P.mix]!;
      const gainBuf = p.buffer(P.gain, li);
      const x = inp.data[li % Math.max(1, inp.channels)]!;
      lane.stft.process(x, lane.wet, frames, (re, im) => this.#frame(lane, re, im, li === 0));
      // Dry path delayed by N (the STFT latency).
      const ring = lane.dry;
      const len = ring.length;
      const o = out.data[li]!;
      for (let i = 0; i < frames; i++) {
        ring[lane.dryPos] = x[i]!;
        const d = ring[(lane.dryPos - N + len) % len]!;
        lane.dryPos = (lane.dryPos + 1) % len;
        const g = gainBuf[i]! <= -60 ? 0 : Math.pow(10, gainBuf[i]! / 20);
        o[i] = (d * (1 - mix) + lane.wet[i]! * mix) * g;
      }
    }
    for (let li = lanes; li < out.channels; li++) out.data[li]!.fill(0, 0, frames);
  }

  /** One STFT frame of one lane (bins 0..N/2 of re/im). */
  #frame(lane: Lane, re: Float64Array, im: Float64Array, first: boolean): void {
    const N = this.#n;
    const B = N / 2 + 1;
    const hop = N / 4;
    const sr = this.#sr;
    const p = this.#p;
    const expect = (TWO_PI * hop) / N; // phase advance per hop per bin
    const binHz = sr / N;

    // Analysis.
    let peak = 0;
    for (let k = 0; k < B; k++) {
      const m = Math.hypot(re[k]!, im[k]!);
      const ph = Math.atan2(im[k]!, re[k]!);
      const d = wrapPi(ph - lane.lastPhase[k]! - k * expect);
      lane.lastPhase[k] = ph;
      lane.mag[k] = m;
      lane.freq[k] = k + d / expect;
      if (m > peak) peak = m;
      if (first) this.#specIn[k] = m;
    }

    // Gate (relative to this frame's loudest bin).
    const gateDb = p[P.gate]!;
    if (gateDb > -79.5 && peak > 0) {
      const thr = peak * Math.pow(10, gateDb / 20);
      const keepLoud = (p[P.gateMode]! | 0) === 0;
      for (let k = 0; k < B; k++) {
        const loud = lane.mag[k]! >= thr;
        if (loud !== keepLoud) lane.mag[k] = 0;
      }
    }

    // Blur / freeze (magnitude memory; frequencies held when frozen).
    const freeze = p[P.freeze]! >= 0.5;
    const blur = p[P.blur]!;
    if (freeze) {
      if (!lane.primed) {
        lane.heldMag.set(lane.mag);
        lane.heldFreq.set(lane.freq);
        lane.heldPhase.set(lane.lastPhase);
        lane.primed = true;
      }
      lane.mag.set(lane.heldMag);
      lane.freq.set(lane.heldFreq);
    } else {
      const a = blur > 0 ? Math.min(0.995, Math.pow(blur, 0.35)) : 0;
      if (a > 0) for (let k = 0; k < B; k++) lane.mag[k] = lane.heldMag[k] = a * lane.heldMag[k]! + (1 - a) * lane.mag[k]!;
      else lane.heldMag.set(lane.mag);
      lane.heldFreq.set(lane.freq);
      lane.primed = false;
    }

    // Remap (shift / stretch): phase-vocoder resynthesis only when something moves.
    const stretch = p[P.stretch]!;
    const shiftBins = p[P.shift]! / binHz;
    const moving = freeze || Math.abs(stretch - 1) > 1e-6 || Math.abs(shiftBins) > 1e-6;
    if (moving) lane.pv.remap(lane.mag, freeze ? lane.heldPhase : lane.lastPhase, lane.freq, lane.outMag, lane.outPhase, stretch, shiftBins, expect);

    // Gain curve: once per frame on lane 0's call, or per lane when curve parameters differ per channel.
    if (first || this.#laneCurve) {
      const s = this.#shape;
      s.freq = p[P.freq]!;
      s.width = p[P.width]!;
      s.inDb = p[P.inGain]! <= -60 ? -120 : p[P.inGain]!;
      s.outDb = p[P.outGain]! <= -60 ? -120 : p[P.outGain]!;
      s.soft = p[P.soft]!;
      s.tilt = p[P.tilt]!;
      s.stripes = p[P.stripes]!;
      s.stripeDepth = p[P.stripeDepth]!;
      if (first) this.#driftPhase = (this.#driftPhase + (p[P.drift]! * hop) / sr) % 1;
      s.stripePhase = p[P.stripePhase]! + this.#driftPhase;
      for (let k = 0; k < B; k++) this.#gains[k] = bandGain(k * binHz, s);
    }

    // Synthesis.
    const diffuse = p[P.diffuse]!;
    const rng = this.#rng;
    for (let k = 0; k < B; k++) {
      let m: number;
      let ph: number;
      if (moving) {
        m = lane.outMag[k]!;
        ph = lane.outPhase[k]!;
      } else {
        m = lane.mag[k]!;
        ph = lane.lastPhase[k]!;
        lane.pv.synPhase[k] = ph; // so switching to moving continues from here
      }
      m *= this.#gains[k]!;
      if (diffuse > 0) ph += diffuse * Math.PI * rng.bipolar();
      if (first) this.#specOut[k] = m;
      re[k] = m * Math.cos(ph);
      im[k] = m * Math.sin(ph);
    }
  }

  /** Analysis frame for the view: [binsIn…, binsOut…, sampleRate, fftSize], log-spaced dB re full scale. */
  writeTelemetry(sink: TelemetrySink): void {
    if (!sink.analysis) return;
    const N = this.#n;
    const B = N / 2 + 1;
    const bins = BAND_SPECTRUM_BINS;
    const f0 = 20;
    const f1 = this.#sr / 2;
    const scale = 4 / N; // Hann: a full-scale sine peaks at N/4
    const out = this.#frameOut;
    for (let i = 0; i < bins; i++) {
      const a = Math.max(1, Math.floor((f0 * Math.pow(f1 / f0, i / bins) * N) / this.#sr));
      const b = Math.min(B, Math.max(a + 1, Math.ceil((f0 * Math.pow(f1 / f0, (i + 1) / bins) * N) / this.#sr)));
      let mi = 0;
      let mo = 0;
      for (let k = a; k < b; k++) {
        if (this.#specIn[k]! > mi) mi = this.#specIn[k]!;
        if (this.#specOut[k]! > mo) mo = this.#specOut[k]!;
      }
      out[i] = 20 * Math.log10(mi * scale + 1e-9);
      out[bins + i] = 20 * Math.log10(mo * scale + 1e-9);
    }
    out[bins * 2] = this.#sr;
    out[bins * 2 + 1] = N;
    sink.frame(0, out, out.length);
  }
}
