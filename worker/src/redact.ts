/**
 * Strip credentials out of anything on its way to a caller or a log.
 *
 * Every Bot API request URL embeds the token (`/bot<token>/sendMessage`), and a
 * transport failure puts the URL it was attempting into its message. That
 * message travelled out of `Telegram.call`, through the publish handler's
 * catch, into the HTTP 502 body AND into every log sink -- so a caller holding
 * only the publish bearer could be handed the bot token instead.
 *
 * Two independent match sources, because either alone leaves a hole:
 *
 * - the URL shape catches a token this Worker never had in `env` (a different
 *   bot, a stale deployment, a token embedded in an upstream description);
 * - the configured literals catch a secret that appears without the `/bot…/`
 *   shape around it, such as a webhook secret quoted back in an error.
 *
 * Match every source against the original input, then mask overlapping spans
 * together. Replacing one match before finding another can expose a credential
 * fragment even when the longest configured value is processed first.
 */

import type { Env } from "./types";

export const MASK = "[REDACTED]";

/** `…/bot<token>/method` -> `…/bot[REDACTED]/method`, for any token shape. */
const BOT_URL = /\/bot[A-Za-z0-9_:.-]+/g;

/**
 * A bare Telegram bot token: digits, a colon, then the secret.
 *
 * Moved here from `logging.ts` rather than copied, so there is one redactor
 * and not two that drift. Its comment there is worth keeping: an earlier
 * version matched a looser shape and passed every test until one used a real
 * URL.
 */
const BARE_TOKEN = /\d{6,12}:[A-Za-z0-9_-]{30,}/g;

/**
 * The env values that are credentials. Listed explicitly rather than derived
 * by scanning `env`: a binding added later must be considered, not silently
 * assumed harmless, and non-secret values (a chat id, an api base) must not be
 * masked out of messages that need them to be readable.
 * Use credentials with at least eight UTF-16 code units. Shorter values are
 * excluded from literal substring masking because they can match ordinary text.
 */
export function secretsOf(env: Partial<Env> | undefined): Array<string> {
    if (!env) {
        return [];
    }
    const keys: Array<keyof Env> = [
        "GENERAL_BOT_TOKEN",
        "COIN_BOT_TOKEN",
        "GENERAL_WEBHOOK_SECRET",
        "COIN_WEBHOOK_SECRET",
        "PUBLISH_SECRET",
    ];
    return keys.flatMap((k) => {
        const v = env[k];
        return typeof v === "string" && v.length >= 8 ? [v] : [];
    });
}

type Span = { start: number; end: number };

function sensitiveSpans(text: string, secrets: ReadonlyArray<string>): Array<Span> {
    const spans: Array<Span> = [];
    for (const [pattern, prefix] of [
        [BOT_URL, 4],
        [BARE_TOKEN, 0],
    ] as const) {
        const matcher = new RegExp(pattern);
        for (let match = matcher.exec(text); match; match = matcher.exec(text)) {
            // Preserve the public URL prefix unless a configured literal also covers it.
            spans.push({ start: match.index + prefix, end: match.index + match[0].length });
            // A greedy token suffix can contain the numeric prefix of another token.
            matcher.lastIndex = match.index + 1;
        }
    }
    for (const secret of new Set(secrets)) {
        for (
            let start = text.indexOf(secret);
            start !== -1;
            start = text.indexOf(secret, start + 1)
        ) {
            spans.push({ start, end: start + secret.length });
        }
    }
    return spans;
}

function maskSpans(text: string, spans: Array<Span>): string {
    const merged: Array<Span> = [];
    for (const span of spans.sort((a, b) => a.start - b.start || a.end - b.end)) {
        const previous = merged.at(-1);
        if (previous && span.start < previous.end) {
            previous.end = Math.max(previous.end, span.end);
        } else {
            merged.push({ ...span });
        }
    }
    const parts: Array<string> = [];
    let cursor = 0;
    for (const span of merged) {
        parts.push(text.slice(cursor, span.start), MASK);
        cursor = span.end;
    }
    parts.push(text.slice(cursor));
    return parts.join("");
}

/** Redact all original credential matches, including overlapping occurrences. */
export function redact(text: string, env?: Partial<Env>): string {
    const source = String(text ?? "");
    return maskSpans(source, sensitiveSpans(source, secretsOf(env)));
}

/** Mask the visible handle using matches in both the raw and rendered spellings. */
export function redactHandle(
    raw: string,
    bare: string,
    bareStart: number,
    env?: Partial<Env>,
): string {
    const secrets = secretsOf(env);
    const spans = sensitiveSpans(raw, secrets).map(({ start, end }) => ({
        start: Math.max(0, start - bareStart),
        end: Math.min(bare.length, end - bareStart),
    }));
    for (const { start, end } of sensitiveSpans(`@${bare}`, secrets)) {
        spans.push({ start: Math.max(0, start - 1), end: end - 1 });
    }
    return `@${maskSpans(
        bare,
        spans.filter(({ start, end }) => start < end),
    )}`;
}

/** Match raw and whitespace-folded names before masking, trimming or clipping either view. */
export function redactDisplayName(text: string, env?: Partial<Env>): string {
    const source = String(text ?? "");
    const secrets = secretsOf(env);
    const spans = sensitiveSpans(source, secrets);
    const offsets: Array<{ after: number; removed: number }> = [];
    let removed = 0;
    const normalized = source.replaceAll(/[\r\n\t]+/g, (match: string, start: number) => {
        const after = start - removed + 1;
        removed += match.length - 1;
        if (match.length > 1) {
            offsets.push({ after, removed });
        }
        return " ";
    });
    const sourceOffset = (position: number): number => {
        let low = 0;
        let high = offsets.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (offsets[middle].after <= position) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        return position + (low > 0 ? offsets[low - 1].removed : 0);
    };
    if (normalized !== source) {
        for (const span of sensitiveSpans(normalized, secrets)) {
            spans.push({ start: sourceOffset(span.start), end: sourceOffset(span.end) });
        }
    }
    return maskSpans(source, spans)
        .replaceAll(/[\r\n\t]+/g, " ")
        .trim();
}

/**
 * A message from an unknown throwable, redacted, with its cause chain flattened.
 *
 * `String(err)` on an Error hides a `cause`, and `JSON.stringify` of an Error
 * yields `{}` -- so an unsanitised cause is both invisible here and liable to
 * surface wherever something serialises it more thoroughly. Walking the chain
 * makes what we are redacting explicit, and the depth bound keeps a cyclic
 * cause from spinning.
 */
export function errText(
    err: unknown,
    env?: Partial<Env>,
    recipientIds?: ReadonlySet<number>,
): string {
    const parts: Array<string> = [];
    let cur: unknown = err;
    for (let depth = 0; cur !== undefined && cur !== null && depth < 5; depth++) {
        const message = cur instanceof Error ? cur.message : String(cur);
        // Upstream causes can quote a recipient ID. Keep the outer delivery counts intact.
        parts.push(
            depth > 0 && recipientIds
                ? redact(message, env).replaceAll(/\d+/g, (id) =>
                      recipientIds.has(Number(id)) ? MASK : id,
                  )
                : message,
        );
        cur = cur instanceof Error ? (cur as Error & { cause?: unknown }).cause : undefined;
    }
    return redact(parts.join(": "), env);
}
