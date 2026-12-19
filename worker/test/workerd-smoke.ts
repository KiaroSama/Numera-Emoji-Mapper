import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { splitSqlStatements } from "./sql-statements.ts";

function loadWranglerTools() {
    try {
        const require = createRequire(import.meta.url);
        const fromWrangler = createRequire(require.resolve("wrangler/package.json"));
        const { Miniflare, convertV4MiniflareOptions } = fromWrangler(
            "miniflare",
        ) as typeof import("miniflare");
        const { build } = fromWrangler("esbuild") as typeof import("esbuild");
        assert.equal(typeof Miniflare, "function", "Miniflare constructor");
        assert.equal(typeof convertV4MiniflareOptions, "function", "Miniflare option converter");
        assert.equal(typeof build, "function", "esbuild build function");
        return { Miniflare, convertV4MiniflareOptions, build };
    } catch (error) {
        throw new Error(
            "Cannot load Wrangler's Miniflare/esbuild APIs. Install the locked Worker dependencies and recheck these APIs after a Wrangler upgrade.",
            { cause: error },
        );
    }
}
const { Miniflare, convertV4MiniflareOptions, build } = loadWranglerTools();
const workerDir = dirname(import.meta.dirname);
const baseToken = { general: "fixture-general-bot", coin: "fixture-coin-bot" };
const baseWebhook = { general: "fixture-general-hook", coin: "fixture-coin-hook" };
const basePublish = "Fixture part with a long suffix";
const syntheticToken = "123456789:SYNTHETIC" + "x".repeat(24);
const overlapTokens = { general: "FixturePrefix:123456789", coin: syntheticToken };
const fixtures = [
    {
        name: "production Worker runs in local workerd with real D1 and loopback Telegram",
        token: baseToken,
        webhook: baseWebhook,
        publish: basePublish,
        profile: "Fixture\t\npart with a long suffix",
        publishErrors: false,
    },
    {
        name: "production Worker masks overlapping raw name credentials in local workerd",
        token: overlapTokens,
        webhook: baseWebhook,
        publish: basePublish,
        profile: `FixturePrefix:${syntheticToken}`,
        publishErrors: false,
    },
    {
        name: "production Worker masks raw and folded name overlaps in local workerd",
        token: baseToken,
        webhook: { ...baseWebhook, general: "AlphaBetaSuffix" },
        publish: "Fixture AlphaBeta",
        profile: "Fixture\t\nAlphaBetaSuffix",
        publishErrors: false,
    },
    {
        name: "production Worker preserves full redaction context on publish errors in local workerd",
        token: overlapTokens,
        webhook: baseWebhook,
        publish: basePublish,
        profile: "Fixture\t\npart with a long suffix",
        publishErrors: true,
    },
];
const reviewPrefix = "Visible name before secret: ";
const logChat = "-100900";
const linksChat = "-100901";

type Send = {
    path: string;
    chat_id: number | string;
    message_id: number;
    text: string;
    parse_mode?: string;
};

async function until<T>(check: () => T | Promise<T>, description: string): Promise<NonNullable<T>> {
    const deadline = performance.now() + 4000;
    do {
        const result = await check();
        if (result !== null && result !== undefined) {
            return result;
        }
        await delay(20);
    } while (performance.now() < deadline);
    throw new Error(`Timed out waiting for ${description}`);
}

async function migrate(db: Awaited<ReturnType<InstanceType<typeof Miniflare>["getD1Database"]>>) {
    const dir = join(workerDir, "migrations");
    const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
    assert.ok(files.length > 0, "No D1 migrations found");
    for (const file of files) {
        try {
            const statements = splitSqlStatements(await readFile(join(dir, file), "utf8"));
            if (statements.length) {
                await db.batch(statements.map((statement) => db.prepare(statement)));
            }
        } catch (error) {
            throw new Error(`Cannot apply smoke migration ${file}`, { cause: error });
        }
    }
}

for (const fixture of fixtures) {
    test(fixture.name, { timeout: 20_000 }, async () => {
        const { token, webhook, publish, profile } = fixture;
        const scratchRoot = await realpath(join(workerDir, ".."));
        const cacheDir = join(scratchRoot, ".cache");
        await mkdir(cacheDir, { recursive: true });
        assert.equal(
            await realpath(cacheDir),
            cacheDir,
            "Smoke scratch must stay inside the project",
        );
        const scratch = await mkdtemp(join(cacheDir, "workerd-smoke-"));
        const oldTemp = {
            TMPDIR: process.env.TMPDIR,
            TMP: process.env.TMP,
            TEMP: process.env.TEMP,
        };
        const sends: Array<Send> = [];
        const paths = new Set(Object.values(token).map((value) => `/bot${value}/sendMessage`));
        const rejected: Array<string> = [];
        let expectedPublishFailure = false;
        const server = createServer(async (request, response) => {
            try {
                assert.equal(request.method, "POST");
                assert.ok(paths.has(request.url ?? ""));
                request.setEncoding("utf8");
                let body = "";
                for await (const chunk of request) {
                    body += chunk;
                    assert.ok(body.length <= 16_384);
                }
                const { chat_id, text, parse_mode } = JSON.parse(body);
                assert.equal(typeof text, "string");
                assert.ok(["99", logChat, linksChat].includes(String(chat_id)));
                if (expectedPublishFailure && String(chat_id) === linksChat) {
                    expectedPublishFailure = false;
                    response.writeHead(400, { "content-type": "application/json" });
                    response.end(
                        JSON.stringify({
                            ok: false,
                            error_code: 400,
                            description: `FixturePrefix:${syntheticToken}`,
                        }),
                    );
                    return;
                }
                const message_id = sends.length + 1;
                sends.push({ path: request.url!, chat_id, message_id, text, parse_mode });
                response.writeHead(200, { "content-type": "application/json" });
                response.end(
                    JSON.stringify({
                        ok: true,
                        result: { message_id, chat: { id: Number(chat_id) } },
                    }),
                );
            } catch {
                rejected.push("invalid Bot API request");
                response.writeHead(400).end();
            }
        });
        let mf: InstanceType<typeof Miniflare> | undefined;
        try {
            for (const key of Object.keys(oldTemp)) {
                process.env[key] = scratch;
            }
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            const address = server.address();
            assert.ok(address && typeof address !== "string");
            const origin = `http://127.0.0.1:${address.port}`;
            const config = await readFile(join(workerDir, "wrangler.toml"), "utf8");
            const compatibilityDate = config.match(
                /^compatibility_date\s*=\s*"(\d{4}-\d{2}-\d{2})"\s*$/m,
            )?.[1];
            assert.ok(compatibilityDate, "Missing Worker compatibility date");
            const bundle = await build({
                entryPoints: [join(workerDir, "src/index.ts")],
                bundle: true,
                write: false,
                format: "esm",
                target: "es2022",
            });
            const logs: Array<string> = [];
            const runtime = new Miniflare(
                convertV4MiniflareOptions({
                    host: "127.0.0.1",
                    port: 0,
                    cf: false,
                    telemetry: { enabled: false },
                    modules: true,
                    script: bundle.outputFiles[0].text,
                    compatibilityDate,
                    handleStructuredLogs: ({ message }: { message: string }) => logs.push(message),
                    d1Databases: { DB: "smoke-fixture" },
                    bindings: {
                        GENERAL_BOT_TOKEN: token.general,
                        COIN_BOT_TOKEN: token.coin,
                        GENERAL_WEBHOOK_SECRET: webhook.general,
                        COIN_WEBHOOK_SECRET: webhook.coin,
                        PUBLISH_SECRET: publish,
                        TELEGRAM_API_BASE: origin,
                        PACK_LINKS_CHAT_ID: linksChat,
                        LOG_CHAT_ID: logChat,
                        ADMIN_USER_IDS: "42",
                    },
                    outboundService: async (request: Request) => {
                        const url = new URL(request.url);
                        if (
                            url.origin !== origin ||
                            url.username ||
                            url.password ||
                            url.search ||
                            !paths.has(url.pathname) ||
                            request.method !== "POST"
                        ) {
                            rejected.push("unexpected outbound fetch");
                            return new Response(null, { status: 403 });
                        }
                        return fetch(url, {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: await request.text(),
                            redirect: "error",
                            signal: AbortSignal.timeout(3000),
                        });
                    },
                }),
            );
            mf = runtime;
            const db = await runtime.getD1Database("DB");
            await migrate(db);
            const dispatch = (
                path: string,
                init: NonNullable<Parameters<typeof runtime.dispatchFetch>[1]> = {},
            ) =>
                runtime.dispatchFetch(`http://localhost${path}`, {
                    ...init,
                    signal: AbortSignal.timeout(4000),
                });
            const post = (path: string, headers: Record<string, string>, body: unknown) =>
                dispatch(path, {
                    method: "POST",
                    headers: { "content-type": "application/json", ...headers },
                    body: JSON.stringify(body),
                });
            const health = await dispatch("/health");
            assert.equal(health.status, 200);
            assert.deepEqual(await health.json(), {
                ok: true,
                log_db: true,
                log_channel: true,
                pack_links: true,
            });

            const bearer = { authorization: `Bearer ${publish}` };
            assert.equal((await post("/publish", {}, {})).status, 401);
            const announced = await post("/publish", bearer, {
                packs: [{ name: "fixture_by_bot" }],
            });
            assert.equal(announced.status, 200);
            assert.deepEqual(await announced.json(), { ok: true, message_ids: [1] });
            assert.equal(String(sends[0].chat_id), linksChat);
            assert.match(sends[0].text, /https:\/\/t\.me\/addemoji\/fixture_by_bot/);
            const row = await until(
                () =>
                    db
                        .prepare(
                            "SELECT bot, level, event, detail FROM logs WHERE event = 'publish'",
                        )
                        .first(),
                "the D1 publish row",
            );
            assert.deepEqual(row, {
                bot: "coin",
                level: "INFO",
                event: "publish",
                detail: '1 pack(s) in 1 message(s): fixture_by_bot | packs=1 messages=1 style="cards" pack_names="fixture_by_bot"',
            });
            await until(
                () => sends.find((call) => String(call.chat_id) === logChat),
                "the publish log send",
            );

            const probe = await post("/log-test", bearer, { note: publish });
            assert.equal(probe.status, 200);
            const probeSend = sends.at(-1)!;
            assert.deepEqual(await probe.json(), {
                ok: true,
                bot: "general",
                message_id: probeSend.message_id,
            });
            assert.equal(String(probeSend.chat_id), logChat);
            assert.match(probeSend.text, /\[REDACTED\]/);
            assert.ok(!probeSend.text.includes(publish));

            for (const bot of ["general", "coin"] as const) {
                const start = sends.length;
                const reply = await post(
                    `/tg/${bot}`,
                    { "X-Telegram-Bot-Api-Secret-Token": webhook[bot] },
                    {
                        update_id: start,
                        message: {
                            message_id: 99,
                            from: { id: 99, first_name: `${reviewPrefix}${profile}` },
                            chat: { id: 99, type: "private" },
                            text: "This message is not log metadata",
                        },
                    },
                );
                assert.equal(reply.status, 200);
                assert.equal(await reply.text(), "ok");
                const logged = await until(
                    () => sends.slice(start).find((call) => String(call.chat_id) === logChat),
                    `the ${bot} webhook log send`,
                );
                const pattern = `(${reviewPrefix}[REDACTED] · no @username)`;
                assert.equal(logged.path, `/bot${token[bot]}/sendMessage`);
                assert.equal(logged.parse_mode, "HTML");
                assert.ok(logged.text.includes(pattern));
                assert.ok(!logged.text.includes("Fixture part"));
                assert.ok(!logged.text.includes("This message is not log metadata"));
                await until(
                    () =>
                        logs.find((message) => {
                            try {
                                const record = JSON.parse(message);
                                return (
                                    record.bot === bot &&
                                    record.event === "access.denied" &&
                                    record.fields.user_id === 99 &&
                                    record.fields.no_username === true &&
                                    record.fields.user_name === `${reviewPrefix}[REDACTED]`
                                );
                            } catch {
                                return false;
                            }
                        }),
                    `the ${bot} workerd console log`,
                );
                assert.deepEqual(
                    sends.slice(start).map((call) => String(call.chat_id)),
                    ["99", logChat],
                );
            }
            assert.deepEqual(rejected, []);
            assert.equal(await db.prepare("SELECT COUNT(*) AS count FROM logs").first("count"), 1);
            if (fixture.publishErrors) {
                for (const bot of ["general", "coin"] as const) {
                    const start = sends.length;
                    const logStart = logs.length;
                    expectedPublishFailure = true;
                    const failed = await post("/publish", bearer, {
                        bot,
                        packs: [{ name: "fixture_by_bot" }],
                    });
                    assert.equal(failed.status, 502);
                    assert.equal(expectedPublishFailure, false);
                    const failure = (await failed.json()) as { ok: boolean; error: string };
                    assert.equal(failure.ok, false);
                    const row = await until(
                        () =>
                            db
                                .prepare(
                                    "SELECT detail FROM logs WHERE level = 'ERROR' AND bot = ?1 ORDER BY id DESC LIMIT 1",
                                )
                                .bind(bot)
                                .first(),
                        "the D1 publish failure row",
                    );
                    const channel = await until(
                        () => sends.slice(start).find((call) => String(call.chat_id) === logChat),
                        "the publish failure log send",
                    );
                    const consoleLine = await until(
                        () =>
                            logs
                                .slice(logStart)
                                .find((message) => message.includes("sendMessage failed")),
                        "the publish failure console line",
                    );
                    for (const output of [failure.error, row.detail, channel.text, consoleLine]) {
                        assert.ok(typeof output === "string");
                        assert.ok(output.includes("[REDACTED]"));
                        assert.ok(!output.includes("FixturePrefix"));
                        assert.ok(!output.includes("SYNTHETIC"));
                    }
                }
                assert.equal(
                    await db.prepare("SELECT COUNT(*) AS count FROM logs").first("count"),
                    3,
                );
                assert.deepEqual(rejected, []);
            }
        } finally {
            try {
                await mf?.dispose();
            } finally {
                try {
                    server.closeAllConnections();
                    if (server.listening) {
                        await new Promise<void>((resolve) => {
                            server.close(() => {
                                resolve();
                            });
                        });
                    }
                } finally {
                    for (const [key, value] of Object.entries(oldTemp)) {
                        if (value === undefined) {
                            delete process.env[key];
                        } else {
                            process.env[key] = value;
                        }
                    }
                    await rm(scratch, { recursive: true, force: true });
                }
            }
        }
    });
}
