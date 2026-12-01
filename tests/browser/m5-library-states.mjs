import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 5: patch library and browser, autosave, snapshots, morph, randomisation, bundles.
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ctxA = await browser.newContext({ viewport: { width: 1700, height: 1000 }, acceptDownloads: true });
const page = await ctxA.newPage();
const logs = [];
const watch = (p) => {
  p.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
  p.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
};
watch(page);
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = (p = page) => p.evaluate(() => globalThis.__atelierStore.getDoc());
const lib = (p = page) => p.evaluate(() => globalThis.__atelierLibrary.getStatus());
const mo = () => page.evaluate(() => globalThis.__atelierMorph.getStatus());
const act = (fn, ...args) => page.evaluate(([f, a]) => globalThis.__atelierActions[f](...a), [fn, args]);
const saveState = (p = page) => p.textContent('[data-testid=save-state]');
const notices = () => page.$$eval('.notice span', (els) => els.map((e) => e.textContent));
const level = () => page.evaluate(() => new Promise((res) => { const e = globalThis.__atelierEngine; let m = 0, n = 0; const off = e.onTelemetry((t) => { if (n++ > 0) m = Math.max(m, t.outPeak[0]); }); setTimeout(() => { off(); res(m); }, 300); }));

await page.goto(URL);
await page.evaluate(() => { indexedDB.deleteDatabase('atelier-field'); localStorage.clear(); });
await page.reload();
await page.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
check('library opens; first patch stored', (await lib()).patches.length === 1 && (await saveState()) === 'saved');
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });
const gen = (await doc()).graph.modules[0].id;

// ---------- autosave ----------
await act('setParam', gen, 'gain', -9);
check('an edit shows "unsaved"', (await saveState()) === 'unsaved');
const w0 = (await lib()).writes;
for (let i = 0; i < 10; i++) { await act('setParam', gen, 'gain', -10 - i); await page.waitForTimeout(80); }
await page.waitForTimeout(2600);
const w1 = (await lib()).writes;
check('autosave: one write after a burst of edits (debounced)', w1 - w0 === 1 && (await saveState()) === 'saved', `${w1 - w0} writes`);
const stored = await page.evaluate(async (id) => (await globalThis.__atelierLibrary.exportJson(id)).text, (await doc()).id);
check('autosaved content is in IndexedDB', JSON.parse(stored).graph.modules[0].params.gain === -19);
await page.keyboard.press('Control+s');
await page.waitForTimeout(500);
check('Ctrl+S saves a revision', (await doc()).meta.revision === 1 && (await notices()).some((t) => /revision 1/.test(t)));

// ---------- patch browser ----------
await page.click('[data-testid=open-patches]');
check('patch browser opens', await page.isVisible('[data-testid=patch-browser]'));
await page.fill('.meta-desc', 'A test patch');
await page.fill('.meta-tags', 'test, drone');
await page.press('.meta-tags', 'Enter');
await page.waitForTimeout(200);
check('description and tags edited', (await doc()).meta.description === 'A test patch' && JSON.stringify((await doc()).meta.tags) === '["test","drone"]');
const firstId = (await doc()).id;
await page.click('[data-testid=pb-new]');
await page.waitForTimeout(500);
check('New creates and opens a second patch', (await lib()).patches.length === 2 && (await doc()).id !== firstId);
const secondId = (await doc()).id;
await page.click(`[data-patch-id="${secondId}"] button:text-is("rename")`);
await page.fill(`[data-patch-id="${secondId}"] input[aria-label="New name"]`, 'Second');
await page.press(`[data-patch-id="${secondId}"] input[aria-label="New name"]`, 'Enter');
await page.waitForTimeout(400);
check('rename from the list', (await doc()).name === 'Second');
await page.click(`[data-patch-id="${firstId}"] .pb-name`);
await page.waitForTimeout(500);
check('open another patch', (await doc()).id === firstId && (await doc()).graph.modules[0].params.gain === -19);
await page.click(`[data-patch-id="${firstId}"] [data-testid=pb-duplicate]`);
await page.waitForTimeout(500);
check('duplicate', (await lib()).patches.some((p) => / copy$/.test(p.name)) && (await lib()).patches.length === 3);
await page.fill('.pb-search', 'drone');
await page.waitForTimeout(100);
check('search by tag', (await page.$$('[data-testid=pb-item]')).length === 2);
await page.fill('.pb-search', '');
await page.click(`[data-patch-id="${secondId}"] [data-testid=pb-delete]`);
await page.click(`[data-patch-id="${secondId}"] [data-testid=pb-confirm-delete]`);
await page.waitForTimeout(500);
check('delete asks first, then removes', (await lib()).patches.length === 2);
await page.click('.notice-action:text-is("Undo")');
await page.waitForTimeout(500);
check('Undo brings the deleted patch back', (await lib()).patches.some((p) => p.id === secondId));
await page.click(`[data-patch-id="${firstId}"] [data-testid=pb-history]`);
await page.waitForTimeout(300);
const histRows = await page.$$('[data-testid=pb-history-list] li');
check('history lists the saved revision', histRows.length >= 1 && /saved · rev 1/.test(await histRows[0].textContent()), await histRows[0]?.textContent());
await page.click('.patch-browser .close');

// ---------- module snapshots, locks, selected randomisation ----------
const comb = await act('insert', 'comb', 1);
await page.waitForTimeout(300);
await page.click('[data-testid=open-states]');
await page.click('[data-testid=tab-module]');
await page.selectOption('[data-testid=module-select]', comb);
await page.click('[data-testid=snap-module]');
await page.waitForTimeout(200);
const combDoc = async () => (await doc()).graph.modules.find((m) => m.id === comb);
const f0 = (await combDoc()).params.freq;
await act('setParam', comb, 'freq', 1500);
await page.click('[data-testid=module-snap] .snap-name');
await page.waitForTimeout(200);
check('module snapshot recall', (await combDoc()).params.freq === f0, `${(await combDoc()).params.freq}`);
await page.click('[data-testid=param-list] li:has(.param-pick:text-is("Freq")) [data-testid=lock]');
await page.waitForTimeout(150);
check('lock a parameter', JSON.stringify((await doc()).random.locked[comb]) === '["freq"]');
let lockedHeld = true;
for (let i = 0; i < 5; i++) { await page.click('[data-testid=rand-module]'); await page.waitForTimeout(80); if ((await combDoc()).params.freq !== f0) lockedHeld = false; }
check('module randomise never changes a locked parameter', lockedHeld && (await combDoc()).params.decay !== undefined);
const before = (await combDoc()).params;
await page.click('[data-testid=param-list] li:has(.param-pick:text-is("Damping")) input[type=checkbox]');
await page.click('[data-testid=rand-selected]');
await page.waitForTimeout(150);
const after = (await combDoc()).params;
const changedKeys = Object.keys(after).filter((k) => after[k] !== before[k]);
check('randomise selected changes only the ticked parameter', changedKeys.length <= 1 && changedKeys.every((k) => k === 'damping'), JSON.stringify(changedKeys));

// ---------- randomise tab: seeds ----------
await page.click('[data-testid=tab-random]');
await page.fill('[data-testid=rand-seed]', '1234');
await page.click('[data-testid=rand-patch]');
await page.waitForTimeout(150);
const r1 = JSON.stringify((await doc()).graph.modules.map((m) => m.params));
check('patch randomise records the seed', (await doc()).random.lastSeed === 1234);
await page.keyboard.press('Control+z');
await page.waitForTimeout(150);
await page.click('[data-testid=rand-patch]');
await page.waitForTimeout(150);
check('same seed from the same state → same result', JSON.stringify((await doc()).graph.modules.map((m) => m.params)) === r1);
await page.keyboard.press('Control+z');

// ---------- patch snapshots and morph ----------
await page.click('[data-testid=tab-morph]');
await act('setParam', comb, 'mix', 0.1);
await act('setParam', comb, 'decay', 200);
await page.fill('input[aria-label="New snapshot name"]', 'Dry');
await page.click('[data-testid=snap-patch]');
await act('setParam', comb, 'mix', 0.9);
await act('setParam', comb, 'decay', 5000);
await page.fill('input[aria-label="New snapshot name"]', 'Ringing');
await page.click('[data-testid=snap-patch]');
await page.waitForTimeout(200);
check('two patch snapshots', JSON.stringify((await doc()).snapshots.map((s) => s.name)) === '["Dry","Ringing"]');
await page.selectOption('select[aria-label="Morph start"]', { label: 'Dry' });
await page.selectOption('select[aria-label="Morph target"]', { label: 'Ringing' });
await page.waitForTimeout(150);
check('morph summary shown', /2 parameters glide/.test((await page.textContent('[data-testid=morph-summary]')) ?? ''), await page.textContent('[data-testid=morph-summary]'));
await page.$eval('[data-testid=morph-position]', (el) => { const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(el, '0.5'); el.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(150);
const mid = await combDoc();
check('slider at 50%: mix halfway, decay geometric', Math.abs(mid.params.mix - 0.5) < 0.01 && Math.abs(mid.params.decay - 1000) < 30, `mix ${mid.params.mix}, decay ${mid.params.decay}`);
await page.fill('input[aria-label="Morph duration in seconds"]', '1.5');
await page.waitForTimeout(100);
// Re-plan after the settings change, from A at 0.
await page.selectOption('select[aria-label="Morph start"]', { label: 'current state' });
await page.selectOption('select[aria-label="Morph start"]', { label: 'Dry' });
await page.$eval('[data-testid=morph-position]', (el) => { const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(el, '0'); el.dispatchEvent(new Event('input', { bubbles: true })); });
const cpu0 = await page.evaluate(() => globalThis.__atelierEngine.getStatus().cpuLoad);
const mixBeforeRun = (await combDoc()).params.mix;
await page.click('[data-testid=morph-play]');
await page.waitForTimeout(700);
const running = await mo();
check('morph runs over time', running.running && running.position > 0.2 && running.position < 0.8, `${running.position}`);
check('top bar shows morph progress', /States ◐/.test(await page.textContent('[data-testid=open-states]')));
await page.waitForTimeout(1200);
const done = await mo();
check('morph reaches B and stops', !done.running && done.position === 1 && (await combDoc()).params.mix === 0.9);
check('engine load stays low during the morph', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().cpuLoad)) < 0.6, `${cpu0}`);
await page.keyboard.press('Control+z');
await page.waitForTimeout(150);
check('the whole morph is one undo step (back to the state before Play)', (await combDoc()).params.mix === mixBeforeRun, `${(await combDoc()).params.mix} vs ${mixBeforeRun}`);
await page.keyboard.press('Control+Shift+z');

// Ping-pong, Esc stops.
await page.selectOption('select[aria-label="Morph mode"]', 'pingpong');
await page.selectOption('select[aria-label="Morph start"]', { label: 'current state' });
await page.selectOption('select[aria-label="Morph start"]', { label: 'Dry' });
await page.click('[data-testid=morph-play]');
await page.waitForTimeout(2300);
check('ping-pong keeps going', (await mo()).running && (await mo()).legs >= 1);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
check('Esc stops the morph (and panics)', !(await mo()).running);
await page.click('[data-testid=panic-release]');
await page.selectOption('select[aria-label="Morph mode"]', 'once');

// Structural morph: the target has an extra module.
await act('recallPatchSnap', (await doc()).snapshots[0].id);
await act('insert', 'pitch', 2);
await page.waitForTimeout(200);
await page.fill('input[aria-label="New snapshot name"]', 'With pitch');
await page.click('[data-testid=snap-patch]');
await act('recallPatchSnap', (await doc()).snapshots[0].id);
await page.waitForTimeout(300);
const graphs0 = await page.evaluate(() => globalThis.__atelierSync.stats.graph);
await page.click('[data-testid=patch-snap]:has-text("With pitch") [data-testid=snap-morph-to]');
let peakDuring = 0;
for (let i = 0; i < 6; i++) peakDuring = Math.max(peakDuring, await level());
await page.waitForTimeout(400);
const graphs = (await page.evaluate(() => globalThis.__atelierSync.stats.graph)) - graphs0;
check('structural morph: one graph change, target reached', graphs === 1 && (await doc()).graph.modules.some((m) => m.type === 'pitch'), `${graphs} graph changes`);
check('structural morph: no burst, no faults', peakDuring < 1.01 && (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0, `peak ${peakDuring.toFixed(3)}`);
await page.click('.states-panel .close');

// ---------- persistence of all of it ----------
await page.waitForTimeout(300);
const full = JSON.stringify({ s: (await doc()).snapshots.map((s) => s.name), r: (await doc()).random.locked, m: (await doc()).graph.modules.map((m) => [m.type, m.snapshots.length]) });
await page.reload();
await page.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
const full2 = JSON.stringify({ s: (await doc()).snapshots.map((s) => s.name), r: (await doc()).random.locked, m: (await doc()).graph.modules.map((m) => [m.type, m.snapshots.length]) });
check('snapshots, locks and module snapshots survive a reload', full === full2, full2);

// ---------- audio bundle: export here, import in a fresh browser profile ----------
const playId = await act('insert', 'play', 0);
await page.evaluate(async (id) => {
  const sr = 48000, n = 24000, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 10) * 12000), true);
  await globalThis.__atelierActions.loadFile(id, 'sample', new File([buf], 'tone.wav', { type: 'audio/wav' }));
}, playId);
await page.waitForTimeout(800);
const assetId = (await doc()).assets[0]?.id;
check('audio file loaded into Play', !!assetId);
await page.click('[data-testid=open-patches]');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.patch-browser button:text-is("Export + audio")')]);
const zipPath = await dl.path();
const zipBytes = readFileSync(zipPath);
check('bundle downloads as .field.zip with the audio inside', dl.suggestedFilename().endsWith('.field.zip') && zipBytes.length > 48000, `${zipBytes.length} bytes`);

const ctxB = await browser.newContext({ viewport: { width: 1500, height: 900 } });
const pageB = await ctxB.newPage();
watch(pageB);
await pageB.goto(URL);
await pageB.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
await pageB.click('[data-testid=open-patches]');
await pageB.setInputFiles('[data-testid=pb-import-input]', zipPath);
await pageB.waitForTimeout(1500);
const dB = await doc(pageB);
const assetState = 'n/a';
const storedB = await pageB.evaluate((id) => globalThis.__atelierAssets.isStored(id), assetId);
check('fresh profile: bundle import opens the patch with its audio stored', dB.assets[0]?.id === assetId && storedB && dB.snapshots.length === 3, `asset ${assetState}, snapshots ${dB.snapshots.length}`);
check('fresh profile: Play shows the file', /tone\.wav|48\.0 kHz/.test((await pageB.textContent(`[data-module="${playId}"]`)) ?? ''));

// JSON without audio in yet another profile: reference kept, reported missing.
const [dlj] = await Promise.all([page.waitForEvent('download'), page.click('.patch-browser button:text-is("Export JSON")')]);
const ctxC = await browser.newContext();
const pageC = await ctxC.newPage();
await pageC.goto(URL);
await pageC.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
await pageC.evaluate(async (text) => globalThis.__atelierLibrary.importFile('x.field.json', new TextEncoder().encode(text)), readFileSync(await dlj.path(), 'utf8'));
await pageC.waitForTimeout(800);
const cNotes = await pageC.$$eval('.notice span', (els) => els.map((e) => e.textContent));
check('JSON without audio: reference kept and reported missing', (await doc(pageC)).assets[0]?.id === assetId && cNotes.some((t) => /not stored on this machine/.test(t)), cNotes.join(' | '));

// ---------- migration of an older file ----------
const old = JSON.parse(readFileSync('tests/fixtures/patches/m4-spectral-lab.field.json', 'utf8'));
old.schemaVersion = 1; delete old.meta; old.random = { masterSeed: old.random.masterSeed, reproducible: true }; old.settings = { morphDurationMs: 2000, autoRoute: true };
await page.evaluate(async (text) => globalThis.__atelierLibrary.importFile('old.field.json', new TextEncoder().encode(text)), JSON.stringify(old));
await page.waitForTimeout(500);
check('an older (schema 1) file imports and is upgraded', (await doc()).schemaVersion === 3 && (await doc()).graph.modules.length === old.graph.modules.length);

await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m5-e2e.png` });
check('no faults', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0);
const bad = logs.filter((l) => !/AudioContext was not allowed/.test(l));
check('no console errors or warnings', bad.length === 0, bad.slice(0, 4).join(' | '));
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
await browser.close();
process.exit(failures ? 1 : 0);
