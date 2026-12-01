/** Patch document creation (Governing Spec §13). */
import type { PatchId, Seed } from '../../types/common.ts';
import type { PatchDocument, RandomSettings } from '../../types/patch.ts';
import { PATCH_FORMAT, PATCH_SCHEMA_VERSION } from '../../types/patch.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { addModule, autoChain, createGraph, createModuleInstance, hashSeed, newId } from '../graph/ops.ts';
import { DEFAULT_MAP } from '../channels/map.ts';

export const APP_VERSION = '1.0.0';

export const defaultMeta = (): PatchDocument['meta'] => ({ description: '', tags: [], revision: 0 });

export const defaultRandomSettings = (masterSeed: Seed): RandomSettings => ({
  masterSeed,
  reproducible: true,
  lastSeed: null,
  intensity: 0.5,
  locked: {},
  skipModules: [],
  modulation: { vary: true, add: 0 },
});

export function emptyPatch(opts: { name?: string; channels?: number; seed?: Seed } = {}): PatchDocument {
  const now = Date.now();
  const id = newId('patch') as PatchId;
  return {
    format: PATCH_FORMAT,
    schemaVersion: PATCH_SCHEMA_VERSION,
    id,
    name: opts.name ?? 'Untitled',
    createdAt: now,
    modifiedAt: now,
    appVersion: APP_VERSION,
    audio: { channels: opts.channels ?? 2, inputMap: DEFAULT_MAP, outputMap: DEFAULT_MAP, outputs: null, labels: [] },
    graph: createGraph(),
    snapshots: [],
    meta: defaultMeta(),
    random: defaultRandomSettings(opts.seed ?? hashSeed(id)),
    assets: [],
    settings: { morphDurationMs: 4000, morphCurve: 'smooth', morphMode: 'once', autoRoute: true },
  };
}

/** The patch a fresh session starts with: Gen → Gain → output. */
export function defaultPatch(registry: DescriptorRegistry): PatchDocument {
  const doc = emptyPatch({ name: 'First patch' });
  let graph = doc.graph;
  const gen = registry.get('gen');
  const gain = registry.get('gain');
  if (gen) graph = addModule(graph, createModuleInstance(gen, { id: 'gen-1', name: 'Gen 1' }));
  if (gain) graph = addModule(graph, createModuleInstance(gain, { id: 'gain-1', name: 'Gain 1', params: { gain: -6 } }));
  return { ...doc, graph: autoChain(graph, registry) };
}
