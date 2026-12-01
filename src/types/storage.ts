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

export interface RecordingRecord {
  id: RecordingId;
  name: string;
  createdAt: number;
  sampleRate: number;
  channels: number;
  frames: number;
  chunkCount: number;
  /** Set if the recording has been re-imported as an asset. */
  assetId?: AssetId;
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

export interface RecordingRepository {
  begin(meta: Omit<RecordingRecord, 'frames' | 'chunkCount'>): Promise<void>;
  appendChunk(id: RecordingId, index: number, channels: ArrayBuffer[]): Promise<void>;
  finish(id: RecordingId, frames: number, chunkCount: number): Promise<void>;
  list(): Promise<RecordingRecord[]>;
  rename(id: RecordingId, name: string): Promise<void>;
  delete(id: RecordingId): Promise<void>;
  /** Streams chunks into a WAV Blob without materialising one giant Float32Array. */
  exportWav(id: RecordingId, format: WavFormat): Promise<Blob>;
}
