/** Port keys: stable string identities for every connectable port in the DOM (data-port attribute). */
import type { AudioEndpoint } from '../../types/graph.ts';
import type { ModuleId } from '../../types/common.ts';

export type PortDir = 'in' | 'out';
export interface PortRef {
  key: string;
  dir: PortDir;
  endpoint: AudioEndpoint;
}

export function portKey(endpoint: AudioEndpoint, dir: PortDir): string {
  if (endpoint.kind === 'engine-input') return 'engine-input|out';
  if (endpoint.kind === 'engine-output') return 'engine-output|in';
  return `m|${endpoint.moduleId}|${dir}|${endpoint.port}`;
}

export function parsePortKey(key: string): PortRef | null {
  if (key === 'engine-input|out') return { key, dir: 'out', endpoint: { kind: 'engine-input' } };
  if (key === 'engine-output|in') return { key, dir: 'in', endpoint: { kind: 'engine-output' } };
  const [m, id, dir, port] = key.split('|');
  if (m !== 'm' || !id || (dir !== 'in' && dir !== 'out') || !port) return null;
  return { key, dir, endpoint: { kind: 'module', moduleId: id as ModuleId, port } };
}

/** Order two ports into (source, destination), or null if both have the same direction. */
export function orient(a: PortRef, b: PortRef): { from: AudioEndpoint; to: AudioEndpoint } | null {
  if (a.dir === b.dir) return null;
  return a.dir === 'out' ? { from: a.endpoint, to: b.endpoint } : { from: b.endpoint, to: a.endpoint };
}
