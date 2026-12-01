/**
 * AssetManager: the main-thread side of audio files (Governing Spec §13).
 *
 * Import: bytes → SHA-256 (deduplication ID) → original file stored in
 * IndexedDB ('assets') → decoded → waveform peaks stored ('assetPeaks') →
 * decoded channels transferred to the engine. The main thread keeps only the
 * peaks, never a second copy of the audio.
 *
 * Decoding keeps the file's own sample rate where it can be read from the
 * header (WAV, AIFF), so nothing is resampled on import; the Play kernel
 * scales its rate instead. AIFF is decoded here because browsers generally
 * can't; everything else goes through the browser's decoder.
 *
 * Loading: whenever the patch or the engine generation changes, every asset
 * referenced by the patch that the engine doesn't hold is re-decoded from
 * IndexedDB. Assets that aren't stored (for example a patch imported from
 * another machine) are reported as missing; the Play view offers relinking.
 */
import type { AssetId } from '../types/common.ts';
import type { AssetRef, PatchDocument } from '../types/patch.ts';
import type { AssetRecord } from '../types/storage.ts';
import type { AudioEngine, DecodedAudio } from '../audio/engine/AudioEngine.ts';
import { decodeAiff, isAiff, wavSampleRate } from '../audio/io/aiff.ts';
import { computePeaks, type Peaks } from '../core/assets/peaks.ts';
import { idbDelete, idbGet, idbKeys, idbPut } from '../storage/idb.ts';

export type AssetState = 'loading' | 'ready' | 'missing' | 'error';

/** Decoded audio larger than this is refused (memory: the engine holds it as 32-bit float). */
export const MAX_DECODED_BYTES = 768 * 1024 * 1024;

export interface AssetInfo {
  state: AssetState;
  error?: string;
  peaks?: Peaks;
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function decodeBytes(bytes: ArrayBuffer, fallbackRate: number): Promise<DecodedAudio> {
  if (isAiff(bytes)) return decodeAiff(bytes);
  const rate = wavSampleRate(bytes) ?? fallbackRate;
  const ctx = new OfflineAudioContext(1, 1, Math.max(8000, Math.min(384000, rate)));
  const buf = await ctx.decodeAudioData(bytes.slice(0));
  const channels: Float32Array[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).slice());
  return { sampleRate: buf.sampleRate, channels };
}

export class AssetManager {
  #engine: AudioEngine;
  #info = new Map<string, AssetInfo>();
  #inflight = new Map<string, Promise<void>>();
  #listeners = new Set<() => void>();
  #version = 0;
  #lastGeneration = -1;
  #lastDoc: PatchDocument | null = null;

  constructor(engine: AudioEngine) {
    this.#engine = engine;
    engine.subscribe(() => {
      const g = engine.getStatus().assetGeneration;
      if (g !== this.#lastGeneration) {
        this.#lastGeneration = g;
        if (this.#lastDoc) this.sync(this.#lastDoc);
      }
    });
  }

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };
  getVersion = (): number => this.#version;
  info(id: string): AssetInfo | undefined {
    return this.#info.get(id);
  }

  #set(id: string, info: AssetInfo): void {
    this.#info.set(id, info);
    this.#version++;
    for (const l of this.#listeners) l();
  }

  #fallbackRate(): number {
    return this.#engine.getStatus().sampleRate ?? 48000;
  }

  /** Import a local file. Resolves with its AssetRef (existing ref when the same bytes were imported before). */
  async importFile(file: File): Promise<AssetRef> {
    return this.importBytes(await file.arrayBuffer(), file.name, file.type);
  }

  /** Import file bytes (from a file or a patch bundle). Same deduplication and decoding as importFile. */
  async importBytes(bytes: ArrayBuffer, fileName: string, mimeType = ''): Promise<AssetRef> {
    const file = { name: fileName, type: mimeType };
    const id = `a_${(await sha256Hex(bytes)).slice(0, 24)}` as AssetId;
    const existing = await idbGet<AssetRecord>('assets', id);
    this.#set(id, { state: 'loading' });
    let decoded: DecodedAudio;
    try {
      decoded = await decodeBytes(bytes, this.#fallbackRate());
    } catch (e) {
      this.#set(id, { state: 'error', error: `Could not decode ${file.name}: ${(e as Error).message}` });
      throw new Error(`Could not decode ${file.name}: ${(e as Error).message || 'unsupported format'}`);
    }
    const frames = decoded.channels[0]?.length ?? 0;
    if (frames * decoded.channels.length * 4 > MAX_DECODED_BYTES) {
      this.#set(id, { state: 'error', error: 'File too long' });
      throw new Error(`${file.name} is too long to hold in memory (${Math.round((frames * decoded.channels.length * 4) / 1048576)} MB decoded; limit ${MAX_DECODED_BYTES / 1048576} MB)`);
    }
    const ref: AssetRef = existing?.ref ?? {
      id,
      fileName: file.name,
      mimeType: file.type || (isAiff(bytes) ? 'audio/aiff' : 'application/octet-stream'),
      byteSize: bytes.byteLength,
      sampleRate: decoded.sampleRate,
      channels: decoded.channels.length,
      frames,
      durationSec: frames / decoded.sampleRate,
    };
    const peaks = computePeaks(decoded.channels);
    if (!existing) await idbPut('assets', { ref, blob: new Blob([bytes], { type: ref.mimeType }), importedAt: Date.now() } satisfies AssetRecord, id);
    await idbPut('assetPeaks', peaks, id);
    if (!this.#engine.isAssetLoaded(id)) this.#engine.loadAsset(id, decoded);
    this.#set(id, { state: 'ready', peaks });
    return ref;
  }

  /** The original bytes of a stored file (for bundle export), or null if it isn't stored here. */
  async storedBytes(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const rec = await idbGet<AssetRecord>('assets', id);
    if (!rec) return null;
    return { bytes: new Uint8Array(await rec.blob.arrayBuffer()), mimeType: rec.ref.mimeType };
  }

  /** Every audio file stored in this browser (newest first). */
  async list(): Promise<Array<{ ref: AssetRef; importedAt: number; bytes: number }>> {
    const keys = await idbKeys('assets');
    const out: Array<{ ref: AssetRef; importedAt: number; bytes: number }> = [];
    for (const k of keys) {
      const rec = await idbGet<AssetRecord>('assets', k as string);
      if (rec) out.push({ ref: rec.ref, importedAt: rec.importedAt, bytes: rec.blob.size });
    }
    return out.sort((a, b) => b.importedAt - a.importedAt);
  }

  /** Change the stored file's display name (patches keep their own name in their references). */
  async renameStored(id: string, fileName: string): Promise<void> {
    const rec = await idbGet<AssetRecord>('assets', id);
    if (!rec) return;
    await idbPut('assets', { ...rec, ref: { ...rec.ref, fileName: fileName.trim().slice(0, 200) || rec.ref.fileName } }, id);
    this.#emit();
  }

  /** Delete a stored file (patches that use it will show it as missing). */
  async remove(id: string): Promise<void> {
    await idbDelete('assets', id);
    await idbDelete('assetPeaks', id);
    this.#set(id, { state: 'missing' });
  }

  #emit(): void {
    for (const l of this.#listeners) l();
  }

  async isStored(id: string): Promise<boolean> {
    return !!(await idbGet<AssetRecord>('assets', id));
  }

  /** Make sure every asset the patch references is loaded in the engine (or marked missing). */
  sync(doc: PatchDocument): void {
    this.#lastDoc = doc;
    for (const ref of doc.assets) {
      if (this.#engine.isAssetLoaded(ref.id) && this.#info.get(ref.id)?.state === 'ready') continue;
      if (this.#inflight.has(ref.id)) continue;
      const p = this.#load(ref).finally(() => this.#inflight.delete(ref.id));
      this.#inflight.set(ref.id, p);
    }
  }

  async #load(ref: AssetRef): Promise<void> {
    const id = ref.id;
    const prior = this.#info.get(id);
    if (!prior || prior.state !== 'ready') this.#set(id, { state: 'loading', peaks: prior?.peaks });
    try {
      const rec = await idbGet<AssetRecord>('assets', id);
      if (!rec) {
        this.#set(id, { state: 'missing' });
        return;
      }
      let peaks = prior?.peaks ?? (await idbGet<Peaks>('assetPeaks', id));
      if (!this.#engine.isAssetLoaded(id)) {
        const decoded = await decodeBytes(await rec.blob.arrayBuffer(), this.#fallbackRate());
        if (!peaks) {
          peaks = computePeaks(decoded.channels);
          await idbPut('assetPeaks', peaks, id);
        }
        this.#engine.loadAsset(id, decoded);
      }
      this.#set(id, { state: 'ready', peaks });
    } catch (e) {
      this.#set(id, { state: 'error', error: (e as Error).message });
    }
  }
}
