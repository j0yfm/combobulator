/**
 * Agitation kernel (DSP_NOTES §10). Shared parameters are read once per step;
 * each connection instance owns its PRNG, value, targets, filter states,
 * burst/hold state and rate walk. Evaluated once per render quantum
 * (control rate); the runtime interpolates for audio-rate destinations.
 * Output is bipolar −1..1: trajectory → Shape → Range → × Amplitude.
 *
 * Seeding: each instance's stream is seeded from hash(Seed parameter,
 * connection seed), so with a fixed Seed every destination's trajectory is
 * reproducible (and still distinct from the others). Seed 0 = free: fresh
 * entropy at every start. Changing Seed, or the 'restart' command, restarts
 * every instance (and the preview) from its seed.
 */
import type { Seed } from '../../../types/common.ts';
import type { KernelInitContext } from '../../../types/dsp.ts';
import type { ModControlStep, ModInstanceSettings, ModulatorKernel } from '../../../types/modulation.ts';
import { Prng } from '../../../audio/dsp/prng.ts';

const P_MODE = 0;
const P_RATE = 1;
const P_DEPTH = 2;
const P_SMOOTH = 3;
const P_VAR = 4;
const P_DIST = 5;
const P_BIAS = 6;
const P_RANDOMNESS = 7;
const P_RANGE = 8;
const P_SEED = 9;

/** Mix a source seed with an instance's base seed (both u32). */
export function instanceSeed(sourceSeed: number, base: number): number {
  let h = (Math.imul(sourceSeed ^ 0x9e3779b9, 0x85ebca6b) ^ base) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const M_WANDER = 0;
const M_WALK = 1;
const M_GLIDE = 2;
const M_NOISE = 3;
const M_DRIFT = 4;
const M_INTERMITTENT = 5;
const M_AGITATE = 6;
const M_PULSE_RATE = 7;

export class AgitationState {
  prng: Prng;
  base: number; // the connection's own seed (mixed with the Seed parameter)
  gen = -1; // restart generation this instance was seeded for
  x = 0; // raw trajectory
  y = 0; // smoothed output
  from = 0;
  to = 0;
  t = 1; // glide progress 0..1
  dur = 1; // glide interval (s)
  ou = new Float64Array(4);
  lp = 0;
  bursting = false;
  left = 0; // burst or hold time left (s)
  rw = 0; // pulse-rate: rate walk in octaves
  phase: number;
  rateScale: number;
  constructor(seed: Seed, settings: ModInstanceSettings) {
    this.base = seed >>> 0;
    this.prng = new Prng(seed);
    this.phase = settings.phase;
    this.rateScale = settings.rateScale;
    this.t = settings.phase; // glide starts part-way into its first interval
  }
}

function clamp1(x: number): number {
  return x < -1 ? -1 : x > 1 ? 1 : x;
}

/** Reflect into [−1, 1]. */
function reflect(x: number): number {
  for (let k = 0; k < 4 && (x > 1 || x < -1); k++) x = x > 1 ? 2 - x : -2 - x;
  return clamp1(x);
}

export class AgitationKernel implements ModulatorKernel<AgitationState> {
  readonly nativePolarity = 'bipolar' as const;
  #mode = 0;
  #rate = 0.5;
  #depth = 1;
  #smooth = 0.5;
  #var = 0.3;
  #dist = 0;
  #bias = 0;
  #randomness = 1;
  #range = 0;
  #seed = 1;
  #gen = 0;
  #dt = 128 / 48000;

  init(_ctx: KernelInitContext): void {}
  configure(_ctx: KernelInitContext): void {}

  beginStep(step: ModControlStep): void {
    const p = step.params;
    this.#mode = p.value(P_MODE) | 0;
    this.#rate = p.value(P_RATE);
    this.#depth = p.value(P_DEPTH);
    this.#smooth = p.value(P_SMOOTH);
    this.#var = p.value(P_VAR);
    this.#dist = p.value(P_DIST) | 0;
    this.#bias = p.value(P_BIAS);
    this.#randomness = p.value(P_RANDOMNESS);
    this.#range = p.value(P_RANGE) | 0;
    const seed = p.value(P_SEED) | 0;
    if (seed !== this.#seed) {
      this.#seed = seed;
      this.#gen++; // every instance restarts from its new seed
    }
    this.#dt = step.frames / step.sampleRate;
  }

  handleCommand(name: string): void {
    if (name === 'restart') this.#gen++;
  }

  /** (Re)start an instance from its seed for the current generation. */
  #seedInstance(s: AgitationState): void {
    s.gen = this.#gen;
    const seed = this.#seed === 0 ? (Math.random() * 4294967296) >>> 0 : instanceSeed(this.#seed, s.base);
    s.prng.seed(seed);
    s.x = s.y = s.from = s.lp = s.rw = 0;
    s.ou.fill(0);
    s.bursting = false;
    s.left = 0;
    s.t = s.phase;
    s.dur = 1 / Math.max(1e-4, this.#rate * s.rateScale);
    s.to = this.#draw(s);
  }

  createConnectionState(seed: Seed, lane: number, settings: ModInstanceSettings): AgitationState {
    const s = new AgitationState((seed + Math.imul(lane, 0x9e3779b9)) >>> 0, settings);
    this.#seedInstance(s);
    return s;
  }

  resetConnectionState(state: AgitationState, seed: Seed): void {
    state.base = seed >>> 0;
    this.#seedInstance(state);
  }

  configureConnection(state: AgitationState, settings: ModInstanceSettings): void {
    state.rateScale = settings.rateScale;
    // A phase change shifts this instance's glide position by the difference (live, no reset).
    const d = settings.phase - state.phase;
    if (d !== 0) state.t = (((state.t + d) % 1) + 1) % 1;
    state.phase = settings.phase;
  }

  /** A random value in −1..1 shaped by distribution and bias. */
  #draw(s: AgitationState): number {
    const r = s.prng;
    let v: number;
    switch (this.#dist) {
      case 1: // gaussian (Irwin–Hall, 4 terms), sd ≈ 0.4
        v = ((r.next() + r.next() + r.next() + r.next() - 2) / 2) * 1.4;
        break;
      case 2: // bimodal: two humps near ±0.6
        v = (r.next() < 0.5 ? -1 : 1) * (0.6 + 0.25 * r.bipolar());
        break;
      case 3: // heavy-tailed (Cauchy, folded into range)
        v = Math.tan(Math.PI * 0.45 * r.bipolar()) * 0.15;
        break;
      default:
        v = r.bipolar();
    }
    return clamp1(v);
  }

  /** A new value relative to `cur`: Randomness 1 = independent draw, lower = a correlated step toward it. */
  #next(s: AgitationState, cur: number): number {
    const d = this.#draw(s);
    return cur + (d - cur) * this.#randomness;
  }

  #gauss(s: AgitationState): number {
    const r = s.prng;
    return (r.next() + r.next() + r.next() + r.next() - 2) * 1.732; // sd ≈ 1
  }

  /** Ornstein–Uhlenbeck step with reversion rate θ (1/s) and stationary sd ≈ 0.45. */
  #ou(x: number, theta: number, s: AgitationState): number {
    const dt = this.#dt;
    const sigma = 0.45 * Math.sqrt(2 * theta) * (0.15 + 0.85 * this.#randomness);
    return x - theta * x * dt + sigma * Math.sqrt(dt) * this.#gauss(s);
  }

  #glide(s: AgitationState, rate: number): number {
    s.t += this.#dt / s.dur;
    if (s.t >= 1) {
      s.from = s.to;
      s.to = this.#next(s, s.to);
      s.t = Math.min(1, s.t - 1);
      const jitter = 1 + this.#var * s.prng.bipolar() * 0.9;
      s.dur = Math.max(this.#dt, jitter / Math.max(1e-4, rate));
    }
    const t = s.t;
    const eased = t * t * (3 - 2 * t);
    const e = t + (eased - t) * this.#smooth;
    return s.from + (s.to - s.from) * e;
  }

  tickConnection(s: AgitationState, _step: ModControlStep): number {
    if (s.gen !== this.#gen) this.#seedInstance(s);
    const dt = this.#dt;
    let rate = this.#rate * s.rateScale;
    const twoPi = 2 * Math.PI;
    let x: number;
    let postSmooth = true;
    switch (this.#mode) {
      case M_WANDER:
        x = s.x = this.#ou(s.x, twoPi * rate, s);
        break;
      case M_WALK:
        x = s.x = reflect(s.x + Math.sqrt(rate * dt) * 0.6 * (0.15 + 0.85 * this.#randomness) * this.#gauss(s));
        break;
      case M_GLIDE:
        x = s.x = this.#glide(s, rate);
        postSmooth = false;
        break;
      case M_NOISE: {
        // White draws through a one-pole at `rate`, gain-normalised to sd ≈ 0.45.
        const a = Math.exp(-twoPi * rate * dt);
        s.lp = a * s.lp + (1 - a) * this.#next(s, s.lp);
        x = s.x = clamp1(s.lp * Math.sqrt((1 + a) / Math.max(1e-6, 1 - a)) * 0.78);
        postSmooth = false;
        break;
      }
      case M_DRIFT: {
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          s.ou[k] = this.#ou(s.ou[k]!, (twoPi * rate) / (1 << (2 * k)), s);
          sum += s.ou[k]! / (k + 1);
        }
        x = s.x = sum / 1.4;
        break;
      }
      case M_INTERMITTENT: {
        s.left -= dt;
        if (s.left <= 0) {
          s.bursting = !s.bursting;
          const len = (0.25 + 0.75 * s.prng.next() * (0.5 + this.#var)) / Math.max(1e-4, rate);
          s.left = s.bursting ? len : len * (1 + 2 * this.#var * s.prng.next());
        }
        if (s.bursting) s.x = this.#ou(s.x, twoPi * rate * 4, s);
        x = s.x;
        break;
      }
      case M_AGITATE: {
        if (s.prng.next() < rate * dt * 4) s.x += this.#draw(s) * (0.5 + this.#var) * (0.25 + 0.75 * this.#randomness);
        s.x *= Math.exp(-dt * rate * 8 * (1.2 - this.#smooth));
        s.x += 0.05 * this.#gauss(s) * Math.sqrt(dt * rate);
        x = s.x = reflect(s.x);
        postSmooth = false;
        break;
      }
      case M_PULSE_RATE: {
        s.rw = Math.max(-2, Math.min(2, s.rw + this.#var * 1.5 * Math.sqrt(dt * rate) * this.#gauss(s)));
        rate *= Math.pow(2, s.rw);
        x = s.x = this.#glide(s, rate);
        postSmooth = false;
        break;
      }
      default:
        x = 0;
    }
    x = clamp1(x);
    if (postSmooth && this.#smooth > 0) {
      const tau = (this.#smooth * this.#smooth * 0.5) / Math.max(1e-4, rate);
      const a = Math.exp(-dt / Math.max(1e-5, tau));
      s.y = a * s.y + (1 - a) * x;
    } else s.y = x;
    let y = s.y;
    if (this.#bias !== 0) {
      const k = Math.pow(2, -2 * this.#bias); // Shape > 0: exponent < 1 → toward the extremes
      y = y < 0 ? -Math.pow(-y, k) : Math.pow(y, k);
    }
    if (this.#range === 1) y = (y + 1) * 0.5;
    else if (this.#range === 2) y = -(y + 1) * 0.5;
    return y * this.#depth;
  }

  serializeConnectionState(s: AgitationState) {
    return { prng: s.prng.getState(), x: s.x, y: s.y, from: s.from, to: s.to, t: s.t, dur: s.dur };
  }
}
