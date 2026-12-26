// Faithful real-browser scenarios; original class/method identity is retained.
import assert from 'node:assert/strict';
import { test, expect, synth } from './browser-fixture.ts';
import { open, held, ticks, Import } from './panel-curation-helpers.ts';
import {
    runDropCapacityScenarios,
    runUnholdCapacityScenarios,
} from './fixtures/curation-capacity.ts';
import { runUnholdPlacementScenarios } from './fixtures/curation-unhold.ts';

test.use({ catalogSize: 4 });
test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === '1', 'Explicit browser opt-out');

test('test_panel_curation.CurationControls.test_toolbar_does_not_cover_brand_or_save_at_desktop_widths', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    for (const width of [1920, 1200]) {
        await test.step(`width=${width}`, async () => {
            await page.setViewportSize({ width, height: 900 });
            const brand = await page.locator('header h1').boundingBox();
            const toolbar = await page.locator('header .actions').boundingBox();
            const save = await page.locator('header .hright').boundingBox();
            assert.ok(brand && toolbar && save);
            assert.ok(brand.x + brand.width <= toolbar.x);
            assert.ok(toolbar.x + toolbar.width <= save.x);
        });
    }
    await test.step('top-bar shortcuts and distinct Hold accent render cleanly', async () => {
        await expect(page.locator('#undo')).toContainText('(Ctrl+Z)');
        await expect(page.locator('#redo')).toContainText('(Ctrl+Y)');
        await expect(page.locator('#zoomOut')).toContainText('(Ctrl+-)');
        await expect(page.locator('#zoomIn')).toContainText('(Ctrl++)');
        await expect(page.locator('label[for="filterSearch"]')).toContainText('(/)');
        await expect(page.locator('#filterReset')).toContainText('(Esc)');
        await page.click('#selmode');
        await expect(page.locator('#toHold')).toContainText('(H)');
        const colors = await page.evaluate(() => ({
            hold: getComputedStyle(document.getElementById('toHold') as Element).color,
            sel: getComputedStyle(document.getElementById('selmode') as Element).color,
            save: getComputedStyle(document.getElementById('save') as Element).backgroundColor,
        }));
        assert.equal(colors.hold, 'rgb(251, 146, 60)');
        assert.notEqual(colors.hold, colors.sel);
        assert.notEqual(colors.hold, colors.save);
    });
});

test('test_panel_curation.CurationControls.test_shift_hold_unhold_and_history_restore_the_whole_gesture', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await page.click('#selmode');
    assert.deepEqual(await page.locator('.tick:visible').count(), 0);
    await page.locator('.card .pick').nth(1).click();
    await page
        .locator('.card .pick')
        .nth(4)
        .click({ modifiers: ['Shift'] });
    assert.deepEqual(await page.locator('.card.picked').count(), 4);
    await page.click('#toHold');
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 4);
    assert.deepEqual(await page.locator('#grid .card').count(), 8);
    assert.deepEqual(await page.locator('.packsep .n').first().innerText(), '2/200 · 198 free');
    await page.click('#undo');
    assert.deepEqual(await page.locator('#grid .card').count(), 12);
    assert.deepEqual(await page.locator('.card.picked').count(), 4);
    await page.click('#redo');
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 4);
    await page.getByRole('button', { name: 'Unhold all', exact: true }).click();
    assert.deepEqual(await page.locator('#grid .card').count(), 12);
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 0);
    await page.click('#undo');
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 4);
    await page.locator('#holdCards .hcard button').first().click();
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 3);

    await test.step('tray picks have their own undo entry and restore the Shift anchor', async () => {
        const items = synth(5, { excluded: [0, 1, 2, 3] });
        const trayPage = await open(panel, items);
        await trayPage.click('#selmode');
        const tray = trayPage.locator('#holdCards .hcard');
        const beforePick = await trayPage.evaluate(() => snapshot());
        await tray.nth(1).locator('img').click();
        const selected = await trayPage.evaluate(() => snapshot());
        await trayPage.click('#undo');
        assert.deepEqual(
            await trayPage.evaluate(() => snapshot()),
            beforePick,
            'Undo must reverse the tray pick, not leave selection mode or unhold cards',
        );
        await trayPage.click('#redo');
        assert.deepEqual(await trayPage.evaluate(() => snapshot()), selected);
        await tray.nth(0).locator('img').click();
        await trayPage.click('#undo');
        await tray
            .nth(3)
            .locator('img')
            .click({ modifiers: ['Shift'] });
        assert.deepEqual(
            await trayPage.evaluate(() => heldPicked()),
            items.slice(1, 4).map(item => item.key),
            'Undo must restore the previous tray anchor before the next Shift click',
        );
    });
});

test('test_panel_curation.CurationControls.test_several_held_emoji_are_picked_and_come_back_in_one_gesture', async ({
    panel,
}) => {
    const page = await open(panel, synth(12, { packs: Array<number>(12).fill(1) }));
    await page.click('#selmode');
    await page.locator('.card .pick').nth(0).click();
    await page
        .locator('.card .pick')
        .nth(4)
        .click({ modifiers: ['Shift'] });
    await page.click('#toHold');
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 5);
    assert.deepEqual(await page.locator('#holdCards .hcard .pick').count(), 5);
    await page.locator('#holdCards .hcard .pick').nth(0).click();
    await page
        .locator('#holdCards .hcard .pick')
        .nth(3)
        .click({ modifiers: ['Shift'] });
    assert.deepEqual(await page.locator('#holdCards .hcard.picked').count(), 4);
    assert.deepEqual(await page.locator('#selLabel').innerText(), 'Selection: 4 picked');
    await page.locator('#holdCards .hcard.picked button').first().click();
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 1);
    assert.deepEqual(await page.locator('#grid .card').count(), 11);
});

test('test_panel_curation.CurationControls.test_a_held_emoji_joins_the_pack_it_is_dropped_into', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await page.click('#selmode');
    await page.locator('.card .pick').nth(0).click();
    await page.click('#toHold');
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 1);
    const moved = await page.evaluate(() => {
        const it = ITEMS.find(x => !x.included && !x.isLogo);
        if (!it) throw new Error('missing held item');
        const from = it.pack;
        const other = packStarts().starts.find(s => s.pack !== from);
        if (!other) throw new Error('missing other pack');
        // What `dragstart` does on the real path: without it the drop
        // leaves no history entry and Undo pops the hold instead.
        remember();
        holdDragKeys = new Set([it.key]);
        carried.clear();
        carried.add(it.key);
        // And what `dragover` does. The pack comes from the card the
        // pointer is ON, so a test that skips this is testing a drop
        // that cannot happen -- nothing was aimed at, so by design
        // nothing is stamped.
        aimAt(other.index);
        ITEMS.splice(ITEMS.indexOf(it), 1);
        ITEMS.splice(other.index + 1, 0, it);
        const accepted = acceptDrop();
        return {
            accepted,
            from,
            into: other.pack,
            now: it.pack,
            included: it.included,
            assigned: assignedPacks().get(it.key),
            runs: packStarts().starts.map(s => s.pack),
        };
    });
    assert.ok(moved.accepted, 'moving between packs is what the panel is for');
    assert.ok(moved.included, 'the emoji must land in the grid, not stay held');
    assert.deepEqual(moved.now, moved.into, 'it must carry the destination pack');
    assert.deepEqual(moved.assigned, moved.into);
    assert.deepEqual(moved.runs, [moved.from, moved.into]);
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 0);
    await page.click('#undo');
    assert.deepEqual(
        await page.locator('#holdCards .hcard').count(),
        1,
        'undo puts the emoji back in the tray',
    );
    assert.deepEqual(
        await page.evaluate(() => ITEMS.find(x => !x.included && !x.isLogo)?.pack),
        moved.from,
        'undo must roll the pack stamp back as well',
    );
});

test('test_panel_curation.CurationControls.test_a_full_destination_pack_refuses_the_drop_and_points_at_the_tray', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(202, {
            packs: Array<number>(2).fill(1).concat(Array<number>(200).fill(2)),
            excluded: [0],
        }),
    );
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 1);
    const refused = await page.evaluate(() => {
        const it = ITEMS.find(x => !x.included && !x.isLogo);
        if (!it) throw new Error('missing held item');
        const full = packStarts().starts.find(s => s.pack !== it.pack);
        if (!full) throw new Error('missing full pack');
        holdDragKeys = new Set([it.key]);
        carried.clear();
        carried.add(it.key);
        aimAt(full.index); // the pointer was over the full pack
        ITEMS.splice(ITEMS.indexOf(it), 1);
        ITEMS.splice(full.index + 1, 0, it);
        let said: string | null = null;
        const real = toast;
        toast = (m: string) => {
            said = m;
        };
        const accepted = acceptDrop();
        toast = real;
        return {
            accepted,
            said: said as string | null,
            held: !it.included,
            into: full.pack,
            pack: it.pack,
        };
    });
    assert.ok(!refused.accepted, 'a full pack must take nothing');
    assert.ok(refused.held, 'the emoji stays in the tray');
    assert.deepEqual(refused.pack, 1, 'a refused drop must not re-stamp it');
    assert.ok(refused.said?.includes(`Pack ${refused.into} is full (200/200)`));
    assert.ok(refused.said?.includes('Hold one of its emoji first'));

    await runDropCapacityScenarios(panel, open);
});

test('test_panel_curation.CurationControls.test_unhold_all_refuses_a_full_original_pack_without_partial_changes', async ({
    panel,
}) => {
    const items = synth(203, {
        packs: Array<number>(201).fill(1).concat(Array<number>(2).fill(2)),
        excluded: [195, 202],
    });
    const page = await open(panel, items);
    await page.getByRole('button', { name: 'Unhold all', exact: true }).click();
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 2);
    assert.ok((await page.locator('#toast').innerText()).includes('Pack 1 is full (200/200)'));
    await page.locator('#holdCards .hcard button').last().click();
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 1);

    await runUnholdCapacityScenarios(panel, open);
});

test('test_panel_curation.CurationControls.test_reset_uses_the_submitted_save_and_is_itself_undoable', async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.click('#anim');
    await page.click('#bg');
    await page.click('#selmode');
    await page.locator('.card .pick').first().click();
    await page.click('#toHold');
    await page.click('#save');
    await page.waitForFunction(() => window.__sent('/api/save').length === 1);
    const expected = await page.evaluate(() => snapshot());
    await page.locator('.card .pick').first().click();
    await page.click('#toHold');
    await page.click('#anim');
    await page.evaluate(() => window.__settle(0, 200));
    await page.clock.runFor(50);
    assert.ok(await page.evaluate(() => selDirty()));
    const edited = await page.evaluate(() => snapshot());
    await page.click('#resetAll');
    assert.deepEqual(await page.evaluate(() => snapshot()), expected);
    await page.click('#undo');
    assert.deepEqual(await page.evaluate(() => snapshot()), edited);
    await page.click('#redo');
    assert.deepEqual(await page.evaluate(() => snapshot()), expected);

    await test.step('Reset reprojects held cards before restoring a different zoom', async () => {
        const resetPage = await open(panel, synth(6, { excluded: [0] }));
        const checkpoint = await resetPage.evaluate(() => snapshot());
        await resetPage.click('#unholdAll');
        await resetPage.locator('#zoomReset').fill('50%');
        await resetPage.locator('#zoomReset').press('Enter');
        await resetPage.click('#resetAll');
        assert.deepEqual(await resetPage.evaluate(() => snapshot()), checkpoint);
        assert.deepEqual(
            panel.errors,
            [],
            'Reset must not look up a row for the card it just held',
        );
        await resetPage.click('#undo');
        assert.equal(await resetPage.evaluate(() => ITEMS[0].included), true);
        assert.equal(await resetPage.evaluate(() => zoom), 0.5);
    });
});

test('test_panel_curation.CurationControls.test_hold_save_and_reload_use_the_real_server_and_catalog', async ({
    panel,
}) => {
    const page = await open(panel, undefined);
    await page.evaluate(() => {
        window.__net.passthrough = true;
    });
    await page.click('#selmode');
    const heldKey = await page.locator('.card').first().getAttribute('data-key');
    assert.ok(heldKey);
    await page.locator('.card .pick').first().click();
    await page.click('#toHold');
    await page.click('#save');
    await page.waitForFunction(() => pendingSel === null && !selDirty());
    assert.deepEqual(panel.excludedInDb(), new Set([heldKey]));
    await page.reload({ waitUntil: 'load' });
    assert.deepEqual(await page.locator('#holdCards .hcard').count(), 1);
    assert.deepEqual(await page.locator(`#grid .card[data-key="${heldKey}"]`).count(), 0);

    await test.step('explicit Save persists an imported order and reload retains it', async () => {
        await page.evaluate(() => {
            window.__net.passthrough = true;
        });
        const reversed = [...panel.dbOrder()].reverse();
        const draft = await page.evaluate(() => snapshot());
        draft.order = reversed;
        await Import(panel, page, { version: 1, snapshot: draft });
        await expect
            .poll(() =>
                page.evaluate(() => ITEMS.filter(item => !item.isLogo).map(item => item.key)),
            )
            .toEqual(reversed);
        await page.click('#save');
        await expect.poll(() => panel.dbOrder(), { timeout: 5000 }).toEqual(reversed);
        await page.waitForFunction(() => pendingOrder === null && pendingSel === null);
        assert.equal(await page.evaluate(() => window.__unload()), false);
        await page.reload({ waitUntil: 'load' });
        assert.deepEqual(
            await page.evaluate(() => ITEMS.filter(item => !item.isLogo).map(item => item.key)),
            reversed,
        );
        assert.deepEqual(panel.excludedInDb(), new Set([heldKey]));
    });
});

test('test_panel_curation.CurationControls.test_native_drag_history_and_unhold_restore_the_original_slot', async ({
    panel,
}) => {
    const items = synth(6, { packs: Array<number>(6).fill(1) });
    const page = await open(panel, items);
    await page.click('#selmode');
    await page.locator('.card .pick').nth(1).click();
    await page.click('#toHold');
    const first = page.locator('#grid .card').first();
    await first.dragTo(page.locator('#grid .card').last());
    assert.deepEqual(
        await page.locator('#grid .card').first().getAttribute('data-key'),
        items[2].key,
    );
    await page.click('#undo');
    assert.deepEqual(
        await page.locator('#grid .card').first().getAttribute('data-key'),
        items[0].key,
    );
    await page.click('#redo');
    await page.locator('#holdCards .hcard button').click();
    assert.deepEqual(
        await page.locator('#grid .card').nth(1).getAttribute('data-key'),
        items[1].key,
    );

    await runUnholdPlacementScenarios(panel, page, items, open);
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_an_unselected_tick_is_empty_and_only_a_selected_one_shows_a_check', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    const initialTicks = await ticks(panel, page);
    assert.ok(
        initialTicks.every(t => t === 'none'),
        `a tick was drawn with nothing selected: ${initialTicks}`,
    );
    await tray.nth(1).locator('img').click();
    await expect(tray.nth(1)).toHaveClass(/\bpicked\b/);
    const drawn = (await ticks(panel, page))
        .map((value, index): [number, string] => [index, value])
        .filter(([, t]) => t !== 'none')
        .map(([i]) => i);
    assert.deepEqual(drawn, [1], 'exactly the selected card shows a check');
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_clicking_a_cards_face_selects_it_and_shift_takes_the_range', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await tray.nth(0).locator('img').click();
    await expect(page.locator('#holdCards .hcard.picked')).toHaveCount(1);
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
    await tray
        .nth(3)
        .locator('img')
        .click({ modifiers: ['Shift'] });
    await expect(page.locator('#holdCards .hcard.picked')).toHaveCount(4);
    assert.deepEqual(
        await page.evaluate(() => picked.size),
        4,
        'Shift must take the whole inclusive range',
    );
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_one_click_on_the_box_toggles_once_not_twice', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await tray.nth(0).locator('.pick').click();
    await expect(page.locator('#holdCards .hcard.picked')).toHaveCount(1);
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_unhold_does_not_disturb_the_selection', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await tray.nth(0).locator('img').click();
    await tray.nth(2).locator('img').click();
    await expect(page.locator('#holdCards .hcard.picked')).toHaveCount(2);
    assert.deepEqual(await page.evaluate(() => picked.size), 2);
    await page.locator('#holdCards .hcard button').nth(4).click();
    await expect(page.locator('#holdCount')).toHaveText('4');
    assert.deepEqual(
        await page.evaluate(() => picked.size),
        2,
        'unholding an unpicked card changed the selection',
    );
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_outside_selection_mode_a_click_selects_nothing', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await page.click('#selmode');
    await expect(page.locator('#selmode')).toHaveAttribute('aria-pressed', 'false');
    await tray.nth(0).locator('img').click();
    assert.deepEqual(await page.evaluate(() => picked.size), 0);
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_a_drag_from_the_tray_carries_every_selected_emoji', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const tray = await held(panel, page, 3);
    await tray.nth(0).locator('img').click();
    await tray
        .nth(2)
        .locator('img')
        .click({ modifiers: ['Shift'] });
    await expect(page.locator('#holdCards .hcard.picked')).toHaveCount(3);
    assert.deepEqual(await page.evaluate(() => heldPicked().length), 3);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await tray.nth(0).dispatchEvent('dragstart', { dataTransfer: transfer });
    await page.waitForFunction(() => holdDragKeys?.size === 3);
    assert.deepEqual(
        await page.evaluate(() => holdDragKeys?.size),
        3,
        'the drag must carry the whole selection, not one card',
    );
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_dragging_an_unselected_held_card_carries_only_itself', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const tray = await held(panel, page, 3);
    await tray.nth(0).locator('img').click();
    await expect(tray.nth(0)).toHaveClass(/\bpicked\b/);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await tray.nth(2).dispatchEvent('dragstart', { dataTransfer: transfer });
    await page.waitForFunction(() => holdDragKeys?.size === 1);
    assert.deepEqual(await page.evaluate(() => holdDragKeys?.size), 1);
});

test('test_panel_curation.TheHoldTrayIsSelectableByHand.test_a_card_dropped_from_the_tray_into_the_grid_leaves_the_tray', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const tray = await held(panel, page, 1);
    const key = await tray.nth(0).getAttribute('data-key');
    assert.ok(key);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await tray.nth(0).dispatchEvent('dragstart', { dataTransfer: transfer });
    const target = page.locator('#grid .card:not(.logo)').nth(3);
    await target.dispatchEvent('dragover', { dataTransfer: transfer });
    await target.dispatchEvent('drop', { dataTransfer: transfer });
    assert.ok(await page.evaluate((k: string) => ITEMS.find(x => x.key === k)?.included, key));
    assert.deepEqual(
        await page.locator(`#holdCards .hcard[data-key="${key}"]`).count(),
        0,
        'a card back in the grid must leave the tray at once',
    );
    assert.deepEqual(await page.locator('#holdCount').innerText(), '0');
});
