import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 6: browser channel limits, discrete multichannel rendering in the real
// worklet (OfflineAudioContext), channel UI, mapping, per-channel controls, transitions, persistence.
// Run with: node --experimental-strip-types --no-warnings e2e-m6.mjs
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { layoutFor } from '../../src/core/graph/registry.ts';
import { toNormalized } from '../../src/core/parameters/mapping.ts';

const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1700, height: 1000 } })).newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const results = {};
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = () => page.evaluate(() => globalThis.__atelierStore.getDoc());
const act = (fn, ...args) => page.evaluate(([f, a]) => globalThis.__atelierActions[f](...a), [fn, args]);
const status = () => page.evaluate(() => globalThis.__atelierEngine.getStatus());

await page.goto(URL);
await page.evaluate(() => { indexedDB.deleteDatabase('atelier-field'); localStorage.clear(); });
await page.reload();
await page.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });

// ---------- A. What this browser supports ----------
const caps = await page.evaluate(async () => {
  const r = {};
  const ctx = new AudioContext();
  r.maxChannelCount = ctx.destination.maxChannelCount;
  r.sampleRate = ctx.sampleRate;
  const tryIt = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.name}`; } };
  r.offline32 = tryIt(() => new OfflineAudioContext(32, 128, 48000));
  r.offline33 = tryIt(() => new OfflineAudioContext(33, 128, 48000));
  await ctx.audioWorklet.addModule(document.querySelector('link[rel=modulepreload][href*=worklet]')?.href ?? '/combobulator/assets/' + 'x');
  await ctx.close();
  return r;
}).catch(async () => page.evaluate(() => { const c = new AudioContext(); const r = { maxChannelCount: c.destination.maxChannelCount, sampleRate: c.sampleRate }; const t = (f) => { try { f(); return 'ok'; } catch (e) { return e.name; } }; r.offline32 = t(() => new OfflineAudioContext(32, 128, 48000)); r.offline33 = t(() => new OfflineAudioContext(33, 128, 48000)); c.close(); return r; }));
results.caps = caps;
check('browser: real output device channels reported', caps.maxChannelCount >= 1, `destination.maxChannelCount = ${caps.maxChannelCount}`);
check('browser: 32-channel offline rendering supported, 33 refused', caps.offline32 === 'ok' && caps.offline33 !== 'ok', `32: ${caps.offline32}, 33: ${caps.offline33}`);

// ---------- B. The real engine worklet, rendered offline at every width ----------
function laneShiftPatch(n) {
  // One 300 Hz sine, duplicated to every channel (Channels), then Pitch in shift mode with per-channel offsets:
  // channel c is shifted by +60·c Hz, so every channel carries its own frequency.
  let d = cmd.setChannels(defaultPatch(R), n);
  const G = d.graph.modules[0].id;
  d = cmd.setParam(d, R, G, 'component[0].freq', 300).doc;
  d = cmd.setParam(d, R, G, 'component[0].wave', 0).doc;
  d = cmd.setParam(d, R, G, 'gain', -6).doc;
  const ch = cmd.insertModule(d, R, 'channels', 1);
  d = ch.doc;
  for (const [k, v] of Object.entries({ inputs: 1, outputs: 32, layout: 1 })) d = cmd.setParam(d, R, ch.id, k, v).doc;
  const p = cmd.insertModule(d, R, 'pitch', 2);
  d = cmd.setParam(p.doc, R, p.id, 'mode', 2).doc;
  const spec = layoutFor(R.get('pitch'), {}).specs.find((s) => s.id === 'shift');
  const base = toNormalized(spec, 0);
  d = cmd.setLaneOffsets(d, R, p.id, 'shift', Array.from({ length: n }, (_, c) => toNormalized(spec, 60 * c) - base));
  return d.graph;
}
const widths = [1, 2, 4, 6, 8, 16, 24, 32];
for (const n of widths) {
  const r = await page.evaluate(async ([n, graph]) => {
    let ctx;
    const platform = {
      createContext: () => (ctx = new OfflineAudioContext(n, 48000, 48000)),
      createEngineNode: (c, o) => new AudioWorkletNode(c, 'atelier-field-engine', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [o.hardwareOutputChannels], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete', processorOptions: { hardwareOutputChannels: o.hardwareOutputChannels } }),
      createGain: (c) => c.createGain(),
    };
    const eng = globalThis.__atelierEngineOn(platform, n);
    const t0 = performance.now();
    await eng.init();
    eng.setOutputChannels(n);
    const g = eng.setGraph(graph);
    try { await eng.start(); } catch { /* an offline context can't be resumed before rendering */ }
    // The worklet applies messages on its own thread: wait until it confirms the graph before rendering.
    const want = eng.getStatus().revision;
    for (let i = 0; i < 20 && eng.getStatus().appliedRevision < want; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    const applied = eng.getStatus().appliedRevision >= want;
    const buf = await ctx.startRendering();
    const ms = performance.now() - t0;
    const out = [];
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const x = buf.getChannelData(c).subarray(24000);
      let s = 0, zc = 0, pk = 0;
      for (let i = 1; i < x.length; i++) { s += x[i] * x[i]; if ((x[i - 1] < 0) !== (x[i] < 0)) zc++; pk = Math.max(pk, Math.abs(x[i])); }
      out.push({ rms: Math.sqrt(s / x.length), freq: (zc / 2) / (x.length / 48000), peak: pk });
    }
    return { applied, ok: g.ok, channels: buf.numberOfChannels, hw: eng.getStatus().hardwareOutputChannels, faults: eng.getStatus().faults.length, ms, out };
  }, [n, laneShiftPatch(n)]);
  results[`render${n}`] = { channels: r.channels, ms: Math.round(r.ms), freqs: r.out.map((o) => Math.round(o.freq)) };
  const good = r.out.every((o, c) => o.rms > 0.005 && Math.abs(o.freq - (300 + 60 * c)) < 3 && o.peak <= 1);
  if (!good || !r.ok || r.hw !== n) console.log('   detail', JSON.stringify({ applied: r.applied, ok: r.ok, hw: r.hw, ch: r.channels, faults: r.faults, out: r.out.slice(0, 4).map((o) => [o.rms.toFixed(3), o.freq.toFixed(1), o.peak.toFixed(2)]) }));
  check(`real worklet, ${n} channel${n > 1 ? 's' : ''}: every channel discrete with its own frequency`, r.ok && r.channels === n && r.hw === n && r.faults === 0 && good, `${r.out.map((o) => Math.round(o.freq)).slice(0, 8).join('/')}${n > 8 ? '/…' : ''} Hz, 1 s in ${Math.round(r.ms)} ms`);
}

// ---------- C. Channel UI in the app ----------
await page.click('[data-testid=transport]');
await page.waitForFunction(() => document.querySelector('[data-testid=engine-state]')?.textContent === 'running', null, { timeout: 8000 });
await page.click('[data-testid=open-channels]');
check('channels panel opens', await page.isVisible('[data-testid=channels-panel]'));
await page.click('[data-testid=bus-8]');
await page.waitForTimeout(300);
const st8 = await status();
check('bus preset 8: patch and engine at 8 channels', (await doc()).audio.channels === 8 && st8.channels === 8, `hardware outputs in use: ${st8.hardwareOutputChannels} of ${st8.maxHardwareChannels}`);
const mapText = await page.textContent('[data-testid=output-map-text]');
check('output map explains the fold on this device', st8.hardwareOutputChannels >= 8 ? /one to one/.test(mapText) : /8 → \d: folded/.test(mapText), mapText);
check('output activity shown', await page.isVisible('[data-testid=output-activity]'));
// Matrix: clicking a cell switches to an explicit matrix; emptying channel 1's column flags it as unrouted.
await page.click('[data-testid=output-map] .map-cell >> nth=0');
await page.waitForTimeout(200);
const om = (await doc()).audio.outputMap;
check('clicking a map cell switches to an explicit matrix', om.kind === 'matrix');
check('a channel left without a destination is flagged (never silently dropped)', await page.isVisible('[data-testid=output-map-unrouted]'), await page.textContent('[data-testid=output-map-unrouted]').catch(() => ''));
await page.selectOption('select[aria-label="Bus → outputs (8 → ' + st8.hardwareOutputChannels + ') mode"]', 'rules');
await page.waitForTimeout(200);
check('back to rules', (await doc()).audio.outputMap.kind === 'auto');
await page.fill('input[aria-label="Label for channel 1"]', 'near');
await page.fill('input[aria-label="Label for channel 8"]', 'ceiling');
await page.waitForTimeout(150);
check('channel labels', JSON.stringify((await doc()).audio.labels) === JSON.stringify(['near', '', '', '', '', '', '', 'ceiling']));
await page.selectOption('[data-testid=outputs-select]', '1');
await page.waitForTimeout(200);
check('explicit output count', (await doc()).audio.outputs === 1 && (await status()).hardwareOutputChannels === 1);
await page.selectOption('[data-testid=outputs-select]', 'auto');
await page.waitForTimeout(200);
check('automatic output count', (await doc()).audio.outputs === null && (await status()).hardwareOutputChannels === Math.min(8, st8.maxHardwareChannels));
await page.click('.channels-panel .close');

// Channels module + per-channel editor.
const chId = await act('insert', 'channels', 1);
await page.waitForTimeout(300);
check('Channels module: placement grid', await page.isVisible(`[data-module="${chId}"] [data-testid=channels-grid]`));
const gen = (await doc()).graph.modules.find((m) => m.type === 'gen').id;
await page.click(`[data-module="${gen}"] [data-testid=ch-params-open]`);
check('per-channel editor: one bar per channel', (await page.$$(`[data-module="${gen}"] [data-testid=ch-bar]`)).length === 8);
await page.click(`[data-module="${gen}"] [data-testid=ch-pattern-ramp]`);
await page.waitForTimeout(150);
const lanes = (await doc()).graph.modules.find((m) => m.id === gen).lanes;
check('ramp pattern sets per-channel gain offsets', lanes && lanes.gain.length === 8 && lanes.gain[0] < 0 && lanes.gain[7] > 0, JSON.stringify(lanes?.gain));
// Drag one bar.
const bar = await page.$(`[data-module="${gen}"] [data-testid=ch-bar] >> nth=3`);
const bb = await bar.boundingBox();
await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height * 0.5);
await page.mouse.down();
await page.mouse.move(bb.x + bb.width / 2, bb.y + 2, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(150);
check('dragging a bar sets that channel', (await doc()).graph.modules.find((m) => m.id === gen).lanes.gain[3] > 0.8);
const lv = await page.evaluate((id) => Array.from(globalThis.__atelierEngine.getModuleLevels(id) ?? []), gen);
check('module meter shows each channel', lv.length === 8, `${lv.length} lanes`);

// Channel-scoped modulation via the connection editor.
const ag = await act('insert', 'agitation', 0);
await page.waitForTimeout(200);
await page.evaluate(([a, g]) => globalThis.__atelierActions.addModulation(a, { moduleId: g, paramId: 'gain' }), [ag, gen]);
await page.waitForTimeout(200);
const connId = (await doc()).graph.modulation[0].id;
await act('updateModulation', connId, { lanes: [0, 2, 4], perChannel: true });
await page.waitForTimeout(300);
const conn = (await doc()).graph.modulation[0];
check('connection scoped to channels 1, 3, 5, independent per channel', JSON.stringify(conn.lanes) === '[0,2,4]' && conn.perChannel === true);
await page.evaluate(() => document.querySelector('[data-testid=mod-badge], .mod-badge')?.click());

// ---------- D. Transitions while playing ----------
const peaks = [];
for (const n of [2, 16, 1, 6, 32, 4]) {
  await page.selectOption('select[aria-label="Bus channels"]', String(n));
  await page.waitForTimeout(350);
  const s = await status();
  peaks.push(s.faults.length);
}
const s = await status();
check('bus width changes while running (2 → 16 → 1 → 6 → 32 → 4): no faults, engine follows', s.channels === 4 && peaks.every((f) => f === 0), `cpu ${(s.cpuLoad * 100).toFixed(0)}%`);
await page.selectOption('select[aria-label="Bus channels"]', '32');
await page.waitForTimeout(1500);
results.cpu32 = (await status()).cpuLoad;
check('32-channel bus with Gen, Channels, Agitation runs in real time', (await status()).cpuLoad < 0.9, `engine load ${(results.cpu32 * 100).toFixed(0)}%`);
await page.selectOption('select[aria-label="Bus channels"]', '8');

// ---------- E. Persistence and stereo compatibility ----------
await page.waitForTimeout(2600);
const before = JSON.stringify({ a: (await doc()).audio, l: (await doc()).graph.modules.find((m) => m.id === gen).lanes, c: (await doc()).graph.modulation[0] });
await page.reload();
await page.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
const after = JSON.stringify({ a: (await doc()).audio, l: (await doc()).graph.modules.find((m) => m.id === gen)?.lanes, c: (await doc()).graph.modulation[0] });
check('channel settings, per-channel values and connection scope survive a reload', before === after);
const stereo = readFileSync('tests/fixtures/patches/m5-evolving-states.field.json', 'utf8');
await page.evaluate(async (t) => globalThis.__atelierLibrary.importFile('s.field.json', new TextEncoder().encode(t)), stereo);
await page.waitForTimeout(500);
await page.click('[data-testid=transport]');
await page.waitForTimeout(1200);
check('a stereo patch from M5 loads (schema upgraded) and plays as stereo', (await doc()).schemaVersion === 3 && (await doc()).audio.channels === 2 && (await status()).faults.length === 0);

await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m6-e2e.png` });
const bad = logs.filter((l) => !/AudioContext was not allowed/.test(l));
check('no console errors or warnings', bad.length === 0, bad.slice(0, 4).join(' | '));
writeFileSync(`${process.env.OUT_DIR ?? 'test-results'}/m6-results.json`, JSON.stringify(results, null, 2));
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
await browser.close();
process.exit(failures ? 1 : 0);
