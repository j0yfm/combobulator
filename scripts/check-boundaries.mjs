#!/usr/bin/env node
/**
 * Architecture boundary check. Fails the build when code crosses a layer
 * boundary that ARCHITECTURE.md forbids. It runs without dependencies: a
 * regex scan of import specifiers is enough for this codebase's conventions.
 *
 * Rules
 *  1. Audio-thread code (core, dsp, runtime, worklets, module descriptors and
 *     kernels) must not import React, UI, app, storage or the main-thread engine,
 *     and must not touch window/document. It has to run inside an
 *     AudioWorkletGlobalScope and under plain Node for tests.
 *  2. UI code must not import audio-thread internals (dsp, runtime, kernels).
 *     It talks to the engine only through src/audio/engine (the facade) and
 *     to the patch through src/core.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const src = join(root, 'src');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const rel = (p) => relative(src, p).split(sep).join('/');

const isAudioThread = (r) =>
  r.startsWith('core/') ||
  r.startsWith('audio/dsp/') ||
  r.startsWith('audio/runtime/') ||
  r.startsWith('audio/modulation/') ||
  r.startsWith('audio/worklets/') ||
  /^modules\/.+\/(descriptor|kernel)\.ts$/.test(r) ||
  /^modules\/registry\.(descriptors|kernels)\.ts$/.test(r) ||
  r.startsWith('types/');

const isUi = (r) => r.startsWith('ui/') || r.startsWith('app/') || /^modules\/.+\/view\.tsx$/.test(r);

const forbiddenForAudioThread = [/^react/, /\/ui\//, /\/app\//, /\/storage\//, /\/audio\/engine\//, /\/audio\/io\//];
const forbiddenForUi = [/\/audio\/dsp\//, /\/audio\/runtime\//, /\/audio\/modulation\//, /\/audio\/worklets\//, /kernel(\.ts)?$/, /registry\.kernels/];
// App-level code (src/app) follows the UI rule as well: it may use the engine facade, never audio-thread internals.

const importRe = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

const violations = [];
for (const file of walk(src)) {
  const r = rel(file);
  const text = readFileSync(file, 'utf8');
  const specs = [...text.matchAll(importRe)].map((m) => m[1] ?? m[2]);
  if (isAudioThread(r)) {
    for (const s of specs) {
      // Normalise relative specifiers into a /-delimited form we can pattern-match.
      const probe = s.startsWith('.') ? '/' + join(r, '..', s).split(sep).join('/') : s;
      if (forbiddenForAudioThread.some((re) => re.test(probe))) violations.push(`${r}: audio-thread code imports "${s}"`);
    }
    if (/(?<![/\w.])(window|document)\.[a-zA-Z]/.test(text.replace(/from\s*['"][^'"]*['"]/g, ""))) violations.push(`${r}: audio-thread code references window/document`);
  }
  if (isUi(r)) {
    for (const s of specs) {
      const probe = s.startsWith('.') ? '/' + join(r, '..', s).split(sep).join('/') : s;
      if (forbiddenForUi.some((re) => re.test(probe))) violations.push(`${r}: UI code imports audio-thread internals "${s}"`);
    }
  }
}

if (violations.length) {
  console.error('Architecture boundary violations:\n  ' + violations.join('\n  '));
  process.exit(1);
}
console.log('Architecture boundaries OK');
