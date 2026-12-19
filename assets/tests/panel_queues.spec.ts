// Faithful real-browser scenarios; original class/method identity is retained.
import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import {
    test,
    synth,
    type OpenOptions,
    type PanelFixture,
    type SynthItem,
} from "./browser-fixture.ts";

test.use({ catalogSize: 4 });
test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === "1", "Explicit browser opt-out");

async function open(
    panel: PanelFixture,
    items?: SynthItem[],
    options?: OpenOptions,
): Promise<Page> {
    return panel.open(items, options);
}
async function sent(page: Page, kind?: string): Promise<SentCallSummary[]> {
    return page.evaluate((k?: string) => window.__sent(k), kind);
}

test("test_panel_queues.RefusalsBelongToTheSubmittedBody.test_a_newer_order_outlives_an_older_permanent_refusal", async ({
    panel,
}) => {
    const page = await open(panel, undefined, { clock: true });
    await page.evaluate(() => window.__reorder(0, 3));
    await page.clock.runFor(450);
    await page.evaluate(() => window.__reorder(0, 2));
    const newer = await page.evaluate(() => pendingOrder);
    await page.clock.runFor(450);
    await page.evaluate(() => window.__settle(0, 400));
    await page.clock.runFor(1000);
    const requests = await sent(page, "/api/order");
    assert.deepEqual(requests.length, 2, "old refusal blocked newer valid work");
    assert.deepEqual(requests[1].body.order, newer);
    await page.evaluate(() => window.__settle(1, 200));
    await page.clock.runFor(50);
    assert.equal((await page.evaluate(() => pendingOrder)) ?? null, null);
});

test("test_panel_queues.RefusalsBelongToTheSubmittedBody.test_new_bodies_survive_old_refusals_and_keep_transient_retries", async ({
    panel,
}) => {
    for (const kind of ["order", "save"] as const) {
        for (const rejection of [400, 409]) {
            await test.step(`queue=${kind}, status=${rejection}`, async () => {
                const page = await open(panel, undefined, { clock: true });
                await page.evaluate((q: "order" | "save") => {
                    if (q === "order") window.__reorder(0, 3);
                    else {
                        window.__toggle(0);
                        window.__save();
                    }
                }, kind);
                await page.clock.runFor(450);
                await page.evaluate((q: "order" | "save") => {
                    if (q === "order") window.__reorder(0, 2);
                    else {
                        window.__toggle(1);
                        window.__save();
                    }
                }, kind);
                await page.clock.runFor(450);
                await page.evaluate((status: number) => window.__settle(0, status), rejection);
                await page.clock.runFor(500);
                assert.deepEqual((await sent(page, `/api/${kind}`)).length, 2);
                await page.evaluate(() => window.__settle(1, 503));
                await page.clock.runFor(1100);
                const requests = await sent(page, `/api/${kind}`);
                assert.deepEqual(requests.length, 3, "new work inherited the old stuck flag");
                assert.deepEqual(requests[1].body, requests[2].body);
                await page.evaluate(() => window.__settle(2, 200));
                await page.clock.runFor(50);
                assert.equal(
                    (await page.evaluate(
                        (q: "order" | "save") => (q === "order" ? pendingOrder : pendingSel),
                        kind,
                    )) ?? null,
                    null,
                );
                await page.close();
            });
        }
    }
});

test("test_panel_queues.UnsavedSelectionIsProtected.test_an_edit_with_no_save_is_dirty_and_blocks_unload", async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    assert.ok(!(await page.evaluate(() => window.__dirty())), "clean on load");
    await page.evaluate(() => window.__toggle(1));
    assert.ok(await page.evaluate(() => window.__dirty()));
    assert.ok(await page.evaluate(() => window.__dirtyShown()), "not shown to me");
    assert.ok(
        await page.evaluate(() => window.__unload()),
        "the tab would have closed on an unsaved tick",
    );
});

test("test_panel_queues.UnsavedSelectionIsProtected.test_an_edit_made_DURING_a_save_survives_its_acknowledgement", async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    await page.evaluate(() => window.__toggle(1));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    const submitted = (await sent(page, "/api/save"))[0].body.excluded as string[];
    assert.deepEqual(submitted.length, 1);
    await page.evaluate(() => window.__toggle(2));
    await page.evaluate(() => window.__settle(0, 200));
    await page.waitForFunction(() => window.__sent("/api/save")[0].settled === true);
    assert.deepEqual((await page.evaluate(() => window.__excluded())).length, 2);
    assert.ok(
        await page.evaluate(() => window.__dirty()),
        "an older acknowledgement cleared newer unsaved work",
    );
    assert.ok(await page.evaluate(() => window.__unload()));

    await test.step("an older order acknowledgement leaves a newer imported draft unsaved", async () => {
        const importedPage = await open(panel, synth(6), { clock: true });
        await importedPage.evaluate(() => window.__reorder(0, 3));
        await importedPage.clock.runFor(450);
        await importedPage.evaluate(() => {
            const draft = snapshot();
            draft.order.reverse();
            importDraft(JSON.stringify({ version: 1, snapshot: draft }));
            window.__settle(0, 200);
        });
        await importedPage.clock.runFor(20);
        assert.equal(await importedPage.evaluate(() => pendingOrder), null);
        assert.ok(
            await importedPage.evaluate(() => window.__unload() && window.__dirtyShown()),
            "retiring an old order must not clear the newer imported arrangement",
        );
        assert.equal(
            (await sent(importedPage, "/api/order")).length,
            1,
            "a draft still waits for explicit Save",
        );
    });
});

test("test_panel_queues.UnsavedSelectionIsProtected.test_saving_the_newer_state_finally_clears_it", async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    await page.evaluate(() => window.__toggle(1));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    await page.evaluate(() => window.__toggle(2));
    await page.evaluate(() => window.__settle(0, 200));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 2);
    await page.evaluate(() => window.__settle(1, 200));
    await page.waitForFunction(() => window.__dirty() === false);
    assert.ok(!(await page.evaluate(() => window.__unload())));

    await test.step("Save supersedes an in-flight order when the import restores the original order", async () => {
        const importedPage = await open(panel, synth(6), { clock: true });
        const original = await importedPage.evaluate(() => snapshot());
        await importedPage.evaluate(() => window.__reorder(0, 3));
        await importedPage.clock.runFor(450);
        await importedPage.evaluate((draft: TestPanelSnapshot) => {
            importDraft(JSON.stringify({ version: 1, snapshot: draft }));
            window.__save();
            window.__settle(1, 200);
        }, original);
        await importedPage.clock.runFor(20);
        assert.ok(await importedPage.evaluate(() => window.__unload() && window.__dirtyShown()));
        assert.ok(
            (await importedPage.locator("#toast").innerText()).includes("still unsaved"),
            "a selection acknowledgement must not claim the in-flight arrangement is saved",
        );
        await importedPage.evaluate(() => window.__settle(0, 200));
        await importedPage.clock.runFor(20);
        const requests = await sent(importedPage, "/api/order");
        assert.equal(requests.length, 2);
        assert.deepEqual(
            requests[1].body.order,
            original.order,
            "the older in-flight order must be followed by the explicitly saved import",
        );
        await importedPage.evaluate(() => window.__settle(2, 200));
        await importedPage.clock.runFor(20);
        assert.ok(!(await importedPage.evaluate(() => window.__unload() || window.__dirtyShown())));
    });
});

test("test_panel_queues.UnsavedSelectionIsProtected.test_undoing_back_to_the_acknowledged_state_is_clean_again", async ({
    panel,
}) => {
    const page = await open(panel, synth(6));
    await page.evaluate(() => window.__toggle(1));
    assert.ok(await page.evaluate(() => window.__dirty()));
    await page.evaluate(() => window.__toggle(1));
    assert.ok(!(await page.evaluate(() => window.__dirty())));
    assert.ok(!(await page.evaluate(() => window.__unload())));
});

test("test_panel_queues.UnsavedSelectionIsProtected.test_a_failed_save_leaves_it_dirty_and_a_retry_clears_it", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__toggle(1));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    await page.evaluate(() => window.__settle(0, 503));
    await page.waitForFunction(() => window.__sent("/api/save")[0].settled === true);
    assert.ok(await page.evaluate(() => window.__dirty()));
    await page.clock.runFor(2000);
    await page.waitForFunction(() => window.__sent("/api/save").length === 2);
    await page.evaluate(() => window.__settle(1, 200));
    await page.waitForFunction(() => window.__dirty() === false);
});

test("test_panel_queues.UnsavedSelectionIsProtected.test_a_selection_really_reaches_the_catalog", async ({
    panel,
}) => {
    const page = await open(panel, undefined);
    await page.evaluate(() => {
        window.__net.passthrough = true;
    });
    await page.evaluate(() => window.__toggle(1));
    const key = await page.evaluate(() => ITEMS[1].key);
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__dirty() === false, null, { timeout: 15000 });
    assert.ok(panel.excludedInDb().has(key));
});

test("test_panel_queues.APermanentRefusalIsNotRetried.test_a_400_on_the_order_queue_stops_resubmitting", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__reorder(0, 3));
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.__sent("/api/order").length === 1);
    await page.evaluate(() => window.__settle(0, 400));
    await page.waitForFunction(() => window.__sent("/api/order")[0].settled === true);
    await page.clock.runFor(60000);
    assert.deepEqual(
        (await sent(page, "/api/order")).length,
        1,
        "a refusal retrying cannot fix was sent again",
    );
});

test("test_panel_queues.APermanentRefusalIsNotRetried.test_a_409_on_the_save_queue_stops_resubmitting", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__toggle(1));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    await page.evaluate(() => window.__settle(0, 409));
    await page.waitForFunction(() => window.__sent("/api/save")[0].settled === true);
    await page.clock.runFor(60000);
    assert.deepEqual((await sent(page, "/api/save")).length, 1);
});

test("test_panel_queues.APermanentRefusalIsNotRetried.test_a_permanent_refusal_still_guards_the_work", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__toggle(1));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    await page.evaluate(() => window.__settle(0, 409));
    await page.clock.runFor(30000);
    assert.ok(
        await page.evaluate(() => window.__unload()),
        "the tab could close on work nothing will retry",
    );
});

test("test_panel_queues.APermanentRefusalIsNotRetried.test_pressing_save_again_is_a_new_request_and_does_go", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__toggle(1));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 1);
    await page.evaluate(() => window.__settle(0, 409));
    await page.clock.runFor(30000);
    await page.evaluate(() => window.__toggle(2));
    await page.evaluate(() => window.__save());
    await page.waitForFunction(() => window.__sent("/api/save").length === 2);
});

test("test_panel_queues.APermanentRefusalIsNotRetried.test_a_transient_refusal_is_still_retried", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__reorder(0, 3));
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.__sent("/api/order").length === 1);
    await page.evaluate(() => window.__settle(0, 503));
    await page.clock.runFor(2000);
    await page.waitForFunction(() => window.__sent("/api/order").length === 2);
});

test("test_panel_queues.TheHeartbeatHonoursTheSchedule.test_the_heartbeat_does_not_send_inside_a_pending_backoff", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => window.__reorder(0, 3));
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.__sent("/api/order").length === 1);
    for (const [i, wait] of [
        [0, 1200],
        [1, 2200],
    ] as const) {
        await page.evaluate((idx: number) => window.__settle(idx, 503), i);
        await page.clock.runFor(wait);
        await page.waitForFunction(
            (expected: number) => window.__sent("/api/order").length === expected,
            i + 2,
        );
    }
    await page.evaluate(() => window.__settle(2, 503));
    await page.waitForFunction(() => window.__sent("/api/order")[2].settled === true);
    const before = (await sent(page, "/api/order")).length;
    await page.clock.runFor(3500);
    assert.deepEqual(
        (await sent(page, "/api/order")).length,
        before,
        "something sent inside the backoff window",
    );
    await page.clock.runFor(1000);
    await page.waitForFunction(
        (expected: number) => window.__sent("/api/order").length === expected,
        before + 1,
    );
});

test("test_panel_queues.AHangingRequestDoesNotWedgeTheQueue.test_a_never_resolving_order_post_is_bounded", async ({
    panel,
}) => {
    const page = await open(panel, synth(8), { clock: true });
    await page.evaluate(() => window.__reorder(0, 3));
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.__sent("/api/order").length === 1);
    await page.evaluate(() => window.__reorder(1, 5));
    await page.clock.runFor(500);
    await page.clock.runFor(30000);
    await page.waitForFunction(() => window.__sent("/api/order").length >= 2, null, {
        timeout: 15000,
    });
});

test("test_panel_queues.AHangingRequestDoesNotWedgeTheQueue.test_the_newest_revision_is_the_one_that_goes", async ({
    panel,
}) => {
    const page = await open(panel, synth(8), { clock: true });
    await page.evaluate(() => window.__reorder(0, 3));
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.__sent("/api/order").length === 1);
    await page.evaluate(() => window.__reorder(1, 6));
    await page.clock.runFor(500);
    await page.clock.runFor(30000);
    await page.waitForFunction(() => window.__sent("/api/order").length >= 2, null, {
        timeout: 15000,
    });
    const calls = await sent(page, "/api/order");
    const live = await page.evaluate(() => ITEMS.filter((x) => !x.isLogo).map((x) => x.key));
    assert.deepEqual(
        calls[calls.length - 1].body.order,
        live,
        "the retry sent a stale arrangement",
    );
});

test("test_panel_queues.CompleteSaveSnapshots.test_pack_only_edits_are_dirty_and_the_old_ack_does_not_clear_them", async ({
    panel,
}) => {
    const page = await open(panel, synth(6, { packs: [1, 1, 1, 2, 2, 2] }), { clock: true });
    await page.evaluate(() => {
        window.__save();
        ITEMS[1].pack = 2;
        markSelDirty();
        window.__settle(0, 200);
    });
    await page.clock.runFor(20);
    assert.ok(await page.evaluate(() => selDirty() && window.__unload() && window.__dirtyShown()));
    await page.evaluate(() => {
        window.__save();
        window.__settle(1, 200);
    });
    await page.clock.runFor(20);
    assert.ok(!(await page.evaluate(() => selDirty() || window.__unload())));
});

test("test_panel_queues.CompleteSaveSnapshots.test_retry_does_not_submit_new_pack_intent_without_another_save", async ({
    panel,
}) => {
    const page = await open(panel, synth(6, { packs: [1, 1, 1, 2, 2, 2] }), { clock: true });
    await page.evaluate(() => {
        window.__save();
        window.__settle(0, 503);
    });
    await page.clock.runFor(20);
    await page.evaluate(() => {
        ITEMS[1].pack = 2;
        markSelDirty();
    });
    await page.clock.runFor(1100);
    const calls = await sent(page, "/api/save");
    assert.deepEqual(calls.length, 2);
    assert.deepEqual(calls[0].body, calls[1].body);
    await page.evaluate(() => window.__settle(1, 200));
    await page.clock.runFor(20);
    assert.ok(await page.evaluate(() => selDirty() && window.__unload()));
});

test("test_panel_queues.CompleteSaveSnapshots.test_new_pack_only_body_outlives_old_permanent_refusal", async ({
    panel,
}) => {
    for (const status of [400, 409]) {
        await test.step(`status=${status}`, async () => {
            const page = await open(panel, synth(6, { packs: [1, 1, 1, 2, 2, 2] }), {
                clock: true,
            });
            await page.evaluate((code: number) => {
                window.__save();
                ITEMS[1].pack = 2;
                window.__save();
                window.__settle(0, code);
            }, status);
            await page.clock.runFor(20);
            assert.deepEqual((await sent(page, "/api/save")).length, 2);
            await page.evaluate(() => window.__settle(1, 503));
            await page.clock.runFor(1100);
            const calls = await sent(page, "/api/save");
            assert.deepEqual(calls[1].body, calls[2].body);
            await page.evaluate(() => window.__settle(2, 200));
            await page.clock.runFor(20);
            assert.ok(!(await page.evaluate(() => selDirty() || window.__unload())));
        });
    }
});

test("test_panel_queues.CompleteSaveSnapshots.test_reset_restores_the_absence_of_a_pack_assignment", async ({
    panel,
}) => {
    const page = await open(panel, synth(6), { clock: true });
    await page.evaluate(() => {
        remember();
        ITEMS[1].pack = 2;
        markSelDirty();
        document.getElementById("resetAll")?.click();
    });
    assert.ok(!(await page.evaluate(() => Object.hasOwn(ITEMS[1], "pack"))));
    assert.ok(!(await page.evaluate(() => selDirty())));
    await page.evaluate(() => undo());
    assert.deepEqual(await page.evaluate(() => ITEMS[1].pack), 2);
    await page.evaluate(() => redo());
    assert.ok(!(await page.evaluate(() => Object.hasOwn(ITEMS[1], "pack"))));
});

test("test_panel_queues.AcknowledgementsMustBeComplete.test_invalid_success_bodies_keep_both_queues_pending_and_retryable", async ({
    panel,
}) => {
    const invalidPayloads: [string, unknown][] = [
        ["null", null],
        ["[]", []],
        ["{}", {}],
        ["{ok:false}", { ok: false }],
        ["{ok:true,count:-1}", { ok: true, count: -1 }],
    ];
    for (const kind of ["order", "save"] as const) {
        for (const [label, payload] of invalidPayloads) {
            await test.step(`queue=${kind}, body=${label}`, async () => {
                const page = await open(panel, synth(6), { clock: true });
                await page.evaluate((q: "order" | "save") => {
                    if (q === "order") window.__reorder(0, 3);
                    else {
                        window.__toggle(1);
                        window.__save();
                    }
                }, kind);
                await page.clock.runFor(450);
                await page.evaluate((value: unknown) => {
                    window.__net.calls[0].res?.({
                        ok: true,
                        status: 200,
                        json: () => Promise.resolve(value),
                    } as Response);
                }, payload);
                await page.clock.runFor(20);
                assert.ok(
                    await page.evaluate((q: "order" | "save") => {
                        const pending = q === "order" ? pendingOrder : pendingSel;
                        const flight = q === "order" ? orderFlight : selFlight;
                        return pending !== null && flight === 0 && window.__unload();
                    }, kind),
                );
                await page.clock.runFor(1100);
                assert.deepEqual((await sent(page, `/api/${kind}`)).length, 2);
                await page.evaluate(() => window.__settle(1, 200));
                await page.clock.runFor(20);
                assert.equal(
                    (await page.evaluate(
                        (q: "order" | "save") => (q === "order" ? pendingOrder : pendingSel),
                        kind,
                    )) ?? null,
                    null,
                );
                assert.deepEqual(await page.evaluate(() => window.__rejections), []);
            });
        }
    }
});

test("test_panel_queues.AcknowledgementsMustBeComplete.test_hanging_success_body_and_json_parse_error_do_not_acknowledge", async ({
    panel,
}) => {
    for (const kind of ["order", "save"] as const) {
        for (const outcome of ["hang", "syntax"] as const) {
            await test.step(`queue=${kind}, outcome=${outcome}`, async () => {
                const page = await open(panel, synth(6), { clock: true });
                await page.evaluate((q: "order" | "save") => {
                    if (q === "order") window.__reorder(0, 3);
                    else {
                        window.__toggle(1);
                        window.__save();
                    }
                }, kind);
                await page.clock.runFor(450);
                await page.evaluate((mode: "hang" | "syntax") => {
                    window.__net.calls[0].res?.({
                        ok: true,
                        status: 200,
                        json: () =>
                            mode === "hang"
                                ? new Promise(() => {})
                                : Promise.reject(new SyntaxError("truncated")),
                    } as Response);
                }, outcome);
                await page.clock.runFor(outcome === "hang" ? 15050 : 20);
                assert.notEqual(
                    (await page.evaluate(
                        (q: "order" | "save") => (q === "order" ? pendingOrder : pendingSel),
                        kind,
                    )) ?? null,
                    null,
                );
                assert.ok(await page.evaluate(() => window.__unload()));
                assert.deepEqual(await page.evaluate(() => window.__rejections), []);
            });
        }
    }
});

test("test_panel_queues.AcknowledgementsMustBeComplete.test_malformed_error_body_does_not_wedge_a_flight_or_loop_permanently", async ({
    panel,
}) => {
    for (const kind of ["order", "save"] as const) {
        const page = await open(panel, synth(6), { clock: true });
        await page.evaluate((q: "order" | "save") => {
            if (q === "order") window.__reorder(0, 3);
            else {
                window.__toggle(1);
                window.__save();
            }
        }, kind);
        await page.clock.runFor(450);
        await page.evaluate(() => {
            window.__net.calls[0].res?.({
                ok: false,
                status: 400,
                json: () => Promise.resolve(null),
            } as Response);
        });
        await page.clock.runFor(60000);
        assert.deepEqual((await sent(page, `/api/${kind}`)).length, 1);
        assert.deepEqual(
            await page.evaluate(
                (q: "order" | "save") => (q === "order" ? orderFlight : selFlight),
                kind,
            ),
            0,
        );
        assert.ok(await page.evaluate(() => window.__unload()));
        assert.deepEqual(await page.evaluate(() => window.__rejections), []);
    }
});
