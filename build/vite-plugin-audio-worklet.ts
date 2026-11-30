/**
 * Vite plugin: AudioWorklet modules as base-aware URLs.
 *
 *   import engineWorkletUrl from 'virtual:atelier-worklet/engine';
 *   await ctx.audioWorklet.addModule(engineWorkletUrl);
 *
 * build  the worklet entry is bundled by esbuild into one file, emitted as
 *        `assets/<name>.worklet-<hash>.js`; the import resolves to
 *        `${base}assets/<name>.worklet-<hash>.js`, so it works under a GitHub
 *        Pages subpath such as /atelier-field/
 * dev    the import resolves to `${base}@atelier-worklet/<name>.js`, served by
 *        a middleware that re-bundles on each request. Edits to any file in
 *        the worklet's import graph trigger a full page reload, because
 *        worklets cannot be hot-swapped.
 */
import type { Plugin } from 'vite';
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { bundleWorklet } from './bundle-worklet.ts';

const PREFIX = 'virtual:atelier-worklet/';
const DEV_PATH = '@atelier-worklet/';

export function audioWorkletPlugin(entries: Record<string, string>): Plugin {
  let base = '/';
  let root = process.cwd();
  let command: 'build' | 'serve' = 'serve';
  const devInputs = new Set<string>();

  return {
    name: 'atelier-audio-worklet',

    configResolved(config) {
      base = config.base.endsWith('/') ? config.base : `${config.base}/`;
      root = config.root;
      command = config.command;
    },

    resolveId(id) {
      return id.startsWith(PREFIX) ? `\0${id}` : null;
    },

    async load(id) {
      if (!id.startsWith(`\0${PREFIX}`)) return null;
      const name = id.slice(PREFIX.length + 1);
      const entry = entries[name];
      if (!entry) this.error(`Unknown audio worklet "${name}". Known: ${Object.keys(entries).join(', ')}`);
      if (command === 'build') {
        const { code, inputs } = await bundleWorklet(esbuild, resolve(root, entry!), { minify: true, absWorkingDir: root });
        for (const f of inputs) this.addWatchFile(resolve(root, f));
        const hash = createHash('sha256').update(code).digest('hex').slice(0, 8);
        const fileName = `assets/${name}.worklet-${hash}.js`;
        this.emitFile({ type: 'asset', fileName, source: code });
        return `export default ${JSON.stringify(base + fileName)};`;
      }
      return `export default ${JSON.stringify(`${base}${DEV_PATH}${name}.js`)};`;
    },

    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const at = url.indexOf(DEV_PATH);
        if (at < 0) return next();
        const name = url.slice(at + DEV_PATH.length).replace(/\.js$/, '');
        const entry = entries[name];
        if (!entry) return next();
        try {
          const { code, inputs } = await bundleWorklet(esbuild, resolve(root, entry), { sourcemap: true, absWorkingDir: root });
          inputs.forEach((f) => devInputs.add(resolve(root, f)));
          res.setHeader('Content-Type', 'text/javascript');
          res.setHeader('Cache-Control', 'no-store');
          res.end(code);
        } catch (err) {
          res.statusCode = 500;
          res.end(`/* worklet bundle failed: ${String((err as Error)?.message ?? err)} */`);
        }
      });
    },

    handleHotUpdate(ctx) {
      if (devInputs.has(ctx.file)) {
        ctx.server.ws.send({ type: 'full-reload' });
        return [];
      }
      return undefined;
    },
  };
}
