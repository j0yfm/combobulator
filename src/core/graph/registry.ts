import type { ModuleDescriptor } from '../../types/modules.ts';
import type { ParamLayout } from '../../types/parameters.ts';
import type { JsonObject } from '../../types/common.ts';
import { buildLayout } from '../parameters/ParameterSet.ts';
import { checkSpec } from '../parameters/spec.ts';

/** Read-only lookup of module descriptors by type ID. Shared by both threads. */
export interface DescriptorRegistry {
  get(type: string): ModuleDescriptor | undefined;
  list(): readonly ModuleDescriptor[];
}

export function createDescriptorRegistry(descriptors: readonly ModuleDescriptor[]): DescriptorRegistry {
  const map = new Map<string, ModuleDescriptor>();
  for (const d of descriptors) {
    if (map.has(d.type)) throw new Error(`Duplicate module type "${d.type}"`);
    const problems = d.params(d.defaultConfig()).flatMap(checkSpec);
    if (problems.length) throw new Error(`Invalid parameters in "${d.type}": ${problems.join('; ')}`);
    map.set(d.type, d);
  }
  return { get: (t) => map.get(t), list: () => [...map.values()] };
}

/** Parameter layout for a descriptor under a specific config. */
export function layoutFor(desc: ModuleDescriptor, config: Readonly<JsonObject>): ParamLayout {
  return buildLayout(desc.params(desc.sanitizeConfig({ ...config })));
}
