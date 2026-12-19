/**
 * One Worker, both bots.
 *
 * Routes:
 *   POST /tg/general   Telegram webhook for @YourEmojiBot
 *   POST /tg/coin      Telegram webhook for @YourCoinEmojiBot
 *   POST /publish      Local publisher announcing finished packs
 *   POST /log-test     Authenticated log-channel connectivity check
 *   GET, HEAD /health       Liveness and boolean sink readiness (no secrets)
 */

import { parseAdmins, parseChannels, verifyBearer, verifyWebhook } from "./auth";
import { announce, handleUpdateDetailed, LOG_ECHO } from "./handle";
import { log, normalizeChatId, sendLogChannelDirect } from "./logging";
import { Telegram } from "./telegram";
import { errText } from "./redact";
import { validatePublishRequest } from "./validate";
import type { BotName, Env, TgUpdate } from "./types";

/** Telegram retries any non-2xx, so failures must be deliberate. */
const OK = () => new Response("ok");

function botConfig(env: Env, bot: BotName): { token: string; secret: string } {
    return bot === "general"
        ? { token: env.GENERAL_BOT_TOKEN, secret: env.GENERAL_WEBHOOK_SECRET }
        : { token: env.COIN_BOT_TOKEN, secret: env.COIN_WEBHOOK_SECRET };
}

function isUpdateEnvelope(value: unknown): value is TgUpdate {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const id = (value as Record<string, unknown>).update_id;
    return typeof id === "number" && Number.isSafeInteger(id) && id >= 0;
}

async function onWebhook(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
    bot: BotName,
): Promise<Response> {
    const { token, secret } = botConfig(env, bot);
    if (!(await verifyWebhook(request, secret))) {
        // Keep external webhook-secret mismatches out of D1 and the Telegram channel
        // so internet scanners cannot flood the channel or spend daily D1 writes.
        ctx.waitUntil(
            log(env, {
                bot,
                level: "WARNING",
                event: "unauthorized",
                detail: "webhook secret did not match",
                store: false,
                toChannel: false,
            }),
        );
        return new Response("unauthorized", { status: 401 });
    }
    if (!token) {
        ctx.waitUntil(
            log(env, {
                bot,
                level: "ERROR",
                event: "misconfigured",
                detail: "no bot token bound",
            }),
        );
        return OK();
    }

    let update: unknown;
    try {
        update = await request.json();
    } catch {
        return new Response("bad request", { status: 400 });
    }

    if (!isUpdateEnvelope(update)) {
        return new Response("bad request", { status: 400 });
    }

    const tg = Telegram.forWorker(token, env);
    const admins = parseAdmins(env.ADMIN_USER_IDS);
    try {
        const res = await handleUpdateDetailed(
            tg,
            update,
            admins,
            env.LOG_CHAT_ID,
            parseChannels(env.BOT_ALLOWED_CHANNEL_IDS),
        );
        if (res.outcome !== LOG_ECHO) {
            // Routine webhook handling stays out of D1 to protect daily write quotas,
            // and group denials stay in Workers Logs to leave channel room for alerts.
            const groupDenial =
                res.outcome === "denied:group" || res.outcome === "denied:supergroup";
            ctx.waitUntil(
                log(env, {
                    bot,
                    level: res.level,
                    event: res.event,
                    detail: `update ${update.update_id}: ${res.outcome}`,
                    fields: res.fields,
                    store: false,
                    toChannel: groupDenial ? false : undefined,
                }),
            );
        }
    } catch (error) {
        ctx.waitUntil(
            log(env, {
                bot,
                level: "ERROR",
                event: "webhook",
                detail: `update ${update.update_id}: ${errText(error, env, update.channel_post ? admins : undefined)}`,
                fields: { update_id: update.update_id },
            }),
        );
    }
    return OK();
}

async function onPublish(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!(await verifyBearer(request, env.PUBLISH_SECRET))) {
        return new Response("unauthorized", {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
        });
    }
    let raw: unknown;
    try {
        raw = await request.json();
    } catch {
        return new Response("bad request", { status: 400 });
    }
    const checked = validatePublishRequest(raw);
    if (!checked.ok) {
        return Response.json({ ok: false, error: checked.error }, { status: 400 });
    }
    const body = checked.value;
    const bot: BotName = body.bot ?? "coin";
    const { token } = botConfig(env, bot);
    if (!token) {
        return Response.json({ ok: false, error: `${bot} bot not configured` }, { status: 500 });
    }
    const chat = normalizeChatId(env.PACK_LINKS_CHAT_ID);
    if (!chat) {
        return Response.json({ ok: false, error: "PACK_LINKS_CHAT_ID not set" }, { status: 500 });
    }

    const tg = Telegram.forWorker(token, env);
    try {
        const messageIds = await announce(tg, chat, body);
        const packNames = body.packs.map((p) => p.name).join(", ");
        ctx.waitUntil(
            log(env, {
                bot,
                level: "INFO",
                event: "publish",
                store: true,
                toChannel: true,
                detail: `${body.packs.length} pack(s) in ${messageIds.length} message(s): ${packNames}`,
                fields: {
                    packs: body.packs.length,
                    messages: messageIds.length,
                    style: body.style ?? "cards",
                    pack_names: packNames,
                },
            }),
        );
        return Response.json({ ok: true, message_ids: messageIds });
    } catch (error) {
        const msg = errText(error, env);
        ctx.waitUntil(
            log(env, {
                bot,
                level: "ERROR",
                event: "publish",
                detail: msg,
                fields: { packs: body.packs.length, style: body.style ?? "cards" },
            }),
        );
        return Response.json({ ok: false, error: msg }, { status: 502 });
    }
}

async function onLogTest(request: Request, env: Env): Promise<Response> {
    if (!(await verifyBearer(request, env.PUBLISH_SECRET))) {
        return new Response("unauthorized", {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
        });
    }
    let bot: BotName = "general";
    let note = "Manual connectivity check";
    let text: string;
    try {
        text = await request.text();
    } catch {
        return new Response("bad request", { status: 400 });
    }
    if (text.trim()) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            return new Response("bad request", { status: 400 });
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return Response.json(
                { ok: false, error: "body must be a JSON object" },
                { status: 400 },
            );
        }
        const obj = parsed as Record<string, unknown>;
        if (obj.bot !== undefined) {
            if (obj.bot !== "general" && obj.bot !== "coin") {
                return Response.json(
                    { ok: false, error: "bot must be 'general' or 'coin'" },
                    { status: 400 },
                );
            }
            bot = obj.bot;
        }
        if (obj.note !== undefined) {
            if (typeof obj.note !== "string" || obj.note.length > 200) {
                return Response.json(
                    { ok: false, error: "note must be a string up to 200 chars" },
                    { status: 400 },
                );
            }
            if (obj.note.trim()) {
                note = obj.note.trim();
            }
        }
    }
    if (!normalizeChatId(env.LOG_CHAT_ID)) {
        return Response.json({ ok: false, error: "LOG_CHAT_ID not set" }, { status: 500 });
    }
    const { token } = botConfig(env, bot);
    if (!token) {
        return Response.json({ ok: false, error: `${bot} bot not configured` }, { status: 500 });
    }
    try {
        const messageId = await sendLogChannelDirect(env, {
            bot,
            level: "INFO",
            event: "log_channel.test",
            fields: {
                status: "ok",
                pack_links: Boolean(normalizeChatId(env.PACK_LINKS_CHAT_ID)),
                detail: note,
            },
        });
        return Response.json({ ok: true, bot, message_id: messageId });
    } catch (error) {
        return Response.json({ ok: false, error: errText(error, env) }, { status: 502 });
    }
}

export default {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        const url = new URL(request.url);
        if (url.pathname === "/health") {
            if (request.method !== "GET" && request.method !== "HEAD") {
                return new Response("method not allowed", {
                    status: 405,
                    headers: { Allow: "GET, HEAD" },
                });
            }
            const health = Response.json({
                ok: true,
                log_db: Boolean(env.DB),
                log_channel: Boolean(normalizeChatId(env.LOG_CHAT_ID)),
                pack_links: Boolean(normalizeChatId(env.PACK_LINKS_CHAT_ID)),
            });
            return request.method === "HEAD"
                ? new Response(null, { headers: health.headers })
                : health;
        }
        if (!["/tg/general", "/tg/coin", "/publish", "/log-test"].includes(url.pathname)) {
            return new Response("not found", { status: 404 });
        }
        if (request.method !== "POST") {
            return new Response("method not allowed", { status: 405, headers: { Allow: "POST" } });
        }
        switch (url.pathname) {
            case "/tg/general":
                return onWebhook(request, env, ctx, "general");
            case "/tg/coin":
                return onWebhook(request, env, ctx, "coin");
            case "/publish":
                return onPublish(request, env, ctx);
            case "/log-test":
                return onLogTest(request, env);
            default:
                return new Response("not found", { status: 404 });
        }
    },
};
