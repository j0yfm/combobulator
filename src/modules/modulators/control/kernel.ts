/**
 * Control kernel. The macro is shared source state (one smoother per source,
 * computed once per step); instances carry nothing of their own because all
 * per-destination shaping happens on the connections in the modulation runtime.
 */
import type { Seed } from '../../../types/common.ts';
import type { KernelInitContext } from '../../../types/dsp.ts';
import type { ModControlStep, ModPolarity, ModulatorKernel } from '../../../types/modulation.ts';
import { controlMap } from './map.ts';

const P_VALUE = 0;
const P_MIN = 1;
const P_MAX = 2;
const P_CURVE = 3;
const P_GLIDE = 4;
const P_MAPPING = 5;
const P_POLARITY = 6;
const P_OFFSET = 7;

export class ControlKernel implements ModulatorKernel<{ lane: number }> {
  #polarity: ModPolarity = 'unipolar';
  #y = -1;
  #out = 0;

  get nativePolarity(): ModPolarity {
    return this.#polarity;
  }

  init(_ctx: KernelInitContext): void {}
  configure(_ctx: KernelInitContext): void {}

  beginStep(step: ModControlStep): void {
    const p = step.params;
    const target = p.value(P_VALUE);
    const ms = p.value(P_GLIDE);
    if (this.#y < 0 || ms <= 0) this.#y = target;
    else {
      const a = Math.exp(-(step.frames / step.sampleRate) / (ms / 1000));
      this.#y = target + (this.#y - target) * a;
    }
    const m = controlMap(p.value(P_MAPPING) | 0, p.value(P_CURVE), this.#y);
    const lo = p.value(P_MIN);
    const hi = p.value(P_MAX);
    let v = lo + (hi - lo) * m;
    this.#polarity = (p.value(P_POLARITY) | 0) === 1 ? 'bipolar' : 'unipolar';
    if (this.#polarity === 'bipolar') v = 2 * v - 1;
    v += p.value(P_OFFSET);
    const floor = this.#polarity === 'bipolar' ? -1 : 0;
    this.#out = v < floor ? floor : v > 1 ? 1 : v;
  }

  createConnectionState(_seed: Seed, lane: number): { lane: number } {
    return { lane };
  }
  resetConnectionState(): void {}

  tickConnection(): number {
    return this.#out;
  }
}
