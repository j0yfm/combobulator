/** Writes the Milestone 3 test patches to tests/fixtures/patches/ (npm run fixtures). Load them in the app with Import. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { serializePatch } from '../../src/core/patch/serialize.ts';
import { allModulationPatches } from './modulationPatches.ts';
import { allModulatorPatches } from './modulatorPatches.ts';

const dir = new URL('./patches/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [name, doc] of [...allModulationPatches(), ...allModulatorPatches()]) {
  writeFileSync(new URL(`${name}.field.json`, dir), serializePatch(doc) + '\n');
  console.log(`wrote tests/fixtures/patches/${name}.field.json`);
}
