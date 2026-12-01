/**
 * Recorder (M7): recording state, the capture buffer pool, chunked storage and
 * recording management. Independent of the UI (the panel and top bar only read
 * getStatus() and call these methods).
 *
 * Data path: the engine's capture tap fills pool buffers on the audio thread →
 * record/chunk (transferred) → copied into a ~2 s staging buffer here and handed
 * straight back to the engine → each full stage is written to IndexedDB as one
 * chunk. Memory stays at the pool plus one stage regardless of length.
 *
 * States: idle → recording ⇄ paused → stopping → idle. Writes run in order on a
 * promise chain; if storage falls more than 20 s behind, or a write fails (quota),
 * recording stops and everything already stored is kept.
 */
import type { PatchId, RecordingId } from '../types/common.ts';
import type { AssetRef } from '../types/patch.ts';
import type { RecordingRecord, RecordingSource, WavFormat } from '../types/storage.ts';
import type { EngineReport } from '../types/protocol.ts';
import type { RecordingLibrary } from '../storage/recordings.ts';
import { exportWav, type ExportOptions, type ExportResult, type ExportSink } from '../audio/recording/export.ts';
import { wavDataBytes, MAX_WAV_DATA_BYTES } from '../audio/recording/wav.ts';

export interface RecorderEngine {
  getStatus(): { state: string; sampleRate: number | null; channels: number; hardwareOutputChannels: number };
  start(): Promise<unknown>;
  startCapture(id: string, channels: number, chunkFrames: number, source: { kind: 'output' } | { kind: 'bus' } | { kind: 'module'; moduleId: string }, buffers: ArrayBuffer[]): boolean;
  returnCaptureBuffer(id: string, buffer: ArrayBuffer): void;
  pauseCapture(paused: boolean): void;
  stopCapture(): void;
  onReport(listener: (r: EngineReport) => void): () => void;
}

export interface RecorderContext {
  /** The open patch (for metadata and for labelling a module source). */
  patch(): { id: PatchId; name: string; channels: number; moduleName(id: string): string | undefined };
  /** Turn WAV bytes into an audio file (AssetManager.importBytes). */
  importAudio?(bytes: ArrayBuffer, fileName: string): Promise<AssetRef>;
  isAssetStored?(id: string): Promise<boolean>;
  /** Free storage in bytes, if the browser can tell. */
  freeBytes?(): Promise<number | null>;
}

export type RecorderState = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping';

export interface RecordSource {
  kind: RecordingSource;
  moduleId?: string;
}

export interface RecorderStatus {
  state: RecorderState;
  id: RecordingId | null;
  name: string;
  source: RecordSource;
  channels: number;
  sampleRate: number;
  /** Frames captured in this recording (excluding pauses). */
  frames: number;
  /** Peak per channel since the start. */
  peak: number[];
  overs: number;
  dropped: number;
  /** Audio received but not yet stored, in seconds. */
  backlogSec: number;
  storedBytes: number;
  error: string | null;
  recordings: RecordingRecord[];
  /** Estimated recording time left in storage (seconds), when known. */
  secondsLeft: number | null;
}

const CHUNK_FRAMES = 4096;
const STAGE_SECONDS = 2;
const MAX_BACKLOG_SECONDS = 20;

export function recordingName(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `Recording ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}` : `${m}:${r.toFixed(1).padStart(4, '0')}`;
}

export class RecorderController {
  #engine: RecorderEngine;
  #lib: RecordingLibrary;
  #ctx: RecorderContext;
  #notify: (text: string, kind?: 'info' | 'warning' | 'error') => void;
  #listeners = new Set<() => void>();
  #status: RecorderStatus = {
    state: 'idle',
    id: null,
    name: '',
    source: { kind: 'output' },
    channels: 0,
    sampleRate: 0,
    frames: 0,
    peak: [],
    overs: 0,
    dropped: 0,
    backlogSec: 0,
    storedBytes: 0,
    error: null,
    recordings: [],
    secondsLeft: null,
  };
  #rec: RecordingRecord | null = null;
  #stage: Float32Array = new Float32Array(0);
  #stageFrames = 0;
  #stageCap = 0;
  #chunkIndex = 0;
  #writes: Promise<void> = Promise.resolve();
  #pendingFrames = 0;
  #failed = false;
  #stopWaiter: (() => void) | null = null;
  #lastMetaSave = 0;
  #unsub: () => void;
  /** Pool buffers currently out (diagnostics/tests). */
  poolSize = 0;

  constructor(engine: RecorderEngine, lib: RecordingLibrary, ctx: RecorderContext, notify: (text: string, kind?: 'info' | 'warning' | 'error') => void) {
    this.#engine = engine;
    this.#lib = lib;
    this.#ctx = ctx;
    this.#notify = notify;
    this.#unsub = engine.onReport((r) => this.#onReport(r));
  }

  dispose(): void {
    this.#unsub();
  }

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };

  getStatus = (): RecorderStatus => this.#status;

  #set(patch: Partial<RecorderStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const l of this.#listeners) l();
  }

  /** Load the list; recordings left unfinished by a closed tab are recovered. */
  async init(): Promise<void> {
    const rec = await this.#lib.recover();
    if (rec.length) this.#notify(`Recovered ${rec.length} recording${rec.length > 1 ? 's' : ''} interrupted when the page closed (${rec.map((r) => r.name).join(', ')}).`, 'warning');
    await this.refresh();
  }

  #refreshSeq = 0;

  async refresh(): Promise<void> {
    const seq = ++this.#refreshSeq;
    const recordings = await this.#lib.list();
    let secondsLeft: number | null = null;
    const free = await this.#ctx.freeBytes?.().catch(() => null);
    const sr = this.#engine.getStatus().sampleRate ?? 48000;
    if (free !== null && free !== undefined) secondsLeft = free / (4 * sr * Math.max(1, this.#channelsFor(this.#status.source)));
    if (seq !== this.#refreshSeq) return; // a newer refresh is under way; don't show an older list
    this.#set({ recordings, secondsLeft });
  }

  #channelsFor(src: RecordSource): number {
    const st = this.#engine.getStatus();
    return src.kind === 'output' ? Math.max(1, st.hardwareOutputChannels) : Math.max(1, this.#ctx.patch().channels);
  }

  /** Choose what to record (only while idle). */
  setSource(source: RecordSource): void {
    if (this.#status.state !== 'idle') return;
    this.#set({ source });
    void this.refresh();
  }

  async start(opts: { name?: string; source?: RecordSource } = {}): Promise<boolean> {
    if (this.#status.state !== 'idle') return false;
    const source = opts.source ?? this.#status.source;
    this.#set({ state: 'starting', error: null, source });
    try {
      // Record starts immediately: start the audio if it isn't running.
      if (this.#engine.getStatus().state !== 'running') await this.#engine.start();
      const st = this.#engine.getStatus();
      const sr = st.sampleRate ?? 48000;
      const C = this.#channelsFor(source);
      const patch = this.#ctx.patch();
      if (source.kind === 'module' && (!source.moduleId || !patch.moduleName(source.moduleId))) throw new Error('Choose a module to record');
      const now = Date.now();
      const id = `rec_${now.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}` as RecordingId;
      const label = source.kind === 'output' ? `Output (${C} ch)` : source.kind === 'bus' ? `Bus (${C} ch, before the output map)` : `${patch.moduleName(source.moduleId!) ?? 'Module'} (${C} ch)`;
      const rec: RecordingRecord = {
        id,
        name: opts.name?.trim() || recordingName(now),
        notes: '',
        tags: [],
        createdAt: now,
        modifiedAt: now,
        sampleRate: sr,
        channels: C,
        frames: 0,
        chunkCount: 0,
        source: source.kind,
        sourceLabel: label,
        patchId: patch.id,
        patchName: patch.name,
        state: 'recording',
        peak: new Array(C).fill(0),
        overs: 0,
        dropped: 0,
      };
      await this.#lib.put(rec);
      this.#rec = rec;
      this.#stageCap = Math.ceil((sr * STAGE_SECONDS) / CHUNK_FRAMES) * CHUNK_FRAMES;
      this.#stage = new Float32Array(C * this.#stageCap);
      this.#stageFrames = 0;
      this.#chunkIndex = 0;
      this.#pendingFrames = 0;
      this.#failed = false;
      this.#writes = Promise.resolve();
      // Pool: ~3 s of slack for the main thread, allocated here (never on the audio thread).
      const n = Math.max(8, Math.ceil((sr * 3) / CHUNK_FRAMES));
      const buffers = Array.from({ length: n }, () => new ArrayBuffer(C * CHUNK_FRAMES * 4));
      this.poolSize = n;
      const src = source.kind === 'module' ? { kind: 'module' as const, moduleId: source.moduleId! } : { kind: source.kind as 'output' | 'bus' };
      if (!this.#engine.startCapture(id, C, CHUNK_FRAMES, src, buffers)) throw new Error('The audio engine is not ready');
      this.#set({ state: 'recording', id, name: rec.name, channels: C, sampleRate: sr, frames: 0, peak: rec.peak, overs: 0, dropped: 0, backlogSec: 0, storedBytes: 0 });
      void this.refresh();
      return true;
    } catch (e) {
      this.#rec = null;
      this.#set({ state: 'idle', error: (e as Error).message });
      this.#notify(`Couldn't start recording: ${(e as Error).message}`, 'error');
      return false;
    }
  }

  pause(paused = true): void {
    const s = this.#status.state;
    if (!this.#rec || (s !== 'recording' && s !== 'paused')) return;
    this.#engine.pauseCapture(paused);
    this.#rec = { ...this.#rec, state: paused ? 'paused' : 'recording' };
    void this.#lib.put(this.#rec);
    this.#set({ state: paused ? 'paused' : 'recording' });
  }

  async stop(): Promise<RecordingRecord | null> {
    const s = this.#status.state;
    if (!this.#rec || (s !== 'recording' && s !== 'paused')) return null;
    this.#set({ state: 'stopping' });
    const done = new Promise<void>((res) => (this.#stopWaiter = res));
    this.#engine.stopCapture();
    // The engine answers with record/stopped after its last chunk; don't hang if it never does.
    await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
    return this.#finish();
  }

  async #finish(): Promise<RecordingRecord | null> {
    const rec = this.#rec;
    if (!rec) return null;
    this.#stopWaiter = null;
    this.#flushStage(true);
    await this.#writes;
    const final: RecordingRecord = { ...this.#rec!, state: 'complete', modifiedAt: Date.now() };
    await this.#lib.put(final).catch(() => {});
    this.#rec = null;
    this.#stage = new Float32Array(0);
    this.#set({ state: 'idle', id: null, backlogSec: 0 });
    await this.refresh();
    const sec = final.frames / final.sampleRate;
    if (!this.#failed) this.#notify(`Recorded “${final.name}” (${formatDuration(sec)}, ${final.channels} ch)${final.dropped ? `, ${final.dropped} frames lost` : ''}.`, final.dropped ? 'warning' : 'info');
    return final;
  }

  #onReport(r: EngineReport): void {
    if (r.type === 'record/chunk') {
      const rec = this.#rec;
      if (!rec || r.recordingId !== rec.id) return;
      const C = rec.channels;
      const view = new Float32Array(r.buffer, 0, C * CHUNK_FRAMES);
      const n = r.frames;
      let off = 0;
      const peak = this.#status.peak.slice();
      let overs = this.#status.overs;
      while (off < n) {
        const take = Math.min(n - off, this.#stageCap - this.#stageFrames);
        for (let c = 0; c < C; c++) {
          const src = view.subarray(c * CHUNK_FRAMES + off, c * CHUNK_FRAMES + off + take);
          this.#stage.set(src, c * this.#stageCap + this.#stageFrames);
          let p = peak[c] ?? 0;
          for (let i = 0; i < take; i++) {
            const a = Math.abs(src[i]!);
            if (a > p) p = a;
            if (a > 1) overs++;
          }
          peak[c] = p;
        }
        this.#stageFrames += take;
        off += take;
        if (this.#stageFrames >= this.#stageCap) this.#flushStage(false);
      }
      // The buffer goes straight back to the audio thread.
      this.#engine.returnCaptureBuffer(rec.id, r.buffer);
      this.#rec = { ...rec, frames: rec.frames + n, peak, overs };
      this.#set({ frames: this.#rec.frames, peak, overs, backlogSec: this.#pendingFrames / rec.sampleRate });
      if (this.#pendingFrames / rec.sampleRate > MAX_BACKLOG_SECONDS && !this.#failed) {
        this.#failed = true;
        this.#notify('Recording stopped: storage could not keep up. Everything recorded so far is kept.', 'error');
        void this.stop();
      }
      return;
    }
    if (r.type === 'record/stopped') {
      if (!this.#rec || r.recordingId !== this.#rec.id) return;
      this.#rec = { ...this.#rec, dropped: r.dropped };
      this.#set({ dropped: r.dropped });
      this.#stopWaiter?.();
    }
  }

  /** Queue the stage for storage (in order) and start a new one. */
  #flushStage(final: boolean): void {
    const rec = this.#rec;
    if (!rec || this.#stageFrames === 0) return;
    const C = rec.channels;
    const f = this.#stageFrames;
    let planar: Float32Array;
    if (f === this.#stageCap) planar = this.#stage;
    else {
      planar = new Float32Array(C * f); // partial (final) stage: pack it
      for (let c = 0; c < C; c++) planar.set(this.#stage.subarray(c * this.#stageCap, c * this.#stageCap + f), c * f);
    }
    const idx = this.#chunkIndex++;
    this.#pendingFrames += f;
    // appendChunk copies the data synchronously into a Blob, so the stage can be reused at once.
    const write = this.#lib.appendChunk(rec.id, idx, planar, f);
    this.#stageFrames = 0;
    this.#writes = this.#writes.then(async () => {
      try {
        const size = await write;
        this.#pendingFrames -= f;
        if (this.#rec) {
          this.#rec = { ...this.#rec, chunkCount: idx + 1 };
          this.#set({ storedBytes: this.#status.storedBytes + size, backlogSec: this.#pendingFrames / rec.sampleRate });
          const now = Date.now();
          if (!final && now - this.#lastMetaSave > 5000) {
            this.#lastMetaSave = now;
            const stored = { ...this.#rec, frames: this.#rec.frames - this.#pendingFrames - this.#stageFrames };
            await this.#lib.put(stored);
          }
        }
      } catch (e) {
        this.#pendingFrames -= f;
        if (!this.#failed) {
          this.#failed = true;
          this.#notify(`Recording stopped: ${(e as Error).name === 'QuotaExceededError' ? 'browser storage is full' : (e as Error).message}. Everything stored so far is kept.`, 'error');
          if (this.#rec) this.#rec = { ...this.#rec, frames: Math.max(0, idx) * this.#stageCap };
          void this.stop();
        }
      }
    });
  }

  /* ---------------- management ---------------- */

  async rename(id: RecordingId, name: string): Promise<void> {
    await this.#lib.update(id, { name });
    await this.refresh();
  }

  async setMeta(id: RecordingId, meta: { notes?: string; tags?: string[] }): Promise<void> {
    await this.#lib.update(id, { ...(meta.notes !== undefined ? { notes: meta.notes.slice(0, 2000) } : {}), ...(meta.tags ? { tags: [...new Set(meta.tags.map((t) => t.trim()).filter(Boolean))].slice(0, 24) } : {}) });
    await this.refresh();
  }

  async remove(id: RecordingId): Promise<void> {
    if (this.#rec?.id === id) throw new Error('Stop the recording first');
    await this.#lib.delete(id);
    await this.refresh();
  }

  /** Check a format/rate/channel choice fits in a WAV file before exporting. */
  async exportSize(id: RecordingId, format: WavFormat, sampleRate: number, channels?: number): Promise<number> {
    const r = await this.#lib.get(id);
    if (!r) return 0;
    const frames = Math.floor((r.frames * (sampleRate || r.sampleRate)) / r.sampleRate);
    return 44 + wavDataBytes(format, channels ?? r.channels, frames);
  }

  async export(id: RecordingId, opts: ExportOptions, sink: ExportSink, onProgress?: (p: number) => void): Promise<ExportResult> {
    const r = await this.#lib.get(id);
    if (!r) throw new Error('No such recording');
    const lib = this.#lib;
    return exportWav({ sampleRate: r.sampleRate, channels: r.channels, frames: r.frames, read: () => lib.read(id) }, opts, sink, onProgress);
  }

  /** Export to a Blob (download). Parts are wrapped in Blobs as they're made, so the browser can keep them out of the JS heap. */
  async exportBlob(id: RecordingId, opts: ExportOptions, onProgress?: (p: number) => void): Promise<{ blob: Blob; result: ExportResult; fileName: string }> {
    const r = await this.#lib.get(id);
    if (!r) throw new Error('No such recording');
    const parts: Blob[] = [];
    const result = await this.export(id, opts, { write: (p) => void parts.push(new Blob([p as BlobPart])) }, onProgress);
    const blob = new Blob(parts, { type: 'audio/wav' });
    return { blob, result, fileName: `${safeName(r.name)}.wav` };
  }

  /**
   * The recording as an audio file (32-bit float WAV at its own rate, lossless),
   * imported once and reused (re-import into Play).
   */
  async toAsset(id: RecordingId): Promise<AssetRef> {
    const r = await this.#lib.get(id);
    if (!r) throw new Error('No such recording');
    if (!this.#ctx.importAudio) throw new Error('Audio files are not available');
    if (wavDataBytes('float32', r.channels, r.frames) > Math.min(MAX_WAV_DATA_BYTES, 768 * 1024 * 1024)) throw new Error(`${r.name} is too long to load into Play (over 768 MB as 32-bit audio)`);
    const { blob } = await this.exportBlob(id, { format: 'float32', sampleRate: r.sampleRate, dither: false });
    const ref = await this.#ctx.importAudio(await blob.arrayBuffer(), `${safeName(r.name)}.wav`);
    if (r.assetId !== ref.id) await this.#lib.update(id, { assetId: ref.id });
    await this.refresh();
    return ref;
  }
}

export function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'recording';
}
