/**
 * Control kernel. The macro value is shared source state (one smoother per
 * source, computed once per step); connections only carry their phase-less
 * instance (all per-destination shaping happens in the modulation runtime).
 */
import type { Seed } from '../../../types/common.ts';
import type { KernelInitContext } from '../../../types/dsp.ts';
import type { ModControlStep, ModulatorKernel } from '../../../types/modulation.ts';

const P_VALUE = 0;
const P_MIN = 1;
const P_MAX = 2;
const P_CURVE = 3;
const P_GLIDE = 4;

export class ControlKernel implements ModulatorKernel<{ lane: number }> {
  readonly nativePolarity = 'unipolar' as const;
  #y = -1;
  #out = 0;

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
    const lo = p.value(P_MIN);
    const hi = p.value(P_MAX);
    let v = lo + (hi - lo) * this.#y;
    const c = p.value(P_CURVE);
    if (c !== 0) v = Math.pow(Math.max(0, Math.min(1, v)), Math.pow(2, 2 * c));
    this.#out = v;
  }

  createConnectionState(_seed: Seed, lane: number): { lane: number } {
    return { lane };
  }
  resetConnectionState(): void {}

  tickConnection(): number {
    return this.#out;
  }
}
