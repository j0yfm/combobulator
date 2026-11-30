/**
 * Session persistence (basic patch persistence, Governing Spec M1): the
 * current workspace is autosaved to IndexedDB and restored on the next visit.
 * Full patch management (named patches, history, browser) is Milestone 5.
 * Stored as serialised JSON text, so the same parser and migrations apply as
 * for imported files.
 */
import type { PatchDocument } from '../types/patch.ts';
import { idbGet, idbPut } from './idb.ts';
import { serializePatch } from '../core/patch/serialize.ts';

const KEY = 'session.current';

export async function saveSession(doc: PatchDocument): Promise<void> {
  await idbPut('prefs', { savedAt: Date.now(), json: serializePatch(doc) }, KEY);
}

export async function loadSessionText(): Promise<string | null> {
  const rec = await idbGet<{ savedAt: number; json: string }>('prefs', KEY);
  return rec?.json ?? null;
}

/** Ask the browser not to evict our data (best effort, no prompt in Chromium). */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/** Debounced autosave helper. */
export function createAutosaver(delayMs = 800): (doc: PatchDocument) => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: PatchDocument | null = null;
  return (doc) => {
    latest = doc;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (latest) saveSession(latest).catch(() => {});
    }, delayMs);
  };
}
