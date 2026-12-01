use super::{Environment, Selection, Settings, WebhookOptions};
use crate::telegram::{BotReplyError, Telegram};
use std::{path::Path, time::Duration};

fn validate_base(value: Option<&str>) -> Result<&str, String> {
    let base = value
        .filter(|s| !s.is_empty())
        .ok_or("--base-url is required")?;
    let invalid = "--base-url must be an https:// URL without credentials, query, or fragment";
    let url = reqwest::Url::parse(base).map_err(|_| invalid)?;
    let authority = base
        .strip_prefix("https://")
        .unwrap_or("")
        .split('/')
        .next()
        .unwrap_or("");
    if authority.is_empty()
        || authority.contains('@')
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || base
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return Err(invalid.into());
    }
    Ok(base.trim_end_matches('/'))
}

fn bot_call(
    client: &reqwest::blocking::Client,
    settings: &Settings,
    env: &Environment,
    token: &str,
    method: &str,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let request = Telegram::request(client, &settings.telegram_base, token, method).json(&body);
    let (status, value) = Telegram::read_reply(request, 1024 * 1024).map_err(|error| {
        let description = match error {
            BotReplyError::Send(_) => "Bot API transport failed",
            BotReplyError::Read(_) => "cannot read Bot API response",
            BotReplyError::Oversize => "Bot API response exceeded limit",
            BotReplyError::Json(_) => "malformed Bot API response",
        };
        format!("{method}: {description}")
    })?;
    if !status.is_success() || value.get("ok").and_then(serde_json::Value::as_bool) != Some(true) {
        let description = value
            .get("description")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("request rejected");
        return Err(crate::logging::redact(
            &format!("{method}: {description}"),
            &env.sensitive(),
        ));
    }
    value
        .get("result")
        .cloned()
        .ok_or_else(|| format!("{method}: missing Bot API result"))
}
fn bot_client() -> Result<reqwest::blocking::Client, String> {
    crate::http_policy::blocking_client(
        Duration::from_secs(30),
        Some(Duration::from_secs(15)),
        false,
    )
    .map_err(|_| "cannot initialize Bot API transport".into())
}

pub(super) fn sync_commands(
    root: &Path,
    env_file: Option<&Path>,
    settings: &Settings,
    report: &mut impl FnMut(&str),
) -> Result<u8, String> {
    use serde_json::json;
    let env = Environment::load(root, env_file)?;
    let coin = env.get("TELEGRAM_BOT_TOKEN");
    let bots = [
        ("general", env.get("GENERAL_BOT_TOKEN")),
        (
            "coin",
            if coin.is_empty() {
                env.get("COIN_BOT_TOKEN")
            } else {
                coin
            },
        ),
    ];
    if bots.iter().all(|(_, token)| token.is_empty()) {
        return Err("no bot tokens in environment; no commands were synced".into());
    }
    let client = bot_client()?;
    let body = json!({"commands":[
        {"command":"start","description":"Start bot"},
        {"command":"help","description":"Show usage help"},
        {"command":"menu","description":"Show quick actions"}
    ]});
    for (role, token) in bots {
        if token.is_empty() {
            report(&format!("  {role}: no token in environment - skipped"));
            continue;
        }
        let result = bot_call(
            &client,
            settings,
            &env,
            token,
            "setMyCommands",
            body.clone(),
        )
        .map_err(|error| format!("{role}: {error}"))?;
        if result != json!(true) {
            return Err(format!(
                "{role}: setMyCommands returned a malformed success result"
            ));
        }
        report(&format!("  {role}: command menu synced"));
    }
    Ok(0)
}

pub(super) fn webhooks(
    root: &Path,
    options: WebhookOptions,
    settings: &Settings,
    report: &mut impl FnMut(&str),
) -> Result<u8, String> {
    use serde_json::{Value, json};
    let base = if options.status || options.delete {
        None
    } else {
        Some(validate_base(options.base_url.as_deref())?)
    };
    let env = Environment::load(root, options.env_file.as_deref())?;
    let client = bot_client()?;
    for (role, token_key, secret_key) in [
        ("general", "GENERAL_BOT_TOKEN", "GENERAL_WEBHOOK_SECRET"),
        ("coin", "TELEGRAM_BOT_TOKEN", "COIN_WEBHOOK_SECRET"),
    ] {
        if matches!(
            (options.selection, role),
            (Selection::General, "coin") | (Selection::Coin, "general")
        ) {
            continue;
        }
        let token = env.get(token_key);
        if token.is_empty() {
            report(&format!("  {role}: no token in environment - skipped"));
            continue;
        }
        let info = bot_call(&client, settings, &env, token, "getWebhookInfo", json!({}))?;
        let current = info
            .as_object()
            .and_then(|v| v.get("url"))
            .and_then(Value::as_str)
            .ok_or("getWebhookInfo: malformed webhook metadata")?;
        if options.status {
            let pending = info
                .get("pending_update_count")
                .and_then(Value::as_u64)
                .map(|count| count.to_string())
                .unwrap_or_else(|| "?".into());
            let error = info
                .get("last_error_message")
                .and_then(Value::as_str)
                .unwrap_or("");
            report(&crate::logging::redact(
                &format!(
                    "  {role}: {} | pending {pending} | last error: {error}",
                    if current.is_empty() {
                        "(none - polling)"
                    } else {
                        current
                    }
                ),
                &env.sensitive(),
            ));
            continue;
        }
        if options.delete {
            if bot_call(&client, settings, &env, token, "deleteWebhook", json!({}))? != json!(true)
            {
                return Err("deleteWebhook: malformed success result".into());
            }
            report(&format!(
                "  {role}: webhook deleted; the native bot can poll this token again"
            ));
            continue;
        }
        let base = base.ok_or("--base-url is required")?;
        let secret = env.get(secret_key);
        if secret.is_empty() {
            return Err(format!("{role}: no webhook secret; run secrets first"));
        }
        let target = format!("{base}/tg/{role}");
        if !current.is_empty() && current != target && !options.force {
            report(&format!(
                "  {role}: existing different webhook - refusing replacement; rerun with --force"
            ));
            continue;
        }
        let result = bot_call(
            &client,
            settings,
            &env,
            token,
            "setWebhook",
            json!({"url":target,"secret_token":secret,"allowed_updates":["message","edited_message","channel_post"],"drop_pending_updates":false}),
        )?;
        if result != json!(true) {
            return Err("setWebhook: malformed success result".into());
        }
        report(&format!("  {role}: webhook registered"));
        if current.is_empty() {
            report("      note: the native poller can no longer poll this token");
        }
    }
    Ok(0)
}
