/**
 * Browser test: the module workspace (M1B): insertion, parameters, undo,
 * duplication, reordering, bypass, connections (drag and click), wire removal,
 * routing modes, session persistence, export and import.
 */
import { test, expect, type Page } from '@playwright/test';

test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] }, viewport: { width: 1400, height: 800 }, acceptDownloads: true });

const doc = (page: Page) => page.evaluate(() => (globalThis as any).__atelierStore.getDoc());
const names = async (page: Page) => (await doc(page)).graph.modules.map((m: any) => m.name);
const edges = async (page: Page) => {
  const d = await doc(page);
  const n = (e: any) => (e.kind === 'module' ? d.graph.modules.find((m: any) => m.id === e.moduleId).name : e.kind);
  return d.graph.audio.map((c: any) => `${n(c.from)}>${n(c.to)}`).sort();
};
const idOf = async (page: Page, name: string) => (await doc(page)).graph.modules.find((m: any) => m.name === name).id;
const center = async (page: Page, sel: string) => {
  const b = (await page.locator(sel).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** Click a visible point of a wire (where a user would click, not hidden under a card). */
async function clickWire(page: Page, sel: string) {
  const pt = await page.evaluate((sel) => {
    const path = document.querySelector(sel) as SVGPathElement;
    const len = path.getTotalLength();
    const svg = path.ownerSVGElement!.getBoundingClientRect();
    for (let s = 0.05; s < 0.95; s += 0.01) {
      const p = path.getPointAtLength(len * s);
      if (document.elementFromPoint(svg.left + p.x, svg.top + p.y) === path) return { x: svg.left + p.x, y: svg.top + p.y };
    }
    return null;
  }, sel);
  expect(pt).not.toBeNull();
  await page.mouse.click(pt!.x, pt!.y);
}

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => indexedDB.deleteDatabase('atelier-field'));
  await page.reload();
  await page.getByTestId('transport').click();
  await expect(page.getByTestId('engine-state')).toHaveText('running', { timeout: 10_000 });
});

test('insert, edit, undo, duplicate, reorder, bypass, remove', async ({ page }) => {
  expect(await names(page)).toEqual(['Gen 1', 'Gain 1']);
  const slots = page.locator('.slot .add');
  await slots.last().click();
  await page.locator('.library .lib-item', { hasText: 'Gain' }).click();
  expect(await edges(page)).toEqual(['Gain 1>Gain 2', 'Gain 2>engine-output', 'Gen 1>Gain 1']);

  const fader = page.locator('section.card', { hasText: 'Gain 2' }).locator('.fader', { hasText: /^Gain/ }).first();
  await fader.focus();
  await page.keyboard.press('Home');
  expect((await doc(page)).graph.modules[2].params.gain).toBe(-60);
  await page.keyboard.press('Control+z');
  expect((await doc(page)).graph.modules[2].params.gain).toBe(0);

  await page.getByRole('button', { name: 'Duplicate Gain 2' }).click();
  expect(await names(page)).toEqual(['Gen 1', 'Gain 1', 'Gain 2', 'Gain 3']);
  await page.getByRole('button', { name: 'Move Gain 3 left' }).click();
  expect(await names(page)).toEqual(['Gen 1', 'Gain 1', 'Gain 3', 'Gain 2']);
  await page.dragAndDrop('section.card:has-text("Gain 3") .grip', '.slot >> nth=1', { force: true });
  expect(await names(page)).toEqual(['Gen 1', 'Gain 3', 'Gain 1', 'Gain 2']);

  await page.locator('section.card', { hasText: 'Gain 1' }).locator('button.bypass').click();
  expect((await doc(page)).graph.modules.find((m: any) => m.name === 'Gain 1').bypass).toBe(true);
  await page.getByRole('button', { name: 'Remove Gain 3' }).click();
  expect(await names(page)).toEqual(['Gen 1', 'Gain 1', 'Gain 2']);
});

test('connections: drag, click-to-connect, loop refusal, wire removal, routing switch', async ({ page }) => {
  const a = await center(page, '[data-port="m|gen-1|out|out"]');
  const b = await center(page, '[data-port="engine-output|in"]');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, a.y + 40, { steps: 5 });
  await expect(page.locator('[data-port="engine-output|in"]')).toHaveClass(/valid/);
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  expect(await edges(page)).toContain('Gen 1>engine-output');

  // Loop: Gain 1 out → Gen? Gen has no input; use Gain 1 out → Gain 1 in via click-to-connect.
  const g1 = await idOf(page, 'Gain 1');
  await page.click(`[data-port="m|${g1}|out|out"]`);
  await expect(page.locator('.connect-hint')).toBeVisible();
  await page.click(`[data-port="m|${g1}|in|in"]`);
  await expect(page.locator('.notice')).toContainText(/loop/i);

  await clickWire(page, 'svg.wires .wire.manual .wire-hit');
  await page.keyboard.press('Delete');
  expect(await edges(page)).not.toContain('Gen 1>engine-output');

  await clickWire(page, 'svg.wires .wire.auto:last-of-type .wire-hit');
  await page.click('svg.wires .wire-remove');
  expect((await doc(page)).settings.autoRoute).toBe(false);
  await page.keyboard.press('Control+z');
  expect((await doc(page)).settings.autoRoute).toBe(true);
});

test('session persistence and export/import', async ({ page }) => {
  await page.evaluate(() => (globalThis as any).__atelierActions.insert('gain'));
  await page.waitForTimeout(1200); // autosave debounce
  const before = JSON.stringify((await doc(page)).graph);
  await page.reload();
  await page.waitForTimeout(600);
  expect(JSON.stringify((await doc(page)).graph)).toBe(before);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.field\.json$/);
  await page.getByRole('button', { name: 'New' }).click();
  expect(await names(page)).toEqual(['Gen 1', 'Gain 1']);
  await page.setInputFiles('input[type=file]', (await dl.path())!);
  await page.waitForTimeout(300);
  expect(JSON.stringify((await doc(page)).graph)).toBe(before);
});
