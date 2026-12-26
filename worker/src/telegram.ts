/**
 * The slice of the Bot API this Worker needs.
 *
 * The native runtime creates and adds to sticker sets. It verifies ambiguous
 * uploads before retrying to avoid duplicates. This Worker reads updates and
 * sends messages; it never changes a pack.
 */

import { redact } from "./redact";
import type { Env } from "./types";

const DEFAULT_API = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Telegram rejects a sendMessage over this many characters -- counted AFTER
 * entity parsing, so `&amp;` is one character and `<b>x</b>` is one, not five
 * and eight. It lives here with the rest of the Bot API's facts because both
 * the renderer and the /publish validator have to agree on it.
 */
export const TEXT_LIMIT = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTgSentMessage(value: unknown): value is TgSentMessage {
    return (
        isRecord(value) &&
        typeof value.message_id === "number" &&
        Number.isSafeInteger(value.message_id) &&
        value.message_id >= 0 &&
        isRecord(value.chat) &&
        Number.isSafeInteger(value.chat.id)
    );
}

export class BotApiError extends Error {
    constructor(
        readonly method: string,
        readonly description: string,
        readonly code?: number,
    ) {
        // The token is never part of the message: this string ends up in logs.
        super(`${method} failed (${code ?? "?"}): ${description}`);
        this.name = "BotApiError";
    }
}

export class Telegram {
    constructor(
        private readonly token: string,
        private readonly apiBase = DEFAULT_API,
        private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
        private readonly redactionEnv?: Partial<Env>,
        private readonly fetchImpl?: typeof fetch,
    ) {}

    static forWorker(token: string, env: Env, fetchImpl?: typeof fetch): Telegram {
        return new Telegram(token, env.TELEGRAM_API_BASE, undefined, env, fetchImpl);
    }

    /**
     * POST one Bot API method.
     *
     * NOT retried. Every call this Worker makes is a sendMessage, which is not
     * idempotent and carries no dedup key, so a timeout after Telegram accepted
     * the message is indistinguishable from one before it -- retrying turns a
     * blip into two identical posts in the channel.
     */
    async call<T = unknown>(method: string, payload: Record<string, unknown>): Promise<T> {
        let res: Response | undefined;
        let signal: AbortSignal | undefined;
        let body: unknown;
        try {
            if (
                this.timeoutMs > 0 &&
                typeof AbortSignal !== "undefined" &&
                typeof AbortSignal?.timeout === "function"
            ) {
                signal = AbortSignal.timeout(this.timeoutMs);
            }
            const request = this.fetchImpl ?? fetch;
            res = await request(`${this.apiBase}/bot${this.token}/${method}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
                signal,
            });
            body = await res.json();
        } catch (error) {
            if (res && !signal?.aborted) {
                throw new BotApiError(method, `non-JSON response (HTTP ${res.status})`, res.status);
            }
            // The request URL carries the token. Drop the raw cause and redact the message.
            const failure: unknown = signal?.aborted ? signal.reason : error;
            throw new BotApiError(
                method,
                `transport failure: ${redact(
                    String(failure instanceof Error ? failure.message : failure),
                    this.redactionEnv,
                )}`,
                0,
            );
        }
        if (!isRecord(body) || typeof body.ok !== "boolean" || (body.ok && !("result" in body))) {
            throw new BotApiError(method, `invalid response (HTTP ${res.status})`, res.status);
        }
        if (!res.ok || !body.ok) {
            // Telegram's own description is upstream text: redacted too, because it
            // can quote back something we sent it.
            const description =
                typeof body.description === "string" ? body.description : `HTTP ${res.status}`;
            const code =
                typeof body.error_code === "number" && Number.isSafeInteger(body.error_code)
                    ? body.error_code
                    : res.status;
            throw new BotApiError(method, redact(description, this.redactionEnv), code);
        }
        return body.result as T;
    }

    /**
     * Resolve custom-emoji ids to their stickers.
     *
     * The reverse lookup needs this rather than rendering an id straight into a
     * <tg-emoji> tag: Telegram falls back to the placeholder glyph for an id
     * that does not exist, so a typo would come back looking exactly like a
     * success. It also yields each sticker's own emoji, which is a far better
     * fallback than a fixed star wherever the tag cannot render -- notification
     * previews, copied-out text, older clients.
     *
     * Telegram caps one call at 200 ids; callers chunk.
     */
    async getCustomEmojiStickers(ids: Array<string>): Promise<Array<TgCustomEmojiSticker>> {
        const result = await this.call("getCustomEmojiStickers", { custom_emoji_ids: ids });
        if (
            !Array.isArray(result) ||
            !result.every(
                (sticker) =>
                    isRecord(sticker) &&
                    typeof sticker.custom_emoji_id === "string" &&
                    (sticker.emoji === undefined || typeof sticker.emoji === "string"),
            )
        ) {
            throw new BotApiError(
                "getCustomEmojiStickers",
                "invalid getCustomEmojiStickers result",
            );
        }
        return result as Array<TgCustomEmojiSticker>;
    }

    async sendMessage(
        chatId: number | string,
        text: string,
        opts: Record<string, unknown> = {},
    ): Promise<TgSentMessage> {
        const result = await this.call("sendMessage", {
            chat_id: chatId,
            text,
            // Long id lists are the point of this bot; a link preview per message
            // would bury them.
            disable_web_page_preview: true,
            ...opts,
        });
        // A TypeScript cast cannot prove a message was sent. An absent identifier
        // used to become null in /publish's successful message_ids response.
        // Zero remains valid for messages Telegram has scheduled for delivery.
        if (!isTgSentMessage(result)) {
            throw new BotApiError("sendMessage", "invalid sendMessage result");
        }
        return result;
    }
}

export interface TgCustomEmojiSticker {
    custom_emoji_id: string;
    emoji?: string;
}

export interface TgSentMessage {
    message_id: number;
    chat: { id: number };
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
};

/** Escape text before it goes into a parse_mode=HTML message. */
export function escapeHtml(s: string): string {
    let out = "";
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        out += HTML_ESCAPES[ch] ?? ch;
    }
    return out;
}
