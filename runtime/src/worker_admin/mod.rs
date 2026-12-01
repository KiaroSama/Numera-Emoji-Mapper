//! Developer Worker administration; credential values never enter argv or reports.
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

mod logs;
mod secrets;
mod webhooks;

const HELP: &str = "Usage: numera-worker-admin secrets [--env-file PATH] [--dry-run] [--dev-vars]\n       numera-worker-admin webhooks [--base-url URL] [--only general|coin|both] [--env-file PATH] [--status|--delete] [--force]\n       numera-worker-admin logs [--limit 1..=200] [--level info|warn|error] [--bot general|coin] [--local]\n       numera-worker-admin commands sync [--env-file PATH]";
#[derive(Clone, Copy)]
enum Selection {
    General,
    Coin,
    Both,
}
struct SecretsOptions {
    env_file: Option<PathBuf>,
    dry_run: bool,
    dev_vars: bool,
}
struct WebhookOptions {
    env_file: Option<PathBuf>,
    base_url: Option<String>,
    selection: Selection,
    status: bool,
    delete: bool,
    force: bool,
}
enum Action {
    Help,
    Secrets(SecretsOptions),
    Webhooks(WebhookOptions),
    Logs(logs::Options),
    CommandsSync(Option<PathBuf>),
}
fn value(args: &[String], index: &mut usize, flag: &str) -> Result<String, String> {
    *index += 1;
    args.get(*index)
        .cloned()
        .ok_or_else(|| format!("{flag} requires a value\n{HELP}"))
}
fn parse(args: &[String]) -> Result<Action, String> {
    let Some(command) = args.first() else {
        return Ok(Action::Help);
    };
    if matches!(command.as_str(), "--help" | "-h") && args.len() == 1 {
        return Ok(Action::Help);
    }
    match command.as_str() {
        "logs" => {
            if matches!(args.get(1).map(String::as_str), Some("--help" | "-h")) && args.len() == 2 {
                return Ok(Action::Help);
            }
            return logs::Options::parse(&args[1..]).map(Action::Logs);
        }
        "commands" => {
            return match args.get(1..).unwrap_or_default() {
                [help] if matches!(help.as_str(), "-h" | "--help") => Ok(Action::Help),
                [sync, help] if sync == "sync" && matches!(help.as_str(), "-h" | "--help") => {
                    Ok(Action::Help)
                }
                [sync] if sync == "sync" => Ok(Action::CommandsSync(None)),
                [sync, flag, path] if sync == "sync" && flag == "--env-file" => {
                    Ok(Action::CommandsSync(Some(path.into())))
                }
                _ => Err(format!("expected commands sync [--env-file PATH]\n{HELP}")),
            };
        }
        _ => (),
    }
    let mut secrets = SecretsOptions {
        env_file: None,
        dry_run: false,
        dev_vars: false,
    };
    let mut hooks = WebhookOptions {
        env_file: None,
        base_url: None,
        selection: Selection::Both,
        status: false,
        delete: false,
        force: false,
    };
    let mut help = false;
    let mut index = 1;
    if !matches!(command.as_str(), "secrets" | "webhooks") {
        return Err(format!("expected secrets or webhooks\n{HELP}"));
    }
    while index < args.len() {
        match args[index].as_str() {
            "--help" | "-h" => help = true,
            "--env-file" => {
                let path = PathBuf::from(value(args, &mut index, "--env-file")?);
                if command == "secrets" {
                    secrets.env_file = Some(path)
                } else {
                    hooks.env_file = Some(path)
                }
            }
            "--dry-run" if command == "secrets" => secrets.dry_run = true,
            "--dev-vars" if command == "secrets" => secrets.dev_vars = true,
            "--base-url" if command == "webhooks" => {
                hooks.base_url = Some(value(args, &mut index, "--base-url")?)
            }
            "--only" if command == "webhooks" => {
                hooks.selection = match value(args, &mut index, "--only")?
                    .to_ascii_lowercase()
                    .as_str()
                {
                    "general" => Selection::General,
                    "coin" => Selection::Coin,
                    "both" => Selection::Both,
                    _ => return Err("--only requires general, coin or both".into()),
                }
            }
            "--status" if command == "webhooks" => hooks.status = true,
            "--delete" if command == "webhooks" => hooks.delete = true,
            "--force" if command == "webhooks" => hooks.force = true,
            _ => return Err(format!("unknown Worker administration argument\n{HELP}")),
        }
        index += 1;
    }
    if help {
        Ok(Action::Help)
    } else if command == "secrets" {
        Ok(Action::Secrets(secrets))
    } else {
        Ok(Action::Webhooks(hooks))
    }
}
struct Environment {
    path: PathBuf,
    values: BTreeMap<String, String>,
}
impl Environment {
    fn load(root: &Path, supplied: Option<&Path>) -> Result<Self, String> {
        let path = match supplied {
            Some(path) if path.is_absolute() => path.into(),
            Some(path) => std::env::current_dir()
                .map_err(|_| "cannot resolve --env-file")?
                .join(path),
            None => root.join(".env"),
        };
        let text = std::fs::read_to_string(&path).map_err(
            |_| "cannot read UTF-8 environment file; copy .env.example and fill it in first",
        )?;
        let values = crate::config::parse_dotenv_lines(&text)
            .map(|(key, value)| (key.to_ascii_uppercase(), value.to_owned()))
            .collect();
        Ok(Self { path, values })
    }
    fn get(&self, key: &str) -> &str {
        self.values.get(key).map(String::as_str).unwrap_or("")
    }
    fn sensitive(&self) -> Vec<String> {
        [
            "GENERAL_BOT_TOKEN",
            "TELEGRAM_BOT_TOKEN",
            "COIN_BOT_TOKEN",
            "WORKER_PUBLISH_SECRET",
            "PUBLISH_SECRET",
            "GENERAL_WEBHOOK_SECRET",
            "COIN_WEBHOOK_SECRET",
        ]
        .into_iter()
        .map(|key| self.get(key))
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .collect()
    }
}
struct Settings {
    telegram_base: String,
    environment: BTreeMap<String, String>,
    wall: std::time::Duration,
    idle: std::time::Duration,
}
impl Settings {
    fn native() -> Self {
        Self {
            telegram_base: "https://api.telegram.org".into(),
            environment: std::env::vars().collect(),
            wall: std::time::Duration::from_secs(120),
            idle: std::time::Duration::from_secs(60),
        }
    }
}
fn execute_with(
    root: &Path,
    action: Action,
    settings: &Settings,
    report: &mut impl FnMut(&str),
) -> Result<u8, String> {
    match action {
        Action::Help => {
            report(HELP);
            Ok(0)
        }
        Action::Secrets(options) => {
            let env = Environment::load(root, options.env_file.as_deref())?;
            let plan = secrets::secret_plan(&env, report)?;
            for secret in &plan {
                report(&format!(
                    "  {:<22} <- {}  ({} chars)",
                    secret.name,
                    secret.source,
                    secret.value.encode_utf16().count()
                ));
            }
            if options.dry_run {
                report("dry run - Wrangler was not called.");
                return Ok(0);
            }
            if options.dev_vars {
                secrets::dev_vars(root, &plan, settings)?;
                let generated = plan.iter().filter(|secret| secret.generated).count();
                if generated > 0 {
                    report(&format!(
                        "{generated} secret(s) were generated for .dev.vars only; .env is unchanged."
                    ));
                }
                report("wrote ignored worker/.dev.vars; Wrangler was not called");
                return Ok(0);
            }
            secrets::persist_generated(&env, &plan)?;
            for secret in &plan {
                secrets::put_secret(root, secret, settings)?;
                report(&format!("  {} uploaded", secret.name));
            }
            report("Worker secrets uploaded; generated values persisted to environment");
            Ok(0)
        }
        Action::Webhooks(options) => webhooks::webhooks(root, options, settings, report),
        Action::Logs(options) => logs::run(root, options, settings, report),
        Action::CommandsSync(path) => {
            webhooks::sync_commands(root, path.as_deref(), settings, report)
        }
    }
}
pub fn run(args: &[String], report: &mut impl FnMut(&str)) -> Result<u8, String> {
    let action = parse(args)?;
    if matches!(action, Action::Help) {
        report(HELP);
        return Ok(0);
    }
    let root = crate::tooling_environment::project_root()?;
    execute_with(&root, action, &Settings::native(), report)
}
#[cfg(test)]
#[path = "../../tests/worker_admin_support/logs.rs"]
mod logs_tests;
#[cfg(test)]
#[path = "../../tests/worker_admin_support/secrets.rs"]
mod secret_tests;
#[cfg(test)]
#[path = "../../tests/worker_admin_support/webhooks.rs"]
mod webhook_tests;

#[cfg(test)]
fn test_directory(prefix: &str) -> tempfile::TempDir {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let scratch = crate::tooling_environment::confined_directory(root, "logs/tmp", true).unwrap();
    tempfile::Builder::new()
        .prefix(prefix)
        .tempdir_in(scratch)
        .unwrap()
}
