/** Every sensitive span must be masked before another match or presentation transform can destroy it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { formatLine } from "../src/logging";
import { redact } from "../src/redact";
import type { Env } from "../src/types";

const TOKEN = "123456789:SYNTHETIC" + "x".repeat(24);
const OTHER_TOKEN = "987654321:SYNTHETIC" + "y".repeat(24);
const MASK = "[REDACTED]";
const CREDENTIALS = [
    "GENERAL_BOT_TOKEN",
    "COIN_BOT_TOKEN",
    "GENERAL_WEBHOOK_SECRET",
    "COIN_WEBHOOK_SECRET",
    "PUBLISH_SECRET",
] as const;
const ENV: Env = {
    GENERAL_BOT_TOKEN: "111:general-fixture",
    COIN_BOT_TOKEN: "222:coin-fixture",
    GENERAL_WEBHOOK_SECRET: "general-fixture-hook",
    COIN_WEBHOOK_SECRET: "coin-fixture-hook",
    PUBLISH_SECRET: "publish-fixture",
    ADMIN_USER_IDS: "42",
    PACK_LINKS_CHAT_ID: "-100901",
    LOG_CHAT_ID: "-100900",
    TELEGRAM_API_BASE: "https://telegram.invalid",
};

const matches = [
    {
        name: "ordinary text",
        text: "Ordinary Alice",
        secrets: ["FixtureSecretA", "FixtureSecretB"],
        expected: "Ordinary Alice",
    },
    {
        name: "case-sensitive literals",
        text: "fixturesecret",
        secrets: ["FixtureSecret", "OtherFixtureValue"],
        expected: "fixturesecret",
    },
    {
        name: "literal regex punctuation",
        text: "before Fixture[a]+.* after",
        secrets: ["Fixture[a]+.*", "OtherFixtureValue"],
        expected: `before ${MASK} after`,
    },
    {
        name: "shared prefix",
        text: "FixturePrefixExtendedSecret",
        secrets: ["FixturePrefix", "FixturePrefixExtendedSecret"],
        expected: MASK,
    },
    {
        name: "shared suffix",
        text: "PrefixFixtureSecret",
        secrets: ["PrefixFixtureSecret", "FixtureSecret"],
        expected: MASK,
    },
    {
        name: "identical bindings",
        text: "FixtureSecret",
        secrets: ["FixtureSecret", "FixtureSecret"],
        expected: MASK,
    },
    {
        name: "separate matches",
        text: "FixtureSecretA / FixtureSecretB",
        secrets: ["FixtureSecretA", "FixtureSecretB"],
        expected: `${MASK} / ${MASK}`,
    },
    {
        name: "adjacent matches",
        text: "FixtureSecretAFixtureSecretB",
        secrets: ["FixtureSecretA", "FixtureSecretB"],
        expected: MASK + MASK,
    },
    {
        name: "left-longer overlap",
        text: "FixtureAlphaBetaSuffix",
        secrets: ["FixtureAlphaBeta", "AlphaBetaSuffix"],
        expected: MASK,
    },
    {
        name: "right-longer overlap",
        text: "PrefixAlphaBetaFixture",
        secrets: ["PrefixAlphaBeta", "AlphaBetaFixture"],
        expected: MASK,
    },
    {
        name: "equal-length overlap",
        text: "FixtureAbcdSuffixX",
        secrets: ["FixtureAbcd", "AbcdSuffixX"],
        expected: MASK,
    },
    {
        name: "self-overlapping occurrences",
        text: "abcabcabcabc",
        secrets: ["abcabcabc", "OtherFixtureValue"],
        expected: MASK,
    },
    {
        name: "nested occurrence",
        text: "before PrefixFixtureSecretSuffix after",
        secrets: ["PrefixFixtureSecretSuffix", "FixtureSecret"],
        expected: `before ${MASK} after`,
    },
    {
        name: "URL token with longer literal",
        text: "/botFixtureToken/SharedLiteralTail",
        secrets: ["FixtureToken/SharedLiteralTail", "OtherFixtureValue"],
        expected: `/bot${MASK}`,
    },
    {
        name: "literal covering the URL prefix",
        text: "/botFixtureToken/end",
        secrets: ["/botFixtureToken/end", "OtherFixtureValue"],
        expected: MASK,
    },
    {
        name: "literal partly covering the URL prefix",
        text: "/botFixtureToken/end",
        secrets: ["otFixtureToken/end", "OtherFixtureValue"],
        expected: `/b${MASK}`,
    },
    {
        name: "bare-token overlap to its left",
        text: `FixturePrefix:${TOKEN}`,
        secrets: ["FixturePrefix:123456789", "OtherFixtureValue"],
        expected: MASK,
    },
    {
        name: "bare-token overlap to its right",
        text: `${TOKEN} Tail`,
        secrets: ["xxxxxxxx Tail", "OtherFixtureValue"],
        expected: MASK,
    },
    {
        name: "unconfigured URL shape",
        text: "/botUnknownFixtureToken/sendMessage",
        secrets: ["UnrelatedFixture", "OtherFixtureValue"],
        expected: `/bot${MASK}/sendMessage`,
    },
    {
        name: "unconfigured bare-token shape",
        text: `token=${TOKEN}`,
        secrets: ["UnrelatedFixture", "OtherFixtureValue"],
        expected: `token=${MASK}`,
    },
    {
        name: "overlapping bare-token pair",
        text: TOKEN + OTHER_TOKEN,
        secrets: ["UnrelatedFixture", "OtherFixtureValue"],
        expected: MASK,
    },
    {
        name: "overlapping bare-token chain",
        text: TOKEN + OTHER_TOKEN + TOKEN,
        secrets: ["UnrelatedFixture", "OtherFixtureValue"],
        expected: MASK,
    },
];

describe("mask the union of original sensitive spans", () => {
    it.each(matches)("preserves the exact contract for $name", ({ text, secrets, expected }) => {
        expect(redact(text, { GENERAL_BOT_TOKEN: secrets[0], PUBLISH_SECRET: secrets[1] })).toBe(
            expected,
        );
    });

    it("preserves the explicit empty and short binding policy", () => {
        expect(redact("short", { GENERAL_BOT_TOKEN: "", PUBLISH_SECRET: "short" })).toBe("short");
    });

    it("merges a connected chain across three different credentials", () => {
        expect(
            redact("FixtureAlphaBetaSuffixEnd", {
                GENERAL_BOT_TOKEN: "FixtureAlpha",
                COIN_BOT_TOKEN: "AlphaBetaSuffix",
                PUBLISH_SECRET: "SuffixEnd",
            }),
        ).toBe(MASK);
    });

    it.each(
        CREDENTIALS.flatMap((first) =>
            CREDENTIALS.filter((second) => second !== first).map((second) => ({ first, second })),
        ),
    )("is independent of binding order for $first and $second", ({ first, second }) => {
        expect(
            redact("FixtureAlphaBetaSuffix", {
                [first]: "FixtureAlphaBeta",
                [second]: "AlphaBetaSuffix",
            }),
        ).toBe(MASK);
    });
});

describe("username and reused handle redaction", () => {
    it.each([" \tFixturePrefixSuffix\r\n", " \t@FixturePrefixSuffix\r\n"])(
        "masks raw and rendered overlaps before reusing %j",
        (username) => {
            const rawPrefix = `${username.slice(0, username.indexOf("Fixture"))}FixturePrefix`;
            const output = formatLine(
                {
                    bot: "general",
                    level: "WARNING",
                    event: "access.denied",
                    fields: {
                        user_id: 99,
                        chat_id: 99,
                        username,
                        user_name: "Unused display name",
                    },
                },
                Date.UTC(2026, 10, 28),
                0,
                {
                    PUBLISH_SECRET: rawPrefix,
                    GENERAL_WEBHOOK_SECRET: "PrefixSuffix",
                },
            );
            expect(output).toContain(`user_id: <code>99</code> (@${MASK})`);
            expect(output).toContain(`chat_id: <code>99</code> (@${MASK})`);
            expect(output).not.toContain("Unused display name");
        },
    );

    it("recognizes a credential containing the rendered @ on a bare handle", () => {
        const output = formatLine(
            {
                bot: "general",
                level: "WARNING",
                event: "access.denied",
                fields: { user_id: 99, username: "FixtureHandle" },
            },
            Date.UTC(2026, 10, 28),
            0,
            { PUBLISH_SECRET: "@FixtureHandle" },
        );
        expect(output).toContain(`user_id: <code>99</code> (@${MASK})`);
    });
});

let clock = Date.UTC(2026, 10, 28);
beforeEach(() => {
    clock += 61_000;
    vi.spyOn(Date, "now").mockReturnValue(clock);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function context() {
    const pending: Array<Promise<unknown>> = [];
    return {
        pending,
        ctx: {
            waitUntil: (promise: Promise<unknown>) => pending.push(promise),
        } as unknown as ExecutionContext,
    };
}

const names: Array<{
    name: string;
    raw: string;
    first: string;
    second: string;
    expected?: string;
}> = [
    {
        name: "raw overlap",
        raw: "FixtureAlphaBetaSuffix",
        first: "FixtureAlphaBeta",
        second: "AlphaBetaSuffix",
    },
    {
        name: "folded left match and raw right match",
        raw: "Fixture\tAlphaBetaSuffix",
        first: "Fixture AlphaBeta",
        second: "AlphaBetaSuffix",
    },
    {
        name: "raw left match and folded right match",
        raw: "FixtureAlpha\tBetaSuffix",
        first: "FixtureAlpha\tBeta",
        second: "Alpha BetaSuffix",
    },
    {
        name: "multi-character folded whitespace",
        raw: "Fixture\r\n\tAlphaBetaSuffix",
        first: "Fixture AlphaBeta",
        second: "AlphaBetaSuffix",
    },
    {
        name: "significant leading whitespace",
        raw: "\t FixtureAlphaSuffix",
        first: "\t FixtureAlpha",
        second: "FixtureAlphaSuffix",
    },
    {
        name: "multiple collapsed whitespace runs",
        raw: "Fixture\r\nAlpha\t\nBetaSuffix",
        first: "Fixture Alpha Beta",
        second: "BetaSuffix",
    },
    {
        name: "span after earlier collapsed runs",
        raw: "Prelude\r\nContext\t\nFixtureAlphaBetaSuffix",
        first: "FixtureAlphaBeta",
        second: "AlphaBetaSuffix",
        expected: `Prelude Context ${MASK}`,
    },
    {
        name: "significant trailing whitespace",
        raw: "FixtureAlphaSuffix \t",
        first: "FixtureAlpha",
        second: "AlphaSuffix \t",
    },
];

describe.each(["general", "coin"] as const)("%s display-name sinks", (bot) => {
    it.each(names)(
        "masks all spans before presentation for $name",
        async ({ raw, first, second, expected = MASK }) => {
            const env = { ...ENV, GENERAL_BOT_TOKEN: first, PUBLISH_SECRET: second };
            const sent: Array<Record<string, unknown>> = [];
            vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
                sent.push(JSON.parse(String(init.body)));
                return Response.json({
                    ok: true,
                    result: { message_id: sent.length, chat: { id: 99 } },
                });
            });
            const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
            const { ctx, pending } = context();
            const prefix = "😀 Visible ";
            const response = await worker.fetch(
                new Request(`https://worker.invalid/tg/${bot}`, {
                    method: "POST",
                    headers: {
                        "X-Telegram-Bot-Api-Secret-Token":
                            env[
                                bot === "general" ? "GENERAL_WEBHOOK_SECRET" : "COIN_WEBHOOK_SECRET"
                            ],
                    },
                    body: JSON.stringify({
                        update_id: 1,
                        message: {
                            message_id: 5,
                            from: { id: 99, first_name: prefix + raw },
                            chat: { id: 99, type: "private" },
                            text: "Message body must not enter metadata",
                        },
                    }),
                }),
                env,
                ctx,
            );
            await Promise.all(pending);
            expect(response.status).toBe(200);
            expect(sent.filter((row) => row.chat_id === 99)).toHaveLength(1);
            const channel = sent.filter((row) => row.chat_id === "-100900");
            expect(channel).toHaveLength(1);
            expect(channel[0].parse_mode).toBe("HTML");
            const consoleOutput = String(consoleLog.mock.calls[0][0]);
            expect(JSON.parse(consoleOutput).fields).toMatchObject({
                user_id: 99,
                no_username: true,
                user_name: prefix + expected,
            });
            expect(String(channel[0].text)).toContain(`(${prefix}${expected} · no @username)`);
            for (const output of [consoleOutput, String(channel[0].text)]) {
                expect(output).not.toContain("Message body must not");
                expect(output).not.toMatch(/\p{Surrogate}/u);
                expect(output.length).toBeLessThanOrEqual(1500);
            }
        },
    );
});

const errorPaths = ["publish", "webhook", "log-channel", "log-test"] as const;

describe.each(["general", "coin"] as const)("%s earliest Telegram redaction context", (bot) => {
    it.each(
        errorPaths.flatMap((route) => ["upstream", "transport"].map((kind) => ({ route, kind }))),
    )("masks the complete configured span in $route $kind failures", async ({ route, kind }) => {
        const rows: Array<Array<unknown>> = [];
        const env: Env = {
            ...ENV,
            PUBLISH_SECRET: "FixturePrefix:123456789",
            DB: {
                prepare: () => ({
                    bind: (...args: Array<unknown>) => ({
                        run: async () => {
                            rows.push(args);
                            return { meta: { last_row_id: 1 } };
                        },
                    }),
                }),
            } as unknown as D1Database,
        };
        const sent: Array<Record<string, unknown>> = [];
        const upstream = `FixturePrefix:${TOKEN}`;
        vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
            const body = JSON.parse(String(init.body));
            const fail =
                route === "publish"
                    ? body.chat_id === "-100901"
                    : route === "webhook"
                      ? body.chat_id === 42
                      : body.chat_id === "-100900";
            if (fail) {
                if (kind === "transport") {
                    throw new TypeError(upstream);
                }
                return Response.json(
                    { ok: false, error_code: 400, description: upstream },
                    { status: 400 },
                );
            }
            sent.push(body);
            return Response.json({
                ok: true,
                result: { message_id: sent.length, chat: { id: 99 } },
            });
        });
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const { ctx, pending } = context();
        const isWebhook = route === "webhook" || route === "log-channel";
        const path = isWebhook ? `/tg/${bot}` : `/${route}`;
        const headers: Record<string, string> = isWebhook
            ? {
                  "X-Telegram-Bot-Api-Secret-Token":
                      env[bot === "general" ? "GENERAL_WEBHOOK_SECRET" : "COIN_WEBHOOK_SECRET"],
              }
            : { Authorization: `Bearer ${env.PUBLISH_SECRET}` };
        const body = isWebhook
            ? {
                  update_id: 1,
                  message: {
                      message_id: 5,
                      from: { id: route === "webhook" ? 42 : 99, first_name: "Alice" },
                      chat: { id: route === "webhook" ? 42 : 99, type: "private" },
                      text: "/start",
                  },
              }
            : route === "publish"
              ? { bot, packs: [{ name: "fixture_by_bot" }] }
              : { bot };
        const response = await worker.fetch(
            new Request(`https://worker.invalid${path}`, {
                method: "POST",
                headers,
                body: JSON.stringify(body),
            }),
            env,
            ctx,
        );
        await Promise.all(pending);
        expect(response.status).toBe(isWebhook ? 200 : 502);
        const outputs: Array<string> = [];
        if (!isWebhook) {
            outputs.push(String(((await response.json()) as { error: string }).error));
        }
        if (route === "publish" || route === "webhook") {
            expect(rows).toHaveLength(1);
            expect(rows[0][1]).toBe(bot);
            expect(rows[0][2]).toBe("ERROR");
            outputs.push(String(rows[0][4]));
            const channel = sent.filter((row) => row.chat_id === "-100900");
            expect(channel).toHaveLength(1);
            outputs.push(
                String(channel[0].text),
                consoleLog.mock.calls.map((args) => args.join(" ")).join("\n"),
            );
        } else {
            expect(rows).toHaveLength(0);
            if (route === "log-channel") {
                expect(consoleError).toHaveBeenCalledTimes(1);
                outputs.push(consoleError.mock.calls.map((args) => args.join(" ")).join("\n"));
            }
        }
        for (const output of outputs) {
            expect(output).toContain(MASK);
            expect(output).not.toContain("FixturePrefix");
            expect(output).not.toContain("SYNTHETIC");
        }
    });
});
