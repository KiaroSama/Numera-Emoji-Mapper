//! Shared native announcement route; milestone state is committed only after a successful send.
use crate::{
    config::Config,
    telegram::{Result as ApiResult, Telegram},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Read;
use std::time::Duration;

#[derive(serde::Deserialize)]
struct WorkerAcknowledgment {
    ok: bool,
    message_ids: Vec<u64>,
}

fn worker_acknowledgment(bytes: &[u8]) -> serde_json::Result<WorkerAcknowledgment> {
    struct ObjectVisitor;
    impl<'de> serde::de::Visitor<'de> for ObjectVisitor {
        type Value = WorkerAcknowledgment;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a Worker acknowledgment object")
        }

        fn visit_map<A>(self, map: A) -> Result<Self::Value, A::Error>
        where
            A: serde::de::MapAccess<'de>,
        {
            serde::Deserialize::deserialize(serde::de::value::MapAccessDeserializer::new(map))
        }
    }
    // Decode typed fields from the wire, before Value's arbitrary-precision
    // representation can turn object-shaped identifiers into numbers. Requiring
    // a map also excludes Serde's positional-array form for a struct.
    let mut parser = serde_json::Deserializer::from_slice(bytes);
    let acknowledgment = serde::Deserializer::deserialize_map(&mut parser, ObjectVisitor)?;
    parser.end()?;
    Ok(acknowledgment)
}

pub fn worker(
    config: &Config,
    packs: &[Value],
    bot: &str,
    note: &str,
    style: &str,
    timeout: f64,
) -> Result<(), String> {
    if !timeout.is_finite() || timeout <= 0.0 {
        return Err("Worker timeout must be positive finite seconds".into());
    }
    let timeout = Duration::try_from_secs_f64(timeout)
        .map_err(|_| "Worker timeout is outside supported range")?;
    let url = config.value("WORKER_PUBLISH_URL");
    let secret = config.value("WORKER_PUBLISH_SECRET");
    if url.is_empty() || secret.is_empty() {
        return Err("WORKER_PUBLISH_URL and WORKER_PUBLISH_SECRET must both be set".into());
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| "invalid worker publish URL")?;
    let is_https = parsed.scheme() == "https";
    let is_loopback_http =
        parsed.scheme() == "http" && crate::http_policy::is_numeric_loopback_url(&parsed);
    if (!is_https && !is_loopback_http)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("unsupported worker publish URL".into());
    }
    let hermetic = std::env::var("NUMERA_EMOJI_MAPPER_NO_DOTENV").as_deref() == Ok("1");
    if hermetic && !crate::http_policy::is_numeric_loopback_url(&parsed) {
        return Err("native tests may connect only to numeric loopback hosts".into());
    }
    let client = crate::http_policy::blocking_client(
        timeout,
        Some(Duration::from_secs(15).min(timeout)),
        hermetic,
    )
    .map_err(|_| "cannot initialize worker announcement client")?;
    let mut body = json!({"bot":bot,"packs":packs,"style":style});
    if !note.is_empty() {
        body["note"] = json!(note);
    }
    let response = client
        .post(parsed)
        .header(
            reqwest::header::USER_AGENT,
            concat!("numera-emoji/", env!("CARGO_PKG_VERSION")),
        )
        .bearer_auth(secret)
        .json(&body)
        .send()
        .map_err(|_| "worker announcement transport failed; outcome unknown")?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "worker announce failed (HTTP {})",
            response.status().as_u16()
        ));
    }
    // HTTP success alone cannot authorize a durable sent milestone. Bound the
    // acknowledgment before parsing and never expose upstream response text.
    const MAX_ACK_BYTES: usize = 64 * 1024;
    let mut bytes = Vec::new();
    response
        .take(MAX_ACK_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "worker announcement response could not be read; outcome unknown")?;
    if bytes.len() > MAX_ACK_BYTES {
        return Err(
            "worker announcement response exceeds the acknowledgment limit; outcome unknown".into(),
        );
    }
    let acknowledgment = worker_acknowledgment(&bytes)
        .map_err(|_| "worker announcement response has no valid acknowledgment; outcome unknown")?;
    // Match the Worker's exact integer range. Telegram may return zero for a
    // scheduled message, and a single request can produce several messages.
    let valid_ids = !acknowledgment.message_ids.is_empty()
        && acknowledgment
            .message_ids
            .iter()
            .all(|id| *id <= 9_007_199_254_740_991);
    if !acknowledgment.ok || !valid_ids {
        return Err(
            "worker announcement response has no valid acknowledgment; outcome unknown".into(),
        );
    }
    Ok(())
}

pub fn links_chat_id(config: &Config, owner: u64) -> Result<String, String> {
    let raw = config
        .value("PACK_LINKS_CHAT_ID")
        .trim_matches(crate::emoji_ids::whitespace);
    if raw.is_empty() {
        Ok(owner.to_string())
    } else if raw.starts_with('@') {
        Ok(raw.into())
    } else {
        crate::config_integer::decimal(raw).ok_or_else(|| "invalid PACK_LINKS_CHAT_ID".into())
    }
}

fn chunk_lines(lines: &[String], limit: usize) -> Result<Vec<String>, String> {
    let mut chunks = Vec::new();
    let mut chunk = String::new();
    let mut length = 0;
    for line in lines {
        let units = line.encode_utf16().count();
        if units > limit {
            return Err("announcement line exceeds Telegram's message limit".into());
        }
        if length + 1 + units > limit && !chunk.is_empty() {
            chunks.push(std::mem::take(&mut chunk));
            length = 0;
        }
        if !chunk.is_empty() {
            chunk.push('\n');
            length += 1;
        }
        chunk.push_str(line);
        length += units;
    }
    if !chunk.is_empty() {
        chunks.push(chunk);
    }
    Ok(chunks)
}

#[cfg(test)]
#[test]
fn list_chunks_account_for_surrogate_pairs_and_separators() {
    let line = "🟢".repeat(2048);
    assert_eq!(
        chunk_lines(&[line.clone(), "more".into()], 4096).unwrap(),
        [line, "more".into()]
    );
    assert!(chunk_lines(&["🟢".repeat(2049)], 4096).is_err());
    assert_eq!(
        chunk_lines(&["note".into(), "".into(), "pack".into()], 4096).unwrap(),
        ["note\n\npack"]
    );
}

#[cfg(test)]
#[test]
fn worker_rejects_remote_plaintext_http_url() {
    let env = BTreeMap::from([
        (
            "WORKER_PUBLISH_URL".into(),
            "http://example.invalid/publish".into(),
        ),
        ("WORKER_PUBLISH_SECRET".into(), "fixture-secret".into()),
    ]);
    let config = Config::load_with_environment(std::path::PathBuf::from("."), &env).unwrap();
    let err = worker(&config, &[], "coin", "", "cards", 1.0).unwrap_err();
    assert_eq!(err, "unsupported worker publish URL");
}

pub fn packs(
    config: &Config,
    tg: &Telegram,
    owner: u64,
    packs: &[Value],
    bot: &str,
    note: &str,
    style: &str,
) -> Result<String, String> {
    let url = config.value("WORKER_PUBLISH_URL");
    let secret = config.value("WORKER_PUBLISH_SECRET");
    if !url.is_empty() && !secret.is_empty() {
        worker(config, packs, bot, note, style, 30.0)?;
        return Ok("the worker".into());
    }
    let destination = links_chat_id(config, owner)?;
    let send = |text: String| -> Result<(), String> {
        let data = BTreeMap::from([
            ("chat_id".into(), destination.clone()),
            ("text".into(), text),
            ("disable_web_page_preview".into(), "true".into()),
        ]);
        tg.call(
            "sendMessage",
            &data,
            &[],
            2,
            None::<fn() -> ApiResult<Option<bool>>>,
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    };
    if style == "list" {
        let mut lines = if note.is_empty() {
            vec![]
        } else {
            vec![note.to_owned(), String::new()]
        };
        for pack in packs {
            let name = pack["name"]
                .as_str()
                .ok_or("announcement pack has no name")?;
            let title = pack["title"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(name);
            lines.push(format!("{title}. https://t.me/addemoji/{name}"));
        }
        for chunk in chunk_lines(&lines, 4096)? {
            send(chunk)?;
        }
    } else {
        if !note.is_empty() {
            send(note.into())?;
        }
        for pack in packs {
            let name = pack["name"]
                .as_str()
                .ok_or("announcement pack has no name")?;
            let title = pack["title"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(name);
            send(format!("✅ {title}\nhttps://t.me/addemoji/{name}"))?;
        }
    }
    Ok(destination)
}
