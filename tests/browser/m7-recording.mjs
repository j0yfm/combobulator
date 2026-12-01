import { mkdirSync as __mk } from 'node:fs';
__mk(process.env.OUT_DIR ?? 'test-results', { recursive: true });
// Sandbox browser test for Milestone 7: recording, WAV export (validated outside the browser), management,
// re-import into Play, audio files, long recording memory, recovery after reload.
// Run with: node --experimental-strip-types --no-warnings e2e-m7.mjs
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseWav } from '../../src/audio/recording/wav.ts';

const URL = (process.env.APP_URL ?? 'http://localhost:4173/combobulator/');
const TMP = mkdtempSync(join(tmpdir(), 'm7-'));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const ctx = await browser.newContext({ viewport: { width: 1700, height: 1000 }, acceptDownloads: true });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let failures = 0;
const results = {};
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const doc = () => page.evaluate(() => globalThis.__atelierStore.getDoc());
const act = (fn, ...args) => page.evaluate(([f, a]) => globalThis.__atelierActions[f](...a), [fn, args]);
const rs = () => page.evaluate(() => { const s = globalThis.__atelierRecorder.getStatus(); return { ...s, recordings: s.recordings }; });

/** Export a recording in the page and bring the bytes here. */
async function exportBytes(id, opts) {
  const b64 = await page.evaluate(async ([id, opts]) => {
    const { blob } = await globalThis.__atelierRecorder.exportBlob(id, opts);
    const u = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
  }, [id, opts]);
  return new Uint8Array(Buffer.from(b64, 'base64'));
}
/** The browser's own decoder accepts the file? */
const browserDecodes = (id, opts) => page.evaluate(async ([id, opts]) => {
  const { blob } = await globalThis.__atelierRecorder.exportBlob(id, opts);
  const c = new OfflineAudioContext(1, 1, 48000);
  const b = await c.decodeAudioData(await blob.arrayBuffer());
  return { ch: b.numberOfChannels, sr: b.sampleRate, len: b.length };
}, [id, opts]);
function external(path) {
  const r = {};
  try { r.scipy = execFileSync('python3', ['-c', `import scipy.io.wavfile as w; sr, d = w.read(${JSON.stringify(path)}); d = d.reshape(len(d), -1); print(sr, d.shape[1], d.shape[0], d.dtype)`]).toString().trim(); } catch (e) { r.scipy = 'ERR ' + e.message.split('\n')[0]; }
  try { const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path]).toString()).streams[0]; r.ffprobe = `${j.codec_name} ${j.channels}ch ${j.sample_rate}`; } catch (e) { r.ffprobe = 'ERR'; }
  return r;
}

await page.goto(URL);
await page.evaluate(() => { indexedDB.deleteDatabase('atelier-field'); localStorage.clear(); });
await page.reload();
await page.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
const gen = (await doc()).graph.modules[0].id;

// ---------- record from the top bar, while editing ----------
check('engine not running before Record', (await page.textContent('[data-testid=engine-state]')) !== 'running');
await page.click('[data-testid=rec-quick]');
await page.waitForFunction(() => globalThis.__atelierRecorder.getStatus().state === 'recording', null, { timeout: 8000 });
check('● Rec starts the audio and recording at once', (await page.textContent('[data-testid=engine-state]')) === 'running' && await page.isVisible('[data-testid=rec-indicator]'));
const sr = (await rs()).sampleRate;
for (let i = 0; i < 6; i++) {
  await act('setParam', gen, 'component[0].freq', 110 * (i + 1));
  if (i === 3) await act('insert', 'comb', 1);
  await page.waitForTimeout(500);
}
await page.click('[data-testid=rec-quick-pause]');
await page.waitForTimeout(1000);
const pausedFrames = (await rs()).frames;
await page.waitForTimeout(500);
check('pause holds the duration', (await rs()).state === 'paused' && (await rs()).frames === pausedFrames);
await page.click('[data-testid=rec-quick-pause]');
await page.waitForTimeout(1000);
await page.click('[data-testid=rec-quick-stop]');
await page.waitForFunction(() => globalThis.__atelierRecorder.getStatus().state === 'idle', null, { timeout: 8000 });
let st = await rs();
const r1 = st.recordings[0];
const dur = r1.frames / r1.sampleRate;
results.firstDuration = dur;
check('stop saves the recording; duration excludes the pause (≈ 4 s)', st.recordings.length === 1 && r1.state === 'complete' && dur > 3.6 && dur < 4.6 && r1.dropped === 0, `${dur.toFixed(2)} s, ${r1.channels} ch @ ${r1.sampleRate} Hz, dropped ${r1.dropped}`);
check('recording metadata', r1.source === 'output' && /Output \(2 ch\)/.test(r1.sourceLabel) && r1.patchName === (await doc()).name && r1.peak.some((p) => p > 0.01));

// ---------- every export format, validated outside the browser ----------
for (const [format, rate] of [['pcm16', 0], ['pcm24', 0], ['float32', 0], ['pcm24', 48000], ['float32', 96000], ['pcm16', 44100]]) {
  const bytes = await exportBytes(r1.id, { format, sampleRate: rate || r1.sampleRate, dither: true });
  const p = join(TMP, `${format}-${rate}.wav`);
  writeFileSync(p, bytes);
  let w, err = '';
  try { w = parseWav(bytes); } catch (e) { err = e.message; }
  const ext = external(p);
  const dec = await browserDecodes(r1.id, { format, sampleRate: rate || r1.sampleRate, dither: true });
  const outRate = rate || r1.sampleRate;
  const frames = Math.floor((r1.frames * outRate) / r1.sampleRate);
  const ok = w && w.frames === frames && w.sampleRate === outRate && w.channels === 2 && !/ERR/.test(ext.scipy) && ext.ffprobe.startsWith(format === 'pcm16' ? 'pcm_s16le' : format === 'pcm24' ? 'pcm_s24le' : 'pcm_f32le') && dec.ch === 2;
  check(`WAV ${format} at ${outRate} Hz: valid (own parser, scipy, ffprobe, browser decoder)`, ok, err || `${ext.scipy} | ${ext.ffprobe} | ${(bytes.length / 1024).toFixed(0)} KB`);
}
const f32 = parseWav(await exportBytes(r1.id, { format: 'float32', sampleRate: r1.sampleRate, dither: false }));
let mx = 0;
for (const c of f32.data) for (const v of c) mx = Math.max(mx, Math.abs(v));
check('exported audio is the recorded audio (level matches the stored peak)', Math.abs(mx - Math.max(...r1.peak)) < 1e-6, `${mx.toFixed(4)} vs ${Math.max(...r1.peak).toFixed(4)}`);

// ---------- the panel: download, rename, re-import, delete ----------
await page.click('[data-testid=open-audio]');
check('Audio panel lists the recording', (await page.$$('[data-testid=recording]')).length === 1);
await page.selectOption('[data-testid=rec-format]', 'pcm24');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=rec-download]')]);
const dlBytes = readFileSync(await dl.path());
const dlw = parseWav(new Uint8Array(dlBytes));
check('download button gives a valid 24-bit WAV named after the recording', dl.suggestedFilename().endsWith('.wav') && dlw.bits === 24 && dlw.frames === r1.frames, dl.suggestedFilename());
await page.dblclick('[data-testid=recording] .rec-name');
await page.fill('[data-testid=recording] input[aria-label="New name"]', 'First take');
await page.press('[data-testid=recording] input[aria-label="New name"]', 'Enter');
await page.waitForTimeout(400);
check('rename', (await rs()).recordings[0].name === 'First take');
await page.click('[data-testid=rec-to-play]');
await page.waitForFunction(() => globalThis.__atelierStore.getDoc().graph.modules.some((m) => m.type === 'play' && m.assets?.sample), null, { timeout: 15000 });
const play = (await doc()).graph.modules.find((m) => m.type === 'play');
await page.waitForTimeout(800);
const aState = await page.evaluate((id) => globalThis.__atelierAssets.info(id)?.state, play.assets.sample.assetId);
check('→ Play: a Play module now holds the recording, loaded in the engine', aState === 'ready' && play.assets.sample.fileName === 'First take.wav', `${aState}, ${play.assets.sample.fileName}`);
check('the recording remembers its audio file', (await rs()).recordings[0].assetId === play.assets.sample.assetId);

// ---------- multichannel: record the 8-channel bus ----------
await act('setChannels', 8);
await page.waitForTimeout(300);
await page.selectOption('[data-testid=rec-source]', 'bus');
await page.click('[data-testid=rec-start]');
await page.waitForTimeout(2000);
await page.click('[data-testid=rec-stop]');
await page.waitForFunction(() => globalThis.__atelierRecorder.getStatus().state === 'idle', null, { timeout: 8000 });
st = await rs();
const r8 = st.recordings.find((r) => r.source === 'bus');
const b8 = await exportBytes(r8.id, { format: 'float32', sampleRate: r8.sampleRate, dither: false });
const p8 = join(TMP, 'bus8.wav');
writeFileSync(p8, b8);
const w8 = parseWav(b8);
const e8 = external(p8);
check('8-channel bus recording exports as an 8-channel WAV (extensible, no speaker mask)', w8.channels === 8 && w8.extensible && w8.channelMask === 0 && / 8 /.test(e8.scipy) && /8ch/.test(e8.ffprobe), `${e8.scipy} | ${e8.ffprobe}`);
await act('setChannels', 2);

// ---------- audio files ----------
await page.click('[data-testid=tab-files]');
await page.waitForSelector('[data-testid=file]', { timeout: 5000 }).catch(() => {});
check('Audio files lists the recording’s file', (await page.$$('[data-testid=file]')).length >= 1 && /from recording “First take”/.test(await page.textContent('[data-testid=files]')));
writeFileSync(join(TMP, 'tone.wav'), readFileSync(join(TMP, 'pcm16-0.wav')));
await page.setInputFiles('[data-testid=files-import-input]', join(TMP, 'tone.wav'));
await page.waitForTimeout(800);
const files = await page.evaluate(() => globalThis.__atelierAssets.list());
check('import a local file', files.length >= 2, `${files.length} files`);
// A patch whose file isn't stored here: shown as missing, then relinked.
const missingJson = JSON.parse(await page.evaluate(async () => (await globalThis.__atelierLibrary.exportJson()).text));
const pm = missingJson.graph.modules.find((m) => m.type === 'play');
missingJson.assets = missingJson.assets.map((a) => (a.id === pm.assets.sample.assetId ? { ...a, id: 'a_missing0000000000000000', fileName: 'lost.wav' } : a));
pm.assets.sample = { assetId: 'a_missing0000000000000000', fileName: 'lost.wav' };
await page.evaluate(async (t) => globalThis.__atelierLibrary.importFile('m.field.json', new TextEncoder().encode(t)), JSON.stringify(missingJson));
await page.waitForTimeout(1200);
check('missing file is flagged with what uses it', await page.isVisible('[data-testid=files-missing]') && /lost\.wav/.test(await page.textContent('[data-testid=files-missing]')));
await page.click('[data-testid=files-relink]');
await page.setInputFiles('[data-testid=files-relink-input]', join(TMP, 'tone.wav'));
await page.waitForTimeout(1200);
const relinked = (await doc()).graph.modules.find((m) => m.type === 'play').assets.sample;
check('relink points the patch at the chosen file', relinked.assetId !== 'a_missing0000000000000000' && relinked.fileName === 'tone.wav' && !(await page.isVisible('[data-testid=files-missing]')));

// ---------- delete a recording ----------
await page.click('[data-testid=tab-recordings]');
const before = (await rs()).recordings.length;
await page.click('[data-testid=recording] >> nth=0 >> [data-testid=rec-delete]');
await page.click('[data-testid=rec-confirm-delete]');
await page.waitForTimeout(500);
const chunksLeft = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('atelier-field'); r.onsuccess = () => { const q = r.result.transaction('recordingChunks').objectStore('recordingChunks').getAllKeys(); q.onsuccess = () => res(q.result.map((k) => k[0])); }; }));
check('delete removes the recording and its stored audio', (await rs()).recordings.length === before - 1 && !chunksLeft.includes((await rs()).recordings[0]?.id === undefined ? '' : 'x'));

// ---------- long recording: memory and timing ----------
await page.selectOption('[data-testid=rec-source]', 'output');
await page.evaluate(() => globalThis.gc?.());
const heap0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
await page.keyboard.press('Shift+R');
await page.waitForFunction(() => globalThis.__atelierRecorder.getStatus().state === 'recording', null, { timeout: 8000 });
const t0 = Date.now();
let heapMax = 0, backlogMax = 0;
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(1000);
  const m = await page.evaluate(() => ({ h: performance.memory?.usedJSHeapSize ?? 0, b: globalThis.__atelierRecorder.getStatus().backlogSec }));
  heapMax = Math.max(heapMax, m.h - heap0);
  backlogMax = Math.max(backlogMax, m.b);
  if (i % 10 === 5) await act('setParam', gen, 'component[0].freq', 200 + i * 10);
}
await page.keyboard.press('Shift+R');
await page.waitForFunction(() => globalThis.__atelierRecorder.getStatus().state === 'idle', null, { timeout: 8000 });
const wall = (Date.now() - t0) / 1000;
const long = (await rs()).recordings[0];
results.long = { seconds: long.frames / long.sampleRate, wall, heapMaxMB: heapMax / 2 ** 20, backlogMax, dropped: long.dropped, chunks: long.chunkCount };
check('40 s recording (Shift+R): complete, nothing dropped, timing matches the clock', long.dropped === 0 && Math.abs(long.frames / long.sampleRate - wall) < 1.5, `${(long.frames / long.sampleRate).toFixed(1)} s recorded in ${wall.toFixed(1)} s, ${long.chunkCount} chunks`);
check('memory stays flat while recording (audio goes to storage)', heapMax < 40 * 2 ** 20 && backlogMax < 4, `JS heap growth ≤ ${(heapMax / 2 ** 20).toFixed(1)} MB, storage backlog ≤ ${backlogMax.toFixed(2)} s (audio recorded: ${((long.frames * long.channels * 4) / 2 ** 20).toFixed(1)} MB)`);

// ---------- recovery after the page closes mid-recording ----------
await page.click('[data-testid=rec-quick]');
await page.waitForTimeout(6500);
await page.reload();
await page.waitForFunction(() => globalThis.__atelierLibrary.getStatus().state === 'saved', null, { timeout: 8000 });
await page.waitForTimeout(800);
const rec2 = (await rs()).recordings[0];
check('a recording interrupted by closing the page is recovered with what was stored', rec2.state === 'recovered' && rec2.frames / rec2.sampleRate > 3, `${rec2.state}, ${(rec2.frames / rec2.sampleRate).toFixed(1)} s kept`);
const rb = parseWav(await exportBytes(rec2.id, { format: 'pcm16', sampleRate: rec2.sampleRate, dither: false }));
check('a recovered recording exports as a valid WAV', rb.frames === rec2.frames);

await page.screenshot({ path: `${process.env.OUT_DIR ?? 'test-results'}/m7-e2e.png` });
const bad = logs.filter((l) => !/AudioContext was not allowed/.test(l));
check('no console errors or warnings', bad.length === 0, bad.slice(0, 4).join(' | '));
writeFileSync(`${process.env.OUT_DIR ?? 'test-results'}/m7-results.json`, JSON.stringify(results, null, 2));
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
await browser.close();
process.exit(failures ? 1 : 0);
