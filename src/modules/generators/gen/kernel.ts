/**
 * Gen DSP kernel (oscillator core). See descriptor.ts for scope and DSP_NOTES §2.
 *
 * Per component, per sample: phase += f/fs; read phase t = frac(phase + offset);
 * band-limited waveform; × amplitude × enable gate × Nyquist fade; then
 * distributed to lanes with gains interpolated across the quantum. The
 * generator output then gets gain × automatic headroom.
 */
import type { DspKernel, KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
import type { JsonValue } from '../../../types/common.ts';
import { Prng } from '../../../audio/dsp/prng.ts';
import { PinkFilter, pulseBlep, sawBlep, triangleBlamp } from '../../../audio/dsp/oscillators.ts';
import { laneGains } from '../../../audio/dsp/distribution.ts';
import { GEN_COMPONENT_PARAMS, GEN_GLOBALS } from './descriptor.ts';

const G = GEN_GLOBALS.length;
const K = GEN_COMPONENT_PARAMS.length;
const P_GAIN = 0;
const P_SPREAD = 1;
const P_HEADROOM = 2;
const P_DETUNE = 3;
const C_ON = 0;
const C_WAVE = 1;
const C_FREQ = 2;
const C_RATIO = 3;
const C_REF = 4;
const C_FINE = 5;
const C_AMP = 6;
const C_PHASE = 7;
const C_WIDTH = 8;
const C_POS = 9;

const W_SINE = 0;
const W_TRI = 1;
const W_SAW = 2;
const W_SQUARE = 3;
const W_PULSE = 4;
const W_WHITE = 5;
const W_PINK = 6;

const TWO_PI = Math.PI * 2;
const GATE_MS = 5;
const WAVE_XFADE_MS = 5;
const HEADROOM_TAU_MS = 150;

export class GenKernel implements DspKernel {
  readonly latencyFrames = 0;
  #sr = 48000;
  #seed = 1;
  #count = 0;
  #lanes = 2;
  #ampMin = -60;
  #gainMin = -60;
  // Per-component state
  #phase = new Float64Array(0);
  #gate = new Float64Array(0); // 0..1 enable fade
  #wave = new Int32Array(0);
  #prevWave = new Int32Array(0);
  #xfade = new Int32Array(0); // samples remaining in waveform crossfade
  #noise: Prng[] = [];
  #pink: PinkFilter[] = [];
  #laneFrom: Float32Array[] = []; // lane gains at quantum start
  #laneTo: Float32Array[] = []; // lane gains at quantum end
  #scratch = new Float32Array(128);
  /** Per-component effective frequency for this quantum (needed by components that reference it). */
  #freqs: Float32Array[] = [];
  #headroom = 1;
  #gateStep = 1;
  #xfadeLen = 240;
  #hrCoef = 0.99;

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.#seed = ctx.seed >>> 0;
    this.#gateStep = 1 / Math.max(1, (GATE_MS / 1000) * ctx.sampleRate);
    this.#xfadeLen = Math.max(1, Math.round((WAVE_XFADE_MS / 1000) * ctx.sampleRate));
    this.#hrCoef = Math.exp(-ctx.maxFrames / ((HEADROOM_TAU_MS / 1000) * ctx.sampleRate));
    this.#scratch = new Float32Array(ctx.maxFrames);
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    const specs = ctx.layout.specs;
    this.#gainMin = specs[P_GAIN]?.min ?? -60;
    this.#ampMin = specs[G + C_AMP]?.min ?? -60;
    const count = Math.max(0, Math.floor((specs.length - G) / K));
    const oldCount = this.#count;
    const grow = <T extends Float64Array | Int32Array>(old: T, make: (n: number) => T): T => {
      const next = make(count);
      next.set(old.subarray(0, Math.min(oldCount, count)));
      return next;
    };
    this.#phase = grow(this.#phase, (n) => new Float64Array(n));
    this.#gate = grow(this.#gate, (n) => new Float64Array(n));
    this.#wave = grow(this.#wave, (n) => new Int32Array(n));
    this.#prevWave = grow(this.#prevWave, (n) => new Int32Array(n));
    this.#xfade = grow(this.#xfade, (n) => new Int32Array(n));
    for (let c = oldCount; c < count; c++) {
      this.#noise.push(new Prng((this.#seed ^ Math.imul(c + 1, 0x9e3779b9)) >>> 0));
      this.#pink.push(new PinkFilter());
    }
    this.#noise.length = count;
    this.#pink.length = count;
    this.#count = count;
    this.#freqs = [];
    for (let c = 0; c < count; c++) this.#freqs.push(new Float32Array(ctx.maxFrames));
    this.#lanes = ctx.channels;
    this.#laneFrom = [];
    this.#laneTo = [];
    for (let c = 0; c < count; c++) {
      this.#laneFrom.push(new Float32Array(ctx.channels));
      this.#laneTo.push(new Float32Array(ctx.channels));
    }
    this.#lanesPrimed = false;
  }

  #lanesPrimed = false;

  reset(): void {
    this.#phase.fill(0);
    this.#gate.fill(0);
    this.#xfade.fill(0);
    this.#headroom = 1;
    for (let c = 0; c < this.#count; c++) {
      this.#noise[c]!.seed((this.#seed ^ Math.imul(c + 1, 0x9e3779b9)) >>> 0);
      this.#pink[c]!.reset();
    }
    this.#lanesPrimed = false;
  }

  process(block: ProcessBlock): void {
    const out = block.outputs[0];
    if (!out) return;
    const frames = block.frames;
    const lanes = Math.min(out.channels, this.#lanes);
    for (let l = 0; l < out.channels; l++) out.data[l]!.fill(0, 0, frames);
    const p = block.params;
    const sr = this.#sr;
    const nyq = 0.5 * sr;
    const spread = p.value(P_SPREAD);
    const count = this.#count;
    const scratch = this.#scratch;

    // Pass 1: effective frequency of every component, in order, so references (always lower-numbered) are ready.
    const detune = p.value(P_DETUNE);
    for (let c = 0; c < count; c++) {
      const base = G + c * K;
      const ref = (p.value(base + C_REF) | 0) - 1; // 0 = free → −1
      const fineCents = p.value(base + C_FINE) + (count > 1 ? detune * ((2 * c) / (count - 1) - 1) : 0);
      const mul = Math.pow(2, fineCents / 1200);
      const dst = this.#freqs[c]!;
      if (ref >= 0 && ref < c) {
        const src = this.#freqs[ref]!;
        const ratio = p.buffer(base + C_RATIO);
        for (let i = 0; i < frames; i++) dst[i] = src[i]! * ratio[i]! * mul;
      } else {
        const f = p.buffer(base + C_FREQ);
        for (let i = 0; i < frames; i++) dst[i] = f[i]! * mul;
      }
    }

    // Headroom target: total linear amplitude of the components that are (or are becoming) active.
    let ampSum = 0;

    for (let c = 0; c < count; c++) {
      const base = G + c * K;
      const on = p.value(base + C_ON) >= 0.5;
      if (!on && this.#gate[c] === 0) continue;

      // Waveform change → short crossfade.
      const wave = p.value(base + C_WAVE) | 0;
      if (wave !== this.#wave[c]) {
        this.#prevWave[c] = this.#wave[c]!;
        this.#wave[c] = wave;
        this.#xfade[c] = this.#xfadeLen;
      }

      // Lane gains: interpolate from the previous quantum's to this quantum's.
      const pos = p.value(base + C_POS);
      const target = count > 1 ? c / (count - 1) : 0.5;
      const from = this.#laneFrom[c]!;
      const to = this.#laneTo[c]!;
      from.set(to);
      laneGains(pos + (target - pos) * spread, lanes, to);
      if (!this.#lanesPrimed) from.set(to);

      const freq = this.#freqs[c]!;
      const amp = p.buffer(base + C_AMP);
      const phaseOff = p.buffer(base + C_PHASE);
      const width = p.value(base + C_WIDTH);
      let ph = this.#phase[c]!;
      let gate = this.#gate[c]!;
      const gateTarget = on ? 1 : 0;
      const noise = this.#noise[c]!;
      const pink = this.#pink[c]!;
      let xf = this.#xfade[c]!;
      const prevWave = this.#prevWave[c]!;
      let ampPeak = 0;

      for (let i = 0; i < frames; i++) {
        const f = freq[i]!;
        const dt = f / sr;
        ph += dt;
        ph -= Math.floor(ph);
        let t = ph + phaseOff[i]! / 360;
        t -= Math.floor(t);

        let s = this.#sample(wave, t, dt, width, noise, pink);
        if (xf > 0) {
          const m = xf / this.#xfadeLen;
          s = s * (1 - m) + this.#sample(prevWave, t, dt, width, noise, pink) * m;
          xf--;
        }
        // Fade periodic waveforms out approaching Nyquist (no aliased junk at extreme settings).
        if (wave !== W_WHITE && wave !== W_PINK && f > 0.42 * sr) s *= Math.max(0, (0.49 * sr - f) / (0.07 * sr));
        if (f >= nyq) s = 0;

        if (gate !== gateTarget) gate = gateTarget > gate ? Math.min(1, gate + this.#gateStep) : Math.max(0, gate - this.#gateStep);
        const db = amp[i]!;
        const a = db <= this.#ampMin ? 0 : Math.pow(10, db / 20);
        if (a > ampPeak) ampPeak = a;
        scratch[i] = s * a * gate;
      }
      this.#phase[c] = ph;
      this.#gate[c] = gate;
      this.#xfade[c] = xf;
      if (on) ampSum += ampPeak;

      // Distribute to lanes.
      const inv = 1 / frames;
      for (let l = 0; l < lanes; l++) {
        const g0 = from[l]!;
        const g1 = to[l]!;
        if (g0 === 0 && g1 === 0) continue;
        const d = out.data[l]!;
        const step = (g1 - g0) * inv;
        let g = g0;
        for (let i = 0; i < frames; i++) {
          d[i] = d[i]! + scratch[i]! * g;
          g += step;
        }
      }
    }
    this.#lanesPrimed = true;

    // Generator gain × automatic headroom (smoothed per quantum, interpolated per sample).
    const hrOn = p.value(P_HEADROOM) >= 0.5;
    const hrTarget = hrOn && ampSum > 1 ? 1 / ampSum : 1;
    const hr0 = this.#headroom;
    const hr1 = hrTarget < hr0 ? hrTarget : hrTarget + (hr0 - hrTarget) * this.#hrCoef; // instant down, smooth up
    this.#headroom = hr1;
    const hrStep = (hr1 - hr0) / frames;
    for (let l = 0; l < out.channels; l++) {
      const d = out.data[l]!;
      const gainBuf = p.buffer(P_GAIN, l); // per-channel output gain (M6)
      let hr = hr0;
      for (let i = 0; i < frames; i++) {
        const db = gainBuf[i]!;
        const g = db <= this.#gainMin ? 0 : Math.pow(10, db / 20);
        d[i] = d[i]! * g * hr;
        hr += hrStep;
      }
    }
  }

  #sample(wave: number, t: number, dt: number, width: number, noise: Prng, pink: PinkFilter): number {
    switch (wave) {
      case W_SINE:
        return Math.sin(TWO_PI * t);
      case W_TRI:
        return triangleBlamp(t, dt);
      case W_SAW:
        return sawBlep(t, dt);
      case W_SQUARE:
        return pulseBlep(t, dt, 0.5);
      case W_PULSE:
        return pulseBlep(t, dt, width);
      case W_WHITE:
        return noise.bipolar();
      case W_PINK:
        return pink.next(noise.bipolar());
      default:
        return 0;
    }
  }

  serializeState(): JsonValue {
    return {
      phase: Array.from(this.#phase),
      noise: this.#noise.map((n) => n.getState()),
    };
  }

  restoreState(state: JsonValue): void {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return;
    const ph = state['phase'];
    if (Array.isArray(ph)) ph.forEach((v, i) => typeof v === 'number' && i < this.#count && (this.#phase[i] = v - Math.floor(v)));
    const ns = state['noise'];
    if (Array.isArray(ns)) ns.forEach((v, i) => Array.isArray(v) && this.#noise[i]?.setState(v as number[]));
  }
}
