import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 3B: modulator views with the example patches.
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const fx = (n) => readFileSync(`tests/fixtures/patches/${n}.field.json`, 'utf8');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1700, height: 1100 } })).newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const load = async (name) => {
  await page.evaluate(async (text) => globalThis.__atelierLibrary.importFile('p.field.json', new TextEncoder().encode(text)), fx(name));
  await page.waitForTimeout(400);
};
const idOf = (name) => page.evaluate((n) => globalThis.__atelierStore.getDoc().graph.modules.find((m) => m.name === n)?.id, name);

await page.goto(URL);
await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
await page.reload();
await page.waitForTimeout(400);
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });

// 1. Agitation field
await load('m3b-1-agitation-field');
const ag = await idOf('Agitation');
check('patch 1 loads: six destinations', (await page.$$(`[data-module="${ag}"] .dest-row`)).length === 6);
const w0 = await page.evaluate((id) => globalThis.__atelierEngine.getModSourceHistory(id)?.write ?? 0, ag);
await page.waitForTimeout(500);
const w1 = await page.evaluate((id) => globalThis.__atelierEngine.getModSourceHistory(id)?.write ?? 0, ag);
check('Agitation scope receives its trajectory (~375 values per second)', w1 - w0 > 120, `${w1 - w0} in 0.5 s`);
check('scope canvas and seed note shown', await page.isVisible(`[data-module="${ag}"] canvas.source-scope`) && (await page.textContent(`[data-module="${ag}"] .scope-foot`)).includes('Seed 23'));
const before = await page.evaluate(() => { const e = globalThis.__atelierEngine; return globalThis.__atelierStore.getDoc().graph.modulation.map((c) => e.getModConnRaw(c.id)); });
check('six distinct destination trajectories', new Set(before.map((v) => v?.toFixed(4))).size === 6, before.map((v) => v?.toFixed(3)).join(' '));
await page.click(`[data-module="${ag}"] .scope-foot button`);
check('Restart command accepted (no faults)', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0);

// 2. Macro
await load('m3b-2-macro');
const ctl = await idOf('Macro');
check('patch 2 loads: Macro drives six parameters', (await page.$$(`[data-module="${ctl}"] .dest-row`)).length === 6);
check('Control shows a large Macro fader, output readout and curve', await page.isVisible(`[data-module="${ctl}"] .macro-fader .fader`) && await page.isVisible(`[data-module="${ctl}"] .macro-curve`));
const fb = await page.locator(`[data-module="${ctl}"] .macro-fader .fader`).boundingBox();
await page.mouse.move(fb.x + 5, fb.y + fb.height / 2);
await page.mouse.down();
await page.mouse.move(fb.x + fb.width - 2, fb.y + fb.height / 2, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(900);
const outText = await page.textContent(`[data-module="${ctl}"] .macro-num`);
const time = await idOf('Time');
const delay = await page.evaluate((t) => globalThis.__atelierEngine.getModulatedValue(t, 'time'), time);
check('dragging the macro moves the output and every destination', parseFloat(outText) > 50 && delay !== undefined && delay < 300, `output ${outText}, delay ${delay?.toFixed(1)} ms`);

// 3. Peak triggers
await load('m3b-3-peak-triggers');
const pkA = await idOf('Peak (audio)');
const pkB = await idOf('Peak (events)');
check('Peak shows Trigger, contour and scope', await page.isVisible(`[data-module="${pkA}"] .trigger-btn`) && await page.isVisible(`[data-module="${pkA}"] .env-contour`) && await page.isVisible(`[data-module="${pkA}"] canvas.source-scope`));
check('Peak (audio) has its Trig input wired from Gen', (await page.evaluate((p) => globalThis.__atelierStore.getDoc().graph.audio.filter((c) => c.to.moduleId === p).length, pkA)) === 1);
await page.waitForTimeout(3000);
const stA = await page.evaluate((p) => Array.from(globalThis.__atelierEngine.getModSourceStats(p) ?? []), pkA);
check('audio-triggered Peak fires from the bursting Gen', stA[2] >= 2, `stats ${stA.map((v) => v.toFixed(3)).join(' ')}`);
check('input level meter and threshold line drawn', await page.isVisible(`[data-module="${pkA}"] .trig-meter .thr`));
const pkC = await idOf('Peak (Trig in)');
const stC = await page.evaluate((p) => Array.from(globalThis.__atelierEngine.getModSourceStats(p) ?? []), pkC);
check('Trig-in Peak fires from its Agitation', stC[2] >= 1, `${stC[2]}`);
const sel = await page.$eval(`[data-module="${pkB}"] .trig-src select`, (s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent) }));
check('events Peak listens to Play (selectable list of event sources)', sel.options.includes('Play') && sel.value !== '', JSON.stringify(sel));
const n0 = (await page.evaluate((p) => globalThis.__atelierEngine.getModSourceStats(p)?.[2] ?? 0, pkB));
await page.click(`[data-module="${pkB}"] .trigger-btn`);
await page.waitForTimeout(300);
const n1 = (await page.evaluate((p) => globalThis.__atelierEngine.getModSourceStats(p)?.[2] ?? 0, pkB));
check('Trigger button fires (counted)', n1 === n0 + 1, `${n0} → ${n1}`);
await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m3b-e2e.png` });
check('no engine faults', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0);
check('no console errors or warnings', logs.length === 0, logs.join(' | '));
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
