import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 3: modulation UI and engine.
import { chromium } from '@playwright/test';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = () => page.evaluate(() => globalThis.__atelierStore.getDoc());
const notices = () => page.$$eval('.notice span', (els) => els.map((e) => e.textContent));

await page.goto(URL);
await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
await page.reload();
await page.waitForTimeout(400);
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });
const genId = (await doc()).graph.modules[0].id;
const gainId = (await doc()).graph.modules[1].id;
const agId = await page.evaluate(() => globalThis.__atelierActions.insert('agitation', 0));
await page.waitForTimeout(300);
check('Agitation card has a ◎ modulation handle', await page.isVisible(`[data-mod-source="${agId}"]`));

// Drag the handle onto Gen's component-1 frequency fader.
const handle = await page.locator(`[data-mod-source="${agId}"]`).boundingBox();
const target = page.locator(`[data-mod-target="${genId}|component[0].freq"]`);
const tb = await target.boundingBox();
await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
await page.mouse.down();
for (let k = 1; k <= 12; k++) await page.mouse.move(handle.x + (tb.x + 40 - handle.x) * (k / 12), handle.y + (tb.y + tb.height / 2 - handle.y) * (k / 12));
check('dragging draws a live modulation line', (await page.$$('.mod-wire.live')).length === 1);
await page.mouse.up();
await page.waitForTimeout(300);
let d = await doc();
check('drop created a connection to Gen › Freq', d.graph.modulation.length === 1 && d.graph.modulation[0].target.paramId === 'component[0].freq', JSON.stringify(d.graph.modulation.map((c) => c.target)));
check('modulated fader shows a modulation band and badge', await page.isVisible(`[data-mod-target="${genId}|component[0].freq"] .mod-band`) && await page.isVisible(`[data-mod-target="${genId}|component[0].freq"] .mod-badge`));
await page.evaluate((id) => globalThis.__atelierActions.updateModulation(globalThis.__atelierStore.getDoc().graph.modulation[0].id, { amount: 1 }), agId);
await page.evaluate((id) => globalThis.__atelierActions.setParam(id, 'rate', 6), agId);
await page.waitForTimeout(600);
const samples = [];
for (let k = 0; k < 8; k++) { samples.push(await page.evaluate((g) => globalThis.__atelierEngine.getModulatedValue(g, 'component[0].freq'), genId)); await page.waitForTimeout(120); }
const distinct = new Set(samples.map((v) => v?.toFixed(2))).size;
check('effective frequency moves (engine telemetry)', samples.every((v) => typeof v === 'number') && distinct >= 5, samples.map((v) => v?.toFixed(1)).join(' '));

// Assign mode: click the handle, then click three controls on two cards.
await page.click(`[data-mod-source="${agId}"]`);
check('click enters assign mode with a hint', await page.isVisible('.mod-hint'));
check('eligible controls highlight', (await page.$$('.pf.mod-ok')).length > 10);
const before = (await doc()).graph.modulation.length;
await page.click(`[data-mod-target="${genId}|spread"]`);
await page.click(`[data-mod-target="${gainId}|balance"]`);
await page.click(`[data-mod-target="${gainId}|gain"]`);
await page.click(`[data-mod-target="${genId}|detune"]`);
d = await doc();
check('assign mode added four more destinations (five in total)', d.graph.modulation.length === before + 4, `${d.graph.modulation.length}`);
const spreadNominal = d.graph.modules.find((m) => m.id === genId).params.spread;
await page.click('.mod-hint button');
check('Done leaves assign mode', !(await page.isVisible('.mod-hint')));
check('clicking a control in assign mode did not change its value', spreadNominal === undefined || spreadNominal === (await doc()).graph.modules.find((m) => m.id === genId).params.spread);

// Lines: hover the modulator → 5 lines.
await page.hover(`[data-module="${agId}"] .card-head .name`);
await page.waitForTimeout(200);
check('hovering the modulator shows its 5 modulation lines', (await page.$$('.mod-wire:not(.live)')).length === 5, `${(await page.$$('.mod-wire')).length}`);
check('destination list shows 5 rows', (await page.$$(`[data-module="${agId}"] .dest-row`)).length === 5);
await page.waitForTimeout(500);
const vals = await page.evaluate(() => { const e = globalThis.__atelierEngine; return globalThis.__atelierStore.getDoc().graph.modulation.map((c) => e.getModConnValue(c.id)); });
check('five independent instances (distinct live values)', new Set(vals.map((v) => v?.toFixed(4))).size === 5, vals.map((v) => v?.toFixed(3)).join(' '));

// Editor: open via badge, change amount → live update, not a graph recompile.
await page.mouse.move(5, 5);
await page.click(`[data-mod-target="${genId}|component[0].freq"] .mod-badge`);
check('editor opens with nominal/effective/range', await page.isVisible('.mod-editor') && (await page.textContent('.mod-summary')).includes('Effective'));
const graphsBefore = await page.evaluate(() => globalThis.__atelierSync.stats.graph);
const amt = await page.locator('.mod-editor .mod-conn .fader').first().boundingBox();
await page.mouse.move(amt.x + amt.width * 0.5, amt.y + amt.height / 2);
await page.mouse.down();
await page.mouse.move(amt.x + amt.width * 0.2, amt.y + amt.height / 2, { steps: 5 });
await page.mouse.up();
const c0 = (await doc()).graph.modulation[0];
const syncStats = await page.evaluate(() => globalThis.__atelierSync.stats);
check('amount drag edits the connection live (no graph recompile)', c0.amount < 1 && syncStats.graph === graphsBefore && syncStats.mod > 0, `amount ${c0.amount.toFixed(2)}, stats ${JSON.stringify(syncStats)}`);
await page.click('.mod-editor .mod-conn button:has-text("unipolar")');
await page.click('.mod-editor .mod-conn button:has-text("Invert")');
const c1 = (await doc()).graph.modulation[0];
check('polarity and invert edits', c1.polarity === 'unipolar' && c1.invert === true);
await page.selectOption('.mod-editor .mod-conn select >> nth=0', 'linear');
check('mapping edit', (await doc()).graph.modulation[0].mapping === 'linear');
await page.keyboard.press('Control+z');
check('undo reverts the mapping', (await doc()).graph.modulation[0].mapping === 'parameter');
await page.click('.mod-editor header button');

// Modulator modulating a modulator, and cycle refusal.
const ag2 = await page.evaluate(() => globalThis.__atelierActions.insert('agitation', 1));
await page.waitForTimeout(200);
const ok1 = await page.evaluate(([a, b]) => globalThis.__atelierActions.addModulation(a, { moduleId: b, paramId: 'rate' }), [ag2, agId]);
check('Agitation 2 can modulate Agitation 1’s rate', !!ok1);
const nBefore = (await doc()).graph.modulation.length;
const ok2 = await page.evaluate(([a, b]) => globalThis.__atelierActions.addModulation(a, { moduleId: b, paramId: 'depth' }), [agId, ag2]);
await page.waitForTimeout(100);
const n = await notices();
check('the reverse connection (a cycle) is refused with the loop named', ok2 === null && (await doc()).graph.modulation.length === nBefore && n.some((t) => /loop/.test(t)), n.join(' | '));
const okSelf = await page.evaluate((a) => globalThis.__atelierActions.addModulation(a, { moduleId: a, paramId: 'rate' }), agId);
check('self-modulation is refused', okSelf === null);

// Peak: trigger button drives its destinations.
const pk = await page.evaluate(() => globalThis.__atelierActions.insert('peak', 0));
await page.waitForTimeout(200);
await page.evaluate(([p, g]) => { globalThis.__atelierActions.setParam(p, 'clock', 0); globalThis.__atelierActions.addModulation(p, { moduleId: g, paramId: 'mix' }, { amount: -1, polarity: 'unipolar' }); }, [pk, gainId]);
await page.waitForTimeout(400);
const pre = await page.evaluate((g) => globalThis.__atelierEngine.getModulatedValue(g, 'mix'), gainId);
await page.click(`[data-module="${pk}"] .trigger-btn`);
await page.waitForTimeout(120);
const post = await page.evaluate((g) => globalThis.__atelierEngine.getModulatedValue(g, 'mix'), gainId);
check('Peak Trigger fires its envelope on the destination', pre !== undefined && post !== undefined && post < pre - 0.2, `${pre} → ${post}`);

// Show all, save/reload restore.
await page.click('.mod-showall');
await page.waitForTimeout(200);
const total = (await doc()).graph.modulation.length;
check('Show all draws every modulation line', (await page.$$('.mod-wire:not(.live)')).length === total, `${(await page.$$('.mod-wire')).length} / ${total}`);
await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m3.png` });
const before2 = JSON.stringify((await doc()).graph.modulation);
await page.waitForTimeout(1500); // autosave debounce
await page.reload();
await page.waitForTimeout(800);
check('modulation restored after reload', JSON.stringify((await doc()).graph.modulation) === before2);
check('no engine faults', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0);
check('no console errors or warnings', logs.length === 0, logs.join(' | '));
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
