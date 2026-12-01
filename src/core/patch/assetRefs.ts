/** Which audio files a document refers to (Governing Spec §13). */
import type { ModuleInstance } from '../../types/graph.ts';
import type { PatchDocument } from '../../types/patch.ts';

/** Asset IDs referenced anywhere in the document: modules, module snapshots, patch snapshots. */
export function referencedAssetIds(doc: Pick<PatchDocument, 'graph' | 'snapshots'>): Set<string> {
  const used = new Set<string>();
  const scan = (m: ModuleInstance) => {
    for (const b of Object.values(m.assets ?? {})) if (b) used.add(b.assetId);
    for (const s of m.snapshots ?? []) for (const b of Object.values(s.assets ?? {})) if (b) used.add(b.assetId);
  };
  doc.graph.modules.forEach(scan);
  for (const s of doc.snapshots) s.graph.modules.forEach(scan);
  return used;
}
