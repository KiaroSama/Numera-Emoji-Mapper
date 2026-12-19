/**
 * Request authentication and bot allowlists.
 *
 * Two separate gates:
 *   - `verifyWebhook` proves a request came from Telegram.
 *   - `isAdmin` decides whether the sender behind an update gets a reply.
 *
 * Both fail closed. An unset or malformed allowlist means nobody, never
 * everybody, so a configuration typo cannot expose a private bot.
 */

import { normalizeChatId } from "./logging";

/** Compare fixed-length digests so equality does not branch on the secret length. */
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
    const encoder = new TextEncoder();
    const [ab, bb] = await Promise.all([
        crypto.subtle.digest("SHA-256", encoder.encode(a)),
        crypto.subtle.digest("SHA-256", encoder.encode(b)),
    ]);
    if (typeof crypto.subtle.timingSafeEqual === "function") {
        return crypto.subtle.timingSafeEqual(ab, bb);
    }
    // Node's Web Crypto in the unit harness lacks the Workers extension.
    const left = new Uint8Array(ab),
        right = new Uint8Array(bb);
    let diff = 0;
    for (let i = 0; i < left.length; i++) {
        diff |= left[i] ^ right[i];
    }
    return diff === 0;
}

/** True when the request carries the secret Telegram sends on webhook delivery. */
export async function verifyWebhook(
    request: Request,
    expected: string | undefined,
): Promise<boolean> {
    if (!expected) {
        return false;
    }
    const got = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    return got !== null && timingSafeEqual(got, expected);
}

/** Bearer check for the local publisher and diagnostic endpoints. */
export async function verifyBearer(
    request: Request,
    expected: string | undefined,
): Promise<boolean> {
    if (!expected) {
        return false;
    }
    const header = request.headers.get("Authorization") ?? "";
    const prefix = /^Bearer +/i.exec(header);
    return prefix !== null && timingSafeEqual(header.slice(prefix[0].length), expected);
}

/**
 * Parse the admin allowlist (`ADMIN_USER_IDS`).
 * Accepts commas or semicolons, ignores blanks, and keeps plain positive integers.
 */
export function parseAdmins(raw: string | undefined): Set<number> {
    const out = new Set<number>();
    for (const part of (raw ?? "").replaceAll(";", ",").split(",")) {
        const t = part.trim();
        if (!t) {
            continue;
        }
        if (!/^\d+$/.test(t)) {
            continue;
        }
        const n = Number(t);
        if (Number.isSafeInteger(n) && n > 0) {
            out.add(n);
        }
    }
    return out;
}

/**
 * Parse the channel allowlist (`BOT_ALLOWED_CHANNEL_IDS`).
 * Accepts `-100...` IDs and bare positive channel IDs (normalized to `-100...`),
 * keeping them as strings so long IDs never lose precision. Unset or malformed
 * values resolve to an empty set.
 */
export function parseChannels(raw: string | undefined): Set<string> {
    const out = new Set<string>();
    for (const part of (raw ?? "").replaceAll(";", ",").split(",")) {
        const t = part.trim();
        if (!t || t.startsWith("@")) {
            continue;
        }
        const normalized = normalizeChatId(t);
        if (normalized) {
            out.add(normalized);
        }
    }
    return out;
}

export function isAdmin(userId: number | undefined, admins: Set<number>): boolean {
    return userId !== undefined && admins.has(userId);
}
