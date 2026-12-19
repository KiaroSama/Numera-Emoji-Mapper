import assert from "node:assert/strict";
import type { Locator, Page } from "@playwright/test";
import {
    test,
    expect,
    synth,
    type OpenOptions,
    type PanelFixture,
    type SynthItem,
} from "./browser-fixture.ts";

export async function open(
    panel: PanelFixture,
    items?: SynthItem[],
    options?: OpenOptions,
): Promise<Page> {
    if (items === undefined) panel.reset();
    const page = await panel.open(items, options);
    page.setDefaultTimeout(5000);
    return page;
}

export async function held(_panel: PanelFixture, page: Page, count = 5): Promise<Locator> {
    await page.click("#selmode");
    await page.evaluate((n: number) => {
        holdKeys(
            new Set(
                ITEMS.filter((x) => !x.isLogo && x.included)
                    .slice(0, n)
                    .map((x) => x.key),
            ),
        );
    }, count);
    const tray = page.locator("#holdCards .hcard");
    await expect(tray).toHaveCount(count);
    return tray;
}

export async function ticks(_panel: PanelFixture, page: Page): Promise<string[]> {
    return page.evaluate(() =>
        [...document.querySelectorAll("#holdCards .hcard")].map((c) => {
            const pick = c.querySelector(".pick");
            return pick ? getComputedStyle(pick, "::after").content : "";
        }),
    );
}

export async function FullTray(panel: PanelFixture): Promise<Page> {
    const page = await open(panel, synth(600));
    await page.click("#none");
    assert.deepEqual(await page.evaluate(() => heldOrder().length), 600);
    return page;
}

export async function ToEnd(_panel: PanelFixture, page: Page): Promise<string> {
    await page.evaluate(() => {
        const h = document.getElementById("holding");
        if (h) h.scrollLeft = h.scrollWidth;
    });
    const last = await page.evaluate(() => heldOrder()[599]);
    await page.waitForFunction(
        (key: string) => Boolean(document.querySelector(`#holdCards .hcard[data-key="${key}"]`)),
        last,
    );
    return last;
}

export async function Import(_panel: PanelFixture, page: Page, doc: unknown): Promise<void> {
    await page.setInputFiles("#draftFile", [
        {
            name: "numera-emoji-mapper-draft.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(doc), "utf8"),
        },
    ]);
}

export async function holdFirst(_panel: PanelFixture, page: Page): Promise<void> {
    await page.click("#selmode");
    await page.locator(".card .pick").nth(0).click();
    await page.click("#toHold");
    assert.deepEqual(await page.locator("#holdCards .hcard").count(), 1);
}

export async function ring(
    _panel: PanelFixture,
    page: Page,
    selector: string,
): Promise<{ anim: string; play: AnimationPlayState[] } | null> {
    return page.evaluate((s: string) => {
        const n = document.querySelector(s);
        return n
            ? {
                  anim: getComputedStyle(n, "::before").animationName,
                  play: n.getAnimations({ subtree: true }).map((a) => a.playState),
              }
            : null;
    }, selector);
}

export async function assertDraftVariants(panel: PanelFixture): Promise<void> {
    const model = synth(3, { excluded: [0] });
    const k0 = model[0].key;
    const k1 = model[1].key;
    const malformedCases: [string, string, unknown][] = [
        ["numeric included", "included", 1],
        ["object included", "included", {}],
        ["non-string included member", "included", [k1, 1]],
        ["object packs", "packs", {}],
        ["null pack entry", "packs", [null]],
        ["zero pack number", "packs", [[k1, 0]]],
        ["object pack number", "packs", [[k1, {}]]],
        ["string holds", "holds", "bad"],
        ["null hold entry", "holds", [null]],
        ["scalar hold record", "holds", [[k0, 1]]],
        ["string hold slot", "holds", [[k0, { index: 0, pack: 1, slot: "0", anchor: k0 }]]],
        ["negative hold index", "holds", [[k0, { index: -1, pack: 1, slot: 0, anchor: k0 }]]],
        [
            "unsupported hold pack",
            "holds",
            [[k0, { index: 0, pack: "unsupported", slot: 0, anchor: k0 }]],
        ],
    ];
    for (const [name, field, value] of malformedCases) {
        await test.step(`malformed ${name} is refused atomically`, async () => {
            const draftPage = await open(panel, model, { clock: true });
            await draftPage.click("#bg");
            await draftPage.click("#undo");
            const state = await draftPage.evaluate(() => snapshot());
            const history = await draftPage.evaluate(() => [past, future]);
            const draft = { version: 1, snapshot: { ...state, [field]: value } };
            await Import(panel, draftPage, draft);
            await draftPage.waitForFunction(() =>
                (document.getElementById("toast")?.textContent ?? "").includes("Not a draft"),
            );
            assert.deepEqual(await draftPage.evaluate(() => snapshot()), state);
            assert.deepEqual(await draftPage.evaluate(() => [past, future]), history);
            assert.equal(await draftPage.locator("#draftFile").inputValue(), "");
            assert.deepEqual(panel.errors, []);
            await draftPage.clock.runFor(500);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/order")), []);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/save")), []);
        });
    }

    for (const optional of ["exported", "omitted", "null"] as const) {
        await test.step(`valid ${optional} optional draft fields remain supported`, async () => {
            const draftPage = await open(panel, model, { clock: true });
            const state = await draftPage.evaluate(() => snapshot());
            const data: Record<string, unknown> =
                optional === "exported" ? { ...state } : { order: state.order };
            if (optional === "null")
                Object.assign(data, { included: null, packs: null, holds: null });
            await Import(panel, draftPage, { version: 1, snapshot: data });
            await draftPage.waitForFunction(() =>
                (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
            );
            assert.equal(await draftPage.locator("#draftFile").inputValue(), "");
            if (optional === "exported") {
                assert.equal(
                    state.holds[0][1].pack,
                    "new:0",
                    "generated automatic pack identities remain valid",
                );
                assert.deepEqual(await draftPage.evaluate(() => snapshot()), state);
            } else {
                assert.deepEqual(
                    await draftPage.evaluate(() =>
                        ITEMS.filter((item) => item.included).map((item) => item.key),
                    ),
                    [],
                );
            }
            await draftPage.clock.runFor(500);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/order")), []);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/save")), []);
        });
    }

    await test.step("valid drafts reconcile vanished and newly added catalog keys", async () => {
        const draftPage = await open(panel, model, { clock: true });
        const state = await draftPage.evaluate(() => snapshot());
        const draft = {
            ...state,
            order: [model[2].key, "x:gone", k0],
            included: [model[2].key, "x:gone"],
        };
        await Import(panel, draftPage, { version: 1, snapshot: draft });
        await draftPage.waitForFunction(() =>
            (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
        );
        assert.deepEqual(await draftPage.evaluate(() => ITEMS.map((item) => item.key)), [
            model[2].key,
            k0,
            k1,
        ]);
        assert.deepEqual(
            await draftPage.evaluate(() =>
                ITEMS.filter((item) => item.included).map((item) => item.key),
            ),
            [model[2].key, k1],
        );
        await draftPage.clock.runFor(500);
        assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/order")), []);
        assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/save")), []);
        await draftPage.click("#undo");
        assert.deepEqual(await draftPage.evaluate(() => snapshot()), state);
    });

    await test.step("duplicate draft keys retain the existing last-occurrence order", async () => {
        const draftPage = await open(panel, model, { clock: true });
        const state = await draftPage.evaluate(() => snapshot());
        const draft = { ...state, order: [model[2].key, k0, model[2].key] };
        await Import(panel, draftPage, { version: 1, snapshot: draft });
        await draftPage.waitForFunction(() =>
            (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
        );
        assert.deepEqual(await draftPage.evaluate(() => ITEMS.map((item) => item.key)), [
            k0,
            model[2].key,
            k1,
        ]);
        assert.equal(
            await draftPage.evaluate(() => new Set(ITEMS.map((item) => item.key)).size),
            3,
        );
        await draftPage.clock.runFor(500);
        assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/order")), []);
        assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/save")), []);
        await draftPage.click("#undo");
        assert.deepEqual(await draftPage.evaluate(() => snapshot()), state);
    });

    for (const hint of ["non-list", "invalid entry", "mixed entries"] as const) {
        await test.step(`optional run hints safely sanitize ${hint}`, async () => {
            const draftPage = await open(panel, model, { clock: true });
            const state = await draftPage.evaluate(() => snapshot());
            const runs: unknown =
                hint === "non-list"
                    ? "bad"
                    : hint === "invalid entry"
                      ? [[k0, { slot: "0" }]]
                      : [...state.runs, null, [k1, 1]];
            await Import(panel, draftPage, { version: 1, snapshot: { ...state, runs } });
            await draftPage.waitForFunction(() =>
                (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
            );
            assert.deepEqual(await draftPage.evaluate(() => snapshot()), {
                ...state,
                runs: hint === "mixed entries" ? state.runs : [],
            });
            assert.equal(await draftPage.locator("#draftFile").inputValue(), "");
            assert.deepEqual(panel.errors, []);
            await draftPage.clock.runFor(500);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/order")), []);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/save")), []);
        });
    }

    const invalidExtensions: Record<string, unknown>[] = [
        { pack: "unsupported" },
        { pack: -1 },
        { pack: "new:01" },
        { previous: 1 },
        { next: [] },
    ];
    for (const extension of invalidExtensions) {
        await test.step(`invalid optional placement fields retain the legacy receipt: ${JSON.stringify(extension)}`, async () => {
            const draftPage = await open(panel, model, { clock: true });
            const state = await draftPage.evaluate(() => snapshot());
            const runs = state.runs.map(([key, run]) => [key, { ...run, ...extension }]);
            const legacy = state.runs.map(([key, { first, last, before, after, slot }]) => [
                key,
                { first, last, before, after, slot },
            ]);
            await Import(panel, draftPage, { version: 1, snapshot: { ...state, runs } });
            await draftPage.waitForFunction(() =>
                (document.getElementById("toast")?.textContent ?? "").startsWith("Imported:"),
            );
            assert.deepEqual(await draftPage.evaluate(() => snapshot()), {
                ...state,
                runs: legacy,
            });
            assert.equal(await draftPage.locator("#draftFile").inputValue(), "");
            assert.deepEqual(panel.errors, []);
            await draftPage.clock.runFor(500);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/order")), []);
            assert.deepEqual(await draftPage.evaluate(() => window.__sent("/api/save")), []);
        });
    }
}
