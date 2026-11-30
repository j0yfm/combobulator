/**
 * Peak kernel: per-connection envelope (attack → hold → decay → sustain for
 * gate → release) and per-connection clock. Unipolar 0..1. Stage times use
 * the instance's variation factor, drawn at each trigger.
 */
import type { Seed } from '../../../types/common.ts';
import type { KernelInitContext } from '../../../types/dsp.ts';
import type { ModControlStep, ModInstanceSettings, ModulatorKernel } from '../../../types/modulation.ts';
import { Prng } from '../../../audio/dsp/prng.ts';

const P_ATTACK = 0;
const P_HOLD = 1;
const P_DECAY = 2;
const P_SUSTAIN = 3;
const P_GATE = 4;
const P_RELEASE = 5;
const P_CURVE = 6;
const P_CLOCK = 7;
const P_CLOCK_RATE = 8;
const P_PROB = 9;
const P_JITTER = 10;
const P_VARIATION = 11;
const P_RETRIGGER = 12;

const IDLE = 0;
const ATTACK = 1;
const HOLD = 2;
const DECAY = 3;
const SUSTAIN = 4;
const RELEASE = 5;

export class PeakState {
  prng: Prng;
  stage = IDLE;
  level = 0;
  timer = 0; // seconds in hold / sustain
  clock: number; // 0..1 phase
  nextTick = 1; // phase at which the clock fires (1 ± jitter)
  vary = 1;
  rateScale: number;
  phase: number;
  triggers = 0; // count, for tests and the UI
  constructor(seed: Seed, settings: ModInstanceSettings) {
    this.prng = new Prng(seed);
    this.clock = settings.phase;
    this.phase = settings.phase;
    this.rateScale = settings.rateScale;
  }
}

export class PeakKernel implements ModulatorKernel<PeakState> {
  readonly nativePolarity = 'unipolar' as const;
  #pendingTrigger = false;
  #trigger = false;
  #dt = 128 / 48000;
  #p = new Float64Array(13);

  init(_ctx: KernelInitContext): void {}
  configure(_ctx: KernelInitContext): void {}

  handleCommand(name: string): void {
    if (name === 'trigger') this.#pendingTrigger = true;
  }

  beginStep(step: ModControlStep): void {
    for (let i = 0; i < 13; i++) this.#p[i] = step.params.value(i);
    this.#dt = step.frames / step.sampleRate;
    this.#trigger = this.#pendingTrigger;
    this.#pendingTrigger = false;
  }

  createConnectionState(seed: Seed, lane: number, settings: ModInstanceSettings): PeakState {
    return new PeakState((seed ^ Math.imul(lane + 1, 0x85ebca6b)) >>> 0, settings);
  }
  resetConnectionState(s: PeakState, seed: Seed): void {
    s.prng.seed(seed);
    s.stage = IDLE;
    s.level = 0;
  }
  configureConnection(s: PeakState, settings: ModInstanceSettings): void {
    s.rateScale = settings.rateScale;
    const d = settings.phase - s.phase;
    if (d !== 0) s.clock = (((s.clock + d) % 1) + 1) % 1;
    s.phase = settings.phase;
  }

  #fire(s: PeakState): void {
    const v = this.#p[P_VARIATION]!;
    s.vary = v > 0 ? 1 + 0.5 * v * s.prng.bipolar() : 1;
    if ((this.#p[P_RETRIGGER]! | 0) === 0) s.level = 0;
    s.stage = ATTACK;
    s.timer = 0;
    s.triggers++;
  }

  tickConnection(s: PeakState, _step: ModControlStep): number {
    const p = this.#p;
    const dt = this.#dt;
    if (this.#trigger) this.#fire(s);
    if (p[P_CLOCK]! >= 0.5) {
      s.clock += p[P_CLOCK_RATE]! * s.rateScale * dt;
      if (s.clock >= s.nextTick) {
        s.clock -= s.nextTick;
        if (s.clock > 1) s.clock = 0;
        const j = p[P_JITTER]!;
        s.nextTick = j > 0 ? 1 + 0.9 * j * s.prng.bipolar() : 1;
        if (s.prng.next() < p[P_PROB]!) this.#fire(s);
      }
    }
    const k = s.vary;
    const sec = (ms: number) => Math.max(1e-5, (ms / 1000) * k);
    switch (s.stage) {
      case ATTACK:
        s.level += dt / sec(p[P_ATTACK]!);
        if (s.level >= 1) {
          s.level = 1;
          s.stage = HOLD;
          s.timer = 0;
        }
        break;
      case HOLD:
        s.timer += dt;
        if (s.timer >= sec(p[P_HOLD]!) - 1e-9 || p[P_HOLD]! <= 0) s.stage = DECAY;
        break;
      case DECAY: {
        const sus = p[P_SUSTAIN]!;
        s.level -= ((1 - sus) * dt) / sec(p[P_DECAY]!) + (1 - sus === 0 ? 1 : 0);
        if (s.level <= sus) {
          s.level = sus;
          s.stage = SUSTAIN;
          s.timer = 0;
        }
        break;
      }
      case SUSTAIN:
        s.timer += dt;
        if (s.timer >= sec(p[P_GATE]!)) s.stage = RELEASE;
        break;
      case RELEASE:
        s.level -= dt / sec(p[P_RELEASE]!);
        if (s.level <= 0) {
          s.level = 0;
          s.stage = IDLE;
        }
        break;
    }
    const c = p[P_CURVE]!;
    return c === 0 ? s.level : Math.pow(s.level, Math.pow(2, 2 * c));
  }

  serializeConnectionState(s: PeakState) {
    return { prng: s.prng.getState(), stage: s.stage, level: s.level, clock: s.clock };
  }
}
