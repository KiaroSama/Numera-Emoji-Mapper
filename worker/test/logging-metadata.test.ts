/** Log shortening must preserve HTML integrity, diagnostics, and valid Unicode at every sink. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLine, log, normalizeChatId, redact } from "../src/logging";
import type { Env } from "../src/types";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("bounded log diagnostics", () => {
    it("keeps the timestamp and suppressed count when a detail is shortened", () => {
        const line = formatLine(
            {
                bot: "coin",
                level: "ERROR",
                event: "publish",
                detail: "x".repeat(2000),
            },
            Date.UTC(2026, 10, 22, 12, 30, 15),
            7,
        );

        expect(line.length).toBeLessThanOrEqual(1500);
        expect(line).toContain("<b>🔴 ERROR · publish</b>");
        expect(line).toContain("bot: <code>coin</code>");
        expect(line).toContain("…");
        expect(line).toContain("🕒 2026-11-22 12:30:15 UTC");
        expect(line.endsWith("(+7 suppressed by rate limit)")).toBe(true);
    });

    it("never cuts an astral character at the stored-detail boundary", () => {
        const detail = redact("x".repeat(1999) + "😀");
        expect(detail).not.toMatch(/\p{Surrogate}/u);
        expect(detail).toContain("…");
    });

    it.each(["", "x"])("keeps a shortened channel detail well formed with prefix %j", (prefix) => {
        const line = formatLine(
            {
                bot: "general",
                level: "ERROR",
                event: "webhook",
                detail: prefix + "😀".repeat(1000),
            },
            Date.UTC(2026, 10, 22),
        );

        expect(line.length).toBeLessThanOrEqual(1500);
        expect(line).not.toMatch(/\p{Surrogate}/u);
        expect(line).toContain("</code>");
        expect(line.endsWith("🕒 2026-11-22 00:00:00 UTC")).toBe(true);
    });

    it("logs cyclic and BigInt fields without exposing message text or credentials", async () => {
        const output = vi.spyOn(console, "log").mockImplementation(() => {});
        const secret = "synthetic-publish-secret";
        const fields = {
            update_id: 71,
            cyclic: {} as Record<string, unknown>,
            huge: 12n,
            error_message: `echoed ${secret}`,
            text: "private message",
        };
        fields.cyclic.self = fields.cyclic;
        await expect(
            log({ PUBLISH_SECRET: secret } as Env, {
                bot: "coin",
                level: "WARNING",
                event: "webhook",
                fields,
            }),
        ).resolves.toBeUndefined();

        const rendered = String(output.mock.calls[0][0]);
        expect(JSON.parse(rendered)).toMatchObject({
            bot: "coin",
            level: "WARNING",
            event: "webhook",
            fields: {
                update_id: 71,
                cyclic: "[unserializable]",
                huge: "12",
                error_message: "echoed [REDACTED]",
            },
        });
        expect(rendered).not.toContain(secret);
        expect(rendered).not.toContain("private message");
    });

    it("stores compact redacted metadata within the existing D1 detail limit", async () => {
        const bind = vi.fn((..._values: Array<unknown>) => ({
            run: async () => ({ meta: { last_row_id: 1 } }),
        }));
        const DB = { prepare: () => ({ bind }) } as unknown as D1Database;
        vi.spyOn(console, "log").mockImplementation(() => {});
        const secret = "synthetic-publish-secret";
        await log({ DB, PUBLISH_SECRET: secret } as Env, {
            bot: "coin",
            level: "ERROR",
            event: "webhook",
            detail: "🙂".repeat(2000),
            fields: { update_id: 71, error_message: `echoed ${secret}`, text: "private message" },
        });
        const detail = String(bind.mock.calls[0][4]);
        expect(detail).toContain('update_id=71 error_message="echoed [REDACTED]"');
        expect(detail.length).toBeLessThanOrEqual(2000);
        expect(detail).not.toMatch(/\p{Surrogate}/u);
        expect(detail).not.toContain(secret);
        expect(detail).not.toContain("private message");
    });

    it("timestamps a failed sink without losing the bot, severity, or error", async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const DB = {
            prepare: () => {
                throw new Error("D1 is unavailable");
            },
        } as unknown as D1Database;

        await expect(
            log({ DB } as Env, {
                bot: "coin",
                level: "WARNING",
                event: "webhook",
                detail: "request failed",
            }),
        ).resolves.toBeUndefined();

        expect(error).toHaveBeenCalledTimes(1);
        const record = JSON.parse(error.mock.calls[0][0]);
        expect(record).toMatchObject({
            bot: "coin",
            level: "ERROR",
            event: "log-sink",
            detail: "D1 is unavailable",
        });
        expect(record.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });
});

describe("log channel and detail boundaries", () => {
    it("accepts a channel id copied bare out of the Telegram UI", () => {
        // Telegram shows the internal id in several places; the Bot API only takes
        // the -100 form, and the failure is a bare "chat not found" much later.
        expect(normalizeChatId("4211401345")).toBe("-1004211401345");
        expect(normalizeChatId("-1002222222222")).toBe("-1002222222222");
        expect(normalizeChatId("@logs")).toBe("@logs");
        expect(normalizeChatId("")).toBeNull();
        expect(normalizeChatId("0")).toBeNull();
        expect(normalizeChatId("not an id")).toBeNull();
    });

    it("keeps a bot token out of a line even when an API error echoes one", () => {
        // The URL shape is the whole point: `bot123...` has no word boundary
        // before the digits, and a \b-anchored pattern silently misses it.
        expect(
            redact(
                "GET https://api.telegram.org/bot123456789:AAH1234567890abcdefghijklmnopqrstuvw/x",
            ),
        ).toBe("GET https://api.telegram.org/bot[REDACTED]/x");
    });

    it("caps one line's detail, so a 120-pack publish cannot eat the budget", () => {
        const out = redact("x".repeat(9000));
        expect(out.length).toBeLessThan(2100);
        expect(out).toContain("+7000 chars");
    });

    it("recovers the suppression count and send slot after a failed channel send", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.UTC(2026, 10, 29));
        const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
            Response.json({ ok: true, result: { message_id: 1, chat: { id: -1001 } } }),
        );
        vi.stubGlobal("fetch", fetch);
        const env = {
            GENERAL_BOT_TOKEN: "fixture-bot-secret",
            LOG_CHAT_ID: "-1001",
            TELEGRAM_API_BASE: "https://telegram.invalid",
        } as Env;
        const event = { bot: "general", level: "ERROR", event: "webhook" } as const;
        for (let i = 0; i < 13; i++) {
            await log(env, event);
        }
        expect(fetch).toHaveBeenCalledTimes(12);

        vi.setSystemTime(Date.now() + 61_000);
        fetch.mockRejectedValueOnce(new Error("synthetic transport failure"));
        await log(env, event);
        for (let i = 0; i < 12; i++) {
            await log(env, event);
        }
        expect(fetch).toHaveBeenCalledTimes(25);
        const body = JSON.parse(String(fetch.mock.calls[13][1].body));
        expect(body.text).toContain("(+1 suppressed by rate limit)");
    });
});
