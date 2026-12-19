import {
    test as base,
    expect,
    type Browser,
    type BrowserContext,
    type BrowserContextOptions,
    type Page,
} from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { freemem, totalmem } from "node:os";
import type { Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { ROOT, ASSET_DIR } from "./source-fixture.ts";
import { installBrowserStub } from "./fixtures/browser-stub.ts";
import { installDenyStorage } from "./fixtures/deny-storage.ts";
import { installPerfProbe } from "./fixtures/perf-probe.ts";
import { installBulkReference } from "./fixtures/bulk-reference.ts";

export interface SynthItem {
    key: string;
    fmt: "static" | "animated" | "video";
    isLogo?: boolean;
    label: string;
    copyId?: string | null;
    emoji: string;
    included: boolean;
    pack?: number | null;
    sourceSets?: string[];
}

export interface SynthOptions {
    logo?: boolean;
    fmt?: "static" | "animated" | "video";
    packs?: (number | null | undefined)[];
    excluded?: Iterable<number>;
}

export interface OpenOptions extends BrowserContextOptions {
    init?: string;
    clock?: boolean;
    media?: "png" | "animated";
}

interface OwnerState {
    contexts: BrowserContext[];
    errors: string[];
    crashed?: boolean;
    crashCount?: number;
}

export interface PanelFixture {
    open: (items?: SynthItem[], options?: OpenOptions) => Promise<Page>;
    dbOrder: () => string[];
    excludedInDb: () => Set<string>;
    reset: () => void;
    packPlan: () => Record<string, unknown>;
    withCatalogLabels: <T>(labels: readonly string[], run: () => Promise<T>) => Promise<T>;
    errors: string[];
}

const fixture = (name: string): Buffer =>
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const asInitScript = (fn: () => void): string => `(${fn.toString()})();`;
export const STUB = asInitScript(installBrowserStub);
export const DENY_STORAGE = asInitScript(installDenyStorage);
export const PROBE = asInitScript(installPerfProbe);
export const REFERENCE = asInitScript(installBulkReference);
export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export function synth(
    n: number,
    { logo = false, fmt = "static", packs, excluded = [] }: SynthOptions = {},
): SynthItem[] {
    const excludedList = Array.from(excluded);
    const out: SynthItem[] = logo
        ? [
              {
                  key: "__brand_logo__",
                  fmt: "static",
                  isLogo: true,
                  label: "Brand logo (auto-added on publish)",
                  emoji: "",
                  included: true,
              },
          ]
        : [];
    for (let i = 0; i < n; i++) {
        const item: SynthItem = {
            key: `x:${String(i).padStart(30, "0")}`,
            fmt,
            label: `item ${i}`,
            copyId: null,
            emoji: "",
            included: !excludedList.includes(i),
        };
        if (packs) item.pack = packs[i];
        out.push(item);
    }
    return out;
}

class Harness {
    readonly browser: Browser;
    readonly catalogSize: number;
    root = "";
    data = "";
    database = "";
    png: Buffer = Buffer.alloc(0);
    url = "";
    output = "";
    process: ChildProcessByStdio<null, Readable, Readable> | null = null;
    startError: Error | null = null;

    constructor(browser: Browser, catalogSize: number) {
        this.browser = browser;
        this.catalogSize = catalogSize;
    }

    async start(): Promise<void> {
        const name = process.platform === "win32" ? "numera-emoji.exe" : "numera-emoji";
        const binary =
            process.env.NUMERA_BROWSER_BINARY || join(ROOT, "runtime/target/release", name);
        if (!existsSync(binary)) {
            throw new Error(
                `Build the standalone Rust panel before browser acceptance: cargo build --release --manifest-path runtime/Cargo.toml (missing ${binary})`,
            );
        }
        const parent = join(ROOT, "logs/tmp/browser/fixtures");
        mkdirSync(parent, { recursive: true });
        this.root = mkdtempSync(join(parent, "server-"));
        // The executable locates project assets beside itself. Isolate its logs/config/catalog too.
        mkdirSync(join(this.root, "bin"));
        mkdirSync(join(this.root, "assets"));
        for (const asset of [
            "panel.html",
            "panel-grid.js",
            "panel-motion.js",
            "panel-save.js",
            "panel-drag.js",
            "panel-actions.js",
            "panel-holding.js",
            "panel-draft.js",
            "panel-filter.js",
            "logo-128.png",
        ]) {
            copyFileSync(join(ASSET_DIR, asset), join(this.root, "assets", asset));
        }
        const executable = join(this.root, "bin", name);
        copyFileSync(binary, executable);
        this.data = join(this.root, "collection");
        mkdirSync(join(this.data, "media/static"), { recursive: true });
        this.database = join(this.data, "catalog.db");
        const db = new DatabaseSync(this.database);
        try {
            db.exec(`CREATE TABLE items(content_key TEXT PRIMARY KEY,format TEXT NOT NULL,file_path TEXT NOT NULL,
        emojis TEXT NOT NULL DEFAULT '[]',keywords TEXT NOT NULL DEFAULT '[]',sources TEXT NOT NULL DEFAULT '[]',
        phash INTEGER,custom_emoji_id TEXT,uploaded INTEGER NOT NULL DEFAULT 0,included INTEGER NOT NULL DEFAULT 1,
        created_utc TEXT NOT NULL,position INTEGER);`);
            const insert = db.prepare(
                "INSERT INTO items(content_key,format,file_path,keywords,created_utc,position) VALUES(?,?,?,?,?,?)",
            );
            for (let i = 0; i < this.catalogSize; i++) {
                const png = new PNG({ width: 40, height: 40 });
                for (let pixel = 0; pixel < png.data.length; pixel += 4)
                    png.data.set([9 * i, 20, 30, 255], pixel);
                const bytes = PNG.sync.write(png);
                writeFileSync(join(this.data, `media/static/i${i}.png`), bytes);
                if (!i) this.png = bytes;
                insert.run(
                    `s:item${String(i).padStart(30, "0")}`,
                    "static",
                    `./media/static/i${i}.png`,
                    JSON.stringify([`item${i}`]),
                    "browser-fixture",
                    i,
                );
            }
        } finally {
            db.close();
        }
        const reservation = createServer();
        await new Promise<void>((done, fail) =>
            reservation.once("error", fail).listen(0, "127.0.0.1", done),
        );
        const addr = reservation.address() as AddressInfo;
        const port = addr.port;
        await new Promise<void>((done) => reservation.close(() => done()));
        this.url = `http://127.0.0.1:${port}/`;
        const env: Record<string, string> = {};
        for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG"]) {
            const value = process.env[key];
            if (value) env[key] = value;
        }
        env.NUMERA_EMOJI_MAPPER_NO_DOTENV = "1";
        this.output = "";
        this.process = spawn(
            executable,
            [
                "panel",
                "--data-dir",
                this.data,
                "--port",
                String(port),
                "--no-open",
                "--bot-username",
                "YourEmojiBot",
            ],
            { cwd: this.root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
        this.process.stdout.on("data", (data: Buffer) => {
            this.output += data.toString();
        });
        this.process.stderr.on("data", (data: Buffer) => {
            this.output += data.toString();
        });
        this.process.on("error", (error: Error) => {
            this.startError = error;
        });
        for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
            if (this.startError || this.process.exitCode !== null) {
                throw new Error(`Rust panel startup failed: ${this.startError || this.output}`);
            }
            try {
                if (
                    (await fetch(this.url + "api/ping", { signal: AbortSignal.timeout(250) }))
                        .status === 200
                )
                    return;
            } catch {}
            await sleep(10);
        }
        throw new Error(`Rust panel readiness exceeded 10s: ${this.output}`);
    }

    async stop(): Promise<void> {
        if (
            this.process?.pid &&
            this.process.exitCode === null &&
            this.process.signalCode === null
        ) {
            const closed = once(this.process, "close", { signal: AbortSignal.timeout(10_000) });
            this.process.kill("SIGKILL");
            await closed;
        }
        if (this.root) rmSync(this.root, { recursive: true, force: true });
    }

    dbOrder(): string[] {
        const db = new DatabaseSync(this.database, { readOnly: true, timeout: 5000 });
        try {
            const rows = db
                .prepare("SELECT content_key FROM items ORDER BY position,rowid")
                .all() as { content_key: string }[];
            return rows.map((row) => row.content_key);
        } finally {
            db.close();
        }
    }

    excludedInDb(): Set<string> {
        const db = new DatabaseSync(this.database, { readOnly: true, timeout: 5000 });
        try {
            const rows = db.prepare("SELECT content_key FROM items WHERE included=0").all() as {
                content_key: string;
            }[];
            return new Set(rows.map((row) => row.content_key));
        } finally {
            db.close();
        }
    }

    packPlan(): Record<string, unknown> {
        return JSON.parse(readFileSync(join(this.data, "pack_plan.json"), "utf8")) as Record<
            string,
            unknown
        >;
    }

    async withCatalogLabels<T>(labels: readonly string[], run: () => Promise<T>): Promise<T> {
        const db = new DatabaseSync(this.database, { timeout: 5000 });
        let original: { content_key: string; keywords: string }[];
        try {
            original = db
                .prepare("SELECT content_key,keywords FROM items ORDER BY position,rowid")
                .all() as { content_key: string; keywords: string }[];
            if (
                labels.length > original.length ||
                labels.some((label) => typeof label !== "string")
            ) {
                throw new Error("Synthetic labels must name existing fixture rows");
            }
            const update = db.prepare("UPDATE items SET keywords=? WHERE content_key=?");
            for (const [i, label] of labels.entries())
                update.run(JSON.stringify([label]), original[i].content_key);
        } finally {
            db.close();
        }
        try {
            return await run();
        } finally {
            const restore = new DatabaseSync(this.database, { timeout: 5000 });
            try {
                const update = restore.prepare("UPDATE items SET keywords=? WHERE content_key=?");
                for (const row of original) update.run(row.keywords, row.content_key);
            } finally {
                restore.close();
            }
        }
    }

    reset(): void {
        const db = new DatabaseSync(this.database, { timeout: 5000 });
        try {
            db.exec("UPDATE items SET included=1");
            const keys = db.prepare("SELECT content_key FROM items ORDER BY content_key").all() as {
                content_key: string;
            }[];
            const position = db.prepare("UPDATE items SET position=? WHERE content_key=?");
            for (const [i, row] of keys.entries()) position.run(i, row.content_key);
        } finally {
            db.close();
        }
        rmSync(join(this.data, "pack_plan.json"), { force: true });
    }

    async open(
        items: SynthItem[] | undefined,
        { init, clock = false, media = "png", ...options }: OpenOptions = {},
        owner: OwnerState,
    ): Promise<Page> {
        const context = await this.browser.newContext({
            viewport: { width: 1200, height: 900 },
            ...options,
        });
        owner.contexts.push(context);
        const page = await context.newPage();
        owner.crashed ??= false;
        owner.crashCount ??= 0;
        page.on("crash", () => {
            owner.crashed = true;
            owner.crashCount = (owner.crashCount ?? 0) + 1;
        });
        page.on("pageerror", (error: Error) => owner.errors.push(String(error)));
        if (clock) await page.clock.install();
        await page.addInitScript(STUB);
        if (init) await page.addInitScript(init);
        await page.route("**/*", async (route) => {
            if (new URL(route.request().url()).origin !== new URL(this.url).origin)
                return route.abort("blockedbyclient");
            return route.continue();
        });
        if (items !== undefined) {
            await page.route(this.url, async (route) => {
                const served = await route.fetch();
                const payload = JSON.stringify(items)
                    .replaceAll("<", "\\u003c")
                    .replaceAll(">", "\\u003e")
                    .replaceAll("&", "\\u0026");
                const html = (await served.text()).replace(
                    /(<script id="items-data" type="application\/json">).*?(<\/script>)/s,
                    (_, start: string, end: string) => start + payload + end,
                );
                await route.fulfill({
                    status: 200,
                    contentType: "text/html; charset=utf-8",
                    body: html,
                });
            });
        }
        for (const pattern of ["**/img/**", "**/preview/**"]) {
            await page.route(pattern, (route) =>
                route.fulfill({ status: 200, contentType: "image/png", body: this.png }),
            );
        }
        if (media === "animated") {
            await page.route("**/preview/**", (route) =>
                route.fulfill({
                    status: 200,
                    contentType: "image/webp",
                    body: fixture(
                        route.request().url().includes("still=1") ? "still.webp" : "moving.webp",
                    ),
                }),
            );
        }
        await page.goto(this.url, { waitUntil: "load", timeout: 30_000 });
        return page;
    }
}

export const test = base.extend<{ panel: PanelFixture }, { catalogSize: number; harness: Harness }>(
    {
        catalogSize: [8, { scope: "worker", option: true }],
        harness: [
            async ({ browser, catalogSize }, use) => {
                const h = new Harness(browser, catalogSize);
                try {
                    await h.start();
                    await use(h);
                } finally {
                    await h.stop();
                }
            },
            { scope: "worker" },
        ],
        panel: async ({ harness }, use, testInfo) => {
            const owner: OwnerState = { contexts: [], errors: [] };
            const panel: PanelFixture = {
                open: (items, options) => harness.open(items, options, owner),
                dbOrder: () => harness.dbOrder(),
                excludedInDb: () => harness.excludedInDb(),
                reset: () => harness.reset(),
                packPlan: () => harness.packPlan(),
                withCatalogLabels: (labels, run) => harness.withCatalogLabels(labels, run),
                errors: owner.errors,
            };
            try {
                await use(panel);
            } finally {
                if (testInfo.status !== testInfo.expectedStatus) {
                    try {
                        const serverOutputTail = stripVTControlCharacters(harness.output ?? "")
                            .replaceAll("\\", "/")
                            .replaceAll(ROOT.replaceAll("\\", "/"), "<project>")
                            .replace(
                                /\b[0-9a-f]{48}\b|\b\d{6,12}:[A-Za-z0-9_-]{30,}/gi,
                                "[REDACTED]",
                            )
                            .slice(-4096);
                        await testInfo.attach("browser-diagnostics.json", {
                            contentType: "application/json",
                            body: JSON.stringify({
                                crashed: owner.crashed ?? false,
                                crashCount: owner.crashCount ?? 0,
                                serverExitCode: harness.process?.exitCode ?? null,
                                serverSignal: harness.process?.signalCode ?? null,
                                serverOutputTail,
                                nodeMemory: process.memoryUsage(),
                                hostFreeMem: freemem(),
                                hostTotalMem: totalmem(),
                            }),
                        });
                    } catch {
                        /* Diagnostics must not mask the test failure. */
                    }
                }
                for (const context of owner.contexts.reverse()) await context.close();
                expect(owner.errors, "the page threw during the scenario").toEqual([]);
            }
        },
    },
);

export { expect, Harness };
