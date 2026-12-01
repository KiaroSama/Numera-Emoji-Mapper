use super::{Environment, Settings, value};
use std::{ffi::OsString, path::Path};

pub(super) struct Options {
    limit: u16,
    level: Option<&'static str>,
    bot: Option<&'static str>,
    pub(super) local: bool,
}

impl Options {
    pub(super) fn parse(args: &[String]) -> Result<Self, String> {
        let mut options = Self {
            limit: 25,
            level: None,
            bot: None,
            local: false,
        };
        let mut index = 0;
        while index < args.len() {
            match args[index].as_str() {
                "--limit" => {
                    options.limit = value(args, &mut index, "--limit")?
                        .parse::<u16>()
                        .ok()
                        .filter(|n| (1..=200).contains(n))
                        .ok_or("--limit requires an integer from 1 to 200")?
                }
                "--level" => {
                    options.level = Some(match value(args, &mut index, "--level")?.as_str() {
                        "info" => "INFO",
                        "warn" => "WARNING",
                        "error" => "ERROR",
                        _ => return Err("--level requires info, warn or error".into()),
                    })
                }
                "--bot" => {
                    options.bot = Some(match value(args, &mut index, "--bot")?.as_str() {
                        "general" => "general",
                        "coin" => "coin",
                        _ => return Err("--bot requires general or coin".into()),
                    })
                }
                "--local" => options.local = true,
                _ => return Err("unknown Worker logs argument".into()),
            }
            index += 1;
        }
        Ok(options)
    }

    pub(super) fn sql(&self) -> String {
        let mut predicates = Vec::new();
        if let Some(level) = self.level {
            predicates.push(format!("level = '{level}'"));
        }
        if let Some(bot) = self.bot {
            predicates.push(format!("bot = '{bot}'"));
        }
        let where_clause = if predicates.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", predicates.join(" AND "))
        };
        format!(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ts / 1000.0, 'unixepoch') AS ts, bot, level, event, detail FROM logs{where_clause} ORDER BY id DESC LIMIT {}",
            self.limit
        )
    }
}

pub(super) fn database_name(config: &str) -> Result<&str, String> {
    let mut d1 = false;
    let mut binding = None;
    let mut name = None;
    // shortcut: the top-level Wrangler array-of-tables with simple quoted values; use a TOML parser for richer config syntax.
    for line in config.lines().chain(std::iter::once("[end]")) {
        let line = line.split('#').next().unwrap_or_default().trim();
        if line.starts_with('[') {
            if d1 && binding == Some("DB") {
                break;
            }
            d1 = line == "[[d1_databases]]";
            binding = None;
            name = None;
        } else if d1 && let Some((key, raw)) = line.split_once('=') {
            let raw = raw.trim();
            let literal = raw
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| raw.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')));
            match key.trim() {
                "binding" => binding = literal,
                "database_name" => name = literal,
                _ => (),
            }
        }
    }
    name.filter(|s| {
        binding == Some("DB")
            && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            && !s.to_ascii_lowercase().starts_with("your_")
            && !s.to_ascii_lowercase().starts_with("your-")
            && !s.eq_ignore_ascii_case("placeholder")
    })
    .ok_or_else(|| "worker/wrangler.toml must name a D1 database for the DB binding".into())
}

#[derive(serde::Deserialize)]
struct ResultSet {
    success: bool,
    results: Vec<Row>,
}

#[derive(serde::Deserialize)]
struct Row {
    ts: String,
    bot: String,
    level: String,
    event: String,
    detail: Option<String>,
}

pub(super) fn render(stdout: &str, secrets: &[String]) -> Result<Vec<String>, String> {
    let [result] = serde_json::from_str::<[ResultSet; 1]>(stdout.trim_start_matches('\u{feff}'))
        .map_err(|_| "Wrangler returned malformed D1 log JSON")?;
    if !result.success {
        return Err("Wrangler did not return a successful D1 log result".into());
    }
    Ok(result
        .results
        .into_iter()
        .map(|row| {
            let Row {
                ts,
                bot,
                level,
                event,
                detail,
            } = row;
            let line = match detail {
                Some(detail) if !detail.is_empty() => {
                    format!("{ts} {level} {bot} {event}: {detail}")
                }
                _ => format!("{ts} {level} {bot} {event}"),
            };
            // Redact before stripping controls so embedded credential spans stay intact.
            crate::logging::redact(&line, secrets)
                .chars()
                .map(|c| if c.is_control() { ' ' } else { c })
                .collect()
        })
        .collect())
}

pub(super) fn run(
    root: &Path,
    options: Options,
    settings: &Settings,
    report: &mut impl FnMut(&str),
) -> Result<u8, String> {
    let config_path = root.join("worker/wrangler.toml");
    let config = std::fs::read_to_string(&config_path)
        .map_err(|_| "cannot read UTF-8 worker/wrangler.toml")?;
    let name = database_name(&config)?;
    let script = root.join("worker/node_modules/wrangler/bin/wrangler.js");
    if !script.is_file() {
        return Err("local Wrangler is missing; install the Worker dependencies first".into());
    }
    let mut secrets =
        Environment::load(root, None).map_or_else(|_| Vec::new(), |env| env.sensitive());
    secrets.extend(
        settings
            .environment
            .iter()
            .filter(|(key, value)| {
                !value.is_empty()
                    && ["TOKEN", "SECRET", "API_KEY"]
                        .iter()
                        .any(|suffix| key.ends_with(suffix))
            })
            .map(|(_, value)| value.clone()),
    );
    let log = crate::logging::RunLog::open(root, "worker-admin-logs", secrets.clone());
    let mut env = settings.environment.clone();
    env.insert("WRANGLER_WRITE_LOGS".into(), "false".into());
    env.insert("WRANGLER_SEND_METRICS".into(), "false".into());
    let argv: Vec<OsString> = vec![
        "node".into(),
        script.into_os_string(),
        "d1".into(),
        "execute".into(),
        name.into(),
        if options.local { "--local" } else { "--remote" }.into(),
        "--json".into(),
        "--config".into(),
        config_path.into_os_string(),
        "--command".into(),
        options.sql().into(),
    ];
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "cannot initialize Wrangler execution")?;
    let output = runtime.block_on(crate::tooling_process::capture(
        root,
        &argv,
        &env,
        settings.wall,
        settings.idle,
        &log,
    ))?;
    if output.code != 0 {
        return Err(
            "Wrangler could not read D1 logs; check the database, migrations and access".into(),
        );
    }
    let lines = render(&output.stdout, &secrets)?;
    if lines.is_empty() {
        report("No matching D1 logs.");
    }
    for line in lines {
        report(&line);
    }
    Ok(0)
}
