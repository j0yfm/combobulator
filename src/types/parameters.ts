/**
 * Shared parameter schema (Module Reference §1.1–1.3).
 *
 * Three values per parameter are kept separate throughout the system:
 *
 *   nominal    set by the user, a snapshot, a morph or randomisation. Stored in the patch.
 *   modulated  nominal combined with every modulation contribution in the
 *              parameter's modulation domain, then range-limited. Computed in the audio thread.
 *   effective  modulated value after the parameter's smoothing. This is what the DSP reads.
 *
 * The main thread owns nominal values. The audio thread owns modulated and
 * effective values and reports them back, throttled, for visualisation only.
 */
import type { ParamId } from './common.ts';

export type ParamType =
  | 'continuous' // real-valued physical quantity
  | 'integer' // whole numbers (tap count, FFT size index)
  | 'boolean'
  | 'enum' // one of a fixed list of options (waveform, window)
  | 'trigger' // momentary event; no stored value, never morphed or serialised
  | 'normalized'; // unitless 0..1 control (macro value, shape)

/**
 * Mapping between the normalised position n ∈ [0,1] and the physical value p.
 *   linear   p = min + n·(max − min)
 *   log      p = min·(max/min)^n                    (min, max > 0)
 *   power    p = min + nᵏ·(max − min)               (k = curve, for skewed linear ranges)
 *   decibel  physical value is stored in dB, linear in n, with min treated as −∞ (silence)
 *   stepped  integer or enum: p = round(min + n·(max − min))
 */
export type ParamMapping =
  | { kind: 'linear' }
  | { kind: 'log' }
  | { kind: 'power'; curve: number }
  | { kind: 'decibel'; silenceBelowMin: boolean }
  | { kind: 'stepped' };

/**
 * The domain in which modulation contributions are summed for this parameter
 * (Module Reference §1.3: frequency is not modulated in raw Hz, gain not in raw amplitude).
 *   normalized  contribution adds to the normalised position n
 *   octaves     contribution adds to log2(p); span is in octaves (frequency, rate, time, ratio)
 *   decibels    contribution adds to the dB value; span is in dB
 *   physical    contribution adds in physical units (pan, phase); span is in those units
 *   stepped     summed in the normalised domain, then quantised to the nearest step
 */
export type ModDomain = 'normalized' | 'octaves' | 'decibels' | 'physical' | 'stepped';

/** What happens when the modulated value leaves [min, max]. */
export type RangePolicy = 'clamp' | 'wrap' | 'fold';

export type SmoothingKind =
  | 'none' // discrete or instantaneous controls (enum, boolean, trigger)
  | 'linear' // fixed-time linear ramp: gain, pan, mix
  | 'exponential' // one-pole in the parameter's modulation domain: frequency, cutoff, rate
  | 'slew'; // rate-limited in physical units per second: delay time (avoids pitch jumps)

export interface ParamSmoothing {
  kind: SmoothingKind;
  /** Ramp time or one-pole time constant in ms; for 'slew', the maximum change per second in physical units. */
  amount: number;
}

/**
 * Evaluation rate.
 *   control  one modulated value per render quantum (128 frames); the kernel
 *            reads a scalar that is already smoothed.
 *   audio    the kernel reads a per-sample buffer. Control-rate sources are
 *            interpolated into it; audio-rate sources write it directly.
 */
export type ParamRate = 'control' | 'audio';

export type ParamUnit =
  | '' | 'Hz' | 'kHz' | 'ms' | 's' | 'dB' | '%' | 'st' | 'ct' | 'ratio' | 'x' | 'deg' | 'oct' | 'samples' | 'bins';

export interface ParamRandomization {
  /** Excluded from randomisation by default (output gain, for example). */
  enabled: boolean;
  /** Sub-range of [min, max] that randomisation may choose from (physical units). */
  min?: number;
  max?: number;
  /** Maximum distance from the current value as a fraction of the normalised range, scaled by intensity. */
  maxDeviation?: number;
  /** Values (enum indices) never chosen. */
  exclude?: number[];
}

/**
 * How the morph engine interpolates this parameter (Module Reference §15.3).
 * 'mapped' interpolates in the normalised domain, so log parameters move
 * logarithmically and dB parameters move in dB.
 */
export type MorphBehavior = 'mapped' | 'step-at-start' | 'step-at-midpoint' | 'step-at-end';

export type ParamSerialization = 'value' | 'none';

/**
 * Static description of one parameter. Pure data: shared by UI, patch format,
 * modulation engine and DSP kernel. Kernels address parameters by their index
 * in the module's resolved parameter list (see ParamLayout) for speed.
 */
export interface ParamSpec {
  id: ParamId;
  label: string;
  shortLabel?: string;
  description?: string;
  /** UI grouping such as "component 3" or "feedback". */
  group?: string;
  type: ParamType;
  unit: ParamUnit;
  min: number;
  max: number;
  default: number;
  mapping: ParamMapping;
  /** Display strings for enum values, indexed from min. */
  options?: string[];
  displayPrecision: number;
  /** Optional named formatter, e.g. 'hz-or-khz' or 'db-with-inf'. */
  display?: string;
  smoothing: ParamSmoothing;
  rate: ParamRate;
  modulation: {
    eligible: boolean;
    domain: ModDomain;
    /** Contribution at amount = 1 in domain units (for example 4 octaves or 24 dB). */
    span: number;
    range: RangePolicy;
  };
  /**
   * The parameter can take a different value per channel lane: per-lane
   * modulation states and spread distribution (Module Reference §17.4).
   */
  channelVariant: boolean;
  randomization: ParamRandomization;
  morph: MorphBehavior;
  serialization: ParamSerialization;
}

/** Nominal values as stored in a patch: physical units keyed by parameter ID. */
export type ParamValues = Record<ParamId, number>;

/**
 * The resolved, ordered parameter list for one module instance under its
 * current configuration. Gen's parameter list depends on its component count,
 * so the layout is resolved per instance, not per type.
 */
export interface ParamLayout {
  specs: readonly ParamSpec[];
  indexOf: Readonly<Record<ParamId, number>>;
}

/**
 * Read access to effective values inside a DSP kernel. Implementations are
 * preallocated by the runtime; calls never allocate.
 */
export interface ParamReader {
  /** Effective value of a control-rate parameter for this quantum (lane 0 if channel-variant). */
  value(index: number): number;
  /** Effective value for a specific channel lane of a channel-variant parameter. */
  laneValue(index: number, lane: number): number;
  /** True when parameter `index` currently differs per channel (M6). Optional for test readers. */
  isLaneActive?(index: number): boolean;
  /** Per-sample effective values for an audio-rate parameter (length = frames). */
  buffer(index: number, lane?: number): Float32Array;
  /** True if the value differs from the previous quantum, so kernels can skip coefficient recomputation. */
  changed(index: number): boolean;
}
