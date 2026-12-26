// Regression specs for v3.9.0 panel IDs, backdrop controls, Ctrl+D, drag UX, and memory release.
import assert from 'node:assert/strict';
import { test, expect, synth } from './browser-fixture.ts';

test.use({ catalogSize: 4 });
test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === '1', 'Explicit browser opt-out');

test('v3.9.0 live custom_emoji_id shows in normal and compact zoom and is searchable', async ({
    panel,
}) => {
    const items = synth(6);
    items[0] = { ...items[0], label: 'logo', copyId: '5787539586083201101' };
    items[1] = {
        ...items[1],
        label: 'premium-id:5226660202035554522',
        copyId: '5226660202035554522',
    };
    const page = await panel.open(items);

    const chip = page.locator(`.card[data-key="${items[0].key}"] .id-chip.copyable`);
    await expect(chip).toHaveText('5787539586083201101');
    assert.equal(await chip.getAttribute('data-copy'), '5787539586083201101');

    const lbl = page.locator(`.card[data-key="${items[1].key}"] .lbl.copyable`);
    await expect(lbl).toHaveAttribute('data-copy', '5226660202035554522');

    // Compact zoom (< 75%) still exposes a compact clickable ID copy button.
    await page.fill('#zoomReset', '50%');
    await page.press('#zoomReset', 'Enter');
    const mini = page.locator(`.card[data-key="${items[0].key}"] .id-mini.copyable`);
    await expect(mini).toBeVisible();
    assert.equal(await mini.getAttribute('data-copy'), '5787539586083201101');

    // Search finds the card by pasting its live custom_emoji_id.
    await page.fill('#filterSearch', '5787539586083201101');
    await expect(page.locator('#grid .card:not(.logo)')).toHaveCount(1);
    await expect(page.locator('#grid .card:not(.logo)').first()).toHaveAttribute(
        'data-key',
        items[0].key,
    );
});

test('v3.9.0 direct backdrop presets and custom color picker persist cleanly', async ({
    panel,
}) => {
    const page = await panel.open(synth(4));
    await expect(page.locator('body')).toHaveClass(/bg-checker/);

    await page.click('button[data-bg="black"]');
    await expect(page.locator('body')).toHaveClass(/bg-black/);
    await expect(page.locator('button[data-bg="black"]')).toHaveAttribute('aria-pressed', 'true');
    assert.equal(await page.locator('#bg').textContent(), 'Backdrop: Black');

    await page.click('button[data-bg="white"]');
    await expect(page.locator('body')).toHaveClass(/bg-white/);
    assert.equal(await page.locator('#bg').textContent(), 'Backdrop: White');

    await page.fill('#bgCustom', '#112233');
    await page.dispatchEvent('#bgCustom', 'input');
    await expect(page.locator('body')).toHaveClass(/bg-custom/);
    assert.equal(
        await page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--thumb-custom-bg').trim(),
        ),
        '#112233',
    );
});

test('v3.9.0 Ctrl+D deselects in normal and Selection mode and Escape cancels drag', async ({
    panel,
}) => {
    const items = synth(6);
    const page = await panel.open(items);

    // Normal mode: Ctrl+D deselects all cards.
    await page.keyboard.press('Control+d');
    await expect(page.locator('#selCount')).toHaveText('0');
    await page.keyboard.press('Control+z');
    await expect(page.locator('#selCount')).toHaveText(String(items.length));

    // Selection mode: Ctrl+D clears picked cards without excluding them.
    await page.click('#selmode');
    await page.click('#all');
    await expect(page.locator('#selLabel')).toContainText(`${items.length} picked`);
    await page.keyboard.press('Control+d');
    await expect(page.locator('#selLabel')).toHaveText('Selection: On');
    await expect(page.locator('#selCount')).toHaveText(String(items.length));

    // Escape cancels an active drag cleanly.
    const firstKey = items[0].key;
    await page.evaluate(k => {
        const card = document.querySelector<HTMLElement>(`.card[data-key="${k}"]`);
        if (card) {
            card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true }));
        }
    }, firstKey);
    await expect(page.locator(`.card[data-key="${firstKey}"]`)).toHaveClass(/drag/);
    await page.keyboard.press('Escape');
    await expect(page.locator(`.card[data-key="${firstKey}"]`)).not.toHaveClass(/drag/);
});
