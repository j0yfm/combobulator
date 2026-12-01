/**
 * Patch bundles (`.field.zip`): the patch JSON plus the audio files it uses,
 * so a patch can move to another machine complete (Governing Spec §13).
 *
 *   manifest.json   PatchBundleManifest (format, version, asset paths, missing files)
 *   patch.json      the patch, exactly as a .field.json export
 *   audio/<id>-<file name>   the original file bytes (never re-encoded)
 *   README.txt      what this is, for someone who unzips it by hand
 *
 * Asset IDs are the SHA-256 of the file bytes, so on import the same bytes
 * produce the same ID and the patch's references resolve without rewriting.
 */
import type { PatchBundleManifest, PatchDocument } from '../types/patch.ts';
import type { AssetId } from '../types/common.ts';
import { serializePatch } from '../core/patch/serialize.ts';
import { referencedAssetIds } from '../core/patch/assetRefs.ts';
import { readZip, writeZip, type ZipEntry } from './zip.ts';

export const BUNDLE_FORMAT = 'atelier-field/bundle';

export interface BundleAsset {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

const safe = (name: string) => name.replace(/[^\w.\- ]+/g, '_').slice(0, 80) || 'audio';

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/**
 * Build a bundle. `getAsset` returns a stored file's bytes, or null when the
 * file isn't stored here (those are listed in the manifest as missing; the
 * patch still references them and can be relinked after import).
 */
export async function writeBundle(
  doc: PatchDocument,
  getAsset: (id: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>,
  opts: { appVersion: string; now?: number },
): Promise<{ data: Uint8Array; manifest: PatchBundleManifest }> {
  const enc = new TextEncoder();
  const used = referencedAssetIds(doc);
  const manifest: PatchBundleManifest = {
    format: BUNDLE_FORMAT,
    bundleVersion: 1,
    patchFile: 'patch.json',
    assets: [],
    missing: [],
    appVersion: opts.appVersion,
    exportedAt: opts.now ?? Date.now(),
  };
  const entries: ZipEntry[] = [];
  for (const ref of doc.assets) {
    if (!used.has(ref.id)) continue;
    const a = await getAsset(ref.id);
    if (!a) {
      manifest.missing.push({ id: ref.id, fileName: ref.fileName });
      continue;
    }
    const path = `audio/${ref.id}-${safe(ref.fileName)}`;
    manifest.assets.push({ id: ref.id, path, fileName: ref.fileName, mimeType: a.mimeType || ref.mimeType, byteSize: a.bytes.length });
    entries.push({ name: path, data: a.bytes });
  }
  const readme = [
    `Combobulator patch bundle: "${doc.name}"`,
    '',
    'patch.json      the patch (import it on its own, or import this whole .zip)',
    'audio/          the audio files the patch uses, unchanged',
    'manifest.json   which file is which',
    manifest.missing.length ? `\nNot included (they weren't stored on the exporting machine): ${manifest.missing.map((m) => m.fileName).join(', ')}` : '',
  ].join('\n');
  const head: ZipEntry[] = [
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2)) },
    { name: 'patch.json', data: enc.encode(serializePatch(doc)) },
    { name: 'README.txt', data: enc.encode(readme) },
  ];
  return { data: writeZip([...head, ...entries], { now: manifest.exportedAt }), manifest };
}

export async function readBundle(bytes: Uint8Array): Promise<{ patchText: string; assets: BundleAsset[]; manifest: PatchBundleManifest | null; warnings: string[] }> {
  const files = await readZip(bytes);
  const dec = new TextDecoder();
  const warnings: string[] = [];
  let manifest: PatchBundleManifest | null = null;
  const m = files.get('manifest.json');
  if (m) {
    try {
      const raw = JSON.parse(dec.decode(m)) as PatchBundleManifest;
      if (raw && raw.format === BUNDLE_FORMAT) manifest = raw;
    } catch {
      warnings.push('The bundle manifest is damaged; audio files were matched by name.');
    }
  }
  // patch.json, or the only .json file if it was renamed.
  const patchName = manifest?.patchFile && files.has(manifest.patchFile) ? manifest.patchFile : [...files.keys()].find((k) => k.endsWith('patch.json')) ?? [...files.keys()].find((k) => k.endsWith('.json') && k !== 'manifest.json');
  if (!patchName) throw new Error('The bundle contains no patch.json');
  const assets: BundleAsset[] = [];
  if (manifest) {
    for (const a of manifest.assets) {
      const data = files.get(a.path);
      if (!data) {
        warnings.push(`${a.fileName} is listed in the bundle but missing from it.`);
        continue;
      }
      assets.push({ id: a.id as AssetId, fileName: a.fileName, mimeType: a.mimeType, bytes: data });
    }
    for (const x of manifest.missing ?? []) warnings.push(`${x.fileName} wasn't included when the bundle was made; relink it in its Play module.`);
  } else {
    for (const [name, data] of files) {
      const mm = /^audio\/(a_[0-9a-f]+)-(.+)$/.exec(name);
      if (mm) assets.push({ id: mm[1]!, fileName: mm[2]!, mimeType: '', bytes: data });
    }
  }
  return { patchText: dec.decode(files.get(patchName)!), assets, manifest, warnings };
}
