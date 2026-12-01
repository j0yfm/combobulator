/**
 * Patch graph model (Governing Spec §5; Module Reference §20.4).
 *
 * Two independent graphs share module instances:
 *   audio graph       AudioConnection edges between ports, a DAG except for
 *                     explicitly flagged feedback edges, which read the
 *                     previous quantum's output (a one-block delay) and are
 *                     gain-limited
 *   modulation graph  ModConnection edges from modulators to parameters; must
 *                     be acyclic and is evaluated in topological order
 *
 * Each graph is validated separately. A modulator can listen to a module's
 * audio while also modulating that module, because modulation for quantum k is
 * computed from audio and events of quantum k−1 (ARCHITECTURE.md §6.4).
 */
import type {
  AssetId,
  AudioConnectionId,
  JsonObject,
  JsonValue,
  ModuleId,
  ModuleTypeId,
  Seed,
  SnapshotId,
} from './common.ts';
import type { ParamValues } from './parameters.ts';
import type { ChannelMapSpec } from './channels.ts';
import type { ModConnection } from './modulation.ts';

/** Graph endpoints: a module port, or the engine's hardware input or output stage. */
export type AudioEndpoint =
  | { kind: 'module'; moduleId: ModuleId; port: string }
  | { kind: 'engine-input' }
  | { kind: 'engine-output' };

export interface AudioConnection {
  id: AudioConnectionId;
  from: AudioEndpoint;
  to: AudioEndpoint;
  /** Edge gain in dB (0 = unity). */
  gainDb: number;
  /** Only consulted when the two ports have different widths. */
  channelMap: ChannelMapSpec | null;
  /**
   * Explicit feedback edge. Allowed to close a cycle; reads the source's
   * previous-quantum output, and its gain is capped at FEEDBACK_EDGE_MAX_DB.
   */
  feedback: boolean;
}

/** Hard ceiling on feedback edge gain. A soft saturator also sits on every feedback edge. */
export const FEEDBACK_EDGE_MAX_DB = -0.5;

export interface AssetBinding {
  assetId: AssetId;
  /** Kept for relinking when the asset is missing (Governing Spec §13). */
  fileName: string;
}

export interface ModuleSnapshot {
  id: SnapshotId;
  name: string;
  createdAt: number;
  moduleType: ModuleTypeId;
  moduleVersion: number;
  config: JsonObject;
  params: ParamValues;
  state: JsonValue | null;
  /** Modulation connections that target this module at capture time (Module Reference §14.2). */
  modulation: ModConnection[];
  /** Audio files bound to the module at capture time (Play's file). Absent in snapshots made before schema 2. */
  assets?: Record<string, AssetBinding | null>;
  /** Per-channel offsets at capture time (M6). */
  lanes?: Record<string, number[]>;
  extra?: JsonObject;
}

export interface ModuleInstance {
  id: ModuleId;
  type: ModuleTypeId;
  /** Descriptor version this instance's data was written with. */
  version: number;
  /** User-defined name; defaults to the descriptor's displayName plus an ordinal. */
  name: string;
  config: JsonObject;
  /** Nominal parameter values in physical units. */
  params: ParamValues;
  bypass: boolean;
  collapsed: boolean;
  /** Serialised kernel state (play position, random generator states and so on), refreshed on save. */
  state: JsonValue | null;
  assets: Record<string, AssetBinding | null>;
  snapshots: ModuleSnapshot[];
  /**
   * Per-channel parameter offsets (M6): parameter ID → one value per channel, in
   * normalised units (−1..1) added to the shared value. Only parameters the
   * module's kernel reads per channel (descriptor.channelParams). Absent = none.
   */
  lanes?: Record<string, number[]>;
  /** Per-instance seed; derived from the patch seed on creation and editable for reproducibility. */
  seed: Seed;
  /** Fields from a newer app version, preserved verbatim on load and save. */
  extra?: JsonObject;
}

export interface PatchGraph {
  /** Array order is the visual chain order (left to right). Processing order is topological. */
  modules: ModuleInstance[];
  audio: AudioConnection[];
  modulation: ModConnection[];
}

export type GraphValidation =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'unknown-module'
        | 'unknown-port'
        | 'port-direction'
        | 'cycle-without-feedback'
        | 'duplicate-connection'
        | 'feedback-gain-too-high'
        | 'channel-mismatch-unmapped';
      path?: ModuleId[];
      message: string;
    };

/* ---------- Compiled plan: what the main thread sends to the engine worklet ---------- */

/**
 * The main thread validates, topologically sorts and resolves the graph into
 * index-based arrays, so the audio thread never does graph algorithms or
 * string lookups on the hot path.
 */
export interface CompiledModule {
  id: ModuleId;
  type: ModuleTypeId;
  config: JsonObject;
  /** Nominal values in layout order (physical units). */
  nominal: Float64Array;
  bypass: boolean;
  state: JsonValue | null;
  /** Asset slot → index into the runtime asset table, or −1. */
  assetIndices: Record<string, number>;
  seed: Seed;
  /** Per-channel offsets by layout index (M6). */
  lanes: Array<{ param: number; offsets: number[] }>;
}

export interface CompiledEdge {
  id: AudioConnectionId;
  /** −1 = engine input. */
  fromModule: number;
  fromPort: number;
  /** −1 = engine output. */
  toModule: number;
  toPort: number;
  gain: number;
  feedback: boolean;
  channelMap: ChannelMapSpec | null;
}

export interface CompiledModConnection {
  connection: ModConnection;
  sourceModule: number;
  targetModule: number;
  targetParam: number;
}

export interface CompiledGraph {
  revision: number;
  /** Engine bus width N. */
  channels: number;
  /** Hardware input (K lanes) → engine bus (N). */
  inputMap: ChannelMapSpec;
  /** Engine bus (N) → hardware output (M lanes). */
  outputMap: ChannelMapSpec;
  /** Audio processing order (topological; feedback edges excluded from sorting). */
  modules: CompiledModule[];
  edges: CompiledEdge[];
  /** Modulator indices in modulation-graph topological order. */
  modSourceOrder: number[];
  modConnections: CompiledModConnection[];
}
