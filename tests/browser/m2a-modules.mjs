import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 2A: Play (WAV + AIFF loading, transport, waveform, scrub), Time, Gain meter, randomise.
import { chromium } from '@playwright/test';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = () => page.evaluate(() => globalThis.__atelierStore.getDoc());
const level = () => page.evaluate(() => new Promise((res) => { const e = globalThis.__atelierEngine; let m = 0, n = 0; const off = e.onTelemetry((t) => { if (n++ > 0) m = Math.max(m, t.outPeak[0]); }); setTimeout(() => { off(); res(m); }, 400); }));

function wav(seconds, freq, sr = 44100) {
  const n = Math.round(seconds * sr), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * freq * i / sr) * (1 - i / n)), 44 + i * 2);
  return b;
}
function aiff(seconds, freq, sr = 48000) {
  const n = Math.round(seconds * sr), data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16BE(Math.round(10000 * Math.sin(2 * Math.PI * freq * i / sr)), i * 2);
  const comm = Buffer.alloc(18); comm.writeUInt16BE(1, 0); comm.writeUInt32BE(n, 2); comm.writeUInt16BE(16, 6);
  // 48000 as 80-bit extended: exponent 15 (2^15 = 32768), mantissa 48000/32768
  comm.writeUInt16BE(16383 + 15, 8); comm.writeUInt32BE(Math.round((48000 / 32768) * 2 ** 31), 10);
  const ssndHead = Buffer.alloc(8);
  const chunk = (id, body) => { const h = Buffer.alloc(8); h.write(id, 0); h.writeUInt32BE(body.length, 4); return Buffer.concat([h, body]); };
  const body = Buffer.concat([Buffer.from('AIFF'), chunk('COMM', comm), chunk('SSND', Buffer.concat([ssndHead, data]))]);
  const h = Buffer.alloc(8); h.write('FORM', 0); h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
}

await page.goto(URL);
await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
await page.reload();
await page.waitForTimeout(400);
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });

// Replace the Gen with Play: remove Gen 1, insert Play at the start.
const genId = (await doc()).graph.modules[0].id;
await page.evaluate((id) => globalThis.__atelierActions.remove(id), genId);
const playId = await page.evaluate(() => globalThis.__atelierActions.insert('play', 0));
await page.waitForTimeout(200);
check('Play card renders with Load button', await page.isVisible(`[data-module="${playId}"] .play-file button`));

await page.setInputFiles(`[data-module="${playId}"] input[type=file]`, { name: 'tone.wav', mimeType: 'audio/wav', buffer: wav(2, 330) });
await page.waitForFunction((id) => { const d = globalThis.__atelierStore.getDoc(); return d.assets.length === 1 && document.querySelector(`[data-module="${id}"] .meta`); }, playId, { timeout: 8000 });
const meta = await page.textContent(`[data-module="${playId}"] .meta`);
check('WAV loaded: metadata shows native 44.1 kHz, mono, 2 s', /44\.1 kHz · mono · 0:02\.00/.test(meta), meta);
await page.waitForTimeout(500);
let lv = await level();
check('Play is audible after loading', lv > 0.05, `peak ${lv.toFixed(3)}`);
const pos1 = await page.evaluate((id) => globalThis.__atelierEngine.getModuleScalar(id, 0), playId);
await page.waitForTimeout(300);
const pos2 = await page.evaluate((id) => globalThis.__atelierEngine.getModuleScalar(id, 0), playId);
check('playhead telemetry advances', pos2 > pos1 || pos2 < pos1 - 0.5, `${pos1} → ${pos2}`);

await page.click(`[data-module="${playId}"] button[aria-label=Pause]`);
await page.waitForTimeout(250);
lv = await level();
check('Pause silences', lv < 0.002, `peak ${lv}`);
// Scrub: drag across the waveform while paused.
const box = await page.locator(`[data-module="${playId}"] canvas.waveform`).boundingBox();
await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
await page.mouse.down();
const scrubLevel = page.evaluate(() => new Promise((res) => { const e = globalThis.__atelierEngine; let m = 0; const off = e.onTelemetry((t) => { m = Math.max(m, t.outPeak[0]); }); setTimeout(() => { off(); res(m); }, 500); }));
for (let k = 0; k < 20; k++) { await page.mouse.move(box.x + box.width * (0.2 + k * 0.01), box.y + box.height / 2); await page.waitForTimeout(20); }
await page.mouse.up();
check('scrubbing while paused is audible', (await scrubLevel) > 0.02);
await page.click(`[data-module="${playId}"] button[aria-label=Play]`);
await page.waitForTimeout(300);
check('Play resumes', (await level()) > 0.05);

// AIFF replaces the file.
await page.setInputFiles(`[data-module="${playId}"] input[type=file]`, { name: 'tone.aif', mimeType: 'audio/aiff', buffer: aiff(1.5, 220) });
await page.waitForFunction(() => globalThis.__atelierStore.getDoc().assets[0]?.fileName === 'tone.aif', null, { timeout: 8000 });
const meta2 = await page.textContent(`[data-module="${playId}"] .meta`);
check('AIFF decoded (48 kHz mono 1.5 s); old asset ref pruned', /48\.0 kHz · mono · 0:01\.50/.test(meta2) && (await doc()).assets.length === 1, meta2);

// Time module after Play.
const timeId = await page.evaluate(() => globalThis.__atelierActions.insert('time', 1));
await page.waitForTimeout(400);
check('Time card renders with tap tiles', (await page.$$eval(`[data-module="${timeId}"] .tiles .tile`, (t) => t.length)) === 4);
check('chain is Play → Time → Gain → output', JSON.stringify((await doc()).graph.modules.map((m) => m.type)) === '["play","time","gain"]');
lv = await level();
check('audio passes through Time', lv > 0.05, `peak ${lv.toFixed(3)}`);
// Feedback to max: must stay bounded.
await page.evaluate((id) => globalThis.__atelierActions.setParam(id, 'feedback', 1.2), timeId);
await page.waitForTimeout(1500);
lv = await level();
check('Time at 120% feedback stays bounded (limiter ceiling)', lv <= 1.0 && lv > 0.01, `peak ${lv.toFixed(3)}`);
await page.evaluate((id) => globalThis.__atelierActions.setParam(id, 'feedback', 0.3), timeId);

// Gain meter readout updates.
await page.waitForTimeout(500);
const readout = await page.textContent('.db-readout');
check('Gain dB meter shows a level', /^[+−-]?\d/.test(readout.replace('−', '-')), readout);

// Randomise via the dice button: one undo step.
const before = JSON.stringify((await doc()).graph.modules[1].params);
await page.click(`[data-module="${timeId}"] button[aria-label^=Randomise]`);
const after = JSON.stringify((await doc()).graph.modules[1].params);
check('dice randomises Time', before !== after);
await page.keyboard.press('Control+z');
check('undo restores pre-randomise values', JSON.stringify((await doc()).graph.modules[1].params) === before);

// Bypass and parameter changes while running cause no faults.
await page.click(`[data-module="${timeId}"] button.bypass`);
await page.waitForTimeout(200);
await page.click(`[data-module="${timeId}"] button.bypass`);
check('no engine faults', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0);

// Reload: session restores the Play file from IndexedDB.
await page.reload();
await page.waitForTimeout(500);
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });
await page.waitForTimeout(1200);
const meta3 = await page.textContent(`[data-module="${playId}"] .meta`).catch(() => null);
check('after reload the file is restored from IndexedDB', /48\.0 kHz/.test(meta3 ?? ''), meta3);
check('restored Play is audible', (await level()) > 0.02);
await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m2a.png`, fullPage: true });
check('no console errors or warnings', logs.length === 0, logs.join(' | '));
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
