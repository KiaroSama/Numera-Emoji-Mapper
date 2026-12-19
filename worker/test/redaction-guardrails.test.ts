import { expect, it } from "vitest";
import { redact, redactDisplayName, secretsOf } from "../src/redact";
import { Telegram } from "../src/telegram";
import type { Env } from "../src/types";

const bindingKinds = {
    GENERAL_BOT_TOKEN: "secret",
    COIN_BOT_TOKEN: "secret",
    GENERAL_WEBHOOK_SECRET: "secret",
    COIN_WEBHOOK_SECRET: "secret",
    PUBLISH_SECRET: "secret",
    ADMIN_USER_IDS: "public",
    BOT_ALLOWED_CHANNEL_IDS: "public",
    PACK_LINKS_CHAT_ID: "public",
    LOG_CHAT_ID: "public",
    DB: "public",
    TELEGRAM_API_BASE: "public",
} satisfies Record<keyof Env, "secret" | "public">;

it("redacts exactly the bindings classified as credentials", () => {
    const entries = Object.entries(bindingKinds);
    const probe = Object.fromEntries(entries.map(([key]) => [key, `fixture:${key}`]));
    const expected = entries.filter(([, kind]) => kind === "secret").map(([key]) => probe[key]);
    expect(secretsOf(probe).sort()).toEqual(expected.sort());
});

it("constructs Telegram clients through the context factory in Worker source", async () => {
    // Worker typechecking has no Node declarations; this inspection only runs in Vitest.
    const fsModule = "node:fs";
    const fs: {
        readdirSync(path: URL): Array<string>;
        readFileSync(path: URL, encoding: "utf8"): string;
    } = await import(fsModule);
    const src = new URL("../src/", (import.meta as ImportMeta & { url: string }).url);
    const files = fs.readdirSync(src).filter((file) => file.endsWith(".ts"));
    expect(files).toContain("telegram.ts");
    expect(files).toContain("index.ts");
    expect(files).toContain("logging.ts");
    const direct: Array<string> = [];
    for (const file of files) {
        if (file === "telegram.ts") {
            continue;
        }
        const source = fs.readFileSync(new URL(file, src), "utf8");
        for (const match of source.matchAll(/\bnew\s+Telegram\s*\(/g)) {
            direct.push(`${file}:${source.slice(0, match.index).split("\n").length}`);
        }
    }
    expect(direct).toEqual([]);
});

it("passes the API base, full redaction context, and optional fetch to the Worker client", async () => {
    const env: Env = {
        GENERAL_BOT_TOKEN: "fixture-general-token",
        COIN_BOT_TOKEN: "fixture-coin-token",
        GENERAL_WEBHOOK_SECRET: "fixture-general-hook",
        COIN_WEBHOOK_SECRET: "fixture-coin-hook",
        PUBLISH_SECRET: "FixtureAlphaBeta",
        ADMIN_USER_IDS: "42",
        PACK_LINKS_CHAT_ID: "-100901",
        TELEGRAM_API_BASE: "https://telegram.invalid",
    };
    env.GENERAL_WEBHOOK_SECRET = "AlphaBetaSuffix";
    const urls: Array<string> = [];
    const fetchImpl: typeof fetch = async (input) => {
        urls.push(String(input));
        return Response.json({ ok: false, error_code: 400, description: "FixtureAlphaBetaSuffix" });
    };
    await expect(
        Telegram.forWorker(env.GENERAL_BOT_TOKEN, env, fetchImpl).sendMessage(42, "fixture"),
    ).rejects.toMatchObject({ description: "[REDACTED]", code: 400 });
    expect(urls).toEqual([`${env.TELEGRAM_API_BASE}/bot${env.GENERAL_BOT_TOKEN}/sendMessage`]);
});

const isControlSpace = (unit: string) => unit === "\r" || unit === "\n" || unit === "\t";
const isDigit = (unit: string) => unit >= "0" && unit <= "9";
const isTokenUnit = (unit: string) =>
    isDigit(unit) ||
    (unit >= "a" && unit <= "z") ||
    (unit >= "A" && unit <= "Z") ||
    unit === "_" ||
    unit === "-";

function foldedView(text: string) {
    const starts: Array<number> = [];
    const ends: Array<number> = [];
    const units: Array<string> = [];
    for (let start = 0; start < text.length;) {
        let end = start + 1;
        const whitespace = isControlSpace(text[start]);
        while (whitespace && end < text.length && isControlSpace(text[end])) {
            end++;
        }
        starts.push(start);
        ends.push(end);
        units.push(whitespace ? " " : text[start]);
        start = end;
    }
    return { text: units.join(""), starts, ends };
}

function reference(text: string, secrets: ReadonlyArray<string>, fold: boolean): string {
    const masked = new Array<boolean>(text.length).fill(false);
    const joined = new Array<boolean>(text.length).fill(false);
    const project = (
        view: string,
        startOf: (i: number) => number,
        endOf: (i: number) => number,
    ) => {
        const mark = (first: number, last: number) => {
            const start = startOf(first);
            const end = endOf(last - 1);
            for (let i = start; i < end; i++) {
                masked[i] = true;
                if (i > start) {
                    joined[i] = true;
                }
            }
        };
        for (let i = 0; i < view.length; i++) {
            for (const secret of secrets) {
                if (secret.length >= 8 && view.slice(i, i + secret.length) === secret) {
                    mark(i, i + secret.length);
                }
            }
            if (view.slice(i, i + 4) === "/bot") {
                let j = i + 4;
                while (
                    j < view.length &&
                    (isTokenUnit(view[j]) || view[j] === ":" || view[j] === ".")
                ) {
                    j++;
                }
                if (j > i + 4) {
                    mark(i + 4, j);
                }
            }
            let colon = i;
            while (colon < view.length && isDigit(view[colon])) {
                colon++;
            }
            if (colon - i < 6 || colon - i > 12 || view[colon] !== ":") {
                continue;
            }
            let end = colon + 1;
            while (end < view.length && isTokenUnit(view[end])) {
                end++;
            }
            if (end - colon > 30) {
                mark(i, end);
            }
        }
    };
    project(
        text,
        (i) => i,
        (i) => i + 1,
    );
    if (fold) {
        const view = foldedView(text);
        project(
            view.text,
            (i) => view.starts[i],
            (i) => view.ends[i],
        );
    }
    // A shared boundary is joined only if one match actually crosses it.
    let result = "";
    for (let i = 0; i < text.length; i++) {
        if (!masked[i]) {
            result += text[i];
        } else if (!joined[i]) {
            result += "[REDACTED]";
        }
    }
    return fold ? foldedView(result).text.trim() : result;
}

it("matches an independent span-union oracle on 256 bounded fixed-seed cases", () => {
    let seed = 0xf1_20_39_1d;
    const next = (limit: number) => {
        seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
        return (seed >>> 8) % limit;
    };
    const token = "123456789:" + "Ab_0-".repeat(6);
    const other = "987654321:" + "zx9_0".repeat(6);
    const spaces = ["\t", "\r\n", "\n\t\r", " "];
    const pickSpace = () => spaces[next(spaces.length)];
    const samples = [
        () => ({
            body: `Fixture${pickSpace()}Alpha${pickSpace()}BetaSuffix`,
            secrets: ["Fixture Alpha Beta", "BetaSuffix"],
        }),
        () => ({
            body: "FixtureSecretAFixtureSecretB",
            secrets: ["FixtureSecretA", "FixtureSecretB"],
        }),
        () => ({
            body: token + other + (next(2) ? token : ""),
            secrets: ["0-987654321:", "Ab_0-Ab_0-"],
        }),
        () => ({
            body: "/botFixtureToken/SharedLiteralTail",
            secrets: ["FixtureToken/SharedLiteralTail", "otFixtureToken"],
        }),
        () => ({ body: "abc".repeat(3 + next(14)), secrets: ["abcabcabc", "abcabcabc"] }),
        () => ({
            body: `${pickSpace()}😀ZebraSuffixPre🦊${pickSpace()}`,
            secrets: ["😀ZebraSuffix", "SuffixPre🦊"],
        }),
        () => ({
            body: `prefix ${"0".repeat(1 + next(16))}:${"A".repeat(24 + next(20))}`,
            secrets: ["prefix", ""],
        }),
        () => ({ body: next(2) ? pickSpace() : "", secrets: ["", "short"] }),
    ];
    for (let i = 0; i < 256; i++) {
        const { body, secrets } = samples[i % samples.length]();
        const text =
            i % 8 === 7
                ? body
                : `${pickSpace()}${next(2) ? "😀 " : ""}${body}${pickSpace()}${next(2) ? "🦊" : ""}`;
        const view = next(2) ? text : foldedView(text).text;
        const start = next(view.length + 1);
        const extra = view.slice(start, start + 8 + next(15));
        const env = {
            GENERAL_BOT_TOKEN: secrets[0],
            PUBLISH_SECRET: secrets[1],
            COIN_WEBHOOK_SECRET: extra,
        };
        expect(text.length, `case ${i}`).toBeLessThanOrEqual(160);
        expect(redact(text, env), `raw case ${i}`).toBe(
            reference(text, [...secrets, extra], false),
        );
        expect(redactDisplayName(text, env), `name case ${i}`).toBe(
            reference(text, [...secrets, extra], true),
        );
    }
}, 2000);
