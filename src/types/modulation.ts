/**
 * Polyadic modulation (Governing Spec §8; Module Reference §10–13).
 *
 * Core rule: a modulation source owns shared source parameters (rate,
 * smoothness, mode and so on), and every connection owns its own instance state
 * (phase, random generator, trajectory, smoothing, mapping). Changing a source
 * parameter affects every instance; the instances never share a trajectory.
 * The runtime allocates one ConnectionState per connection, or one per lane
 * for per-channel connections, when a plan is applied.
 *
 * Modulators are modules (category 'modulator'). They take part in the audio
 * graph only through optional sidechain inputs, such as Peak's audio trigger
 * input. Their outputs feed the modulation graph only.
 */
import type { ModConnectionId, ModuleId, ParamId, Seed, JsonValue } from './common.ts';
import type { EventReader } from './events.ts';
import type { KernelInitContext, ProcessBlock } from './dsp.ts';
import type { ParamReader } from './parameters.ts';

export type ModPolarity = 'bipolar' | 'unipolar';

/**
 * relative  adds to the destination's nominal value in its modulation domain (default)
 * absolute  the connection maps its source onto [rangeMin, rangeMax] of the
 *           destination's normalised range and replaces the nominal value;
 *           relative contributions still add on top (ARCHITECTURE.md §7.3)
 */
export type ModMode = 'relative' | 'absolute';

/**
 * Per-connection transfer curve applied to the source value before scaling.
 * 'parameter' (the default) uses the destination's own ModDomain. The others
 * override it for this connection only.
 */
export type ModCurve =
  | { kind: 'parameter' }
  | { kind: 'linear' }
  | { kind: 'exponential'; amount: number } // bends the source curve; amount > 0 slow start, < 0 fast start
  | { kind: 'stepped'; steps: number };

export interface ModTarget {
  moduleId: ModuleId;
  paramId: ParamId;
}

/** Serialised connection, stored in the patch (Module Reference §13.3). */
export interface ModConnection {
  id: ModConnectionId;
  sourceId: ModuleId;
  /** Output index on the source; most modulators have a single output, 0. */
  sourceOutput: number;
  target: ModTarget;
  enabled: boolean;
  mode: ModMode;
  /** −1..1 scaling of the destination's modulation span. */
  amount: number;
  polarity: ModPolarity;
  invert: boolean;
  /** Added after scaling, in units of the destination span (−1..1). */
  offset: number;
  curve: ModCurve;
  /** Optional clamp on this connection's contribution, in normalised destination units. */
  rangeMin: number | null;
  rangeMax: number | null;
  /** One-pole smoothing of this connection's output, in ms (0 = none). Per-connection state. */
  smoothingMs: number;
  /** One instance per lane for channel-variant destinations (independent trajectories per channel). */
  perChannel: boolean;
  /** Seed for this connection's instance state; reproducible when the patch is reloaded. */
  seed: Seed;
}

/** Runtime view of a source's shared state for one control step. */
export interface ModControlStep {
  /** Duration of this control step in frames (normally the render quantum). */
  frames: number;
  sampleRate: number;
  currentFrame: number;
  /** The source's own parameters, already modulated by upstream sources and smoothed. */
  params: ParamReader;
  /** Events delivered to this source in this step (Peak triggers). */
  events: EventReader;
}

/**
 * Modulator contract. `C` is the per-connection instance state. Sources are
 * evaluated in topological order of the modulation graph, once per render
 * quantum, before any audio kernel runs.
 */
export interface ModulatorKernel<C = unknown> {
  init(ctx: KernelInitContext): void;
  configure(ctx: KernelInitContext): void;

  /** Native output range of tickConnection before polarity handling. */
  readonly nativePolarity: ModPolarity;

  /** Shared per-step work, done once per source regardless of connection count (macro value smoothing, trigger decoding). */
  beginStep(step: ModControlStep): void;

  /** Allocate instance state. Called on plan apply, never on the audio hot path. */
  createConnectionState(seed: Seed, lane: number): C;
  resetConnectionState(state: C, seed: Seed): void;

  /**
   * Advance one connection instance by one control step and return its value
   * at the end of the step (−1..1 if bipolar, 0..1 if unipolar). The runtime
   * interpolates between successive values for audio-rate destinations.
   */
  tickConnection(state: C, step: ModControlStep): number;

  /**
   * Optional true audio-rate rendering for a single instance. Used only when
   * the destination is audio-rate and the source declares audioRate. Writes
   * `frames` values into out.
   */
  readonly audioRate?: boolean;
  renderConnection?(state: C, step: ModControlStep, out: Float32Array): void;

  /** Optional audio sidechain (Peak). Runs in the audio pass; its results take effect the next step. */
  processSidechain?(block: ProcessBlock): void;

  serializeSourceState?(): JsonValue;
  restoreSourceState?(state: JsonValue): void;
  /** Connection state is serialisable so a reloaded patch can resume trajectories exactly. */
  serializeConnectionState?(state: C): JsonValue;
  restoreConnectionState?(state: C, data: JsonValue): void;
}

/** Validation outcome for a proposed modulation connection (Module Reference §13.8). */
export type ModValidation =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'unknown-source'
        | 'unknown-target'
        | 'not-a-modulator'
        | 'param-not-modulatable'
        | 'self-modulation'
        | 'cycle'
        | 'duplicate-not-allowed';
      /** For 'cycle': the module IDs forming the loop, for the UI warning. */
      path?: ModuleId[];
      message: string;
    };
