/**
 * Runs every browser suite in this folder against a built app and summarises.
 * Start the app first (see README.md in this folder); APP_URL overrides the address.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2);
const suites = readdirSync(dir)
  .filter((f) => f.endsWith('.mjs') && f !== 'run-all.mjs' && f !== 'audit.mjs')
  .filter((f) => only.length === 0 || only.some((o) => f.includes(o)))
  .sort();
let failed = 0;
for (const f of suites) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', join(dir, f)], { encoding: 'utf8', timeout: 600_000 });
  const out = `${r.stdout}${r.stderr}`;
  const passes = (out.match(/^(PASS|ok) /gm) ?? []).length;
  const fails = (out.match(/^FAIL/gm) ?? []).length;
  const ok = r.status === 0 && fails === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${f.padEnd(24)} ${String(passes).padStart(3)} passed${fails ? `, ${fails} failed` : ''}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (!ok) console.log(out.split('\n').filter((l) => /^FAIL|Error/.test(l)).slice(0, 10).map((l) => `     ${l}`).join('\n'));
}
console.log(failed ? `\n${failed} suite(s) failed` : `\nall ${suites.length} suites passed`);
process.exit(failed ? 1 : 0);
