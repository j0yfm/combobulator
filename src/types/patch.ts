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
export const PATCH_SCHEMA_VERSION = 1;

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
}

export interface PatchAudioSettings {
  /** Engine bus width N. */
  channels: number;
  /** Hardware input (K lanes) → engine bus (N lanes). */
  inputMap: ChannelMapSpec;
  /** Engine bus (N lanes) → hardware output (M lanes). */
  outputMap: ChannelMapSpec;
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
  random: { masterSeed: Seed; reproducible: boolean };
  assets: AssetRef[];
  /** Morph defaults and other patch-level preferences. */
  settings: {
    morphDurationMs: number;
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
  assets: Array<{ id: AssetId; path: string }>;
}
