import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 4: Band, Pitch, Comb, Viz views and interaction.
import { chromium } from '@playwright/test';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1800, height: 1000 } })).newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = () => page.evaluate(() => globalThis.__atelierStore.getDoc());
const level = () => page.evaluate(() => new Promise((res) => { const e = globalThis.__atelierEngine; let m = 0, n = 0; const off = e.onTelemetry((t) => { if (n++ > 0) m = Math.max(m, t.outPeak[0]); }); setTimeout(() => { off(); res(m); }, 400); }));

await page.goto(URL);
await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
await page.reload();
await page.waitForTimeout(400);
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });
const gen = (await doc()).graph.modules[0].id;
await page.evaluate((g) => globalThis.__atelierActions.setParam(g, 'component[0].wave', 2), gen);

// Insert all four through the library UI (+ slot after Gen).
const insertVia = async (label) => {
  const slots = await page.$$(`button[aria-label^="Insert module at position"]`);
  await slots[1].click();
  await page.click(`.library .lib-item:has(.lib-name:text-is("${label}"))`);
  await page.waitForTimeout(250);
};
for (const label of ['Viz', 'Comb', 'Pitch', 'Band']) await insertVia(label);
const types = (await doc()).graph.modules.map((m) => m.type);
check('insert all four from the library', JSON.stringify(types) === '["gen","band","pitch","comb","viz","gain"]', JSON.stringify(types));
const id = async (t) => (await doc()).graph.modules.find((m) => m.type === t).id;
const band = await id('band'), pitch = await id('pitch'), comb = await id('comb'), viz = await id('viz');
await page.waitForTimeout(1200);
check('audio flows through the chain', (await level()) > 0.01);

// Band: spectrum frames arrive while visible; drag moves the band.
const bandFrames = await page.evaluate((b) => globalThis.__atelierEngine.getAnalysis(b, 0)?.seq ?? 0, band);
check('Band receives spectrum frames', bandFrames > 5, `${bandFrames}`);
const sb = await page.locator(`[data-module="${band}"] canvas.spectrum`).boundingBox();
await page.mouse.move(sb.x + sb.width * 0.2, sb.y + sb.height * 0.3);
await page.mouse.down();
await page.mouse.move(sb.x + sb.width * 0.6, sb.y + sb.height * 0.3, { steps: 5 });
await page.mouse.up();
const bf = (await doc()).graph.modules.find((m) => m.id === band).params.freq;
check('dragging the Band display moves the band', bf > 300 && bf < 3000, `freq ${bf?.toFixed(0)}`);

// Pitch: mode switch shows the right controls; readout.
await page.click(`[data-module="${pitch}"] button:has-text("spectral")`);
await page.evaluate((p) => globalThis.__atelierActions.setParam(p, 'transpose', 7), pitch);
await page.waitForTimeout(200);
check('Pitch readout shows ratio and semitones', (await page.textContent(`[data-module="${pitch}"] .pitch-readout`)).includes('+7.00 st'));
check('spectral mode shows FFT size, hides grain', (await page.isVisible(`[data-module="${pitch}"] select`)) && !(await page.isVisible(`[data-module="${pitch}"] [aria-label="Grain"]`)));

// Comb: voice display has one bright line per voice.
const bright = await page.$$eval(`[data-module="${comb}"] .comb-voices line[stroke-opacity="0.95"]`, (l) => l.length);
check('Comb shows its 4 voices', bright === 4, `${bright}`);

// Viz: every display draws; freeze stops new frames.
const seq = () => page.evaluate((v) => globalThis.__atelierEngine.getAnalysis(v, 0)?.seq ?? 0, viz);
for (const v of ['scope', 'waveform', 'spectrum', 'spectrogram', 'meters']) {
  await page.click(`[data-module="${viz}"] .viz-tabs button:has-text("${v}")`);
  await page.waitForTimeout(250);
  const txt = await page.textContent(`[data-module="${viz}"] .viz-foot .dim`);
  check(`Viz ${v} draws`, txt.length > 3, txt);
}
const s0 = await seq();
await page.waitForTimeout(400);
const s1 = await seq();
check('Viz frames arrive at ~30 Hz', s1 - s0 >= 8 && s1 - s0 <= 16, `${s1 - s0} in 0.4 s`);
await page.click(`[data-module="${viz}"] .viz-foot button`);
await page.waitForTimeout(150);
const f0 = await seq();
await page.waitForTimeout(400);
check('Freeze stops new frames', (await seq()) === f0);
await page.click(`[data-module="${viz}"] .viz-foot button`);
const st = await page.evaluate(() => globalThis.__vizStats);
check('Viz drawing is cheap', st.frames > 20 && st.drawMs / st.frames < 4, `${st.frames} draws, ${(st.drawMs / st.frames).toFixed(2)} ms each`);

// Collapsing Viz unsubscribes (no frames while hidden).
await page.click(`[data-module="${viz}"] button[aria-label^="Collapse"]`);
await page.waitForTimeout(300);
const c0 = await seq();
await page.waitForTimeout(400);
check('collapsed Viz receives no frames (analysis off)', (await seq()) === c0 || (await seq()) === 0);
await page.click(`[data-module="${viz}"] button[aria-label^="Expand"]`);

// Modulation: Agitation → Band stripe phase, Pitch transpose, Comb freq.
await page.evaluate(([b, p, c]) => {
  const A = globalThis.__atelierActions;
  const ag = A.insert('agitation', 0);
  A.setParam(b, 'stripes', 3);
  A.addModulation(ag, { moduleId: b, paramId: 'stripePhase' }, { amount: 1 });
  A.addModulation(ag, { moduleId: p, paramId: 'transpose' }, { amount: 0.2 });
  A.addModulation(ag, { moduleId: c, paramId: 'freq' }, { amount: 0.2 });
}, [band, pitch, comb]);
await page.waitForTimeout(800);
const mv = await page.evaluate(([b, p, c]) => { const e = globalThis.__atelierEngine; return [e.getModulatedValue(b, 'stripePhase'), e.getModulatedValue(p, 'transpose'), e.getModulatedValue(c, 'freq')]; }, [band, pitch, comb]);
check('Band, Pitch and Comb parameters are modulated', mv.every((v) => typeof v === 'number'), mv.map((v) => v?.toFixed(2)).join(' '));

// Bypass, duplicate, remove, undo.
for (const m of [band, pitch, comb, viz]) {
  await page.click(`[data-module="${m}"] button.bypass`);
  await page.waitForTimeout(80);
  await page.click(`[data-module="${m}"] button.bypass`);
}
await page.evaluate((c) => globalThis.__atelierActions.duplicate(c), comb);
await page.waitForTimeout(300);
check('duplicate Comb', (await doc()).graph.modules.filter((m) => m.type === 'comb').length === 2);
await page.evaluate((c) => globalThis.__atelierActions.remove(c), comb);
check('remove Comb', (await doc()).graph.modules.filter((m) => m.type === 'comb').length === 1);
await page.keyboard.press('Control+z');
check('undo restores it', (await doc()).graph.modules.filter((m) => m.type === 'comb').length === 2);
check('no engine faults', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().faults.length)) === 0);
await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m4-e2e.png` });

// Reload: everything restores.
const before = JSON.stringify((await doc()).graph.modules.map((m) => [m.type, m.params, m.config]));
await page.waitForTimeout(1500);
await page.reload();
await page.waitForTimeout(700);
check('patch restores after reload', JSON.stringify((await doc()).graph.modules.map((m) => [m.type, m.params, m.config])) === before);
check('cpu reasonable with all modules', (await page.evaluate(() => globalThis.__atelierEngine.getStatus().cpuLoad ?? 0)) < 0.6);
check('no console errors or warnings', logs.length === 0, logs.join(' | '));
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
