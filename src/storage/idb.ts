/**
 * Minimal promise wrapper around IndexedDB (no dependency). Creates every
 * object store declared in src/types/storage.ts, so later milestones don't need
 * a schema upgrade just to add repositories.
 */
import { DB_NAME, DB_VERSION, type StoreName } from '../types/storage.ts';
import type { KvBackend } from './kv.ts';

const STORES: Array<{ name: StoreName; keyPath?: string | string[] }> = [
  { name: 'patches', keyPath: 'id' },
  { name: 'patchHistory' },
  { name: 'assets' },
  { name: 'assetPeaks' },
  { name: 'recordings', keyPath: 'id' },
  { name: 'recordingChunks' },
  { name: 'prefs' },
];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s.name)) db.createObjectStore(s.name, s.keyPath ? { keyPath: s.keyPath } : undefined);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open IndexedDB'));
    req.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another open tab'));
  });
  dbPromise.catch(() => (dbPromise = null));
  return dbPromise;
}

function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      }),
  );
}

export const idbGet = <T>(store: StoreName, key: IDBValidKey) => run<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
export const idbPut = (store: StoreName, value: unknown, key?: IDBValidKey) => run(store, 'readwrite', (s) => s.put(value, key));
export const idbDelete = (store: StoreName, key: IDBValidKey) => run(store, 'readwrite', (s) => s.delete(key));
export const idbGetAll = <T>(store: StoreName) => run<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
export const idbKeys = (store: StoreName) => run<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys());

/** The IndexedDB implementation of the repositories' key-value backend. */
export const idbBackend: KvBackend = {
  get: <T>(store: StoreName, key: IDBValidKey) => idbGet<T>(store, key),
  put: async (store, value, key) => {
    await idbPut(store, value, key);
  },
  delete: async (store, key) => {
    await idbDelete(store, key);
  },
  getAll: <T>(store: StoreName) => idbGetAll<T>(store),
  keys: (store) => idbKeys(store),
};
