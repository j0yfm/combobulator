import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// M8 audit: layout, accessibility and performance measurements (no fixes; reports only).
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'] });
const report = {};

// React commit counter (devtools hook stub), installed before the app loads.
const hook = () => {
  window.__commits = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { isDisabled: false, supportsFiber: true, renderers: new Map(), inject(r) { this.renderers.set(1, r); return 1; }, onCommitFiberRoot() { window.__commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} };
};

async function busyPatch(page) {
  await page.evaluate(() => {
    const a = globalThis.__atelierActions;
    for (const t of ['play', 'time', 'band', 'pitch', 'comb', 'channels', 'viz']) a.insert(t);
    const ag = a.insert('agitation', 0), ctl = a.insert('control', 0), pk = a.insert('peak', 0);
    const d = globalThis.__atelierStore.getDoc();
    const id = (t) => d.graph.modules.find((m) => m.type === t).id;
    a.addModulation(ag, { moduleId: id('band'), paramId: 'freq' });
    a.addModulation(ag, { moduleId: id('comb'), paramId: 'freq' });
    a.addModulation(ctl, { moduleId: id('time'), paramId: 'feedback' });
    a.addModulation(pk, { moduleId: id('gen'), paramId: 'gain' });
  });
}

const a11yScan = () => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = (e) => {
    if (e.getAttribute('aria-label')?.trim()) return e.getAttribute('aria-label');
    const lb = e.getAttribute('aria-labelledby'); if (lb) return lb.split(' ').map((i) => document.getElementById(i)?.textContent ?? '').join(' ').trim();
    if (e.id && document.querySelector(`label[for="${e.id}"]`)) return document.querySelector(`label[for="${e.id}"]`).textContent.trim();
    const wrap = e.closest('label'); if (wrap && wrap.textContent.trim()) return wrap.textContent.trim();
    if (e.tagName === 'BUTTON' || e.getAttribute('role') === 'button' || e.getAttribute('role') === 'tab') { const t = e.textContent.trim(); if (t) return t; }
    if (e.tagName === 'SELECT') return '';
    return e.getAttribute('title')?.trim() ?? '';
  };
  const els = [...document.querySelectorAll('button, input, select, textarea, [role=button], [role=slider], [role=tab], [tabindex]:not([tabindex="-1"]), canvas')].filter(vis);
  const unnamed = [], small = [];
  for (const e of els) {
    const n = name(e);
    const isCanvas = e.tagName === 'CANVAS';
    if (!n && !(isCanvas && e.getAttribute('aria-hidden') === 'true')) unnamed.push(`${e.tagName.toLowerCase()}${e.className ? '.' + String(e.className).split(' ')[0] : ''}${e.dataset.testid ? '[' + e.dataset.testid + ']' : ''}`);
    const r = e.getBoundingClientRect();
    if (!isCanvas && (r.width < 24 || r.height < 20)) small.push(`${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} ${Math.round(r.width)}×${Math.round(r.height)}`);
  }
  // Contrast of visible text.
  const lum = (c) => { const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1]; const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return { L: 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]), a: m[3] ?? 1 }; };
  const bgOf = (e) => { for (let x = e; x; x = x.parentElement) { const b = getComputedStyle(x).backgroundColor; if (b && !/rgba\(0, 0, 0, 0\)|transparent/.test(b)) return b; } return 'rgb(12,12,14)'; };
  const low = new Map();
  for (const e of document.querySelectorAll('body *')) {
    if (!vis(e) || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const s = getComputedStyle(e);
    if (Number(s.opacity) < 0.5) continue;
    const fg = lum(s.color), bg = lum(bgOf(e));
    const ratio = (Math.max(fg.L, bg.L) + 0.05) / (Math.min(fg.L, bg.L) + 0.05);
    const size = parseFloat(s.fontSize);
    const need = size >= 18.66 || (size >= 14 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio < need) { const k = `${s.color} on ${bgOf(e)} (${ratio.toFixed(2)}:1, ${size}px)`; low.set(k, (low.get(k) ?? 0) + 1); }
  }
  const fonts = new Map();
  for (const e of document.querySelectorAll('body *')) { if (!vis(e) || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue; const k = getComputedStyle(e).fontSize; fonts.set(k, (fonts.get(k) ?? 0) + 1); }
  return { controls: els.length, unnamed: [...new Set(unnamed)].slice(0, 40), unnamedCount: unnamed.length, small: small.length, smallExamples: [...new Set(small)].slice(0, 15), lowContrast: [...low.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12), fontSizes: [...fonts.entries()].sort((a, b) => b[1] - a[1]) };
};

// ---------- layout + a11y at several sizes ----------
for (const [name, w, h, touch] of [['desktop', 1920, 1080, false], ['laptop', 1366, 768, false], ['tablet-landscape', 1180, 820, true], ['tablet-portrait', 820, 1180, true]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: false });
  const page = await ctx.newPage();
  await page.goto(URL);
  await page.evaluate(() => { indexedDB.deleteDatabase('atelier-field'); localStorage.clear(); });
  await page.reload();
  await page.waitForFunction(() => globalThis.__atelierLibrary?.getStatus().state === 'saved');
  await page.screenshot({ path: `audit-${name}-default.png` });
  await busyPatch(page);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `audit-${name}-busy.png` });
  const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth - innerWidth, topbar: (() => { const t = document.querySelector('.topbar, header'); return t ? t.scrollWidth - t.clientWidth : null; })(), topbarH: document.querySelector('.topbar, header')?.getBoundingClientRect().height }));
  report[name] = { overflow, a11y: name === 'desktop' || name === 'tablet-portrait' ? await page.evaluate(a11yScan) : undefined };
  await ctx.close();
}

// ---------- keyboard: focus visibility and reachability ----------
{
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  await page.goto(URL);
  await page.waitForFunction(() => globalThis.__atelierLibrary?.getStatus().state === 'saved');
  const stops = [];
  for (let i = 0; i < 70; i++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => {
      const e = document.activeElement; if (!e || e === document.body) return null;
      const s = getComputedStyle(e);
      const visible = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
      return { el: `${e.tagName.toLowerCase()}${e.dataset.testid ? '[' + e.dataset.testid + ']' : ''}.${String(e.className).split(' ')[0]}`, label: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24), visible };
    }));
  }
  report.keyboard = { stops: stops.length, invisibleFocus: stops.filter((s) => s && !s.visible).map((s) => s.el + ' ' + s.label), first25: stops.slice(0, 25).map((s) => s && `${s.label || s.el}${s.visible ? '' : ' (no focus ring)'}`) };
}

// ---------- performance ----------
{
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.addInitScript(hook);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto(URL);
  await page.waitForFunction(() => globalThis.__atelierLibrary?.getStatus().state === 'saved');
  const measure = async (label, ms = 5000) => {
    const m0 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const c0 = await page.evaluate(() => window.__commits);
    const msg0 = await page.evaluate(() => { window.__msgs = {}; if (!window.__msgHook) { window.__msgHook = globalThis.__atelierEngine.onReport((r) => { window.__msgs[r.type] = (window.__msgs[r.type] ?? 0) + 1; }); } return 0; });
    void msg0;
    await page.waitForTimeout(ms);
    const m1 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const c1 = await page.evaluate(() => window.__commits);
    const st = await page.evaluate(() => globalThis.__atelierEngine.getStatus());
    const msgs = await page.evaluate(() => window.__msgs);
    report.perf ??= {};
    report.perf[label] = {
      reactCommitsPerSec: +((c1 - c0) / (ms / 1000)).toFixed(1),
      mainThreadScriptPct: +((100 * (m1.ScriptDuration - m0.ScriptDuration)) / (ms / 1000)).toFixed(1),
      mainThreadTaskPct: +((100 * (m1.TaskDuration - m0.TaskDuration)) / (ms / 1000)).toFixed(1),
      layoutsPerSec: +((m1.LayoutCount - m0.LayoutCount) / (ms / 1000)).toFixed(1),
      styleRecalcsPerSec: +((m1.RecalcStyleCount - m0.RecalcStyleCount) / (ms / 1000)).toFixed(1),
      engineLoadPct: st.cpuLoad !== undefined ? +(st.cpuLoad * 100).toFixed(1) : null,
      heapMB: +(m1.JSHeapUsedSize / 2 ** 20).toFixed(1),
      messagesPerSec: Object.fromEntries(Object.entries(msgs).map(([k, v]) => [k, +(v / (ms / 1000)).toFixed(1)])),
    };
  };
  await measure('idle, audio off', 3000);
  await page.click('[data-testid=transport]');
  await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running');
  await measure('default patch playing');
  await busyPatch(page);
  await page.waitForTimeout(1000);
  await measure('all modules + 4 modulations playing');
  await page.evaluate(() => globalThis.__atelierActions.setChannels(16));
  await page.waitForTimeout(1000);
  await measure('same at 16 channels');
  await page.evaluate(() => globalThis.__atelierActions.setChannels(2));
  // Interaction cost: drag a fader for 2 s.
  const f = await page.$('.fader');
  const b = await f.boundingBox();
  const c0 = await page.evaluate(() => window.__commits);
  await page.mouse.move(b.x + 5, b.y + b.height / 2); await page.mouse.down();
  for (let i = 0; i < 60; i++) { await page.mouse.move(b.x + 5 + (i % 30) * 3, b.y + b.height / 2); await page.waitForTimeout(16); }
  await page.mouse.up();
  report.perf.faderDrag = { commitsPerMove: +(((await page.evaluate(() => window.__commits)) - c0) / 60).toFixed(2) };
  // Graph update latency: insert + remove a module.
  report.perf.graphUpdate = await page.evaluate(async () => {
    const a = globalThis.__atelierActions; const e = globalThis.__atelierEngine;
    const t0 = performance.now(); const id = a.insert('comb', 1); const rev = e.getStatus().revision;
    while (e.getStatus().appliedRevision < rev && performance.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 2));
    const t1 = performance.now(); a.remove(id);
    return { insertToAppliedMs: +(t1 - t0).toFixed(1) };
  });
  await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/audit-perf-busy.png` });
}
writeFileSync(`${process.env.OUT_DIR ?? 'test-results'}/audit-m8.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
await browser.close();
