import type { DspKernel, KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
import type { JsonValue } from '../../../types/common.ts';
import { Prng } from '../../../audio/dsp/prng.ts';

const P_WAVE = 0;
const P_FREQ = 1;
const P_LEVEL = 2;
const XFADE_MS = 5;
const TWO_PI = Math.PI * 2;

export class TestSignalKernel implements DspKernel {
  readonly latencyFrames = 0;
  #sampleRate = 48000;
  #phase = 0;
  #levelMin = -60;
  #noise: Prng[] = [];
  #seed = 1;
  #wave = 0;
  #prevWave = 0;
  #xfadeLeft = 0;
  #xfadeLen = 240;

  init(ctx: KernelInitContext): void {
    this.#sampleRate = ctx.sampleRate;
    this.#seed = ctx.seed;
    this.#levelMin = ctx.layout.specs[P_LEVEL]?.min ?? -60;
    this.#xfadeLen = Math.max(1, Math.round((XFADE_MS / 1000) * ctx.sampleRate));
    this.configure(ctx);
  }

  configure(ctx: KernelInitContext): void {
    this.#noise = [];
    for (let c = 0; c < ctx.channels; c++) this.#noise.push(new Prng((this.#seed + c * 0x9e3779b9) >>> 0));
  }

  reset(): void {
    this.#phase = 0;
    this.#xfadeLeft = 0;
    this.#noise.forEach((p, c) => p.seed((this.#seed + c * 0x9e3779b9) >>> 0));
  }

  process(block: ProcessBlock): void {
    const out = block.outputs[0];
    if (!out) return;
    const frames = block.frames;
    const p = block.params;
    const wave = p.value(P_WAVE) | 0;
    if (wave !== this.#wave) {
      this.#prevWave = this.#wave;
      this.#wave = wave;
      this.#xfadeLeft = this.#xfadeLen;
    }
    const freq = p.buffer(P_FREQ);
    const level = p.buffer(P_LEVEL);
    const lanes = out.channels;
    const inc = 1 / this.#sampleRate;
    const levelMin = this.#levelMin;

    for (let i = 0; i < frames; i++) {
      const db = level[i]!;
      const g = db <= levelMin ? 0 : Math.pow(10, db / 20);
      let ph = this.#phase + freq[i]! * inc;
      ph -= Math.floor(ph);
      this.#phase = ph;
      const sine = Math.sin(TWO_PI * ph);

      let mixNew = 1;
      if (this.#xfadeLeft > 0) {
        mixNew = 1 - this.#xfadeLeft / this.#xfadeLen;
        this.#xfadeLeft--;
      }
      for (let c = 0; c < lanes; c++) {
        const noise = this.#noise[c] ? this.#noise[c]!.bipolar() : 0;
        const cur = this.#wave === 0 ? sine : noise;
        let s = cur;
        if (mixNew < 1) {
          const prev = this.#prevWave === 0 ? sine : noise;
          s = prev * (1 - mixNew) + cur * mixNew;
        }
        out.data[c]![i] = s * g;
      }
    }
  }

  serializeState(): JsonValue {
    return { phase: this.#phase };
  }

  restoreState(state: JsonValue): void {
    if (state && typeof state === 'object' && !Array.isArray(state) && typeof state['phase'] === 'number') {
      this.#phase = state['phase'] - Math.floor(state['phase']);
    }
  }
}
