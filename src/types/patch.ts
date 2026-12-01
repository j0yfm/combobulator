/**
 * Patch file format (Governing Spec §13). JSON, human-readable, versioned.
 * Loading runs migrations step by step (schemaVersion n → n+1) and never
 * silently discards data: unknown fields are carried in `extra` and written
 * back unchanged.
 */
import type { AssetId, JsonObject, PatchId, Seed, SnapshotId } from './common.ts';
import type { ChannelMapSpec } from './channels.ts';
import type { PatchGraph } from './graph.ts';

export const PATCH_FORMAT = 'atelier-field/patch';
/**
 * Schema history:
 *   0  pre-release (no settings.autoRoute)
 *   1  M1B–M4
 *   2  M5: meta (description, tags, revision), randomisation constraints and
 *      seeds in `random`, morph settings, validated snapshots, assets on module snapshots
 */
export const PATCH_SCHEMA_VERSION = 3;

export interface AssetRef {
  id: AssetId;
  fileName: string;
  mimeType: string;
  byteSize: number;
  /** Source file properties, before decoding or resampling. */
  sampleRate: number;
  channels: number;
  frames: number;
  durationSec: number;
}

export interface PatchSnapshot {
  id: SnapshotId;
  name: string;
  createdAt: number;
  channels: number;
  /** A full copy of the graph: modules, parameters, connections, modulation, module state. */
  graph: PatchGraph;
  /** Data a snapshot carried that this version could not use (unknown modules, invalid connections). */
  extra?: JsonObject;
}

export interface PatchMeta {
  description: string;
  tags: string[];
  /** Incremented by every explicit save ("Save" in the patch browser); autosaves leave it alone. */
  revision: number;
}

/** Morph curve: how time maps to position. */
export type MorphCurve = 'linear' | 'smooth' | 'exponential';
/** once: go to the target and stop; pingpong: back and forth until stopped; wander: an endless walk through the patch snapshots. */
export type MorphMode = 'once' | 'pingpong' | 'wander';

export interface RandomSettings {
  masterSeed: Seed;
  reproducible: boolean;
  /** Seed of the most recent randomisation, so it can be repeated exactly. */
  lastSeed: Seed | null;
  /** 0..1: how far randomisation moves from the current state. */
  intensity: number;
  /** Per module ID: parameter IDs randomisation never changes (the user's locks). */
  locked: Record<string, string[]>;
  /** Module IDs left out of patch randomisation. */
  skipModules: string[];
  /** What patch randomisation does to modulation connections. */
  modulation: {
    /** Vary amount, offset and polarity of existing connections. */
    vary: boolean;
    /** 0..1: chance per modulator of adding one new connection to a random eligible parameter. */
    add: number;
  };
}

export interface PatchAudioSettings {
  /** Engine bus width N. */
  channels: number;
  /** Hardware input (K lanes) → engine bus (N lanes). */
  inputMap: ChannelMapSpec;
  /** Engine bus (N lanes) → hardware output (M lanes). */
  outputMap: ChannelMapSpec;
  /**
   * Hardware outputs to use (M6): a count, clamped to what the device offers, or
   * null for automatic (the bus width, at least 2, at most the device's maximum).
   */
  outputs: number | null;
  /** Optional names for bus channels (index = channel). Missing or empty = "1", "2", … */
  labels: string[];
}

export interface PatchDocument {
  format: typeof PATCH_FORMAT;
  schemaVersion: number;
  id: PatchId;
  name: string;
  createdAt: number;
  modifiedAt: number;
  /** App version that last wrote the file, for diagnostics only. */
  appVersion: string;
  audio: PatchAudioSettings;
  graph: PatchGraph;
  snapshots: PatchSnapshot[];
  meta: PatchMeta;
  random: RandomSettings;
  assets: AssetRef[];
  /** Morph defaults and other patch-level preferences. */
  settings: {
    morphDurationMs: number;
    morphCurve: MorphCurve;
    morphMode: MorphMode;
    /**
     * When true, connections between main ports follow the left-to-right
     * module order automatically (ARCHITECTURE §21.3). Manual connections are
     * kept alongside. When false, all routing is manual.
     */
    autoRoute: boolean;
  };
  extra?: JsonObject;
}

/** Bundle export: patch JSON plus referenced audio, packed as an uncompressed (stored) ZIP. */
export interface PatchBundleManifest {
  format: 'atelier-field/bundle';
  bundleVersion: 1;
  patchFile: 'patch.json';
  assets: Array<{ id: AssetId; path: string; fileName: string; mimeType: string; byteSize: number }>;
  /** Audio the patch references that wasn't stored on the exporting machine (not in the bundle). */
  missing: Array<{ id: AssetId; fileName: string }>;
  appVersion: string;
  exportedAt: number;
}
