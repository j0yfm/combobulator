/**
 * Recording storage (M7). Metadata in `recordings` (keyPath id); audio in
 * `recordingChunks`, keyed [recordingId, index], each chunk a Blob of planar
 * 32-bit float. Chunks are written while recording (a few seconds each), so a
 * recording's length is bounded by storage quota, not memory, and a crash
 * loses at most the last unwritten chunk; incomplete recordings are marked
 * "recovered" on the next start. Reading back is chunk by chunk.
 */
import type { RecordingId } from '../types/common.ts';
import type { RecordingChunk, RecordingRecord } from '../types/storage.ts';
import type { KvBackend } from './kv.ts';

export class RecordingLibrary {
  #kv: KvBackend;
  constructor(kv: KvBackend) {
    this.#kv = kv;
  }

  async list(): Promise<RecordingRecord[]> {
    const all = await this.#kv.getAll<RecordingRecord>('recordings');
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: RecordingId): Promise<RecordingRecord | undefined> {
    return this.#kv.get<RecordingRecord>('recordings', id);
  }

  put(rec: RecordingRecord): Promise<void> {
    return this.#kv.put('recordings', rec);
  }

  async update(id: RecordingId, patch: Partial<Pick<RecordingRecord, 'name' | 'notes' | 'tags' | 'assetId'>>): Promise<RecordingRecord | undefined> {
    const r = await this.get(id);
    if (!r) return undefined;
    const next: RecordingRecord = { ...r, ...patch, modifiedAt: Date.now() };
    if (patch.name !== undefined) next.name = patch.name.trim().slice(0, 120) || r.name;
    await this.put(next);
    return next;
  }

  /** Store one chunk (planar float; the array is copied into a Blob, so the caller may reuse it). */
  async appendChunk(id: RecordingId, index: number, planar: Float32Array, frames: number): Promise<number> {
    const data = new Blob([planar.slice(0, planar.length) as BlobPart], { type: 'application/octet-stream' });
    await this.#kv.put('recordingChunks', { frames, data } satisfies RecordingChunk, [id, index]);
    return data.size;
  }

  async #chunkKeys(id: RecordingId): Promise<number[]> {
    const keys = await this.#kv.keys('recordingChunks');
    return keys.filter((k): k is [string, number] => Array.isArray(k) && k[0] === id).map((k) => k[1] as number).sort((a, b) => a - b);
  }

  /** Read chunks in order, one at a time: per-channel arrays for each chunk. */
  async *read(id: RecordingId): AsyncGenerator<{ frames: number; channels: Float32Array[] }> {
    const rec = await this.get(id);
    if (!rec) throw new Error('No such recording');
    for (const i of await this.#chunkKeys(id)) {
      const c = await this.#kv.get<RecordingChunk>('recordingChunks', [id, i]);
      if (!c) continue;
      const all = new Float32Array(await c.data.arrayBuffer());
      const f = c.frames;
      yield { frames: f, channels: Array.from({ length: rec.channels }, (_, ch) => all.subarray(ch * f, ch * f + f)) };
    }
  }

  async delete(id: RecordingId): Promise<void> {
    for (const i of await this.#chunkKeys(id)) await this.#kv.delete('recordingChunks', [id, i]);
    await this.#kv.delete('recordings', id);
  }

  /** Recordings left "recording"/"paused" by a closed tab or crash: count what was stored and mark them recovered. */
  async recover(): Promise<RecordingRecord[]> {
    const out: RecordingRecord[] = [];
    for (const r of await this.list()) {
      if (r.state !== 'recording' && r.state !== 'paused') continue;
      let frames = 0;
      const idx = await this.#chunkKeys(r.id);
      for (const i of idx) frames += (await this.#kv.get<RecordingChunk>('recordingChunks', [r.id, i]))?.frames ?? 0;
      const next: RecordingRecord = { ...r, frames, chunkCount: idx.length, state: 'recovered', modifiedAt: Date.now() };
      await this.put(next);
      out.push(next);
    }
    return out;
  }

  /** Bytes of audio stored for all recordings (32-bit float). */
  async storedBytes(): Promise<number> {
    let n = 0;
    for (const r of await this.list()) n += r.frames * r.channels * 4;
    return n;
  }
}
