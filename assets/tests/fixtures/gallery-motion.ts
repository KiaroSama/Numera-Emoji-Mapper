// Exercise the actual roster script with real browser observers and media.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test, type OpenOptions, type PanelFixture } from "../browser-fixture.ts";

const script = readFileSync(new URL("../../pack-gallery.js", import.meta.url), "utf8");
const styleSource = readFileSync(
    new URL("../../../runtime/src/pack_gallery_style.rs", import.meta.url),
    "utf8",
);
const cssMatch = /GALLERY_CSS:\s*&str\s*=\s*r#"([\s\S]*?)"#;/.exec(styleSource);
if (!cssMatch)
    throw new Error("Could not extract GALLERY_CSS from runtime/src/pack_gallery_style.rs");
const css = cssMatch[1];
const data = (path: string, type: string): string =>
    `data:${type};base64,${readFileSync(new URL(path, import.meta.url)).toString("base64")}`;
const still = data("./still.webp", "image/webp");
const moving = data("./moving.webp", "image/webp");
const video = data("../../../tests/fixtures/native/video-codec/alpha.webm", "video/webm");
const LEVELS = new Set(["INFO", "WARNING", "ERROR", "DEBUG"]);

function log(level: string, message: string): void {
    if (!LEVELS.has(level)) throw new Error("Unknown gallery regression log level");
    console.log(`${new Date().toISOString()} [${level}] ${message}`);
}

async function openGallery(panel: PanelFixture, options: OpenOptions = {}): Promise<Page> {
    const page = await panel.open([], options);
    const url = new URL("/gallery-motion-fixture", page.url()).href;
    const image = `<img alt="Fixture animation" src="${still}" data-still="${still}" data-anim="${moving}">`;
    const clip = `<video muted loop playsinline data-play="1" src="${video}"></video>`;
    const cardMarkup = Array.from(
        { length: 120 },
        (_, i) =>
            `<div class="card fmt-${i === 1 ? "video" : "animated"}"><div class="thumb">${i === 1 ? clip : image}</div></div>`,
    ).join("");
    const html = `<!doctype html><meta charset="utf-8"><style>${css}</style>
    <header><button id="top">Top</button><button id="bot">Bottom</button>
    <button id="bg">Backdrop</button><button id="anim"><span id="animLabel"></span></button></header>
    <main class="grid">${cardMarkup}</main><script>${script}</script>`;
    await page.route(url, (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: html }),
    );
    await page.goto(url);
    await page.evaluate(() => {
        window.__galleryHidden = false;
        Object.defineProperty(document, "hidden", {
            configurable: true,
            get: () => window.__galleryHidden,
        });
        window.__galleryMoving = () =>
            [...document.querySelectorAll<HTMLImageElement>("img[data-anim]")].filter(
                (img) => img.getAttribute("src") === img.dataset.anim,
            ).length;
        window.__galleryHide = (hidden: boolean) => {
            window.__galleryHidden = hidden;
            document.dispatchEvent(new Event("visibilitychange"));
        };
        window.__galleryScroll = () => {
            window.__galleryScrolling = true;
            const step = (): void => {
                if (!window.__galleryScrolling) return;
                scrollBy(0, scrollY > 20 ? -1 : 1);
                requestAnimationFrame(step);
            };
            step();
        };
    });
    return page;
}

// Re-observation requests a fresh native delivery. The second real observer
// acknowledges that delivery, so a passing assertion cannot precede the race.
async function deliverObserver(page: Page): Promise<void> {
    await page.evaluate(() => {
        window.__galleryTick = 0;
        const probe = new IntersectionObserver(() => {
            window.__galleryTick++;
            probe.disconnect();
        });
        for (const card of document.querySelectorAll(".card")) {
            io?.unobserve(card);
            io?.observe(card);
            probe.observe(card);
        }
    });
    await page.waitForFunction(() => window.__galleryTick > 0);
    await page.evaluate(
        () =>
            new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
    );
}

async function frozen(page: Page): Promise<void> {
    expect(
        await page.evaluate(() => window.__galleryMoving()),
        "gallery images restarted during a freeze",
    ).toBe(0);
    expect(
        await page.locator("video").evaluate((el: HTMLVideoElement) => el.paused),
        "gallery video restarted during a freeze",
    ).toBe(true);
}

async function playing(page: Page): Promise<void> {
    await page.waitForFunction(() => window.__galleryMoving() > 0);
    await page.waitForFunction(() => {
        const vid = document.querySelector<HTMLVideoElement>("video");
        return vid !== null && !vid.paused;
    });
}

async function deadlineGallery(panel: PanelFixture, initiallyOn: boolean): Promise<Page> {
    const page = await openGallery(panel, {
        init: `localStorage.setItem('rosterAnim', '${initiallyOn ? "1" : "0"}');`,
    });
    await deliverObserver(page);
    if (initiallyOn) await playing(page);
    else await frozen(page);
    // Control only the gallery's 180 ms debounce; native observers, media and
    // animation frames keep running, so slow CI cannot cross an assertion's
    // deadline or deadlock the real observer-delivery barrier.
    await page.evaluate(() => {
        const schedule = window.setTimeout.bind(window);
        const cancel = window.clearTimeout.bind(window);
        const timers = new Map<number, { at: number; run: () => void }>();
        let now = 0;
        let token = 0;
        const patchedSetTimeout = (
            callback: TimerHandler,
            delay?: number,
            ...args: unknown[]
        ): number => {
            if (delay !== 180 || typeof callback !== "function")
                return schedule(callback, delay, ...args);
            const id = --token;
            timers.set(id, {
                at: now + delay,
                run: () => (callback as (...a: unknown[]) => void)(...args),
            });
            return id;
        };
        window.setTimeout = patchedSetTimeout as typeof window.setTimeout;
        const patchedClearTimeout = (id?: Parameters<typeof window.clearTimeout>[0]): void => {
            if (typeof id !== "number" || !timers.delete(id)) cancel(id);
        };
        window.clearTimeout = patchedClearTimeout;
        window.__galleryAdvance = (elapsed: number) => {
            const end = now + elapsed;
            for (;;) {
                const next = [...timers]
                    .filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at)[0];
                if (!next) break;
                timers.delete(next[0]);
                now = next[1].at;
                next[1].run();
            }
            now = end;
        };
    });
    return page;
}

async function scrollOnce(page: Page): Promise<void> {
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                addEventListener("scroll", () => resolve(), { once: true });
                scrollTo(0, scrollY === 0 ? 1 : 0);
            }),
    );
}

async function advance(page: Page, elapsed: number): Promise<void> {
    await page.evaluate((ms) => window.__galleryAdvance(ms), elapsed);
    await deliverObserver(page);
}

export async function runGalleryFreezeScenarios(panel: PanelFixture): Promise<void> {
    const page = await openGallery(panel);
    await page.waitForFunction(() => window.__galleryMoving() > 0);
    await page.waitForFunction(() => {
        const vid = document.querySelector<HTMLVideoElement>("video");
        return vid !== null && !vid.paused;
    });

    await test.step("Gallery observers cannot restart a hidden page", async () => {
        await page.evaluate(() => window.__galleryHide(true));
        await frozen(page);
        await deliverObserver(page);
        await frozen(page);
        await page.evaluate(() => window.__galleryHide(false));
        await page.waitForFunction(() => window.__galleryMoving() > 0);
    });

    await test.step("Gallery scrolling, switches and visibility share one freeze", async () => {
        await page.evaluate(() => window.__galleryScroll());
        await page.waitForFunction(() => thaw !== null);
        await deliverObserver(page);
        await frozen(page);
        await page.locator("#anim").click();
        await page.locator("#anim").click();
        await deliverObserver(page);
        await frozen(page);
        await page.evaluate(() => {
            window.__galleryHide(true);
            window.__galleryHide(false);
        });
        await deliverObserver(page);
        await frozen(page);
        await page.evaluate(() => {
            window.__galleryHide(true);
            window.__galleryScrolling = false;
        });
        await page.waitForFunction(() => thaw === null);
        await deliverObserver(page);
        await frozen(page);
        await page.evaluate(() => window.__galleryHide(false));
        await page.waitForFunction(() => window.__galleryMoving() > 0);
        await page.waitForFunction(() => {
            const vid = document.querySelector<HTMLVideoElement>("video");
            return vid !== null && !vid.paused;
        });
    });

    await test.step("Gallery master Off and reduced motion remain frozen", async () => {
        await page.locator("#anim").click();
        await deliverObserver(page);
        await frozen(page);
        const reduced = await openGallery(panel, { reducedMotion: "reduce" });
        await deliverObserver(reduced);
        await frozen(reduced);
    });

    await test.step("Gallery scrolling begun while Off retains its quiet deadline after On", async () => {
        const off = await deadlineGallery(panel, false);
        await scrollOnce(off);
        await off.evaluate(() => {
            window.__galleryAdvance(1);
            document.getElementById("anim")?.click();
        });
        await deliverObserver(off);
        await frozen(off);
        await advance(off, 178);
        await frozen(off);
        await advance(off, 1);
        await playing(off);
    });

    await test.step("Gallery later scrolling while Off resets the latest quiet deadline", async () => {
        const later = await deadlineGallery(panel, true);
        await scrollOnce(later);
        await later.evaluate(() => {
            document.getElementById("anim")?.click();
            window.__galleryAdvance(100);
        });
        await scrollOnce(later);
        await later.evaluate(() => {
            window.__galleryAdvance(1);
            document.getElementById("anim")?.click();
        });
        await deliverObserver(later);
        await frozen(later);
        await advance(later, 79);
        await frozen(later);
        await advance(later, 99);
        await frozen(later);
        await advance(later, 1);
        await playing(later);
    });

    await test.step("Gallery remains Off through expiry and resumes when enabled after settling", async () => {
        const settled = await deadlineGallery(panel, false);
        await scrollOnce(settled);
        await advance(settled, 180);
        await frozen(settled);
        await settled.evaluate(() => document.getElementById("anim")?.click());
        await deliverObserver(settled);
        await playing(settled);
    });
    log(
        "INFO",
        "Gallery freeze checks passed for hidden, scroll, toggle, re-entry, reduced-motion and Off-period deadlines.",
    );
}
