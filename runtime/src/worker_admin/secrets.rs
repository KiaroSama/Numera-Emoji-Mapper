use super::{Environment, Settings};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{PipeWriter, Write},
    path::Path,
    process::{Command, Stdio},
};

const MAX_ADMIN: u64 = 9_007_199_254_740_991;
pub(super) struct Secret {
    pub(super) name: &'static str,
    env_key: &'static str,
    pub(super) value: String,
    pub(super) source: String,
    pub(super) generated: bool,
}
fn canonical_admin(raw: &str) -> Option<String> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let significant = raw.trim_start_matches('0');
    if significant.is_empty() {
        return None;
    }
    let number = significant.parse::<u64>().ok()?;
    if number == 0 || number > MAX_ADMIN {
        return None;
    }
    Some(number.to_string())
}
fn admin_ids(env: &Environment) -> (String, String, usize, usize) {
    let explicit = !env.get("ADMIN_USER_IDS").is_empty();
    let split = |value: &str| {
        value
            .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let raws = if explicit {
        split(env.get("ADMIN_USER_IDS"))
    } else {
        std::iter::once(env.get("PACK_OWNER_USER_ID").to_owned())
            .chain(split(env.get("BOT_ALLOWED_USER_IDS")))
            .collect()
    };
    let mut ids = vec![];
    let mut seen = BTreeSet::new();
    let mut rejected = 0;
    for raw in raws {
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        match canonical_admin(raw) {
            Some(id) => {
                if seen.insert(id.clone()) {
                    ids.push(id);
                }
            }
            None => rejected += 1,
        }
    }
    let source = if explicit {
        "ADMIN_USER_IDS (explicit)"
    } else {
        "PACK_OWNER_USER_ID + BOT_ALLOWED_USER_IDS"
    };
    let count = ids.len();
    (
        ids.join(","),
        format!("{source} ({count} id(s))"),
        count,
        rejected,
    )
}
fn diagnostic_key_label(name: &str) -> &'static str {
    match name {
        "GENERAL_BOT_TOKEN" => "GENERAL_BOT_TOKEN",
        "COIN_BOT_TOKEN" => "COIN_BOT_TOKEN",
        "PACK_LINKS_CHAT_ID" => "PACK_LINKS_CHAT_ID",
        "LOG_CHAT_ID" => "LOG_CHAT_ID",
        "ADMIN_USER_IDS" => "ADMIN_USER_IDS",
        "PUBLISH_SECRET" => "PUBLISH_SECRET",
        "GENERAL_WEBHOOK_SECRET" => "GENERAL_WEBHOOK_SECRET",
        "COIN_WEBHOOK_SECRET" => "COIN_WEBHOOK_SECRET",
        "BOT_ALLOWED_CHANNEL_IDS" => "BOT_ALLOWED_CHANNEL_IDS",
        _ => "[redacted]",
    }
}
pub(super) fn secret_plan(
    env: &Environment,
    report: &mut impl FnMut(&str),
) -> Result<Vec<Secret>, String> {
    let (admins, admin_source, _, rejected) = admin_ids(env);
    if rejected > 0 {
        report(&format!(
            "WARNING: {rejected} admin id(s) are not positive safe ASCII decimal integers and were dropped."
        ));
    }
    let mut plan = vec![];
    for (name, key, source, generate) in [
        (
            "GENERAL_BOT_TOKEN",
            "GENERAL_BOT_TOKEN",
            "GENERAL_BOT_TOKEN",
            false,
        ),
        (
            "COIN_BOT_TOKEN",
            "TELEGRAM_BOT_TOKEN",
            "TELEGRAM_BOT_TOKEN (the coin bot)",
            false,
        ),
        (
            "PACK_LINKS_CHAT_ID",
            "PACK_LINKS_CHAT_ID",
            "PACK_LINKS_CHAT_ID",
            false,
        ),
        ("LOG_CHAT_ID", "LOG_CHAT_ID", "LOG_CHAT_ID", false),
        ("ADMIN_USER_IDS", "ADMIN_USER_IDS", "", false),
        (
            "PUBLISH_SECRET",
            "WORKER_PUBLISH_SECRET",
            "WORKER_PUBLISH_SECRET",
            true,
        ),
        (
            "GENERAL_WEBHOOK_SECRET",
            "GENERAL_WEBHOOK_SECRET",
            ".env",
            true,
        ),
        ("COIN_WEBHOOK_SECRET", "COIN_WEBHOOK_SECRET", ".env", true),
    ] {
        let value = if name == "ADMIN_USER_IDS" {
            admins.clone()
        } else {
            env.get(key).to_owned()
        };
        plan.push(Secret {
            name,
            env_key: key,
            value,
            source: if name == "ADMIN_USER_IDS" {
                admin_source.clone()
            } else {
                source.into()
            },
            generated: generate,
        });
    }
    let missing = plan
        .iter()
        .filter(|s| s.value.is_empty() && !s.generated)
        .map(|s| diagnostic_key_label(s.name))
        .collect::<Vec<_>>();
    if !missing.is_empty() {
        return Err(format!(
            "cannot continue - no value for: {}",
            missing.join(", ")
        ));
    }
    for secret in &mut plan {
        if secret.value.is_empty() && secret.generated {
            let mut bytes = [0_u8; 32];
            getrandom::fill(&mut bytes)
                .map_err(|_| "cannot generate Worker secrets from OS randomness")?;
            secret.value = URL_SAFE_NO_PAD.encode(bytes);
            secret.source = "generated (32 random bytes)".into();
        } else {
            secret.generated = false;
        }
    }
    let allowed_channels = env.get("BOT_ALLOWED_CHANNEL_IDS").trim().to_owned();
    if !allowed_channels.is_empty() {
        plan.push(Secret {
            name: "BOT_ALLOWED_CHANNEL_IDS",
            env_key: "BOT_ALLOWED_CHANNEL_IDS",
            value: allowed_channels,
            source: "BOT_ALLOWED_CHANNEL_IDS".into(),
            generated: false,
        });
    }
    Ok(plan)
}

// No captured streams and no named input file: Wrangler may echo credentials on either stream.
pub(super) fn owned_status(
    root: &Path,
    mut command: Command,
    input: Option<(PipeWriter, &[u8])>,
    settings: &Settings,
) -> Result<bool, String> {
    use crate::{process_owner::OwnedProcess, tooling_process};
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "cannot initialize Worker child ownership")?;
    let directory = tooling_process::workspace(root)?;
    let owner_directory = directory.join("owner");
    if std::fs::create_dir(&owner_directory).is_err() {
        tooling_process::clean_unspawned(&directory)?;
        return Err("cannot initialize Worker child workspace".into());
    }
    command
        .env_clear()
        .envs(&settings.environment)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut owner = match OwnedProcess::spawn_session(&mut command, owner_directory) {
        Ok(owner) => owner,
        Err(_) => {
            drop(command);
            tooling_process::clean_unspawned(&directory)?;
            return Err(
                "cannot start owned Worker prerequisite process; check local installation".into(),
            );
        }
    };
    drop(command);
    std::thread::scope(|scope| {
        // Keep the deadline active even when a child stops reading its pipe.
        let writer = input.map(|(mut pipe, bytes)| {
            std::thread::Builder::new().spawn_scoped(scope, move || {
                pipe.write_all(bytes).and_then(|_| pipe.write_all(b"\n"))
            })
        });
        let status = runtime.block_on(owner.wait(settings.wall, settings.idle));
        owner.finish().map_err(
            |_| "Worker child cleanup could not be verified; ownership workspace retained",
        )?;
        tooling_process::clean_unspawned(&directory)?;
        let success = status
            .map_err(|_| "Worker child exceeded its execution bounds")?
            .success();
        if let Some(writer) = writer {
            let written = writer.ok().and_then(|handle| handle.join().ok());
            if success && !matches!(written, Some(Ok(()))) {
                return Err("could not pipe Worker secret to Wrangler".into());
            }
        }
        Ok(success)
    })
}
pub(super) fn put_secret(root: &Path, secret: &Secret, settings: &Settings) -> Result<(), String> {
    let script = root.join("worker/node_modules/wrangler/bin/wrangler.js");
    if !script.is_file() {
        return Err("local Wrangler is missing; install the Worker dependencies first".into());
    }
    let (reader, writer) = std::io::pipe().map_err(|_| "cannot create Worker secret pipe")?;
    let mut command = Command::new("node");
    command
        .current_dir(root.join("worker"))
        .arg(script)
        .args(["secret", "put", secret.name])
        .stdin(Stdio::from(reader));
    // Override inherited flags after env_clear in owned_status through a private copy.
    let mut child = Settings {
        telegram_base: settings.telegram_base.clone(),
        environment: settings.environment.clone(),
        wall: settings.wall,
        idle: settings.idle,
    };
    child
        .environment
        .insert("WRANGLER_WRITE_LOGS".into(), "false".into());
    child
        .environment
        .insert("WRANGLER_SEND_METRICS".into(), "false".into());
    if !owned_status(
        root,
        command,
        Some((writer, secret.value.as_bytes())),
        &child,
    )? {
        return Err(format!(
            "Wrangler secret put {} failed; rerun to retry with the same saved values",
            diagnostic_key_label(secret.name)
        ));
    }
    Ok(())
}
pub(super) fn persist_generated(env: &Environment, plan: &[Secret]) -> Result<(), String> {
    let generated: BTreeMap<_, _> = plan
        .iter()
        .filter(|s| s.generated)
        .map(|s| (s.env_key, s.value.as_str()))
        .collect();
    if generated.is_empty() {
        return Ok(());
    }
    let mut remaining = generated.clone();
    let current = std::fs::read_to_string(&env.path).map_err(
        |_| "cannot re-read environment to persist generated Worker secrets before upload",
    )?;
    let input = current.strip_prefix('\u{feff}').unwrap_or(&current);
    let mut updated = current[..current.len() - input.len()].to_owned();
    let mut ended = true;
    for (line, ending) in crate::config::dotenv_records(input) {
        let replacement = crate::config::parse_dotenv_line(line).and_then(|(key, _)| {
            let key = key.to_ascii_uppercase();
            generated.get(key.as_str()).map(|value| (key, *value))
        });
        if let Some((key, value)) = replacement {
            updated.push_str(&format!("{key}={value}"));
            remaining.remove(key.as_str());
        } else {
            updated.push_str(line);
        }
        updated.push_str(ending);
        ended = !ending.is_empty();
    }
    let newline = if input.contains("\r\n") {
        "\r\n"
    } else if !input.contains('\n') && input.contains('\r') {
        "\r"
    } else {
        "\n"
    };
    if !remaining.is_empty() && !ended {
        updated.push_str(newline);
    }
    for (key, value) in remaining {
        updated.push_str(&format!("{key}={value}{newline}"));
    }
    crate::atomic::write_private_bytes(&env.path, updated.as_bytes())
        .map_err(|_| "cannot persist generated Worker secrets; Wrangler was not called".to_owned())
}
pub(super) fn dev_vars(root: &Path, plan: &[Secret], settings: &Settings) -> Result<(), String> {
    let mut command = Command::new("git");
    command
        .current_dir(root.join("worker"))
        .args(["check-ignore", "-q", "--", ".dev.vars"])
        .stdin(Stdio::null());
    if !owned_status(root, command, None, settings)? {
        return Err(
            "refusing worker/.dev.vars: git check-ignore must confirm it is ignored".into(),
        );
    }
    let mut text = String::new();
    for secret in plan {
        if secret.value.contains(['\r', '\n']) {
            return Err(format!(
                "{} cannot contain line breaks in .dev.vars",
                secret.name
            ));
        }
        text.push_str(&format!("{}={}\n", secret.name, secret.value));
    }
    crate::atomic::write_private_bytes(&root.join("worker/.dev.vars"), text.as_bytes())
        .map_err(|_| "cannot persist ignored worker/.dev.vars".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persisting_generated_values_preserves_bom_comments_and_line_endings() {
        let root = super::super::test_directory("dotenv-round-trip-");
        let path = root.path().join("fixture.env");
        let before = "\u{feff}# general_webhook_secret=example\r\n general_webhook_secret = ''\r\nKEEP='café'";
        std::fs::write(&path, before).unwrap();
        let env = Environment::load(root.path(), Some(&path)).unwrap();
        assert_eq!(env.get("KEEP"), "café");
        let secret = |name| Secret {
            name,
            env_key: name,
            value: "synthetic".into(),
            source: String::new(),
            generated: true,
        };
        persist_generated(
            &env,
            &[
                secret("GENERAL_WEBHOOK_SECRET"),
                secret("COIN_WEBHOOK_SECRET"),
            ],
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(path).unwrap(),
            "\u{feff}# general_webhook_secret=example\r\nGENERAL_WEBHOOK_SECRET=synthetic\r\nKEEP='café'\r\nCOIN_WEBHOOK_SECRET=synthetic\r\n"
        );
    }
}
