import { test, expect, synth, type SynthItem } from "./browser-fixture.ts";

test.skip(process.env.NUMERA_EMOJI_MAPPER_NO_BROWSER_TESTS === "1", "Explicit browser opt-out");

test("filtered save keeps every canonical item and blocks drag", async ({ panel }) => {
    panel.reset();
    const page = await panel.open();
    const keys = panel.dbOrder();
    await page.evaluate(() => {
        ITEMS[1].fmt = "animated";
        relayout();
    });
    await page.getByRole("button", { name: "TGS", exact: true }).click();
    await expect(page.locator("#filterCount")).toHaveText(`Showing 1 of ${keys.length}`);
    await expect(page.getByText("Clear filters to reorder")).toBeVisible();
    const card = page.locator("#grid .card");
    await expect(card).toHaveAttribute("draggable", "false");
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent("dragstart", { dataTransfer: transfer });
    expect(await page.evaluate(() => dragKey)).toBeNull();
    await card.press("Space");
    await page.evaluate(() => {
        window.__net.passthrough = true;
    });
    try {
        const saved = page.waitForResponse(
            (response) => new URL(response.url()).pathname === "/api/save",
        );
        await page.locator("#save").click();
        const response = await saved;
        expect(response.ok()).toBe(true);
        const body = response.request().postDataJSON() as { known: string[] };
        expect(body.known).toEqual(keys);
        const plan = panel.packPlan() as { known: string[]; excluded: string[] };
        expect(plan.known).toEqual(expect.arrayContaining(keys));
        expect(plan.known).toHaveLength(keys.length);
        expect(plan.excluded).toEqual([keys[1]]);
    } finally {
        panel.reset();
    }
});

test("search and keyboard triage work without capturing typing", async ({ panel }) => {
    const items = synth(4);
    items[0].sourceSets = ["FixtureSource"];
    const page = await panel.open(items);
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Search emoji" });
    await expect(search).toBeFocused();
    await search.fill("fixturesource");
    await expect(page.locator("#grid .card")).toHaveCount(1);
    await search.press("Space");
    await search.press("h");
    await expect(search).toHaveValue("fixturesource h");
    await expect(page.getByText("No emoji match these filters.")).toBeVisible();
    await expect(page.locator("#holdCount")).toHaveText("0");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(page.locator("#filterCount")).toHaveText("Showing 4 of 4");
    const gridCards = page.locator("#grid .card");
    await gridCards.first().press("ArrowRight");
    await expect(gridCards.nth(1)).toBeFocused();
    await page.keyboard.press("h");
    await expect(page.locator("#holdCount")).toHaveText("1");
    await page.getByRole("button", { name: "In Holding" }).click();
    await expect(page.locator("#filterCount")).toHaveText("Showing 1 of 4");
    await gridCards.first().press("h");
    await expect(page.locator("#holdCount")).toHaveText("0");
    await page.locator("#filterReset").press("Escape");
    await expect(page.locator("#filterCount")).toHaveText("Showing 4 of 4");
    const withLogos: SynthItem[] = [
        { key: "a1", fmt: "static", label: "a1", emoji: "😀", included: true, pack: 1 },
        {
            key: "__logo_pack_2__",
            fmt: "static",
            label: "Brand logo",
            emoji: "",
            included: true,
            isLogo: true,
            pack: 2,
        },
        { key: "b1", fmt: "static", label: "b1", emoji: "😎", included: true, pack: 2 },
    ];
    const logoPage = await panel.open(withLogos);
    await logoPage.locator('#grid .card[data-key="b1"]').press("ArrowLeft");
    await expect(logoPage.locator('#grid .card[data-key="a1"]')).toBeFocused();
});
