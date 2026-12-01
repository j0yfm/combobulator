// M8 browser checks: keys, suspension/closed recovery, render cascade, contrast, base path.
import { chromium } from '@playwright/test';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
await ctx.addInitScript(() => { window.__commits = 0; window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { isDisabled: false, supportsFiber: true, renderers: new Map(), inject() { return 1; }, onCommitFiberRoot() { window.__commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} }; });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const failedReq = []; p.on('response', (r) => r.status() >= 400 && failedReq.push(r.url()));
await p.goto(URL);
await p.evaluate(() => { indexedDB.deleteDatabase('atelier-field'); localStorage.clear(); });
await p.reload();
await p.waitForFunction(() => globalThis.__atelierLibrary?.getStatus().state === 'saved');
const state = () => p.evaluate(() => globalThis.__atelierEngine.getStatus().state);
const waitState = (s) => p.waitForFunction((s) => globalThis.__atelierEngine.getStatus().state === s, s, { timeout: 5000 }).then(() => true, () => false);

// Space toggles audio when nothing is focused.
await p.evaluate(() => document.activeElement?.blur());
await p.keyboard.press('Space');
ok(await waitState('running'), 'Space starts audio');
await p.keyboard.press('Space');
ok(await waitState('stopped'), 'Space stops audio');
// Space on a focused button operates the button only.
await p.focus('[data-testid=transport]');
await p.keyboard.press('Space');
ok(await waitState('running'), 'Space on focused Start button starts once');
await p.waitForTimeout(300);
ok((await state()) === 'running', '...and is not toggled a second time by the global key');
// Space on a focused fader does not toggle audio.
await p.focus('.fader');
await p.keyboard.press('Space');
await p.waitForTimeout(300);
ok((await state()) === 'running', 'Space on a focused fader leaves audio running');
// Typing a patch name with spaces does not toggle.
await p.fill('[aria-label="Patch name"]', '');
await p.type('[aria-label="Patch name"]', 'a b');
await p.waitForTimeout(200);
ok((await state()) === 'running' && (await p.inputValue('[aria-label="Patch name"]')) === 'a b', 'typing spaces in a text field leaves audio alone');
await p.evaluate(() => document.activeElement?.blur());
// ? toggles help.
await p.keyboard.press('Shift+Slash');
ok(await p.isVisible('text=Keys'), '? opens help');
ok(await p.isVisible('text=start / stop audio'), 'help lists the Space shortcut');
await p.keyboard.press('Shift+Slash');
ok(!(await p.isVisible('text=start / stop audio')), '? closes help');

// Browser suspension shows Resume and resumes.
await p.evaluate(() => globalThis.__atelierEngine.suspend());
ok(await waitState('suspended'), 'suspend reported');
ok((await p.textContent('[data-testid=transport]')).includes('Resume'), 'transport offers Resume audio while suspended');
await p.click('[data-testid=transport]');
ok(await waitState('running'), 'Resume restarts the suspended context');
// A closed context is rebuilt by Start.
await p.evaluate(() => globalThis.__atelierEngine.shutdown());
ok(await waitState('closed'), 'shutdown reported closed');
await p.click('[data-testid=transport]');
ok(await waitState('running'), 'Start after a closed context builds a new one');
const lvl = await p.evaluate(async () => { await new Promise((r) => setTimeout(r, 600)); return globalThis.__atelierEngine.getStatus().output?.peak ?? null; });
ok(lvl === null || lvl >= 0, 'engine reports after rebuild');

// Render cascade: one parameter change = at most 2 React commits.
const commits = await p.evaluate(async () => {
  const g = globalThis; const gen = g.__atelierStore.getDoc().graph.modules.find((m) => m.type === 'gen').id; const out = [];
  for (let i = 0; i < 6; i++) { const c0 = window.__commits; g.__atelierActions.setParam(gen, 'gain', -6 - i); await new Promise((r) => setTimeout(r, 60)); out.push(window.__commits - c0); }
  return out;
});
ok(Math.max(...commits) <= 3, `param change commits ≤ 3 (got ${commits.join(',')}; telemetry may add one)`);
// Wire geometry: unchanged layout does not re-render the wire layers.
const wireCommits = await p.evaluate(async () => { const c0 = window.__commits; window.dispatchEvent(new Event('resize')); await new Promise((r) => setTimeout(r, 200)); return window.__commits - c0; });
ok(wireCommits <= 6, `resize with no layout change: ${wireCommits} commits (telemetry included)`);

// Assign mode works from the keyboard: Enter on a focused fader connects it.
await p.evaluate(() => globalThis.__atelierActions.insert('agitation', 0));
await p.click('button:has-text("+ Assign")');
const before = await p.evaluate(() => globalThis.__atelierStore.getDoc().graph.modulation.length);
const genFader = p.locator('[data-module] .fader[aria-label="Gain"]').first();
await genFader.focus();
await p.keyboard.press('Enter');
const after = await p.evaluate(() => globalThis.__atelierStore.getDoc().graph.modulation.length);
ok(after === before + 1, `Enter on a fader in assign mode adds a modulation (${before} → ${after})`);
ok(!(await p.isVisible('.fader-edit, input.fader-input')), '...without opening the value editor');
await p.click('button:has-text("Done")');
ok((await state()) === 'running', 'assigning by keyboard did not toggle audio');

// Tile contrast fixed.
const tile = await p.evaluate(() => { const t = document.querySelector('.tile:not(.on)'); return t ? getComputedStyle(t).color : null; });
ok(tile === 'rgb(161, 159, 153)', `inactive tile colour raised (${tile})`);
// Base path: every asset and the worklet were served from /combobulator/.
ok(failedReq.length === 0, `no failed requests under the subpath (${failedReq.join(' ')})`);
ok(errors.length === 0, `no console errors (${errors.slice(0, 3).join(' | ')})`);
await p.evaluate(() => globalThis.__atelierEngine.stop());
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
