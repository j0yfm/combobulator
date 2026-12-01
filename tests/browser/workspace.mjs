import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for the M1B workspace (same flows as tests/e2e/workspace.spec.ts).
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 }, acceptDownloads: true });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = () => page.evaluate(() => globalThis.__atelierStore.getDoc());
const names = async () => (await doc()).graph.modules.map((m) => m.name);
const edges = async () => { const d = await doc(); const n = (e) => e.kind === 'module' ? d.graph.modules.find((m) => m.id === e.moduleId).name : e.kind; return d.graph.audio.map((c) => `${n(c.from)}>${n(c.to)}`).sort(); };
const level = () => page.evaluate(() => new Promise((res) => { const e = globalThis.__atelierEngine; let m = 0, n = 0; const off = e.onTelemetry((t) => { if (n++ > 0) m = Math.max(m, t.outPeak[0]); }); setTimeout(() => { off(); res(m); }, 350); }));
const dbOf = (x) => 20 * Math.log10(x);
const notices = () => page.$$eval('.notice span', (els) => els.map((e) => e.textContent));

await page.goto(URL);
await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
await page.reload();
await page.waitForTimeout(400);
check('workspace renders default patch', JSON.stringify(await names()) === '["Gen 1","Gain 1"]', JSON.stringify(await names()));
check('wires drawn for both connections', (await page.$$eval('svg.wires .wire', (w) => w.length)) === 2);

await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });
await page.waitForTimeout(400);
let lv = await level();
check('sound from Gen → Gain (≈ −21 dBFS)', Math.abs(dbOf(lv) - -21) < 0.5, `${dbOf(lv).toFixed(2)} dBFS`);

// Insert via library at the end
const slots = await page.$$('.slot .add');
await slots[slots.length - 1].click();
await page.click('.library .lib-item:has-text("Gain")');
await page.waitForTimeout(300);
check('insert via library: Gain 2 appended and chained', JSON.stringify(await edges()) === '["Gain 1>Gain 2","Gain 2>engine-output","Gen 1>Gain 1"]', JSON.stringify(await edges()));

// Fader drag: Gain 2 'Gain' fader to the left
const g2 = page.locator('section.card', { hasText: 'Gain 2' });
const fader = g2.locator('.fader', { hasText: /^Gain/ }).first();
const fb = await fader.boundingBox();
await page.mouse.move(fb.x + fb.width * 0.7, fb.y + fb.height / 2);
await page.mouse.down();
await page.mouse.move(fb.x + fb.width * 0.4, fb.y + fb.height / 2, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(400);
const g2gain = (await doc()).graph.modules[2].params.gain;
lv = await level();
check('fader drag lowers Gain 2 and the output follows', g2gain < -10 && Math.abs(dbOf(lv) - (-21 + g2gain)) < 0.6, `gain ${g2gain.toFixed(2)} dB, out ${dbOf(lv).toFixed(2)} dBFS`);
// Keyboard on fader
await fader.focus();
await page.keyboard.press('Home');
await page.waitForTimeout(200);
check('fader keyboard Home → minimum (−∞)', (await doc()).graph.modules[2].params.gain === -60);
await page.keyboard.press('Control+z');
await page.waitForTimeout(200);
check('undo restores the previous fader value (gesture = one step)', Math.abs((await doc()).graph.modules[2].params.gain - g2gain) < 1e-9, `${(await doc()).graph.modules[2].params.gain}`);

// Duplicate, reorder via ◂, bypass, remove
await g2.getByRole('button', { name: 'Duplicate Gain 2' }).click();
await page.waitForTimeout(200);
check('duplicate → Gain 3 after Gain 2', JSON.stringify(await names()) === '["Gen 1","Gain 1","Gain 2","Gain 3"]', JSON.stringify(await names()));
await page.locator('section.card', { hasText: 'Gain 3' }).getByRole('button', { name: 'Move Gain 3 left' }).click();
await page.waitForTimeout(200);
check('move left → Gain 3 before Gain 2, chain follows', JSON.stringify(await edges()) === '["Gain 1>Gain 3","Gain 2>engine-output","Gain 3>Gain 2","Gen 1>Gain 1"]', JSON.stringify(await edges()));
// HTML5 drag-and-drop reorder: drag Gain 3's grip onto the first slot after Gen 1
await page.dragAndDrop('section.card:has-text("Gain 3") .grip', '.slot >> nth=1', { force: true }); // slot after Gen 1; slots accept the pointer only once a drag has started
await page.waitForTimeout(250);
check('drag-and-drop reorder via grip', JSON.stringify(await names()) === '["Gen 1","Gain 3","Gain 1","Gain 2"]', JSON.stringify(await names()));
const lvBypassRef = await level();
await page.locator('section.card', { hasText: 'Gain 1' }).locator('button.bypass').click();
await page.waitForTimeout(400);
lv = await level();
const lvBefore = lv;
check('bypass Gain 1 → flag set and level rises by 6 dB', (await doc()).graph.modules.find((m) => m.name === 'Gain 1').bypass === true && Math.abs(dbOf(lv) - (dbOf(lvBypassRef) + 6)) < 0.6, `out ${dbOf(lv).toFixed(2)} dBFS vs before ${dbOf(lvBypassRef).toFixed(2)}`);
await page.getByRole('button', { name: 'Remove Gain 3' }).click();
await page.waitForTimeout(200);
check('remove Gain 3', JSON.stringify(await names()) === '["Gen 1","Gain 1","Gain 2"]');

// Connect by dragging: Gen out → OUT (parallel dry path)
const portCenter = async (key) => { const b = await page.locator(`[data-port="${key}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
let a = await portCenter('m|gen-1|out|out');
let b = await portCenter('engine-output|in');
await page.mouse.move(a.x, a.y);
await page.mouse.down();
await page.mouse.move((a.x + b.x) / 2, a.y + 40, { steps: 5 });
const validGlow = await page.$eval('[data-port="engine-output|in"]', (el) => el.classList.contains('valid'));
const invalidDim = await page.$eval('[data-port="engine-input|out"]', (el) => el.classList.contains('invalid'));
await page.mouse.move(b.x, b.y, { steps: 5 });
await page.mouse.up();
await page.waitForTimeout(250);
check('while dragging: valid target highlighted, same-direction port dimmed', validGlow && invalidDim);
check('drag-connect Gen → OUT adds a manual connection', (await edges()).includes('Gen 1>engine-output'), JSON.stringify(await edges()));
check('manual wire drawn in its own style', (await page.$$eval('svg.wires .wire.manual', (w) => w.length)) === 1);

// Click-to-connect producing a loop → refused with a message
const idOf = async (name) => (await doc()).graph.modules.find((m) => m.name === name).id;
await page.click(`[data-port="m|${await idOf('Gain 2')}|out|out"]`);
await page.waitForTimeout(100);
check('click-to-connect: pending mode hint shown', await page.isVisible('.connect-hint'));
const loopInvalid = await page.$eval(`[data-port="m|${await idOf('Gain 1')}|in|in"]`, (el) => el.classList.contains('invalid'));
await page.click(`[data-port="m|${await idOf('Gain 1')}|in|in"]`);
await page.waitForTimeout(200);
const ns = await notices();
check('a loop is refused (target dimmed, explanatory notice)', loopInvalid && ns.some((t) => /loop/i.test(t)), JSON.stringify(ns));

// Select a wire and delete it (manual one): click on the wire path near its middle
// Click where a user would: a visible point of the wire (not hidden under a card).
const clickWire = async (sel) => {
  const pt = await page.evaluate((sel) => {
    const path = document.querySelector(sel);
    const len = path.getTotalLength();
    const svg = path.ownerSVGElement.getBoundingClientRect();
    for (let s = 0.05; s < 0.95; s += 0.01) {
      const p = path.getPointAtLength(len * s);
      const x = svg.left + p.x, y = svg.top + p.y;
      if (document.elementFromPoint(x, y) === path) return { x, y };
    }
    return null;
  }, sel);
  if (!pt) throw new Error('no visible point on wire ' + sel);
  await page.mouse.click(pt.x, pt.y);
};
await clickWire('svg.wires .wire.manual .wire-hit');
await page.waitForTimeout(100);
check('clicking a wire selects it (× shown)', await page.isVisible('svg.wires .wire-remove'));
await page.keyboard.press('Delete');
await page.waitForTimeout(200);
check('Delete removes the selected manual wire', !(await edges()).includes('Gen 1>engine-output'));

// Remove an auto wire via its × → switches to manual
await clickWire('svg.wires .wire.auto:last-of-type .wire-hit');
await page.click('svg.wires .wire-remove');
await page.waitForTimeout(200);
const d1 = await doc();
check('removing an auto wire switches to manual routing with a notice', d1.settings.autoRoute === false && (await notices()).some((t) => /manual/i.test(t)));
await page.keyboard.press('Control+z');
await page.waitForTimeout(200);
check('undo restores the wire and auto-routing', (await doc()).settings.autoRoute === true && (await edges()).length === 3);

// Gen component tiles
const gen = page.locator('section.card', { hasText: 'Gen 1' });
await gen.locator('.tile >> nth=2').dblclick();
await page.waitForTimeout(200);
check('Gen: double-click tile 3 enables component 3', (await doc()).graph.modules[0].params['component[2].on'] === 1);
check('Gen: tile 3 selected and its panel shown', await gen.locator('.component[aria-label="Component 3"]').isVisible());

// Persistence: reload restores the session
await page.waitForTimeout(2600); // autosave debounce
const before = JSON.stringify((await doc()).graph);
await page.reload();
await page.waitForTimeout(800);
check('session restored after reload (IndexedDB)', JSON.stringify((await doc()).graph) === before);

// Export / import round trip
await page.click('[data-testid=open-patches]');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.patch-browser button:text-is("Export JSON")')]);
const path = await dl.path();
check('export downloads a .field.json file', dl.suggestedFilename().endsWith('.field.json'), dl.suggestedFilename());
await page.click('[data-testid=pb-new]');
await page.waitForTimeout(400);
check('New → default patch', JSON.stringify(await names()) === '["Gen 1","Gain 1"]');
await page.setInputFiles('[data-testid=pb-import-input]', path);
await page.waitForTimeout(600);
check('import restores the exported patch', JSON.stringify((await doc()).graph) === before);
await page.click('.patch-browser .close');

// Help, engine drawer, panic still work
await page.click('button[aria-label=Help]');
check('help panel opens', await page.isVisible('.help'));
await page.click('.help .close');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
check('Esc → panic', await page.isVisible('[data-testid=panic-release]'));

await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/ws2.png` });
const errs = logs.filter((l) => !/favicon/.test(l));
check('no console errors or warnings', errs.length === 0, errs.join(' | '));
await browser.close();
process.exit(failures ? 1 : 0);
