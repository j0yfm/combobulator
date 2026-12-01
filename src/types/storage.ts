/**
 * Storage contracts (Governing Spec §13; ARCHITECTURE.md §10). Backed by
 * IndexedDB. localStorage holds only a few tiny, non-critical UI flags.
 */
import type { AssetId, PatchId, RecordingId } from './common.ts';
import type { AssetRef, PatchDocument } from './patch.ts';

export const DB_NAME = 'atelier-field';
export const DB_VERSION = 1;

/**
 * Object stores:
 *   patches          PatchId → PatchRecord             current version of each patch
 *   patchHistory     [PatchId, savedAt] → PatchDocument rolling backups (autosave and explicit saves)
 *   assets           AssetId → AssetRecord             original file bytes plus metadata, deduplicated by hash
 *   assetPeaks       AssetId → Float32Array            multi-resolution waveform overview for the UI
 *   recordings       RecordingId → RecordingRecord     metadata
 *   recordingChunks  [RecordingId, index] → ArrayBuffer[] planar float32 chunks streamed while recording
 *   prefs            key → value
 */
export type StoreName =
  | 'patches'
  | 'patchHistory'
  | 'assets'
  | 'assetPeaks'
  | 'recordings'
  | 'recordingChunks'
  | 'prefs';

/** What the patch browser lists, kept next to the stored JSON so listing never parses patches. */
export interface PatchSummary {
  id: PatchId;
  name: string;
  createdAt: number;
  modifiedAt: number;
  /** When it was last written to storage (autosave or save). */
  savedAt: number;
  schemaVersion: number;
  revision: number;
  description: string;
  tags: string[];
  modules: string[];
  channels: number;
  snapshots: number;
  assets: number;
}

export interface PatchRecord {
  id: PatchId;
  summary: PatchSummary;
  /** The patch as serialised JSON text: the same parser and migrations apply as for imported files. */
  json: string;
}

export type HistoryReason = 'save' | 'autosave' | 'pre-migration' | 'before-restore' | 'import' | 'deleted';

/** patchHistory value; key [patchId, savedAt]. */
export interface PatchHistoryEntry {
  patchId: PatchId;
  savedAt: number;
  reason: HistoryReason;
  name: string;
  revision: number;
  schemaVersion: number;
  json: string;
}

export interface AssetRecord {
  ref: AssetRef;
  /** Original encoded bytes, kept so the file can be re-decoded at any context sample rate and exported. */
  blob: Blob;
  importedAt: number;
}

export type RecordingSource = 'output' | 'bus' | 'module';
export type RecordingState = 'recording' | 'paused' | 'complete' | 'recovered';

/** A recording's metadata (M7). Audio lives in `recordingChunks`, keyed [id, index]. */
export interface RecordingRecord {
  id: RecordingId;
  name: string;
  notes: string;
  tags: string[];
  createdAt: number;
  modifiedAt: number;
  sampleRate: number;
  channels: number;
  /** Frames stored so far (all chunks). */
  frames: number;
  chunkCount: number;
  source: RecordingSource;
  /** Human description of the source, e.g. "Output (2 ch)" or "Comb 1". */
  sourceLabel: string;
  patchId?: PatchId;
  patchName?: string;
  state: RecordingState;
  /** Highest absolute sample value per channel. */
  peak: number[];
  /** Samples beyond ±1.0 (kept in float; clipped in PCM exports). */
  overs: number;
  /** Frames lost because the engine had no free buffer (should be 0). */
  dropped: number;
  /** Set once the recording has been turned into an audio file (re-import cache). */
  assetId?: AssetId;
}

/** One stored chunk: planar 32-bit float, channel c at offset c × frames. */
export interface RecordingChunk {
  frames: number;
  data: Blob;
}

export type WavFormat = 'pcm16' | 'pcm24' | 'float32';

export interface LoadedPatch {
  doc: PatchDocument;
  warnings: string[];
  /** Set when the stored copy was written by an older schema (a backup of it is kept in history). */
  migratedFrom?: number;
}

export interface PatchRepository {
  list(): Promise<PatchSummary[]>;
  load(id: PatchId): Promise<LoadedPatch | null>;
  save(doc: PatchDocument, opts?: { backup?: HistoryReason }): Promise<PatchSummary>;
  delete(id: PatchId): Promise<PatchRecord | null>;
  history(id: PatchId): Promise<Array<Omit<PatchHistoryEntry, 'json'>>>;
  restore(id: PatchId, savedAt: number): Promise<LoadedPatch | null>;
}

export interface AssetRepository {
  /** Hashes the bytes; returns the existing ref when already stored (deduplication). */
  import(file: File | Blob, name: string): Promise<AssetRef>;
  get(id: AssetId): Promise<AssetRecord | null>;
  has(id: AssetId): Promise<boolean>;
  delete(id: AssetId): Promise<void>;
  /** Assets not referenced by any stored patch or recording. */
  orphans(): Promise<AssetId[]>;
}

