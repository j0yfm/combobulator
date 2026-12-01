/**
 * Key-value backend used by the repositories. The app uses IndexedDB
 * (`idbBackend` in idb.ts); tests use `memoryBackend`, which behaves the same
 * (values are structured-cloned on the way in and out, keys may be arrays).
 */
import type { StoreName } from '../types/storage.ts';

export type Key = IDBValidKey;

export interface KvBackend {
  get<T>(store: StoreName, key: Key): Promise<T | undefined>;
  /** Stores with a keyPath take the key from the value; the others need `key`. */
  put(store: StoreName, value: unknown, key?: Key): Promise<void>;
  delete(store: StoreName, key: Key): Promise<void>;
  getAll<T>(store: StoreName): Promise<T[]>;
  /** Keys in ascending order (arrays compare element by element, as in IndexedDB). */
  keys(store: StoreName): Promise<Key[]>;
}

/** Stores whose values carry their own key. */
export const KEY_PATHS: Partial<Record<StoreName, string>> = { patches: 'id', recordings: 'id' };

function compareKeys(a: Key, b: Key): number {
  const ta = Array.isArray(a) ? 3 : typeof a === 'string' ? 2 : 1;
  const tb = Array.isArray(b) ? 3 : typeof b === 'string' ? 2 : 1;
  if (ta !== tb) return ta - tb;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compareKeys(a[i] as Key, b[i] as Key);
      if (c) return c;
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

const clone = <T>(v: T): T => (typeof structuredClone === 'function' ? structuredClone(v) : (JSON.parse(JSON.stringify(v)) as T));

export function memoryBackend(): KvBackend & { dump(): Record<string, number>; writes: number } {
  const stores = new Map<StoreName, Map<string, { key: Key; value: unknown }>>();
  const s = (name: StoreName) => {
    let m = stores.get(name);
    if (!m) stores.set(name, (m = new Map()));
    return m;
  };
  const k = (key: Key) => JSON.stringify(key);
  const b = {
    writes: 0,
    async get<T>(store: StoreName, key: Key) {
      const e = s(store).get(k(key));
      return e ? (clone(e.value) as T) : undefined;
    },
    async put(store: StoreName, value: unknown, key?: Key) {
      const kp = KEY_PATHS[store];
      const kk = kp ? ((value as Record<string, unknown>)[kp] as Key) : key;
      if (kk === undefined) throw new Error(`put into "${store}" needs a key`);
      b.writes++;
      s(store).set(k(kk), { key: kk, value: clone(value) });
    },
    async delete(store: StoreName, key: Key) {
      s(store).delete(k(key));
    },
    async getAll<T>(store: StoreName) {
      return [...s(store).values()].sort((x, y) => compareKeys(x.key, y.key)).map((e) => clone(e.value) as T);
    },
    async keys(store: StoreName) {
      return [...s(store).values()].map((e) => e.key).sort(compareKeys);
    },
    dump: () => Object.fromEntries([...stores].map(([n, m]) => [n, m.size])),
  };
  return b;
}
