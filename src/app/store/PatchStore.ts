/**
 * PatchStore: the single source of truth for the patch document on the main
 * thread (ARCHITECTURE §14). Framework-agnostic; React reads it through
 * useSyncExternalStore, and EngineSync forwards changes to the AudioEngine.
 *
 * Undo/redo keeps whole documents (cheap: structural sharing from the
 * immutable command functions). Continuous gestures such as a fader drag pass
 * a coalesce key, so the whole gesture becomes one undo step.
 */
import type { PatchDocument } from '../../types/patch.ts';

export interface StoreSnapshot {
  doc: PatchDocument;
  canUndo: boolean;
  canRedo: boolean;
  /** Increments on every change (including undo/redo); a cheap identity for effects. */
  version: number;
}

const HISTORY_LIMIT = 200;
const COALESCE_MS = 1200;

export class PatchStore {
  #doc: PatchDocument;
  #past: PatchDocument[] = [];
  #future: PatchDocument[] = [];
  #coalesceKey: string | null = null;
  #coalesceAt = 0;
  #version = 0;
  #snapshot: StoreSnapshot;
  #listeners = new Set<() => void>();
  #now: () => number;

  constructor(doc: PatchDocument, opts: { now?: () => number } = {}) {
    this.#doc = doc;
    this.#now = opts.now ?? (() => Date.now());
    this.#snapshot = this.#makeSnapshot();
  }

  getSnapshot = (): StoreSnapshot => this.#snapshot;
  getDoc = (): PatchDocument => this.#doc;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * Commit a new document. `coalesceKey`: consecutive commits with the same
   * key within a short window replace the latest undo step instead of adding one.
   */
  commit(next: PatchDocument, opts: { coalesceKey?: string } = {}): void {
    if (next === this.#doc) return;
    const now = this.#now();
    const merge = !!opts.coalesceKey && opts.coalesceKey === this.#coalesceKey && now - this.#coalesceAt < COALESCE_MS;
    if (!merge) {
      this.#past.push(this.#doc);
      if (this.#past.length > HISTORY_LIMIT) this.#past.shift();
    }
    this.#future = [];
    this.#coalesceKey = opts.coalesceKey ?? null;
    this.#coalesceAt = now;
    this.#set(next);
  }

  /** Replace the document without an undo step (loading a patch, restoring a session). Clears history. */
  load(doc: PatchDocument): void {
    this.#past = [];
    this.#future = [];
    this.#coalesceKey = null;
    this.#set(doc);
  }

  undo(): boolean {
    const prev = this.#past.pop();
    if (!prev) return false;
    this.#future.push(this.#doc);
    this.#coalesceKey = null;
    this.#set(prev);
    return true;
  }

  redo(): boolean {
    const next = this.#future.pop();
    if (!next) return false;
    this.#past.push(this.#doc);
    this.#coalesceKey = null;
    this.#set(next);
    return true;
  }

  /** End any open coalescing gesture (for example on pointerup), so the next change starts a new undo step. */
  endGesture(): void {
    this.#coalesceKey = null;
  }

  #set(doc: PatchDocument): void {
    this.#doc = doc;
    this.#version++;
    this.#snapshot = this.#makeSnapshot();
    for (const l of this.#listeners) l();
  }

  #makeSnapshot(): StoreSnapshot {
    return { doc: this.#doc, canUndo: this.#past.length > 0, canRedo: this.#future.length > 0, version: this.#version };
  }
}
