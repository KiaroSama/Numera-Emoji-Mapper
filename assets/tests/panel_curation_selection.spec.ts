// Faithful real-browser scenarios (part 2); original class/method identity is retained.
import assert from 'node:assert/strict';
import { test, expect, synth, type SynthItem } from './browser-fixture.ts';
import {
    open,
    FullTray,
    ToEnd,
    Import,
    holdFirst,
    ring,
    assertDraftVariants,
} from './panel-curation-helpers.ts';
import { runForwardDestinationScenarios } from './fixtures/curation-destination.ts';

test.use({ catalogSize: 4 });
test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === '1', 'Explicit browser opt-out');

test('test_panel_curation.ALargeTrayIsWindowed.test_a_large_tray_mounts_only_what_is_in_view', async ({
    panel,
}) => {
    const page = await FullTray(panel);
    assert.ok((await page.locator('#holdCards .hcard').count()) <= 60);
    await ToEnd(panel, page);
    assert.ok((await page.locator('#holdCards .hcard').count()) <= 60);
});

test('test_panel_curation.ALargeTrayIsWindowed.test_shift_range_picks_across_unmounted_tray_cards', async ({
    panel,
}) => {
    const page = await FullTray(panel);
    await page.click('#selmode');
    await page.locator('#holdCards .hcard').first().click();
    const last = await ToEnd(panel, page);
    await page.locator(`#holdCards .hcard[data-key="${last}"]`).click({ modifiers: ['Shift'] });
    assert.deepEqual(await page.evaluate(() => heldPicked().length), 600);
});

test('test_panel_curation.ALargeTrayIsWindowed.test_picking_a_run_touches_each_card_once', async ({
    panel,
}) => {
    const page = await open(panel, synth(400));
    await page.click('#selmode');
    const calls = await page.evaluate((): [number, number] => {
        let n = 0;
        const real = markPicked;
        markPicked = (key: string, on: boolean) => {
            n++;
            real(key, on);
        };
        paintFrom = 0;
        paintTo = true;
        strokeSpan = [];
        strokeBase = new Set();
        const t = performance.now();
        for (let j = 0; j < 300; j++) applyStroke(j);
        const ms = performance.now() - t;
        markPicked = real;
        return [n, ms];
    });
    console.log(
        'PANEL_PERF ' +
            JSON.stringify({
                scenario: 'stroke-300',
                mark_calls: calls[0],
                ms: Math.round(calls[1] * 10) / 10,
            }),
    );
    assert.deepEqual(calls[0], 300, 'each card is marked once as the stroke reaches it');
});

test('test_panel_curation.AnExportedDraftComesBack.test_a_draft_is_applied_without_saving_and_can_be_undone', async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    const before = await page.evaluate(() => ITEMS.map(x => x.key));
    const snap = await page.evaluate(() => snapshot());
    snap.order = [...snap.order].reverse().concat(['x:gone']);
    await Import(panel, page, { version: 1, snapshot: snap });
    await page.waitForFunction((firstKey: string) => ITEMS[0].key !== firstKey, before[0]);
    assert.deepEqual(await page.evaluate(() => ITEMS.map(x => x.key)), [...before].reverse());
    assert.equal(
        (await page.evaluate(() => pendingOrder)) ?? null,
        null,
        'an import must not post by itself',
    );
    assert.ok(
        await page.evaluate(() => window.__unload()),
        'an imported order must remain protected before explicit Save',
    );
    assert.ok(
        await page.evaluate(
            () => document.getElementById('save')?.classList.contains('dirty') ?? false,
        ),
        'the Save control must show the unsaved imported arrangement',
    );
    assert.ok(
        (await page.evaluate(() => document.getElementById('toast')?.textContent ?? '')).includes(
            '1 not in this catalog',
        ),
    );
    await page.click('#undo');
    assert.deepEqual(await page.evaluate(() => ITEMS.map(x => x.key)), before);

    await test.step('a draft roundtrip retains each live pack logo beside its own run', async () => {
        panel.reset();
        try {
            const catalogPage = await open(panel);
            const ordinary = (await catalogPage.evaluate(() =>
                ITEMS.filter(item => !item.isLogo),
            )) as SynthItem[];
            const logos: SynthItem[] = [1, 2].map(pack => ({
                key: `__logo_pack_${pack}__`,
                fmt: 'static',
                label: `Brand logo (live in pack ${pack})`,
                emoji: '',
                included: true,
                isLogo: true,
                pack,
            }));
            const model: SynthItem[] = [
                logos[0],
                ...ordinary.slice(0, 2).map(item => ({ ...item, pack: 1 })),
                logos[1],
                ...ordinary.slice(2).map(item => ({ ...item, pack: 2 })),
            ];
            const logoPage = await open(panel, model);
            const checkpoint = await logoPage.evaluate(() => snapshot());
            await Import(panel, logoPage, { version: 1, snapshot: checkpoint });
            await logoPage.waitForFunction(() =>
                (document.getElementById('toast')?.textContent ?? '').startsWith('Imported:'),
            );
            assert.deepEqual(
                await logoPage.evaluate(() => snapshot()),
                checkpoint,
                "importing an unchanged draft must not move the second logo ahead of the first pack's emoji",
            );
            assert.deepEqual(
                await logoPage.evaluate(() => packStarts().starts.map(run => run.pack)),
                [1, 2],
            );
            assert.equal(await logoPage.locator('#grid .packsep').count(), 2);
            assert.equal(await logoPage.evaluate(() => orderDirty() || selDirty()), false);
            assert.deepEqual(
                await logoPage.evaluate(() => window.__sent()),
                [],
                'import still waits for explicit Save',
            );

            const edited = {
                ...checkpoint,
                order: [
                    logos[0].key,
                    ordinary[1].key,
                    ordinary[0].key,
                    logos[1].key,
                    ordinary[3].key,
                    ordinary[2].key,
                ],
                included: checkpoint.included.filter(key => key !== ordinary[1].key),
            };
            await Import(panel, logoPage, { version: 1, snapshot: edited });
            await logoPage.waitForFunction(
                (order: string[]) =>
                    JSON.stringify(ITEMS.map(item => item.key)) === JSON.stringify(order),
                edited.order,
            );
            assert.deepEqual(
                await logoPage.evaluate(() => packStarts().starts.map(run => run.pack)),
                [1, 2],
            );
            assert.deepEqual(await logoPage.evaluate(() => window.__sent()), []);
            await logoPage.evaluate(() => {
                window.__net.passthrough = true;
            });
            await logoPage.click('#save');
            await logoPage.waitForFunction(
                () => pendingOrder === null && pendingSel === null && !orderDirty() && !selDirty(),
                null,
                { timeout: 15000 },
            );
            assert.deepEqual(
                panel.dbOrder(),
                edited.order.filter(key => !key.startsWith('__')),
            );
            assert.deepEqual([...panel.excludedInDb()], [ordinary[1].key]);
            const plan = panel.packPlan() as {
                excluded: string[];
                targets: [string, number][];
                known: string[];
            };
            assert.deepEqual(plan.excluded, [ordinary[1].key]);
            assert.deepEqual(
                new Map(plan.targets),
                new Map(ordinary.map((item, index) => [item.key, index < 2 ? 1 : 2])),
            );
            assert.ok(
                plan.known.every(key => !key.startsWith('__')),
                'preview logos must never become catalog identities',
            );
        } finally {
            panel.reset();
        }
    });

    await test.step('the unassigned global brand logo remains fixed before an imported order', async () => {
        const model = synth(4, { logo: true });
        const globalPage = await open(panel, model, { clock: true });
        const checkpoint = await globalPage.evaluate(() => snapshot());
        const edited = { ...checkpoint, order: [...checkpoint.order].reverse() };
        await Import(panel, globalPage, { version: 1, snapshot: edited });
        await globalPage.waitForFunction(() =>
            (document.getElementById('toast')?.textContent ?? '').startsWith('Imported:'),
        );
        assert.deepEqual(await globalPage.evaluate(() => ITEMS.map(item => item.key)), [
            model[0].key,
            ...model
                .slice(1)
                .reverse()
                .map(item => item.key),
        ]);
        await globalPage.clock.runFor(500);
        assert.deepEqual(await globalPage.evaluate(() => window.__sent()), []);
    });
});

test('test_panel_curation.AnExportedDraftComesBack.test_an_unknown_version_is_refused', async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    const before = await page.evaluate(() => ITEMS.map(x => x.key));
    await Import(panel, page, { version: 2, snapshot: { order: [...before].reverse() } });
    await page.waitForFunction(() =>
        (document.getElementById('toast')?.textContent ?? '').includes('Not a draft'),
    );
    assert.deepEqual(await page.evaluate(() => ITEMS.map(x => x.key)), before);

    await assertDraftVariants(panel);
});

test('test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_drop_on_a_packs_first_card_joins_that_pack_not_the_one_above', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await holdFirst(panel, page);
    const moved = await page.evaluate(() => {
        const it = ITEMS.find(x => !x.included && !x.isLogo);
        const start2 = packStarts().starts.find(s => s.pack === 2);
        if (!it || !start2) throw new Error('missing fixture items');
        const head = start2.index;
        remember();
        holdDragKeys = new Set([it.key]);
        carried.clear();
        carried.add(it.key);
        aimAt(head); // the pointer is ON pack 2's first card
        moveCarried(head); // dropped on its left half: before it
        const accepted = acceptDrop();
        return {
            accepted,
            pack: it.pack,
            at: ITEMS.indexOf(it),
            head: packStarts().starts.find(s => s.pack === 2)?.index,
            runs: packStarts().starts.map(s => s.pack),
        };
    });
    assert.ok(moved.accepted);
    assert.deepEqual(moved.pack, 2, 'aimed at pack 2, so it joins pack 2');
    assert.deepEqual(moved.at, moved.head);
    assert.deepEqual(moved.runs, [1, 2], 'no run may be cut by a drop');
});

test('test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_grid_to_grid_move_re_stamps_and_does_not_split_the_pack', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const moved = await page.evaluate(() => {
        const it = ITEMS.find(x => x.pack === 1 && x.included && !x.isLogo);
        const start2 = packStarts().starts.find(s => s.pack === 2);
        if (!it || !start2) throw new Error('missing fixture items');
        const mid = start2.index + 2;
        dragKey = it.key;
        dragSnap = snapshot();
        aimedPack = undefined;
        carried.clear();
        carried.add(it.key);
        aimAt(mid);
        moveCarried(mid);
        const previewRuns = packStarts().starts.map(s => s.pack);
        const previewSeps = document.querySelectorAll('#grid .packsep').length;
        const accepted = acceptDrop();
        commitDrag();
        endDrag(true);
        return {
            accepted,
            pack: it.pack,
            previewRuns,
            previewSeps,
            runs: packStarts().starts.map(s => s.pack),
        };
    });
    assert.ok(moved.accepted);
    assert.deepEqual(
        moved.previewRuns,
        [1, 2],
        'mid-drag preview must not split the destination pack',
    );
    assert.equal(moved.previewSeps, 2, 'mid-drag preview must keep exactly two pack separators');
    assert.deepEqual(moved.pack, 2, 'a grid drag must re-stamp too');
    assert.deepEqual(moved.runs, [1, 2], 'the destination pack was split by the dropped card');

    await test.step('per-pack 0..200 numbering resets per pack with logo at 0 and capacity labels', async () => {
        const base = synth(6, { packs: [1, 1, 1, 2, 2, 2] });
        const withLogos: SynthItem[] = [
            {
                key: '__logo_1__',
                fmt: 'static',
                label: 'Brand logo',
                emoji: '',
                included: true,
                isLogo: true,
                pack: 1,
            },
            ...base.slice(0, 3),
            {
                key: '__logo_2__',
                fmt: 'static',
                label: 'Brand logo',
                emoji: '',
                included: true,
                isLogo: true,
                pack: 2,
            },
            ...base.slice(3),
        ];
        const p2 = await open(panel, withLogos);
        const seq = await p2.evaluate(() =>
            [...grid.children]
                .filter(n => n.classList.contains('card') || n.classList.contains('packsep'))
                .map(n =>
                    n.classList.contains('packsep')
                        ? `${n.querySelector('span')?.textContent ?? ''}|${n.querySelector('.n')?.textContent ?? ''}`
                        : `#${n.querySelector('.pos')?.textContent ?? ''}`,
                ),
        );
        assert.deepEqual(seq, [
            'Pack 1|4/200 · 196 free',
            '#0',
            '#1',
            '#2',
            '#3',
            'Pack 2|4/200 · 196 free',
            '#0',
            '#1',
            '#2',
            '#3',
        ]);
    });
});

test('test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_drop_that_aimed_at_nothing_stamps_nothing', async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await holdFirst(panel, page);
    const after = await page.evaluate(() => {
        const it = ITEMS.find(x => !x.included && !x.isLogo);
        if (!it) throw new Error('missing held item');
        const was = it.pack;
        holdDragKeys = new Set([it.key]);
        carried.clear();
        carried.add(it.key);
        aimedPack = undefined; // no dragover ever fired
        const accepted = acceptDrop();
        return { accepted, was, now: it.pack };
    });
    assert.ok(after.accepted, 'the emoji still comes out of the tray');
    assert.deepEqual(after.now, after.was);
});

test('test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_drop_into_a_run_with_no_pack_number_invents_no_number', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const after = await page.evaluate(() => {
        const it = ITEMS.find(x => x.included && !x.isLogo);
        if (!it) throw new Error('missing item');
        it.pack = 7; // a stamp from somewhere else
        dragKey = it.key;
        dragSnap = snapshot();
        aimedPack = undefined;
        carried.clear();
        carried.add(it.key);
        aimAt(6);
        moveCarried(6);
        const accepted = acceptDrop();
        endDrag(true);
        return { accepted, aimed: aimedPack, now: it.pack ?? null };
    });
    assert.ok(after.accepted);
    assert.equal(after.aimed ?? null, null, 'an unnumbered run has no number to aim at');
    assert.equal(after.now ?? null, null, 'the emoji joins the run, it does not keep a number');
    await runForwardDestinationScenarios(panel);
});

test('test_panel_curation.TheGridIsSelectableByClick.test_clicking_a_cards_face_selects_it_and_shift_takes_the_range', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click('#selmode');
    await page.locator('.card .thumb').nth(1).click();
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
    await page
        .locator('.card .thumb')
        .nth(4)
        .click({ modifiers: ['Shift'] });
    assert.deepEqual(
        await page.evaluate(() => picked.size),
        4,
        'Shift must take the whole inclusive range',
    );
});

test('test_panel_curation.TheGridIsSelectableByClick.test_a_click_on_the_box_still_toggles_exactly_once', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click('#selmode');
    await page.locator('.card .pick').nth(2).click();
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
    await page.locator('.card .pick').nth(2).click();
    assert.deepEqual(await page.evaluate(() => picked.size), 0, 'and once back off again');
});

test('test_panel_curation.TheGridIsSelectableByClick.test_outside_selection_mode_a_click_still_toggles_what_ships', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.locator('.card .thumb').nth(0).click();
    assert.deepEqual(
        await page.locator('#holdCards .hcard').count(),
        1,
        'an unticked emoji goes to the tray, as it always has',
    );
    assert.deepEqual(await page.evaluate(() => picked.size), 0);
});

test('test_panel_curation.TheGridIsSelectableByClick.test_the_brand_logo_is_never_picked', async ({
    panel,
}) => {
    const page = await open(panel, synth(6, { logo: true }));
    await page.click('#selmode');
    await page.locator('.card.logo').click();
    assert.deepEqual(await page.evaluate(() => picked.size), 0);
});

test('test_panel_curation.APickedCardWearsAMovingRing.test_only_a_picked_card_carries_the_ring_and_it_runs', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click('#selmode');
    await page.locator('.card .thumb').nth(0).click();
    const marked = await ring(panel, page, '.card.picked');
    const plain = await ring(panel, page, '.card:not(.picked)');
    assert.ok(marked && plain);
    assert.deepEqual(marked.anim, 'pickspin');
    assert.ok(marked.play.includes('running'), 'a still ring is not a moving one');
    assert.deepEqual(plain.anim, 'none');
});

test('test_panel_curation.APickedCardWearsAMovingRing.test_a_picked_held_card_carries_the_same_ring', async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click('#selmode');
    await page.locator('.card .pick').nth(0).click();
    await page.click('#toHold');
    await page.locator('#holdCards .hcard img').click();
    await expect(page.locator('#holdCards .hcard.picked')).toHaveCount(1);
    assert.deepEqual((await ring(panel, page, '.hcard.picked'))?.anim, 'pickspin');
});
