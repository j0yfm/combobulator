/**
 * Bundles an AudioWorklet entry and all of its imports into one standalone ES
 * module string. Shared by the Vite plugin (dev and build) and by tests.
 *
 * Why a custom bundle instead of Vite's `?worker&url`: AudioWorkletGlobalScope
 * cannot resolve bare or relative imports at runtime and has no dynamic
 * import(). The worklet must therefore be a single self-contained file. This
 * also has to hold in dev mode, where Vite would otherwise serve the unbundled
 * TypeScript graph module by module (with its own client imports).
 */

/** The subset of the esbuild API used here (passed in, so this file has no hard dependency). */
export interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<{
    outputFiles?: Array<{ path: string; text: string }>;
    metafile?: { inputs: Record<string, unknown> };
  }>;
}

export interface BundledWorklet {
  code: string;
  /** Absolute paths of every source file included (for watch and reload). */
  inputs: string[];
}

export async function bundleWorklet(
  esbuild: EsbuildLike,
  entry: string,
  opts: { minify?: boolean; sourcemap?: boolean; absWorkingDir?: string } = {},
): Promise<BundledWorklet> {
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    minify: opts.minify ?? false,
    sourcemap: opts.sourcemap ? 'inline' : false,
    metafile: true,
    logLevel: 'silent',
    legalComments: 'none',
    ...(opts.absWorkingDir ? { absWorkingDir: opts.absWorkingDir } : {}),
  });
  const file = result.outputFiles?.[0];
  if (!file) throw new Error(`Worklet bundle for ${entry} produced no output`);
  if (/\bimport\s*\(/.test(file.text)) {
    throw new Error(`Worklet bundle for ${entry} contains dynamic import(), which AudioWorkletGlobalScope does not support`);
  }
  const base = opts.absWorkingDir ?? '';
  const inputs = Object.keys(result.metafile?.inputs ?? {}).map((p) => (p.startsWith('/') || !base ? p : `${base}/${p}`));
  return { code: file.text, inputs };
}
