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

/**
 * Optional information attached to a commit for listeners (not stored):
 *   graphFadeMs  crossfade to use if this change needs a new engine graph (a morph's structural switch)
 *   transient    part of a continuous automatic change (a running morph): autosave may wait for it to settle
 *   source       who made the change ('morph', 'user', …), for diagnostics
 */
export interface CommitHint {
  graphFadeMs?: number;
  transient?: boolean;
  source?: string;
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
  #hint: CommitHint | null = null;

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
  /** The hint of the change being delivered right now (null outside commits, or when none was given). */
  get hint(): CommitHint | null {
    return this.#hint;
  }

  commit(next: PatchDocument, opts: { coalesceKey?: string; hint?: CommitHint } = {}): void {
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
    this.#hint = opts.hint ?? null;
    try {
      this.#set(next);
    } finally {
      this.#hint = null;
    }
  }

  /** Replace the document without an undo step (loading a patch, restoring a session). Clears history. */
  load(doc: PatchDocument): void {
    this.#past = [];
    this.#future = [];
    this.#coalesceKey = null;
    this.#set(doc);
  }

  /**
   * Replace the current document without adding an undo step (bookkeeping
   * such as the saved revision number). Listeners are notified as usual.
   */
  amend(doc: PatchDocument, opts: { hint?: CommitHint } = {}): void {
    if (doc === this.#doc) return;
    this.#hint = opts.hint ?? null;
    try {
      this.#set(doc);
    } finally {
      this.#hint = null;
    }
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
