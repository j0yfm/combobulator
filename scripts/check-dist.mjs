/**
 * Post-build check for a static deployment (M8). Run after `npm run build`:
 *
 *   BASE_PATH=/combobulator/ node scripts/check-dist.mjs [dist]
 *
 * Verifies that index.html references only assets under the base path that exist
 * in dist/, that the audio worklet was emitted, and that the main bundle loads it
 * from the base path (the usual way a GitHub Pages subpath deployment breaks).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const base = process.env.BASE_PATH ?? '/';
const problems = [];

const indexPath = join(dist, 'index.html');
if (!existsSync(indexPath)) {
  console.error(`check-dist: ${indexPath} not found (run the build first)`);
  process.exit(1);
}
const html = readFileSync(indexPath, 'utf8');
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:|data:|#|mailto:)/.test(u));
if (refs.length === 0) problems.push('index.html references no local assets');
for (const ref of refs) {
  if (!ref.startsWith(base)) problems.push(`index.html: "${ref}" is not under the base path ${base}`);
  else if (!existsSync(join(dist, ref.slice(base.length).split(/[?#]/)[0]))) problems.push(`index.html: "${ref}" is missing from ${dist}`);
}

const assets = existsSync(join(dist, 'assets')) ? readdirSync(join(dist, 'assets')) : [];
const worklets = assets.filter((f) => /\.worklet-[\w-]+\.js$/.test(f));
if (worklets.length === 0) problems.push('no audio worklet (assets/*.worklet-*.js) in the build');
const bundles = assets.filter((f) => f.endsWith('.js') && !worklets.includes(f)).map((f) => readFileSync(join(dist, 'assets', f), 'utf8'));
for (const w of worklets) {
  const url = `${base}assets/${w}`;
  if (!bundles.some((b) => b.includes(url))) problems.push(`no bundle loads the worklet from ${url}`);
}

if (problems.length) {
  console.error(`check-dist: ${problems.length} problem(s)\n - ${problems.join('\n - ')}`);
  process.exit(1);
}
console.log(`check-dist: ok (${refs.length} index references, ${worklets.length} worklet, base ${base})`);
