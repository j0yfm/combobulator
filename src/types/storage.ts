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

export interface PatchRecord {
  id: PatchId;
  name: string;
  modifiedAt: number;
  document: PatchDocument;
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

export interface PatchRepository {
  list(): Promise<Array<Pick<PatchRecord, 'id' | 'name' | 'modifiedAt'>>>;
  load(id: PatchId): Promise<PatchDocument | null>;
  save(doc: PatchDocument, opts?: { backup: boolean }): Promise<void>;
  delete(id: PatchId): Promise<void>;
  history(id: PatchId): Promise<Array<{ savedAt: number }>>;
  restore(id: PatchId, savedAt: number): Promise<PatchDocument | null>;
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
