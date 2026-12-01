/**
 * Module framework (Governing Spec §6).
 *
 * A module type is split into three pieces, registered in three registries keyed by type ID:
 *
 *   descriptor.ts  pure data plus pure functions: metadata, ports, parameter
 *                  schema, channel behaviour, config schema, migrations and
 *                  randomisation strategy. Imported by both threads.
 *   kernel.ts      DSP (DspKernel or ModulatorKernel). Imported only by the
 *                  engine worklet bundle.
 *   view.tsx       React UI. Imported only by the main-thread bundle.
 *
 * Adding a module means adding one folder and one line in each registry. The
 * modulation engine, patch format, randomiser and morph engine discover
 * everything they need from the descriptor; none of them know module types.
 */
import type { JsonObject, JsonValue, ModuleTypeId, Seed } from './common.ts';
import type { ParamSpec, ParamValues } from './parameters.ts';
import type { ChannelBehavior } from './channels.ts';

export type ModuleCategory = 'generator' | 'processor' | 'modulator' | 'analysis';

export interface AudioPortSpec {
  id: string;
  label: string;
  /** Sidechain ports (Peak's audio trigger input, Gen's FM input) are optional and not part of the main chain. */
  role: 'main' | 'sidechain';
  /** Lane count when it differs from the engine width, such as a mono analysis input. */
  channels?: number;
}

export interface ModOutputSpec {
  id: string;
  label: string;
  /** Native output range: bipolar −1..1 or unipolar 0..1 (the UI uses it to draw modulation ranges). */
  polarity: 'bipolar' | 'unipolar';
  /** When set, this enum parameter (0 = unipolar, 1 = bipolar) chooses the polarity at run time (Control). */
  polarityParam?: string;
}

/** A fixed-size telemetry channel the kernel publishes (play position, spectrum frame and so on). */
export interface TelemetrySpec {
  key: number;
  id: string;
  kind: 'scalar' | 'frame';
  /** Frame length for kind 'frame'. */
  size?: number;
  /** Upper bound on UI delivery rate. */
  maxHz: number;
}

/** Asset slots, such as Play's "sample". Stored as AssetRefs in the patch. */
export interface AssetSlotSpec {
  id: string;
  label: string;
  kind: 'audio';
}

export interface RandomizeContext {
  /** Deterministic PRNG for this randomisation pass. */
  random: () => number;
  /** 0..1: how far from the current state to move. */
  intensity: number;
  /** Parameters the user excluded or locked. */
  excluded: ReadonlySet<string>;
  current: Readonly<ParamValues>;
  config: Readonly<JsonObject>;
  /** The module's descriptor (for parameter specs under this config). */
  descriptor: ModuleDescriptor;
}

export interface ModuleDescriptor {
  type: ModuleTypeId;
  /** Incremented when params, config or state shape change; drives migrate(). */
  version: number;
  displayName: string;
  description: string;
  category: ModuleCategory;
  /** Generators have no main input; processors have one; modulators may have sidechains only. */
  inputs: readonly AudioPortSpec[];
  outputs: readonly AudioPortSpec[];
  modOutputs: readonly ModOutputSpec[];
  assetSlots: readonly AssetSlotSpec[];
  telemetry: readonly TelemetrySpec[];
  /** Events the module emits that other modules (Peak) can listen to, such as Play's 'loop-wrap'. */
  events?: readonly string[];
  channels: ChannelBehavior;

  /** Default config, such as { components: 8 } or { fftSize: 2048 }. */
  defaultConfig(): JsonObject;
  /** Validate or repair a config, never throw. Returns a config that is safe to use. */
  sanitizeConfig(config: JsonObject): JsonObject;
  /**
   * The parameter list under a given config. Deterministic and pure, so the
   * modulation engine and UI can discover parameters dynamically (Module
   * Reference §20.2).
   */
  params(config: Readonly<JsonObject>): readonly ParamSpec[];

  /**
   * Module-specific randomisation strategy (Module Reference §16.3). Returns
   * new nominal values for a subset of parameters. When absent, the generic
   * randomiser uses each ParamSpec's randomisation constraints.
   */
  randomize?(ctx: RandomizeContext): Partial<ParamValues>;
  /**
   * Parameters the kernel reads per channel (laneValue / buffer(i, lane)), so they
   * can take per-channel offsets and channel-scoped modulation (M6).
   */
  channelParams?(paramId: string): boolean;

  /**
   * On/off switches paired with the level they gate (Gen's component on + amp,
   * Time's tap on + level). When a morph turns one of them on or off, the
   * switch stays on for the whole morph and the level fades from or to
   * silence, instead of the sound appearing or vanishing at one instant.
   */
  morphGates?(config: Readonly<JsonObject>): ReadonlyArray<{ gate: string; level: string; /** Gate value that lets sound through (default 1; 0 for a mute switch). */ open?: number }>;

  /**
   * Upgrade stored instance data from an older descriptor version. Must
   * preserve unknown fields rather than discard them (Governing Spec §13).
   */
  migrate?(from: number, data: { config: JsonObject; params: ParamValues; state: JsonValue | null }): {
    config: JsonObject;
    params: ParamValues;
    state: JsonValue | null;
  };

  /** Seed derivation is centralised; this lets a module opt out of per-lane reseeding. */
  seedPolicy?: (base: Seed, lane: number) => Seed;
}
