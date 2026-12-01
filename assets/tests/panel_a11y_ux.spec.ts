import { test, expect, synth } from './browser-fixture.ts';

test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === '1', 'Explicit browser opt-out');

test('keyboard toggles focused cards and controls have accessible names', async ({ panel }) => {
  const page = await panel.open(synth(4));
  await expect(page.getByRole('button', { name: 'Zoom out' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Zoom percentage' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await expect(page.locator('#toast')).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('#toast')).toHaveAttribute('role', 'status');
  await page.locator('#grid .card').first().press('Enter');
  await page.locator('#grid .card').first().press('Space');
  await expect(page.locator('#holdCount')).toHaveText('2');
});

test('Shift-click uses the anchor key after the anchor moves', async ({ panel }) => {
  const items = synth(4);
  const page = await panel.open(items);
  await page.locator('#grid .card').first().click();
  await page.evaluate((key: string) => {
    applyOrder([ITEMS[1].key, ITEMS[2].key, key, ITEMS[3].key]);
    relayout();
  }, items[0].key);
  await page.locator('#grid .card').last().click({ modifiers: ['Shift'] });
  expect(await page.evaluate(() => heldOrder())).toEqual([items[0].key, items[3].key]);
});

test('a permanent refusal explains how to recover and keeps server text inert', async ({ panel }) => {
  const page = await panel.open(synth(4), { clock: true });
  await page.locator('#save').click();
  await page.evaluate(() => window.__settle(0, 409, { error: '<em>catalog changed</em>' }));
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Automatic retries are paused for this change. Export the draft, reload this page, then import the draft to review and save.');
  await expect(alert).not.toContainText('Eligible saves resume');
  await expect(alert.locator('em')).toHaveCount(0);
  await expect(alert.getByRole('button', { name: 'Export draft' })).toBeVisible();
});

test('motion preferences update without a reload', async ({ panel }) => {
  const page = await panel.open(synth(4), { reducedMotion: 'no-preference' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => RM)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => page.evaluate(() => RM)).toBe(false);
});

test('a second toast gets its own full timeout', async ({ panel }) => {
  const page = await panel.open(synth(4), { clock: true });
  await page.evaluate(() => toast('first'));
  await page.clock.runFor(2400);
  await page.evaluate(() => toast('second'));
  await page.clock.runFor(400);
  await expect(page.locator('#toast')).toHaveClass('show');
  await expect(page.locator('#toast')).toHaveText('second');
  await page.clock.runFor(2300);
  await expect(page.locator('#toast')).not.toHaveClass('show');
});
