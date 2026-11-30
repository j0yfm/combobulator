/**
 * Discrete multichannel model (Governing Spec §11, Module Reference §1.4, §17).
 *
 * Channels are numbered lanes 0..N−1 with no implied speaker layout. A patch
 * has one engine bus width N (1–32). Every module port defaults to N lanes.
 * Mapping happens only where widths differ: at an explicitly narrower port, at
 * hardware input and output, and in recording. Each of those boundaries uses an
 * explicit ChannelMap, so no channel is ever dropped silently.
 */

/** 32 is the per-AudioNode channel limit in Chromium. The hardware output may be narrower. */
export const MAX_ENGINE_CHANNELS = 32;

export type ChannelPreset = 1 | 2 | 4 | 6 | 8 | 16 | 24 | 32;

export type ChannelCountSupport =
  | { kind: 'any' } // works on any lane count up to the engine width
  | { kind: 'fixed'; count: number } // sidechain-style mono port, for example
  | { kind: 'range'; min: number; max: number };

/** How a narrower signal is widened. */
export type ExpansionRule =
  | 'duplicate' // lane i ← source lane (i mod M)
  | 'distribute' // source lanes spaced evenly across the wider bus, others silent
  | 'direct'; // source lane i → dest lane i, extra dest lanes silent (every source lane still arrives)

/** How a wider signal is narrowed. */
export type ReductionRule =
  | 'fold' // dest lane j ← Σ source lanes i where i mod M = j, × 1/√k for k folded lanes
  | 'average' // dest lane j ← mean of the folded lanes
  | 'sum'; // dest lane j ← plain sum (caller must manage level)

/**
 * An explicit routing matrix overrides the rules. gains[dest][src] is a linear
 * gain; sparse entries are allowed.
 */
export interface ChannelMatrix {
  sourceChannels: number;
  destChannels: number;
  gains: Array<Array<number>>;
}

export type ChannelMapSpec =
  | { kind: 'auto'; expansion: ExpansionRule; reduction: ReductionRule }
  | { kind: 'matrix'; matrix: ChannelMatrix };

/** Per-module channel declaration (Module Reference §1.4). */
export interface ChannelBehavior {
  input: ChannelCountSupport;
  output: ChannelCountSupport;
  /**
   * per-lane       the kernel runs an independent processing lane per channel
   *                (Comb, Time, Pitch, Band). Parameters may vary per lane.
   * multichannel   the kernel deliberately mixes across lanes (Gen voice
   *                distribution, Gain balance, Time cross-channel taps).
   */
  processing: 'per-lane' | 'multichannel';
  defaultExpansion: ExpansionRule;
  defaultReduction: ReductionRule;
  /**
   * Distribution of internal voices (Gen components, Time taps, Comb lines)
   * across lanes. A module that supports spread exposes a channel-distribution
   * parameter group.
   */
  supportsSpread: boolean;
}

/** Fixed, colour-blind-safe palette indices for channel identification in the UI. */
export type ChannelColorIndex = number;
