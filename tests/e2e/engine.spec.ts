/**
 * Browser test: engine lifecycle and safety through the workspace UI (M1B).
 * Real AudioWorklet in Chromium under the /atelier-field/ subpath (see playwright.config.ts).
 */
import { test, expect, type Page } from '@playwright/test';

type Tele = { outPeak: number[]; panic: boolean; clipped: number; lim: number };

test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

/** Max output peak over a window (skipping the first report so earlier audio doesn't leak in). */
const level = (page: Page, ms = 350): Promise<Tele> =>
  page.evaluate(
    (ms) =>
      new Promise<Tele>((res) => {
        const e = (globalThis as any).__atelierEngine;
        let n = 0;
        const acc: Tele = { outPeak: [0, 0], panic: false, clipped: 0, lim: 0 };
        const off = e.onTelemetry((t: any) => {
          if (n++ === 0) return;
          t.outPeak.forEach((p: number, i: number) => (acc.outPeak[i] = Math.max(acc.outPeak[i] ?? 0, p)));
          acc.panic = t.panic;
          acc.clipped |= t.clipped;
          acc.lim = Math.min(acc.lim, t.limiterReductionDb);
        });
        setTimeout(() => {
          off();
          res(acc);
        }, ms);
      }),
    ms,
  );
const dB = (x: number) => 20 * Math.log10(x);
const state = (page: Page) => page.getByTestId('engine-state');

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
  await page.reload();
});

test('lifecycle, default patch level, safety', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const failed: string[] = [];
  page.on('response', (r) => r.status() >= 400 && failed.push(r.url()));

  await expect(state(page)).toHaveText('uninitialized');
  await page.getByTestId('transport').click();
  await expect(state(page)).toHaveText('running', { timeout: 10_000 });
  expect(failed).toEqual([]);

  // Default patch: Gen comp 1 (−12 dB, centre −3 dB) → Gain −6 dB ⇒ ≈ −21 dBFS.
  let t = await level(page);
  expect(Math.abs(dB(t.outPeak[0]!) + 21)).toBeLessThan(0.5);

  // Push into the limiter via the store (component amplitude 0 dB, gain +24 dB).
  await page.evaluate(() => {
    const a = (globalThis as any).__atelierActions;
    a.setParam('gen-1', 'component[0].amp', 0);
    a.setParam('gain-1', 'gain', 24);
  });
  t = await level(page);
  expect(t.outPeak[0]).toBeLessThanOrEqual(0.892);
  expect(t.clipped & 1).toBe(1);
  expect(t.lim).toBeLessThan(-1);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  // Mute, panic (Esc) and release.
  await page.getByRole('button', { name: 'mute' }).click();
  await page.waitForTimeout(200);
  expect((await level(page)).outPeak[0]).toBe(0);
  await page.getByRole('button', { name: 'mute' }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  t = await level(page);
  expect(t.panic).toBe(true);
  expect(t.outPeak[0]).toBe(0);
  await page.getByTestId('panic-release').click();
  await page.waitForTimeout(200);
  expect((await level(page)).outPeak[0]).toBeGreaterThan(0.05);

  // Stop / start, then suspend / resume / shut down from the engine drawer.
  await page.getByTestId('transport').click();
  await expect(state(page)).toHaveText('stopped');
  await page.getByTestId('transport').click();
  await expect(state(page)).toHaveText('running');
  await page.getByRole('button', { name: 'engine' }).click();
  await page.getByRole('button', { name: 'Suspend' }).click();
  await expect(state(page)).toHaveText('suspended');
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(state(page)).toHaveText('running');
  await page.getByRole('button', { name: 'Shut down' }).click();
  await expect(state(page)).toHaveText('closed');
  await page.getByTestId('transport').click();
  await expect(state(page)).toHaveText('running', { timeout: 10_000 });

  expect(errors).toEqual([]);
});
