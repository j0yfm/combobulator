/**
 * Peak kernel: per-connection envelope (attack → hold → decay → sustain for
 * gate → release) and per-connection clock. Unipolar 0..1. Stage times use
 * the instance's variation factor, drawn at each trigger.
 */
import type { Seed } from '../../../types/common.ts';
import type { KernelInitContext, ProcessBlock } from '../../../types/dsp.ts';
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
const P_LEVEL = 13;
const P_SENS = 14;
const P_HOLDOFF = 15;
const P_TRIG_IN = 16;
const P_AUDIO = 17;
const NP = 18;

const FOLLOW_RELEASE_MS = 25;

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
  relFrom = 0; // level when the release began (Release = time from there to zero)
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
  // Shared events collected since the last step (delivered to every instance at the next step).
  #pendingManual = false;
  #pendingEvent = false;
  #manual = false;
  #event = false;
  #dt = 128 / 48000;
  #sr = 48000;
  #p = new Float64Array(NP);
  // Audio trigger analysis (sidechain)
  #env = 0;
  #envRel = 0.999;
  #armed = true;
  #burstPeak = 0; // loudest level since the last trigger (relative re-arming)
  #rearmLevel = 0; // after a relative re-arm, a new onset must rise 6 dB above this
  #sinceTrig = 1e9; // samples since the last audio trigger
  #thr = 0.0316;
  #holdoff = 3840;
  #audioOn = true;
  // Trig-in (modulation) edge detection
  #trigInHigh = false;
  triggerCount = 0;

  init(ctx: KernelInitContext): void {
    this.#sr = ctx.sampleRate;
    this.#envRel = Math.exp(-1 / ((FOLLOW_RELEASE_MS / 1000) * ctx.sampleRate));
  }
  configure(_ctx: KernelInitContext): void {}

  handleCommand(name: string): void {
    if (name === 'trigger') this.#pendingManual = true;
  }

  handleModuleEvent(): void {
    this.#pendingEvent = true;
  }

  /**
   * Envelope follower (instant attack, 25 ms release) → threshold, with hold-off.
   * Re-arms once the level has fallen 6 dB below the threshold, or 12 dB below
   * the burst's peak; in that second case the next onset must rise 6 dB above
   * the re-arm level. Close successive hits retrigger; a decaying tail doesn't.
   */
  processSidechain(block: ProcessBlock): void {
    const inp = block.inputs[0];
    if (!inp || !this.#audioOn) return;
    const n = block.frames;
    let env = this.#env;
    const rel = this.#envRel;
    const thr = this.#thr;
    for (let i = 0; i < n; i++) {
      let a = 0;
      for (let c = 0; c < inp.channels; c++) {
        const x = inp.data[c]![i]!;
        const ax = x < 0 ? -x : x;
        if (ax > a) a = ax;
      }
      env = a > env ? a : env * rel;
      this.#sinceTrig++;
      if (this.#armed) {
        if (env >= thr && env >= this.#rearmLevel && this.#sinceTrig >= this.#holdoff) {
          this.#pendingEvent = true;
          this.#armed = false;
          this.#sinceTrig = 0;
          this.#burstPeak = env;
        }
      } else {
        if (env > this.#burstPeak) this.#burstPeak = env;
        if (env < thr * 0.5) {
          this.#armed = true;
          this.#rearmLevel = 0;
        } else if (env < this.#burstPeak * 0.25) {
          this.#armed = true;
          this.#rearmLevel = env * 2; // a new onset has to rise 6 dB from here
        }
      }
    }
    this.#env = env < 1e-9 ? 0 : env;
  }

  beginStep(step: ModControlStep): void {
    for (let i = 0; i < NP; i++) this.#p[i] = step.params.value(i);
    this.#dt = step.frames / step.sampleRate;
    this.#thr = Math.pow(10, (-60 * this.#p[P_SENS]!) / 20);
    this.#holdoff = (this.#p[P_HOLDOFF]! / 1000) * this.#sr;
    this.#audioOn = this.#p[P_AUDIO]! >= 0.5;
    // Trig in: rising through 0.5 (hysteresis 0.4 / 0.6) is an event.
    const ti = this.#p[P_TRIG_IN]!;
    if (!this.#trigInHigh && ti >= 0.6) {
      this.#trigInHigh = true;
      this.#pendingEvent = true;
    } else if (this.#trigInHigh && ti <= 0.4) this.#trigInHigh = false;
    this.#manual = this.#pendingManual;
    this.#event = this.#pendingEvent;
    if (this.#manual || this.#event) this.triggerCount++;
    this.#pendingManual = false;
    this.#pendingEvent = false;
  }

  sourceStats(out: Float32Array): void {
    out[0] = this.#env;
    out[1] = this.#thr;
    out[2] = this.triggerCount;
    out[3] = this.#audioOn ? 1 : 0;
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
    const mode = this.#p[P_RETRIGGER]! | 0;
    if (mode === 2 && s.stage !== IDLE) return; // ignore while active
    const v = this.#p[P_VARIATION]!;
    s.vary = v > 0 ? 1 + 0.5 * v * s.prng.bipolar() : 1;
    if (mode === 0) s.level = 0;
    s.stage = ATTACK;
    s.timer = 0;
    s.triggers++;
  }

  tickConnection(s: PeakState, _step: ModControlStep): number {
    const p = this.#p;
    const dt = this.#dt;
    if (this.#manual) this.#fire(s);
    else if (this.#event && s.prng.next() < p[P_PROB]!) this.#fire(s);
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
        if (s.timer >= sec(p[P_GATE]!)) {
          s.stage = RELEASE;
          s.relFrom = s.level;
        }
        break;
      case RELEASE:
        s.level -= (Math.max(s.relFrom, 1e-3) * dt) / sec(p[P_RELEASE]!);
        if (s.level <= 0) {
          s.level = 0;
          s.stage = IDLE;
        }
        break;
    }
    const c = p[P_CURVE]!;
    const shaped = c === 0 ? s.level : Math.pow(s.level, Math.pow(2, 2 * c));
    return shaped * p[P_LEVEL]!;
  }

  serializeConnectionState(s: PeakState) {
    return { prng: s.prng.getState(), stage: s.stage, level: s.level, clock: s.clock };
  }
}
