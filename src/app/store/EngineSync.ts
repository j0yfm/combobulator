/**
 * EngineSync keeps the AudioEngine in step with the PatchStore (ARCHITECTURE §14).
 * It diffs consecutive documents and sends the cheapest sufficient update:
 *
 *   structure changed (modules, order, types, config, connections)   → setGraph (crossfaded)
 *   bus width changed                                                 → setChannels
 *   only parameter values changed                                     → setParam per changed value
 *   only bypass changed                                               → setBypass
 *   modulation connection added or removed                            → setGraph
 *   only modulation settings changed (amount, polarity, mapping…)     → updateModulation (live)
 *   only names, collapse state or patch metadata                      → nothing
 *
 * Undo and redo are ordinary document changes, so they follow the same paths.
 */
import type { PatchDocument } from '../../types/patch.ts';
import type { PatchGraph } from '../../types/graph.ts';
import type { ModConnection } from '../../types/modulation.ts';
import type { PatchStore } from './PatchStore.ts';

/** The subset of AudioEngine that EngineSync uses (faked in tests). */
export interface EngineTarget {
  setGraph(graph: PatchGraph, fadeMs?: number): { ok: true; revision: number } | { ok: false; error: string };
  setParam(moduleId: string, paramId: string, value: number): number | null;
  setBypass(moduleId: string, bypass: boolean): boolean;
  setChannels(channels: number): unknown;
  updateModulation(conn: ModConnection): void;
}

export function structureKey(doc: PatchDocument): string {
  return JSON.stringify({
    m: doc.graph.modules.map((m) => [m.id, m.type, m.config, m.assets]),
    a: doc.graph.audio,
    // Identity of modulation connections only; their settings go through updateModulation.
    mod: doc.graph.modulation.map((c) => [c.id, c.sourceId, c.target.moduleId, c.target.paramId]),
  });
}

export class EngineSync {
  #store: PatchStore;
  #engine: EngineTarget;
  #prev: PatchDocument;
  #prevKey: string;
  #unsubscribe: () => void;
  #onError: (message: string) => void;
  /** Counts how each change was delivered (diagnostics and tests). */
  stats = { graph: 0, params: 0, bypass: 0, channels: 0, mod: 0 };

  constructor(store: PatchStore, engine: EngineTarget, opts: { onError?: (message: string) => void } = {}) {
    this.#store = store;
    this.#engine = engine;
    this.#onError = opts.onError ?? (() => {});
    this.#prev = store.getDoc();
    this.#prevKey = structureKey(this.#prev);
    engine.setChannels(this.#prev.audio.channels);
    this.#sendGraph(this.#prev.graph);
    this.#unsubscribe = store.subscribe(() => this.#onChange());
  }

  dispose(): void {
    this.#unsubscribe();
  }

  #sendGraph(graph: PatchGraph, fadeMs?: number): void {
    const r = fadeMs !== undefined ? this.#engine.setGraph(graph, fadeMs) : this.#engine.setGraph(graph);
    this.stats.graph++;
    if (!r.ok) this.#onError(r.error);
  }

  #onChange(): void {
    const next = this.#store.getDoc();
    const prev = this.#prev;
    if (next === prev) return;
    this.#prev = next;
    const key = structureKey(next);
    const structural = key !== this.#prevKey;
    this.#prevKey = key;

    if (next.audio.channels !== prev.audio.channels) {
      this.#engine.setChannels(next.audio.channels);
      this.stats.channels++;
    }
    if (structural) {
      this.#sendGraph(next.graph, this.#store.hint?.graphFadeMs);
      return;
    }
    // Same structure: changed modulation settings, then changed values and bypass flags.
    if (next.graph.modulation !== prev.graph.modulation) {
      const old = new Map(prev.graph.modulation.map((c) => [c.id as string, c]));
      for (const c of next.graph.modulation) {
        if (old.get(c.id) !== c) {
          this.#engine.updateModulation(c);
          this.stats.mod++;
        }
      }
    }
    const before = new Map(prev.graph.modules.map((m) => [m.id as string, m]));
    for (const m of next.graph.modules) {
      const old = before.get(m.id);
      if (!old || old === m) continue;
      if (old.bypass !== m.bypass) {
        this.#engine.setBypass(m.id, m.bypass);
        this.stats.bypass++;
      }
      if (old.params !== m.params) {
        for (const [k, v] of Object.entries(m.params)) {
          if (old.params[k] !== v) {
            this.#engine.setParam(m.id, k, v);
            this.stats.params++;
          }
        }
      }
    }
  }
}
