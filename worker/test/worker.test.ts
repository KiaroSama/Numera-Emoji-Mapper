/**
 * The parts that must not be wrong: who gets in, and what the bot says back.
 *
 * No network. The Bot API is a stub, so nothing here can reach Telegram --
 * the same rule the Python suite enforces with its own hermetic guard, and for
 * the same reason: a test once reached live Telegram and replaced a sticker in
 * a published pack.
 */

import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import worker from "../src/index";
import { parseAdmins, verifyBearer, verifyWebhook } from "../src/auth";
import { extractCustomEmojiIds, parseIdList } from "../src/emoji";
import { renderAnnouncement, renderIdMessages } from "../src/handle";
import { formatLine, log } from "../src/logging";
import type { Env, TgMessage } from "../src/types";

const ENV: Env = {
    GENERAL_BOT_TOKEN: "111:general",
    COIN_BOT_TOKEN: "222:coin",
    GENERAL_WEBHOOK_SECRET: "general-hook-secret",
    COIN_WEBHOOK_SECRET: "coin-hook-secret",
    PUBLISH_SECRET: "publish-bearer",
    ADMIN_USER_IDS: "42, 77",
    PACK_LINKS_CHAT_ID: "@testchannel",
    TELEGRAM_API_BASE: "https://api.telegram.invalid",
};

/**
 * `waitUntil` runs the job instead of deferring it, so a test can await the
 * logging a route fired and assert on what it wrote. Deferring it would make
 * every log assertion a race.
 */
const pending: Array<Promise<unknown>> = [];
const CTX = {
    waitUntil: (p: Promise<unknown>) => {
        pending.push(p);
    },
    passThroughOnException: () => {},
} as unknown as ExecutionContext;
const settle = () => Promise.allSettled(pending.splice(0));

/** A D1 stand-in that records the SQL and bindings it was handed. */
function stubDb(nextRowId = 1) {
    const runs: Array<{ sql: string; args: Array<unknown> }> = [];
    const prepare = (sql: string) => ({
        bind: (...args: Array<unknown>) => ({
            sql,
            args,
            // The insert hands back the id it just wrote; the eviction cadence is
            // keyed off it, so the stub has to be able to choose it.
            run: async () => {
                runs.push({ sql, args });
                return { meta: { last_row_id: nextRowId } };
            },
        }),
    });
    return {
        db: {
            prepare,
            batch: async (stmts: Array<{ sql: string; args: Array<unknown> }>) => {
                runs.push(...stmts);
                return [];
            },
        } as unknown as D1Database,
        runs,
    };
}

/** Records every Bot API call instead of making one. */
function stubApi() {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const method = String(url).split("/").pop() ?? "";
        calls.push({ method, body: JSON.parse(String(init.body)) });
        return new Response(
            JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: 1 } } }),
            { headers: { "Content-Type": "application/json" } },
        );
    });
    return calls;
}

function webhookReq(path: string, secret: string, update: unknown): Request {
    return new Request(`https://w.dev${path}`, {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": secret, "Content-Type": "application/json" },
        body: JSON.stringify(update),
    });
}

const msgFrom = (id: number, extra: Partial<TgMessage> = {}): TgMessage => ({
    message_id: 5,
    from: { id },
    chat: { id: 900, type: "private" },
    ...extra,
});

beforeEach(() => vi.unstubAllGlobals());

describe("the allowlist fails closed", () => {
    it("treats unset and empty as nobody, never everybody", () => {
        expect(parseAdmins(undefined).size).toBe(0);
        expect(parseAdmins("").size).toBe(0);
        expect(parseAdmins("  , ; ").size).toBe(0);
    });

    it("accepts only plain positive integers", () => {
        // Number() would take every one of these; an allowlist must not.
        const admins = parseAdmins("42, 0x10, 12.5, 1e3, -7, 0, abc; 77");
        expect([...admins].sort((a, b) => a - b)).toEqual([42, 77]);
    });
});

describe("webhook authentication", () => {
    it("refuses a request with no secret configured", async () => {
        const r = webhookReq("/tg/general", "anything", {});
        expect(await verifyWebhook(r, undefined)).toBe(false);
        expect(await verifyWebhook(r, "")).toBe(false);
    });

    it("refuses a wrong or missing header", async () => {
        expect(await verifyWebhook(webhookReq("/tg/general", "wrong", {}), "right")).toBe(false);
        const bare = new Request("https://w.dev/tg/general", { method: "POST" });
        expect(await verifyWebhook(bare, "right")).toBe(false);
    });

    it("accepts the exact secret", async () => {
        expect(await verifyWebhook(webhookReq("/tg/general", "right", {}), "right")).toBe(true);
    });

    it("does not let one bot's secret authenticate the other", async () => {
        const calls = stubApi();
        const res = await worker.fetch(
            webhookReq("/tg/coin", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 1,
                message: msgFrom(42),
            }),
            ENV,
            CTX,
        );
        expect(res.status).toBe(401);
        expect(calls).toHaveLength(0);
    });
});

describe("only admins get answered", () => {
    it("denies a stranger in private, and sends nothing else", async () => {
        const calls = stubApi();
        const res = await worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 2,
                message: msgFrom(999),
            }),
            ENV,
            CTX,
        );
        expect(res.status).toBe(200); // 200, or Telegram redelivers forever
        expect(calls).toHaveLength(1);
        expect(String(calls[0].body.text)).toContain("not on its access list");
    });

    it("stays completely silent to a stranger in a group", async () => {
        const calls = stubApi();
        await worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 3,
                message: msgFrom(999, { chat: { id: -100, type: "supergroup", title: "G" } }),
            }),
            ENV,
            CTX,
        );
        // Answering here would make the bot a spam vector in any group it is in.
        expect(calls).toHaveLength(0);
    });

    it("answers an admin", async () => {
        const calls = stubApi();
        await worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 4,
                message: msgFrom(42, {
                    text: "hi",
                    entities: [
                        {
                            type: "custom_emoji",
                            offset: 0,
                            length: 2,
                            custom_emoji_id: "111111111",
                        },
                    ],
                }),
            }),
            ENV,
            CTX,
        );
        expect(calls).toHaveLength(1);
        expect(String(calls[0].body.text)).toContain("111111111");
    });
});

describe("custom emoji extraction", () => {
    it("keeps order, de-duplicates, and reads quoted excerpts", () => {
        const msg = {
            message_id: 1,
            chat: { id: 1, type: "private" },
            entities: [
                { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "111" },
                { type: "bold", offset: 2, length: 1 },
                { type: "custom_emoji", offset: 3, length: 2, custom_emoji_id: "111" },
                { type: "custom_emoji", offset: 5, length: 2, custom_emoji_id: "222" },
            ],
            caption_entities: [
                { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "333" },
            ],
            quote: {
                entities: [{ type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "444" }],
            },
            external_reply: {
                quote: {
                    entities: [
                        { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "555" },
                    ],
                },
            },
        } as unknown as TgMessage;
        expect(extractCustomEmojiIds(msg)).toEqual(["111", "222", "333", "444", "555"]);
    });

    it("drops anything that is not a decimal id", () => {
        // This value is interpolated into HTML Telegram parses, so the shape check
        // at this boundary is what keeps the sink safe.
        const msg = {
            message_id: 1,
            chat: { id: 1, type: "private" },
            entities: [
                { type: "custom_emoji", offset: 0, length: 1, custom_emoji_id: '"><b>x' },
                { type: "custom_emoji", offset: 1, length: 1, custom_emoji_id: "12a34" },
                { type: "custom_emoji", offset: 2, length: 1, custom_emoji_id: "" },
                { type: "custom_emoji", offset: 3, length: 1, custom_emoji_id: "777" },
            ],
        } as unknown as TgMessage;
        expect(extractCustomEmojiIds(msg)).toEqual(["777"]);
    });
});

describe("replies stay under Telegram's message limit", () => {
    it("splits a long id list instead of being rejected", () => {
        const ids = Array.from({ length: 500 }, (_, i) => String(1_000_000_000 + i));
        const parts = renderIdMessages(ids);
        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts) {
            expect(p.length).toBeLessThanOrEqual(4096);
        }
        // Nothing may be lost in the split.
        const joined = parts.join("\n");
        for (const id of ids) {
            expect(joined).toContain(id);
        }
    });
});

describe("publishing a finished pack", () => {
    const body = {
        packs: [{ name: "cryptoemoji1_by_bot", title: "Coins 1", count: 200 }],
    };

    it("refuses without the bearer", async () => {
        const calls = stubApi();
        const res = await worker.fetch(
            new Request("https://w.dev/publish", {
                method: "POST",
                body: JSON.stringify(body),
            }),
            ENV,
            CTX,
        );
        expect(res.status).toBe(401);
        expect(calls).toHaveLength(0);
    });

    it("refuses a pack name that is not a Telegram set name", async () => {
        const calls = stubApi();
        const res = await worker.fetch(
            new Request("https://w.dev/publish", {
                method: "POST",
                headers: { Authorization: `Bearer ${ENV.PUBLISH_SECRET}` },
                // This ends up in a public t.me link; a path escape must not reach it.
                body: JSON.stringify({ packs: [{ name: "../../evil" }] }),
            }),
            ENV,
            CTX,
        );
        expect(res.status).toBe(400);
        expect(calls).toHaveLength(0);
    });

    it("posts the pack link to the configured channel", async () => {
        const calls = stubApi();
        const res = await worker.fetch(
            new Request("https://w.dev/publish", {
                method: "POST",
                headers: { Authorization: `Bearer ${ENV.PUBLISH_SECRET}` },
                body: JSON.stringify(body),
            }),
            ENV,
            CTX,
        );
        expect(res.status).toBe(200);
        expect(calls).toHaveLength(1);
        expect(calls[0].body.chat_id).toBe("@testchannel");
        expect(String(calls[0].body.text)).toContain("t.me/addemoji/cryptoemoji1_by_bot");
    });

    it("escapes a title so it cannot inject markup", () => {
        const parts = renderAnnouncement({ packs: [{ name: "ok_set", title: "<b>x</b>&" }] });
        expect(parts.join("\n")).toContain("&lt;b&gt;x&lt;/b&gt;&amp;");
    });

    it("splits a whole pack family instead of losing every link to one rejection", () => {
        // The coin rebuild announces its entire family in one call. A single
        // message would eventually pass 4096 characters and Telegram rejects the
        // WHOLE thing -- so the overflow costs every link, not just the last one.
        const packs = Array.from({ length: 120 }, (_, i) => ({
            name: `cryptoemoji${i + 1}_by_YourCoinEmojiBot`,
            title: `Crypto pack number ${i + 1}`,
        }));
        const parts = renderAnnouncement({ packs, note: "all packs:" });
        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts) {
            expect(p.length).toBeLessThanOrEqual(4096);
        }
        const joined = parts.join("\n");
        for (const p of packs) {
            expect(joined).toContain(p.name);
        }
    });

    it("never splits a pack entry away from its link", () => {
        const packs = Array.from({ length: 200 }, (_, i) => ({ name: `set_${i}`, title: `T${i}` }));
        for (const part of renderAnnouncement({ packs })) {
            // Every ✅ line in a part must be followed by its own URL in that part.
            const ticks = (part.match(/✅/g) ?? []).length;
            const links = (part.match(/t\.me\/addemoji\//g) ?? []).length;
            expect(links).toBe(ticks);
        }
    });

    it("returns one message id per part", async () => {
        const calls = stubApi();
        const packs = Array.from({ length: 120 }, (_, i) => ({
            name: `cryptoemoji${i + 1}_by_YourCoinEmojiBot`,
            title: `Crypto pack number ${i + 1}`,
        }));
        const res = await worker.fetch(
            new Request("https://w.dev/publish", {
                method: "POST",
                headers: { Authorization: `Bearer ${ENV.PUBLISH_SECRET}` },
                body: JSON.stringify({ packs }),
            }),
            ENV,
            CTX,
        );
        const out = (await res.json()) as { ok: boolean; message_ids: Array<number> };
        expect(out.ok).toBe(true);
        expect(out.message_ids).toHaveLength(calls.length);
        expect(calls.length).toBeGreaterThan(1);
    });
});

describe("logging", () => {
    let logClock = Date.UTC(2026, 10, 29);
    const nextWindow = () => vi.setSystemTime((logClock += 61_000));
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        nextWindow();
    });
    afterEach(() => vi.useRealTimers());

    it("formats entries in Numera HTML style with six orbs, bot field, detail, and UTC stamp", async () => {
        const at = Date.UTC(2026, 7, 19, 0, 45, 12);
        expect(formatLine({ bot: "coin", level: "ERROR", event: "publish" }, at)).toBe(
            "<b>🔴 ERROR · publish</b>\nbot: <code>coin</code>\n🕒 2026-08-19 00:45:12 UTC",
        );
        expect(
            formatLine({ bot: "general", level: "INFO", event: "webhook", detail: "x" }, at),
        ).toBe(
            "<b>🔵 webhook</b>\nbot: <code>general</code>\ndetail: <code>x</code>\n🕒 2026-08-19 00:45:12 UTC",
        );
        expect(
            formatLine({ bot: "coin", level: "WARNING", event: "unauthorized" }, at, 3),
        ).toContain("(+3 suppressed by rate limit)");
    });

    it("drops over the per-minute budget and carries the count forward", async () => {
        const calls = stubApi();
        const env = { ...ENV, LOG_CHAT_ID: "-1001" };
        // 12 is the budget; the 13th and 14th are dropped, not queued -- a queue in
        // a Worker isolate outlives its request and loses them anyway.
        for (let i = 0; i < 14; i++) {
            await log(env, { bot: "general", level: "ERROR", event: `e${i}` });
        }
        expect(calls).toHaveLength(12);
        // The next window reports what was suppressed rather than hiding it.
        nextWindow();
        await log(env, { bot: "general", level: "ERROR", event: "after" });
        expect(String(calls[12].body.text)).toContain("(+2 suppressed by rate limit)");
        vi.useRealTimers();
    });

    it("keeps a routine INFO line out of D1", async () => {
        // 91% of stored rows were "update N: ..." lines nobody reads, each costing
        // D1 writes against an account-wide daily allowance. console.log and
        // Workers Logs still carry them.
        const { db, runs } = stubDb(7);
        await log({ ...ENV, DB: db }, { bot: "coin", level: "INFO", event: "webhook" });
        expect(runs).toHaveLength(0);
    });

    it("stores a WARNING, an ERROR, and an INFO marked for storage", async () => {
        const { db, runs } = stubDb(7);
        await log({ ...ENV, DB: db }, { bot: "coin", level: "WARNING", event: "w" });
        await log({ ...ENV, DB: db }, { bot: "coin", level: "ERROR", event: "e" });
        await log(
            { ...ENV, DB: db },
            { bot: "coin", level: "INFO", event: "publish", store: true },
        );
        expect(runs.map((r) => r.sql.includes("INSERT INTO logs"))).toEqual([true, true, true]);
    });

    it("an explicit store: false wins over the level", async () => {
        const { db, runs } = stubDb(7);
        await log({ ...ENV, DB: db }, { bot: "coin", level: "WARNING", event: "w", store: false });
        expect(runs).toHaveLength(0);
    });

    it("the insert carries no byte count: the cap is a row count", async () => {
        const { db, runs } = stubDb(7);
        await log({ ...ENV, DB: db }, { bot: "coin", level: "ERROR", event: "e", detail: "سلام" });
        expect(runs).toHaveLength(1);
        expect(runs[0].sql).not.toContain("bytes");
        expect(runs[0].args).toHaveLength(5);
    });

    it("evicts by id range every Nth row once past the cap", async () => {
        // A range delete on the rowid reads only the rows it deletes. The old
        // byte-budget eviction summed EVERY row with a window function.
        const { db, runs } = stubDb(5250);
        await log({ ...ENV, DB: db }, { bot: "coin", level: "ERROR", event: "e" });
        const evict = runs.find((r) => r.sql.includes("DELETE FROM logs"));
        expect(evict, "row 5250 must trigger eviction").toBeTruthy();
        expect(evict!.sql).toMatch(/WHERE id <= \?1\s*$/);
        expect(evict!.sql).not.toMatch(/SELECT|OVER/i);
        expect(evict!.args).toEqual([250]);
    });

    it("does not evict off the cadence or while under the cap", async () => {
        for (const id of [5251, 250]) {
            const { db, runs } = stubDb(id);
            await log({ ...ENV, DB: db }, { bot: "coin", level: "ERROR", event: "e" });
            expect(runs.some((r) => r.sql.includes("DELETE FROM logs"))).toBe(false);
        }
    });

    it("a failed insert reports no row id and triggers nothing", async () => {
        // `id > 0` guards it: a missing last_row_id must not read as row 0 and
        // fire the eviction on every write that failed to store anything.
        const { db, runs } = stubDb(0);
        await log({ ...ENV, DB: db }, { bot: "coin", level: "ERROR", event: "e" });
        expect(runs.some((r) => r.sql.includes("DELETE FROM logs"))).toBe(false);
    });

    it("a handled update and an unauthorized hit store nothing", async () => {
        stubApi();
        const { db, runs } = stubDb(7);
        const env = { ...ENV, DB: db };
        await worker.fetch(webhookReq("/tg/general", "wrong-secret", { update_id: 1 }), env, CTX);
        await worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 2,
                message: msgFrom(5, { text: "hi" }),
            }),
            env,
            CTX,
        );
        await settle();
        expect(runs).toHaveLength(0);
    });

    it("a publish IS stored", async () => {
        stubApi();
        const { db, runs } = stubDb(7);
        const res = await worker.fetch(
            new Request("https://w.dev/publish", {
                method: "POST",
                headers: { Authorization: `Bearer ${ENV.PUBLISH_SECRET}` },
                body: JSON.stringify({
                    packs: [{ name: "cryptoemoji1_by_bot", title: "C", count: 1 }],
                }),
            }),
            { ...ENV, DB: db },
            CTX,
        );
        await settle();
        expect(res.status).toBe(200);
        expect(runs).toHaveLength(1);
        expect(runs[0].args[3]).toBe("publish");
    });

    it("sends an ERROR to the log channel and routine INFO webhook noise nowhere near it", async () => {
        const calls = stubApi();
        await log(
            { ...ENV, LOG_CHAT_ID: "-1001" },
            { bot: "general", level: "INFO", event: "webhook" },
        );
        expect(calls).toHaveLength(0);
        await log(
            { ...ENV, LOG_CHAT_ID: "-1001" },
            { bot: "general", level: "ERROR", event: "webhook", detail: "boom" },
        );
        expect(calls).toHaveLength(1);
        expect(calls[0].body.chat_id).toBe("-1001");
        expect(calls[0].body.parse_mode).toBe("HTML");
        expect(String(calls[0].body.text)).toMatch(
            /^<b>🔴 ERROR · webhook<\/b>\nbot: <code>general<\/code>\ndetail: <code>boom<\/code>\n🕒 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/,
        );
    });

    it("posts a bot's own lines with that bot's token", async () => {
        const seen: Array<string> = [];
        vi.stubGlobal("fetch", async (url: string) => {
            seen.push(String(url));
            return new Response(
                JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: 1 } } }),
                { headers: { "Content-Type": "application/json" } },
            );
        });
        await log({ ...ENV, LOG_CHAT_ID: "-1001" }, { bot: "coin", level: "ERROR", event: "x" });
        // The poster must match the [coin] tag the line claims.
        expect(seen[0]).toContain("/bot222:coin/");
    });

    it("never rejects, so a dead sink cannot drop an update", async () => {
        stubApi(); // both sinks must be attempted; neither may reach a network
        const exploding = {
            prepare: () => {
                throw new Error("D1 is down");
            },
        } as unknown as D1Database;
        await expect(
            log(
                { ...ENV, DB: exploding, LOG_CHAT_ID: "-1001" },
                { bot: "coin", level: "ERROR", event: "x" },
            ),
        ).resolves.toBeUndefined();
    });

    it("an unauthorised webhook hit is recorded but NOT broadcast", async () => {
        // This URL is public. Level-based routing would let a scanner turn the log
        // channel into a firehose.
        const calls = stubApi();
        await worker.fetch(
            webhookReq("/tg/general", "wrong-secret", { update_id: 9 }),
            { ...ENV, LOG_CHAT_ID: "-1001" },
            CTX,
        );
        await settle();
        expect(calls).toHaveLength(0);
    });

    it("ignores its own log-channel posts instead of logging about them", async () => {
        // Both bots administer the log channel, so every line posted there returns
        // as a channel_post to both. Observed on the live deployment.
        const calls = stubApi();
        const { db, runs } = stubDb();
        await worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 11,
                channel_post: {
                    message_id: 1,
                    chat: { id: -1_002_222_222_222, type: "channel", title: "Logs" },
                    text: "[coin] ERROR webhook",
                    entities: [
                        { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "123" },
                    ],
                },
            }),
            { ...ENV, LOG_CHAT_ID: "-1002222222222", DB: db },
            CTX,
        );
        await settle();
        // No DM to the admins, and no row about a message we just wrote ourselves.
        expect(calls).toHaveLength(0);
        expect(runs).toHaveLength(0);
    });

    /** A channel post carrying one custom emoji, from channel -100777. */
    const channelPost = (env: Env) =>
        worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 12,
                channel_post: {
                    message_id: 1,
                    chat: { id: -100_777, type: "channel", title: "Real" },
                    entities: [
                        { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "456" },
                    ],
                },
            }),
            { ...env, LOG_CHAT_ID: "-1002222222222" },
            CTX,
        );

    it("still reads a listed channel's posts", async () => {
        const calls = stubApi();
        await channelPost({ ...ENV, BOT_ALLOWED_CHANNEL_IDS: "-100777" });
        await settle();
        expect(calls.length).toBeGreaterThan(0);
        expect(String(calls[0].body.text)).toContain("456");
    });

    it("ignores a channel that is not listed", async () => {
        // A channel post has no sender to authorise. Answering any channel let a
        // stranger who made the bot admin of their own channel message every
        // operator admin under a title they chose.
        const calls = stubApi();
        await channelPost(ENV);
        await settle();
        expect(calls.filter((c) => c.method === "sendMessage")).toHaveLength(0);
    });

    it("a malformed channel list answers nobody", async () => {
        const calls = stubApi();
        await channelPost({ ...ENV, BOT_ALLOWED_CHANNEL_IDS: "abc,," });
        await settle();
        expect(calls.filter((c) => c.method === "sendMessage")).toHaveLength(0);
    });

    it("a handler failure IS broadcast, because nothing else reports it", async () => {
        const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
        let first = true;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const method = String(url).split("/").pop() ?? "";
            if (first && method === "sendMessage") {
                first = false; // the reply to the admin fails
                return new Response(
                    JSON.stringify({ ok: false, description: "blocked", error_code: 403 }),
                    { headers: { "Content-Type": "application/json" } },
                );
            }
            calls.push({ method, body: JSON.parse(String(init.body)) });
            return new Response(
                JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: 1 } } }),
                { headers: { "Content-Type": "application/json" } },
            );
        });
        const res = await worker.fetch(
            webhookReq("/tg/general", ENV.GENERAL_WEBHOOK_SECRET, {
                update_id: 10,
                message: msgFrom(42, { text: "hi" }),
            }),
            { ...ENV, LOG_CHAT_ID: "-1001" },
            CTX,
        );
        expect(res.status).toBe(200); // still 200, or Telegram redelivers
        await settle();
        expect(calls).toHaveLength(1);
        expect(calls[0].body.chat_id).toBe("-1001");
        expect(calls[0].body.parse_mode).toBe("HTML");
        expect(String(calls[0].body.text)).toMatch(
            /^<b>🔴 ERROR · webhook<\/b>\nbot: <code>general<\/code>\n/,
        );
    });
});

describe("bearer check", () => {
    it("rejects a missing or malformed Authorization header", async () => {
        const mk = (h?: Record<string, string>) =>
            new Request("https://w.dev/publish", { method: "POST", headers: h });
        expect(await verifyBearer(mk(), "s")).toBe(false);
        expect(await verifyBearer(mk({ Authorization: "s" }), "s")).toBe(false);
        expect(await verifyBearer(mk({ Authorization: "Bearer wrong" }), "s")).toBe(false);
        expect(await verifyBearer(mk({ Authorization: "Bearer s" }), "s")).toBe(true);
    });
});

describe("the reverse lookup: ids in, emoji out", () => {
    const ID_A = "5893098741073715471";
    const ID_B = "5893098741073715472";

    it("accepts every shape people actually paste", () => {
        expect(parseIdList(ID_A)).toEqual([ID_A]);
        expect(parseIdList(`${ID_A}\n${ID_B}`)).toEqual([ID_A, ID_B]);
        expect(parseIdList(`${ID_A}, ${ID_B}`)).toEqual([ID_A, ID_B]);
        expect(parseIdList(`${ID_A},${ID_B}`)).toEqual([ID_A, ID_B]);
        // the same id twice is one answer, as in the forward direction
        expect(parseIdList(`${ID_A} ${ID_A}`)).toEqual([ID_A]);
    });

    it("ignores prose that merely contains a long number", () => {
        // Otherwise a pasted chat id or timestamp gets answered with placeholders.
        expect(parseIdList(`my chat id is ${ID_A} ok`)).toEqual([]);
        expect(parseIdList("hello")).toEqual([]);
        expect(parseIdList("42")).toEqual([]);
        expect(parseIdList("")).toEqual([]);
    });

    it("resolves the ids and answers with the emoji in ONE message", async () => {
        const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const method = String(url).split("/").pop() ?? "";
            const body = JSON.parse(String(init.body));
            calls.push({ method, body });
            const result =
                method === "getCustomEmojiStickers"
                    ? [
                          { custom_emoji_id: ID_A, emoji: "✅" },
                          { custom_emoji_id: ID_B, emoji: "⚡" },
                      ]
                    : { message_id: 1, chat: { id: 1 } };
            return new Response(JSON.stringify({ ok: true, result }), {
                headers: { "Content-Type": "application/json" },
            });
        });
        const env = ENV;
        await worker.fetch(
            webhookReq("/tg/general", "general-hook-secret", {
                update_id: 51,
                message: { ...msgFrom(42), text: `${ID_A}, ${ID_B}` },
            }),
            env,
            CTX,
        );
        expect(calls.some((c) => c.method === "getCustomEmojiStickers")).toBe(true);
        const sends = calls.filter((c) => c.method === "sendMessage");
        expect(sends).toHaveLength(1);
        const text = String(sends[0].body.text);
        // the id AND the emoji, and the sticker's own glyph -- not a fixed star
        expect(text).toContain(`<code>${ID_A}</code>`);
        expect(text).toContain(`<code>${ID_B}</code>`);
        expect(text).toContain("✅");
        expect(text).toContain("⚡");
        expect(text).not.toContain("⭐");
    });

    it("names an id Telegram does not know instead of faking it", async () => {
        // A <tg-emoji> tag with a bad id renders the placeholder, so an unreported
        // typo comes back looking exactly like a success.
        const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const method = String(url).split("/").pop() ?? "";
            calls.push({ method, body: JSON.parse(String(init.body)) });
            const result =
                method === "getCustomEmojiStickers"
                    ? [{ custom_emoji_id: ID_A, emoji: "✅" }]
                    : { message_id: 1, chat: { id: 1 } };
            return new Response(JSON.stringify({ ok: true, result }), {
                headers: { "Content-Type": "application/json" },
            });
        });
        await worker.fetch(
            webhookReq("/tg/general", "general-hook-secret", {
                update_id: 52,
                message: { ...msgFrom(42), text: `${ID_A} ${ID_B}` },
            }),
            ENV,
            CTX,
        );
        const text = String(calls.filter((c) => c.method === "sendMessage")[0].body.text);
        expect(text).toContain("does not know");
        expect(text).toContain(`<code>${ID_B}</code>`);
    });
});
