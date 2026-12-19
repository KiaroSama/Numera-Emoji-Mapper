// Faithful real-browser scenarios; original class/method identity is retained.
import assert from "node:assert/strict";
import { test, expect, synth, type SynthItem } from "./browser-fixture.ts";
import {
    open,
    held,
    ticks,
    FullTray,
    ToEnd,
    Import,
    holdFirst,
    ring,
    assertDraftVariants,
} from "./panel-curation-helpers.ts";
import {
    runDropCapacityScenarios,
    runUnholdCapacityScenarios,
} from "./fixtures/curation-capacity.ts";
import { runUnholdPlacementScenarios } from "./fixtures/curation-unhold.ts";
import { runForwardDestinationScenarios } from "./fixtures/curation-destination.ts";

test.use({ catalogSize: 4 });
test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === "1", "Explicit browser opt-out");

test("test_panel_curation.CurationControls.test_toolbar_does_not_cover_brand_or_save_at_desktop_widths", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    for (const width of [1920, 1200]) {
        await test.step(`width=${width}`, async () => {
            await page.setViewportSize({ width, height: 900 });
            const brand = await page.locator("header h1").boundingBox();
            const toolbar = await page.locator("header .actions").boundingBox();
            const save = await page.locator("header .hright").boundingBox();
            assert.ok(brand && toolbar && save);
            assert.ok(brand.x + brand.width <= toolbar.x);
            assert.ok(toolbar.x + toolbar.width <= save.x);
        });
    }
    await test.step("top-bar shortcuts and distinct Hold accent render cleanly", async () => {
        await expect(page.locator("#undo")).toContainText("(Ctrl+Z)");
        await expect(page.locator("#redo")).toContainText("(Ctrl+Y)");
        await expect(page.locator("#zoomOut")).toContainText("(Ctrl+-)");
        await expect(page.locator("#zoomIn")).toContainText("(Ctrl++)");
        await expect(page.locator('label[for="filterSearch"]')).toContainText("(/)");
        await expect(page.locator("#filterReset")).toContainText("(Esc)");
        await page.click("#selmode");
        await expect(page.locator("#toHold")).toContainText("(H)");
        const colors = await page.evaluate(() => ({
            hold: getComputedStyle(document.getElementById("toHold") as Element).color,
            sel: getComputedStyle(document.getElementById("selmode") as Element).color,
            save: getComputedStyle(document.getElementById("save") as Element).backgroundColor,
        }));
        assert.equal(colors.hold, "rgb(251, 146, 60)");
        assert.notEqual(colors.hold, colors.sel);
        assert.notEqual(colors.hold, colors.save);
    });
});

test("test_panel_curation.CurationControls.test_shift_hold_unhold_and_history_restore_the_whole_gesture", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await page.click("#selmode");
    assert.deepEqual(await page.locator(".tick:visible").count(), 0);
    await page.locator(".card .pick").nth(1).click();
    await page
        .locator(".card .pick")
        .nth(4)
        .click({ modifiers: ["Shift"] });
    assert.deepEqual(await page.locator(".card.picked").count(), 4);
    await page.click("#toHold");
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 4);
    assert.deepEqual(await page.locator("#grid .card").count(), 8);
    assert.deepEqual(await page.locator(".packsep .n").first().innerText(), "2/200 · 198 free");
    await page.click("#undo");
    assert.deepEqual(await page.locator("#grid .card").count(), 12);
    assert.deepEqual(await page.locator(".card.picked").count(), 4);
    await page.click("#redo");
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 4);
    await page.getByRole("button", { name: "Unhold all", exact: true }).click();
    assert.deepEqual(await page.locator("#grid .card").count(), 12);
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 0);
    await page.click("#undo");
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 4);
    await page.locator("#holdCards .hcard button").first().click();
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 3);

    await test.step("tray picks have their own undo entry and restore the Shift anchor", async () => {
        const items = synth(5, { excluded: [0, 1, 2, 3] });
        const trayPage = await open(panel, items);
        await trayPage.click("#selmode");
        const tray = trayPage.locator("#holdCards .hcard");
        const beforePick = await trayPage.evaluate(() => snapshot());
        await tray.nth(1).locator("img").click();
        const selected = await trayPage.evaluate(() => snapshot());
        await trayPage.click("#undo");
        assert.deepEqual(
            await trayPage.evaluate(() => snapshot()),
            beforePick,
            "Undo must reverse the tray pick, not leave selection mode or unhold cards",
        );
        await trayPage.click("#redo");
        assert.deepEqual(await trayPage.evaluate(() => snapshot()), selected);
        await tray.nth(0).locator("img").click();
        await trayPage.click("#undo");
        await tray
            .nth(3)
            .locator("img")
            .click({ modifiers: ["Shift"] });
        assert.deepEqual(
            await trayPage.evaluate(() => heldPicked()),
            items.slice(1, 4).map((item) => item.key),
            "Undo must restore the previous tray anchor before the next Shift click",
        );
    });
});

test("test_panel_curation.CurationControls.test_several_held_emoji_are_picked_and_come_back_in_one_gesture", async ({
    panel,
}) => {
    const page = await open(panel, synth(12, { packs: Array<number>(12).fill(1) }));
    await page.click("#selmode");
    await page.locator(".card .pick").nth(0).click();
    await page
        .locator(".card .pick")
        .nth(4)
        .click({ modifiers: ["Shift"] });
    await page.click("#toHold");
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 5);
    assert.deepEqual(await page.locator("#holdCards .hcard .pick").count(), 5);
    await page.locator("#holdCards .hcard .pick").nth(0).click();
    await page
        .locator("#holdCards .hcard .pick")
        .nth(3)
        .click({ modifiers: ["Shift"] });
    assert.deepEqual(await page.locator("#holdCards .hcard.picked").count(), 4);
    assert.deepEqual(await page.locator("#selLabel").innerText(), "Selection: 4 picked");
    await page.locator("#holdCards .hcard.picked button").first().click();
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 1);
    assert.deepEqual(await page.locator("#grid .card").count(), 11);
});

test("test_panel_curation.CurationControls.test_a_held_emoji_joins_the_pack_it_is_dropped_into", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await page.click("#selmode");
    await page.locator(".card .pick").nth(0).click();
    await page.click("#toHold");
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 1);
    const moved = await page.evaluate(() => {
        const it = ITEMS.find((x) => !x.included && !x.isLogo);
        if (!it) throw new Error("missing held item");
        const from = it.pack;
        const other = packStarts().starts.find((s) => s.pack !== from);
        if (!other) throw new Error("missing other pack");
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
            runs: packStarts().starts.map((s) => s.pack),
        };
    });
    assert.ok(moved.accepted, "moving between packs is what the panel is for");
    assert.ok(moved.included, "the emoji must land in the grid, not stay held");
    assert.deepEqual(moved.now, moved.into, "it must carry the destination pack");
    assert.deepEqual(moved.assigned, moved.into);
    assert.deepEqual(moved.runs, [moved.from, moved.into]);
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 0);
    await page.click("#undo");
    assert.deepEqual(
        await page.locator("#holdCards .hcard").count(),
        1,
        "undo puts the emoji back in the tray",
    );
    assert.deepEqual(
        await page.evaluate(() => ITEMS.find((x) => !x.included && !x.isLogo)?.pack),
        moved.from,
        "undo must roll the pack stamp back as well",
    );
});

test("test_panel_curation.CurationControls.test_a_full_destination_pack_refuses_the_drop_and_points_at_the_tray", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(202, {
            packs: Array<number>(2).fill(1).concat(Array<number>(200).fill(2)),
            excluded: [0],
        }),
    );
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 1);
    const refused = await page.evaluate(() => {
        const it = ITEMS.find((x) => !x.included && !x.isLogo);
        if (!it) throw new Error("missing held item");
        const full = packStarts().starts.find((s) => s.pack !== it.pack);
        if (!full) throw new Error("missing full pack");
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
    assert.ok(!refused.accepted, "a full pack must take nothing");
    assert.ok(refused.held, "the emoji stays in the tray");
    assert.deepEqual(refused.pack, 1, "a refused drop must not re-stamp it");
    assert.ok(refused.said?.includes(`Pack ${refused.into} is full (200/200)`));
    assert.ok(refused.said?.includes("Hold one of its emoji first"));

    await runDropCapacityScenarios(panel, open);
});

test("test_panel_curation.CurationControls.test_unhold_all_refuses_a_full_original_pack_without_partial_changes", async ({
    panel,
}) => {
    const items = synth(203, {
        packs: Array<number>(201).fill(1).concat(Array<number>(2).fill(2)),
        excluded: [195, 202],
    });
    const page = await open(panel, items);
    await page.getByRole("button", { name: "Unhold all", exact: true }).click();
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 2);
    assert.ok((await page.locator("#toast").innerText()).includes("Pack 1 is full (200/200)"));
    await page.locator("#holdCards .hcard button").last().click();
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 1);

    await runUnholdCapacityScenarios(panel, open);
});

test("test_panel_curation.CurationControls.test_reset_uses_the_submitted_save_and_is_itself_undoable", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.click("#anim");
    await page.click("#bg");
    await page.click("#selmode");
    await page.locator(".card .pick").first().click();
    await page.click("#toHold");
    await page.click("#save");
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    const expected = await page.evaluate(() => snapshot());
    await page.locator(".card .pick").first().click();
    await page.click("#toHold");
    await page.click("#anim");
    await page.evaluate(() => window.__settle(0, 200));
    await page.clock.runFor(50);
    assert.ok(await page.evaluate(() => selDirty()));
    const edited = await page.evaluate(() => snapshot());
    await page.click("#resetAll");
    assert.deepEqual(await page.evaluate(() => snapshot()), expected);
    await page.click("#undo");
    assert.deepEqual(await page.evaluate(() => snapshot()), edited);
    await page.click("#redo");
    assert.deepEqual(await page.evaluate(() => snapshot()), expected);

    await test.step("Reset reprojects held cards before restoring a different zoom", async () => {
        const resetPage = await open(panel, synth(6, { excluded: [0] }));
        const checkpoint = await resetPage.evaluate(() => snapshot());
        await resetPage.click("#unholdAll");
        await resetPage.locator("#zoomReset").fill("50%");
        await resetPage.locator("#zoomReset").press("Enter");
        await resetPage.click("#resetAll");
        assert.deepEqual(await resetPage.evaluate(() => snapshot()), checkpoint);
        assert.deepEqual(
            panel.errors,
            [],
            "Reset must not look up a row for the card it just held",
        );
        await resetPage.click("#undo");
        assert.equal(await resetPage.evaluate(() => ITEMS[0].included), true);
        assert.equal(await resetPage.evaluate(() => zoom), 0.5);
    });
});

test("test_panel_curation.CurationControls.test_hold_save_and_reload_use_the_real_server_and_catalog", async ({
    panel,
}) => {
    const page = await open(panel, undefined);
    await page.evaluate(() => {
        window.__net.passthrough = true;
    });
    await page.click("#selmode");
    const heldKey = await page.locator(".card").first().getAttribute("data-key");
    assert.ok(heldKey);
    await page.locator(".card .pick").first().click();
    await page.click("#toHold");
    await page.click("#save");
    await page.waitForFunction(() => pendingSel === null && !selDirty());
    assert.deepEqual(panel.excludedInDb(), new Set([heldKey]));
    await page.reload({ waitUntil: "load" });
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 1);
    assert.deepEqual(await page.locator(`#grid .card[data-key="${heldKey}"]`).count(), 0);

    await test.step("explicit Save persists an imported order and reload retains it", async () => {
        await page.evaluate(() => {
            window.__net.passthrough = true;
        });
        const reversed = [...panel.dbOrder()].reverse();
        const draft = await page.evaluate(() => snapshot());
        draft.order = reversed;
        await Import(panel, page, { version: 1, snapshot: draft });
        await expect
            .poll(() =>
                page.evaluate(() => ITEMS.filter((item) => !item.isLogo).map((item) => item.key)),
            )
            .toEqual(reversed);
        await page.click("#save");
        await expect.poll(() => panel.dbOrder(), { timeout: 5000 }).toEqual(reversed);
        await page.waitForFunction(() => pendingOrder === null && pendingSel === null);
        assert.equal(await page.evaluate(() => window.__unload()), false);
        await page.reload({ waitUntil: "load" });
        assert.deepEqual(
            await page.evaluate(() => ITEMS.filter((item) => !item.isLogo).map((item) => item.key)),
            reversed,
        );
        assert.deepEqual(panel.excludedInDb(), new Set([heldKey]));
    });
});

test("test_panel_curation.CurationControls.test_native_drag_history_and_unhold_restore_the_original_slot", async ({
    panel,
}) => {
    const items = synth(6, { packs: Array<number>(6).fill(1) });
    const page = await open(panel, items);
    await page.click("#selmode");
    await page.locator(".card .pick").nth(1).click();
    await page.click("#toHold");
    const first = page.locator("#grid .card").first();
    await first.dragTo(page.locator("#grid .card").last());
    assert.deepEqual(
        await page.locator("#grid .card").first().getAttribute("data-key"),
        items[2].key,
    );
    await page.click("#undo");
    assert.deepEqual(
        await page.locator("#grid .card").first().getAttribute("data-key"),
        items[0].key,
    );
    await page.click("#redo");
    await page.locator("#holdCards .hcard button").click();
    assert.deepEqual(
        await page.locator("#grid .card").nth(1).getAttribute("data-key"),
        items[1].key,
    );

    await runUnholdPlacementScenarios(panel, page, items, open);
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_an_unselected_tick_is_empty_and_only_a_selected_one_shows_a_check", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    const initialTicks = await ticks(panel, page);
    assert.ok(
        initialTicks.every((t) => t === "none"),
        `a tick was drawn with nothing selected: ${initialTicks}`,
    );
    await tray.nth(1).locator("img").click();
    await expect(tray.nth(1)).toHaveClass(/\bpicked\b/);
    const drawn = (await ticks(panel, page))
        .map((value, index): [number, string] => [index, value])
        .filter(([, t]) => t !== "none")
        .map(([i]) => i);
    assert.deepEqual(drawn, [1], "exactly the selected card shows a check");
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_clicking_a_cards_face_selects_it_and_shift_takes_the_range", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await tray.nth(0).locator("img").click();
    await expect(page.locator("#holdCards .hcard.picked")).toHaveCount(1);
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
    await tray
        .nth(3)
        .locator("img")
        .click({ modifiers: ["Shift"] });
    await expect(page.locator("#holdCards .hcard.picked")).toHaveCount(4);
    assert.deepEqual(
        await page.evaluate(() => picked.size),
        4,
        "Shift must take the whole inclusive range",
    );
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_one_click_on_the_box_toggles_once_not_twice", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await tray.nth(0).locator(".pick").click();
    await expect(page.locator("#holdCards .hcard.picked")).toHaveCount(1);
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_unhold_does_not_disturb_the_selection", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await tray.nth(0).locator("img").click();
    await tray.nth(2).locator("img").click();
    await expect(page.locator("#holdCards .hcard.picked")).toHaveCount(2);
    assert.deepEqual(await page.evaluate(() => picked.size), 2);
    await page.locator("#holdCards .hcard button").nth(4).click();
    await expect(page.locator("#holdCount")).toHaveText("4");
    assert.deepEqual(
        await page.evaluate(() => picked.size),
        2,
        "unholding an unpicked card changed the selection",
    );
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_outside_selection_mode_a_click_selects_nothing", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const tray = await held(panel, page);
    await page.click("#selmode");
    await expect(page.locator("#selmode")).toHaveAttribute("aria-pressed", "false");
    await tray.nth(0).locator("img").click();
    assert.deepEqual(await page.evaluate(() => picked.size), 0);
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_a_drag_from_the_tray_carries_every_selected_emoji", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const tray = await held(panel, page, 3);
    await tray.nth(0).locator("img").click();
    await tray
        .nth(2)
        .locator("img")
        .click({ modifiers: ["Shift"] });
    await expect(page.locator("#holdCards .hcard.picked")).toHaveCount(3);
    assert.deepEqual(await page.evaluate(() => heldPicked().length), 3);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await tray.nth(0).dispatchEvent("dragstart", { dataTransfer: transfer });
    await page.waitForFunction(() => holdDragKeys?.size === 3);
    assert.deepEqual(
        await page.evaluate(() => holdDragKeys?.size),
        3,
        "the drag must carry the whole selection, not one card",
    );
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_dragging_an_unselected_held_card_carries_only_itself", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const tray = await held(panel, page, 3);
    await tray.nth(0).locator("img").click();
    await expect(tray.nth(0)).toHaveClass(/\bpicked\b/);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await tray.nth(2).dispatchEvent("dragstart", { dataTransfer: transfer });
    await page.waitForFunction(() => holdDragKeys?.size === 1);
    assert.deepEqual(await page.evaluate(() => holdDragKeys?.size), 1);
});

test("test_panel_curation.TheHoldTrayIsSelectableByHand.test_a_card_dropped_from_the_tray_into_the_grid_leaves_the_tray", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const tray = await held(panel, page, 1);
    const key = await tray.nth(0).getAttribute("data-key");
    assert.ok(key);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await tray.nth(0).dispatchEvent("dragstart", { dataTransfer: transfer });
    const target = page.locator("#grid .card:not(.logo)").nth(3);
    await target.dispatchEvent("dragover", { dataTransfer: transfer });
    await target.dispatchEvent("drop", { dataTransfer: transfer });
    assert.ok(await page.evaluate((k: string) => ITEMS.find((x) => x.key === k)?.included, key));
    assert.deepEqual(
        await page.locator(`#holdCards .hcard[data-key="${key}"]`).count(),
        0,
        "a card back in the grid must leave the tray at once",
    );
    assert.deepEqual(await page.locator("#holdCount").innerText(), "0");
});

test("test_panel_curation.ALargeTrayIsWindowed.test_a_large_tray_mounts_only_what_is_in_view", async ({
    panel,
}) => {
    const page = await FullTray(panel);
    assert.ok((await page.locator("#holdCards .hcard").count()) <= 60);
    await ToEnd(panel, page);
    assert.ok((await page.locator("#holdCards .hcard").count()) <= 60);
});

test("test_panel_curation.ALargeTrayIsWindowed.test_shift_range_picks_across_unmounted_tray_cards", async ({
    panel,
}) => {
    const page = await FullTray(panel);
    await page.click("#selmode");
    await page.locator("#holdCards .hcard").first().click();
    const last = await ToEnd(panel, page);
    await page.locator(`#holdCards .hcard[data-key="${last}"]`).click({ modifiers: ["Shift"] });
    assert.deepEqual(await page.evaluate(() => heldPicked().length), 600);
});

test("test_panel_curation.ALargeTrayIsWindowed.test_picking_a_run_touches_each_card_once", async ({
    panel,
}) => {
    const page = await open(panel, synth(400));
    await page.click("#selmode");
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
        "PANEL_PERF " +
            JSON.stringify({
                scenario: "stroke-300",
                mark_calls: calls[0],
                ms: Math.round(calls[1] * 10) / 10,
            }),
    );
    assert.deepEqual(calls[0], 300, "each card is marked once as the stroke reaches it");
});

test("test_panel_curation.AnExportedDraftComesBack.test_a_draft_is_applied_without_saving_and_can_be_undone", async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    const before = await page.evaluate(() => ITEMS.map((x) => x.key));
    const snap = await page.evaluate(() => snapshot());
    snap.order = [...snap.order].reverse().concat(["x:gone"]);
    await Import(panel, page, { version: 1, snapshot: snap });
    await page.waitForFunction((firstKey: string) => ITEMS[0].key !== firstKey, before[0]);
    assert.deepEqual(await page.evaluate(() => ITEMS.map((x) => x.key)), [...before].reverse());
    assert.equal(
        (await page.evaluate(() => pendingOrder)) ?? null,
        null,
        "an import must not post by itself",
    );
    assert.ok(
        await page.evaluate(() => window.__unload()),
        "an imported order must remain protected before explicit Save",
    );
    assert.ok(
        await page.evaluate(
            () => document.getElementById("save")?.classList.contains("dirty") ?? false,
        ),
        "the Save control must show the unsaved imported arrangement",
    );
    assert.ok(
        (await page.evaluate(() => document.getElementById("toast")?.textContent ?? "")).includes(
            "1 not in this catalog",
        ),
    );
    await page.click("#undo");
    assert.deepEqual(await page.evaluate(() => ITEMS.map((x) => x.key)), before);

    await test.step("a draft roundtrip retains each live pack logo beside its own run", async () => {
        panel.reset();
        try {
            const catalogPage = await open(panel);
            const ordinary = (await catalogPage.evaluate(() =>
                ITEMS.filter((item) => !item.isLogo),
            )) as SynthItem[];
            const logos: SynthItem[] = [1, 2].map((pack) => ({
                key: `__logo_pack_${pack}__`,
                fmt: "static",
                label: `Brand logo (live in pack ${pack})`,
                emoji: "",
                included: true,
                isLogo: true,
                pack,
            }));
            const model: SynthItem[] = [
                logos[0],
                ...ordinary.slice(0, 2).map((item) => ({ ...item, pack: 1 })),
                logos[1],
                ...ordinary.slice(2).map((item) => ({ ...item, pack: 2 })),
            ];
            const logoPage = await open(panel, model);
            const checkpoint = await logoPage.evaluate(() => snapshot());
            await Import(panel, logoPage, { version: 1, snapshot: checkpoint });
            await logoPage.waitForFunction(() =>
                (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
            );
            assert.deepEqual(
                await logoPage.evaluate(() => snapshot()),
                checkpoint,
                "importing an unchanged draft must not move the second logo ahead of the first pack's emoji",
            );
            assert.deepEqual(
                await logoPage.evaluate(() => packStarts().starts.map((run) => run.pack)),
                [1, 2],
            );
            assert.equal(await logoPage.locator("#grid .packsep").count(), 2);
            assert.equal(await logoPage.evaluate(() => orderDirty() || selDirty()), false);
            assert.deepEqual(
                await logoPage.evaluate(() => window.__sent()),
                [],
                "import still waits for explicit Save",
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
                included: checkpoint.included.filter((key) => key !== ordinary[1].key),
            };
            await Import(panel, logoPage, { version: 1, snapshot: edited });
            await logoPage.waitForFunction(
                (order: string[]) =>
                    JSON.stringify(ITEMS.map((item) => item.key)) === JSON.stringify(order),
                edited.order,
            );
            assert.deepEqual(
                await logoPage.evaluate(() => packStarts().starts.map((run) => run.pack)),
                [1, 2],
            );
            assert.deepEqual(await logoPage.evaluate(() => window.__sent()), []);
            await logoPage.evaluate(() => {
                window.__net.passthrough = true;
            });
            await logoPage.click("#save");
            await logoPage.waitForFunction(
                () => pendingOrder === null && pendingSel === null && !orderDirty() && !selDirty(),
                null,
                { timeout: 15000 },
            );
            assert.deepEqual(
                panel.dbOrder(),
                edited.order.filter((key) => !key.startsWith("__")),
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
                plan.known.every((key) => !key.startsWith("__")),
                "preview logos must never become catalog identities",
            );
        } finally {
            panel.reset();
        }
    });

    await test.step("the unassigned global brand logo remains fixed before an imported order", async () => {
        const model = synth(4, { logo: true });
        const globalPage = await open(panel, model, { clock: true });
        const checkpoint = await globalPage.evaluate(() => snapshot());
        const edited = { ...checkpoint, order: [...checkpoint.order].reverse() };
        await Import(panel, globalPage, { version: 1, snapshot: edited });
        await globalPage.waitForFunction(() =>
            (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
        );
        assert.deepEqual(await globalPage.evaluate(() => ITEMS.map((item) => item.key)), [
            model[0].key,
            ...model
                .slice(1)
                .reverse()
                .map((item) => item.key),
        ]);
        await globalPage.clock.runFor(500);
        assert.deepEqual(await globalPage.evaluate(() => window.__sent()), []);
    });
});

test("test_panel_curation.AnExportedDraftComesBack.test_an_unknown_version_is_refused", async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    const before = await page.evaluate(() => ITEMS.map((x) => x.key));
    await Import(panel, page, { version: 2, snapshot: { order: [...before].reverse() } });
    await page.waitForFunction(() =>
        (document.getElementById("toast")?.textContent ?? "").includes("Not a draft"),
    );
    assert.deepEqual(await page.evaluate(() => ITEMS.map((x) => x.key)), before);

    await assertDraftVariants(panel);
});

test("test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_drop_on_a_packs_first_card_joins_that_pack_not_the_one_above", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await holdFirst(panel, page);
    const moved = await page.evaluate(() => {
        const it = ITEMS.find((x) => !x.included && !x.isLogo);
        const start2 = packStarts().starts.find((s) => s.pack === 2);
        if (!it || !start2) throw new Error("missing fixture items");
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
            head: packStarts().starts.find((s) => s.pack === 2)?.index,
            runs: packStarts().starts.map((s) => s.pack),
        };
    });
    assert.ok(moved.accepted);
    assert.deepEqual(moved.pack, 2, "aimed at pack 2, so it joins pack 2");
    assert.deepEqual(moved.at, moved.head);
    assert.deepEqual(moved.runs, [1, 2], "no run may be cut by a drop");
});

test("test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_grid_to_grid_move_re_stamps_and_does_not_split_the_pack", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    const moved = await page.evaluate(() => {
        const it = ITEMS.find((x) => x.pack === 1 && x.included && !x.isLogo);
        const start2 = packStarts().starts.find((s) => s.pack === 2);
        if (!it || !start2) throw new Error("missing fixture items");
        const mid = start2.index + 2;
        dragKey = it.key;
        dragSnap = snapshot();
        aimedPack = undefined;
        carried.clear();
        carried.add(it.key);
        aimAt(mid);
        moveCarried(mid);
        const previewRuns = packStarts().starts.map((s) => s.pack);
        const previewSeps = document.querySelectorAll("#grid .packsep").length;
        const accepted = acceptDrop();
        commitDrag();
        endDrag(true);
        return {
            accepted,
            pack: it.pack,
            previewRuns,
            previewSeps,
            runs: packStarts().starts.map((s) => s.pack),
        };
    });
    assert.ok(moved.accepted);
    assert.deepEqual(
        moved.previewRuns,
        [1, 2],
        "mid-drag preview must not split the destination pack",
    );
    assert.equal(moved.previewSeps, 2, "mid-drag preview must keep exactly two pack separators");
    assert.deepEqual(moved.pack, 2, "a grid drag must re-stamp too");
    assert.deepEqual(moved.runs, [1, 2], "the destination pack was split by the dropped card");

    await test.step("per-pack 0..200 numbering resets per pack with logo at 0 and capacity labels", async () => {
        const base = synth(6, { packs: [1, 1, 1, 2, 2, 2] });
        const withLogos: SynthItem[] = [
            {
                key: "__logo_1__",
                fmt: "static",
                label: "Brand logo",
                emoji: "",
                included: true,
                isLogo: true,
                pack: 1,
            },
            ...base.slice(0, 3),
            {
                key: "__logo_2__",
                fmt: "static",
                label: "Brand logo",
                emoji: "",
                included: true,
                isLogo: true,
                pack: 2,
            },
            ...base.slice(3),
        ];
        const p2 = await open(panel, withLogos);
        const seq = await p2.evaluate(() =>
            [...grid.children]
                .filter((n) => n.classList.contains("card") || n.classList.contains("packsep"))
                .map((n) =>
                    n.classList.contains("packsep")
                        ? `${n.querySelector("span")?.textContent ?? ""}|${n.querySelector(".n")?.textContent ?? ""}`
                        : `#${n.querySelector(".pos")?.textContent ?? ""}`,
                ),
        );
        assert.deepEqual(seq, [
            "Pack 1|4/200 · 196 free",
            "#0",
            "#1",
            "#2",
            "#3",
            "Pack 2|4/200 · 196 free",
            "#0",
            "#1",
            "#2",
            "#3",
        ]);
    });
});

test("test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_drop_that_aimed_at_nothing_stamps_nothing", async ({
    panel,
}) => {
    const page = await open(
        panel,
        synth(12, { packs: Array<number>(6).fill(1).concat(Array<number>(6).fill(2)) }),
    );
    await holdFirst(panel, page);
    const after = await page.evaluate(() => {
        const it = ITEMS.find((x) => !x.included && !x.isLogo);
        if (!it) throw new Error("missing held item");
        const was = it.pack;
        holdDragKeys = new Set([it.key]);
        carried.clear();
        carried.add(it.key);
        aimedPack = undefined; // no dragover ever fired
        const accepted = acceptDrop();
        return { accepted, was, now: it.pack };
    });
    assert.ok(after.accepted, "the emoji still comes out of the tray");
    assert.deepEqual(after.now, after.was);
});

test("test_panel_curation.ADroppedEmojiJoinsThePackItWasAimedAt.test_a_drop_into_a_run_with_no_pack_number_invents_no_number", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    const after = await page.evaluate(() => {
        const it = ITEMS.find((x) => x.included && !x.isLogo);
        if (!it) throw new Error("missing item");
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
    assert.equal(after.aimed ?? null, null, "an unnumbered run has no number to aim at");
    assert.equal(after.now ?? null, null, "the emoji joins the run, it does not keep a number");
    await runForwardDestinationScenarios(panel);
});

test("test_panel_curation.TheGridIsSelectableByClick.test_clicking_a_cards_face_selects_it_and_shift_takes_the_range", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click("#selmode");
    await page.locator(".card .thumb").nth(1).click();
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
    await page
        .locator(".card .thumb")
        .nth(4)
        .click({ modifiers: ["Shift"] });
    assert.deepEqual(
        await page.evaluate(() => picked.size),
        4,
        "Shift must take the whole inclusive range",
    );
});

test("test_panel_curation.TheGridIsSelectableByClick.test_a_click_on_the_box_still_toggles_exactly_once", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click("#selmode");
    await page.locator(".card .pick").nth(2).click();
    assert.deepEqual(await page.evaluate(() => picked.size), 1);
    await page.locator(".card .pick").nth(2).click();
    assert.deepEqual(await page.evaluate(() => picked.size), 0, "and once back off again");
});

test("test_panel_curation.TheGridIsSelectableByClick.test_outside_selection_mode_a_click_still_toggles_what_ships", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.locator(".card .thumb").nth(0).click();
    assert.deepEqual(
        await page.locator("#holdCards .hcard").count(),
        1,
        "an unticked emoji goes to the tray, as it always has",
    );
    assert.deepEqual(await page.evaluate(() => picked.size), 0);
});

test("test_panel_curation.TheGridIsSelectableByClick.test_the_brand_logo_is_never_picked", async ({
    panel,
}) => {
    const page = await open(panel, synth(6, { logo: true }));
    await page.click("#selmode");
    await page.locator(".card.logo").click();
    assert.deepEqual(await page.evaluate(() => picked.size), 0);
});

test("test_panel_curation.APickedCardWearsAMovingRing.test_only_a_picked_card_carries_the_ring_and_it_runs", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click("#selmode");
    await page.locator(".card .thumb").nth(0).click();
    const marked = await ring(panel, page, ".card.picked");
    const plain = await ring(panel, page, ".card:not(.picked)");
    assert.ok(marked && plain);
    assert.deepEqual(marked.anim, "pickspin");
    assert.ok(marked.play.includes("running"), "a still ring is not a moving one");
    assert.deepEqual(plain.anim, "none");
});

test("test_panel_curation.APickedCardWearsAMovingRing.test_a_picked_held_card_carries_the_same_ring", async ({
    panel,
}) => {
    const page = await open(panel, synth(12));
    await page.click("#selmode");
    await page.locator(".card .pick").nth(0).click();
    await page.click("#toHold");
    await page.locator("#holdCards .hcard img").click();
    await expect(page.locator("#holdCards .hcard.picked")).toHaveCount(1);
    assert.deepEqual((await ring(panel, page, ".hcard.picked"))?.anim, "pickspin");
});

test("numbered pack logos stay anchored before their own pack across drop and undo", async ({
    panel,
}) => {
    const page = await open(panel, synth(4, { packs: [1, 1, 2, 2] }));
    const order = await page.evaluate(() => {
        const k = (id: string) => ITEMS.find((x) => x.key === id);
        const items = [
            { ...ITEMS[0], key: "__logo_pack_1__", isLogo: true, pack: 1, included: true },
            { ...ITEMS[0], key: "p1_a", isLogo: false, pack: 1, included: true },
            { ...ITEMS[1], key: "__logo_pack_2__", isLogo: true, pack: 2, included: true },
            { ...ITEMS[2], key: "p2_a", isLogo: false, pack: 2, included: true },
            { ...ITEMS[3], key: "p2_b", isLogo: false, pack: 2, included: true },
        ];
        void k;
        ITEMS.splice(0, ITEMS.length, ...items);
        relayout();
        remember();
        // Simulate moving p2_a into pack 1 while p2_a sits between __logo_pack_2__ and p2_b
        carried.clear();
        carried.add("p2_a");
        aimedPack = 1;
        acceptDrop();
        carried.clear();
        return ITEMS.map((x) => x.key);
    });
    assert.deepEqual(order, ["__logo_pack_1__", "p1_a", "p2_a", "__logo_pack_2__", "p2_b"]);
    const undone = await page.evaluate(() => {
        undo();
        return ITEMS.map((x) => x.key);
    });
    assert.deepEqual(undone, ["__logo_pack_1__", "p1_a", "__logo_pack_2__", "p2_a", "p2_b"]);
});
