use super::{Command, NpmCommand};
use crate::{logging::RunLog, tooling_environment, tooling_process};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    path::{Path, PathBuf},
    time::Duration,
};

pub struct Tools {
    pub cargo: PathBuf,
    pub rustc: PathBuf,
    pub npm: Option<NpmCommand>,
    pub driver: PathBuf,
}
impl Tools {
    pub(super) fn discover(channel: &str) -> Result<Self, String> {
        let required = |name| {
            crate::codec_process::executable(name).map_err(|_| format!("Rust {channel} and Cargo must already be installed ({name} unavailable); no toolchain was installed"))
        };
        Ok(Self {
            cargo: required("cargo")?,
            rustc: required("rustc")?,
            npm: NpmCommand::discover(),
            driver: std::env::current_exe().map_err(|error| error.to_string())?,
        })
    }
}
pub struct Step {
    pub label: String,
    pub argv: Vec<OsString>,
    pub wall: Duration,
    pub idle: Duration,
}
pub(super) fn step(label: &str, executable: &Path, args: &[&str], wall: Duration) -> Step {
    let mut argv = vec![executable.into()];
    argv.extend(args.iter().map(OsString::from));
    Step {
        label: label.into(),
        argv,
        wall,
        idle: wall.min(Duration::from_secs(120)),
    }
}

pub fn plan(root: &Path, command: &Command, tools: &Tools) -> Result<Vec<Step>, String> {
    plan_report(root, command, tools).map(|(steps, _)| steps)
}

pub type SkippedCheck = (&'static str, &'static str);

pub fn plan_report(
    root: &Path,
    command: &Command,
    tools: &Tools,
) -> Result<(Vec<Step>, Vec<SkippedCheck>), String> {
    let root = tooling_environment::physical_root(root)?;
    let mut steps = Vec::new();
    let mut skipped = Vec::new();
    match command {
        Command::Check(options) | Command::Test(options) => {
            if matches!(command, Command::Check(_)) {
                for (manifest, format_label, lint_label) in [
                    ("runtime/Cargo.toml", "Rust formatting", "Rust Clippy"),
                    (
                        "tools/ci/Cargo.toml",
                        "Security tooling formatting",
                        "Security tooling Clippy",
                    ),
                    (
                        "tools/test-inventory/Cargo.toml",
                        "Test inventory formatting",
                        "Test inventory Clippy",
                    ),
                ] {
                    if !root.join(manifest).is_file() && manifest != "runtime/Cargo.toml" {
                        continue;
                    }
                    if options.format {
                        steps.push(step(
                            format_label,
                            &tools.cargo,
                            &["fmt", "--manifest-path", manifest, "--", "--check"],
                            options.timeout,
                        ));
                    }
                    if options.lint {
                        steps.push(step(
                            lint_label,
                            &tools.cargo,
                            &[
                                "clippy",
                                "--manifest-path",
                                manifest,
                                "--locked",
                                "--all-targets",
                                "--",
                                "-D",
                                "warnings",
                            ],
                            options.timeout,
                        ));
                    }
                }
            }
            steps.push(step(
                "Build guarded runtime runner",
                &tools.cargo,
                &[
                    "build",
                    "--manifest-path",
                    "runtime/Cargo.toml",
                    "--locked",
                    "--release",
                    "--bin",
                    "numera-runtime-tests",
                ],
                options.timeout,
            ));
            let mut tests = step(
                "Guarded runtime tests",
                &tools.cargo,
                &[
                    "test",
                    "--config",
                    "tests/runtime-tests.toml",
                    "--manifest-path",
                    "runtime/Cargo.toml",
                    "--locked",
                    "--release",
                    "--no-fail-fast",
                ],
                options.timeout,
            );
            for name in &options.tests {
                tests.argv.extend(["--test".into(), name.into()]);
            }
            tests.argv.extend(["--".into(), "--test-threads=1".into()]);
            steps.push(tests);
            if matches!(command, Command::Check(_)) {
                for (manifest, label) in [
                    ("tools/ci/Cargo.toml", "Guarded security tooling tests"),
                    (
                        "tools/test-inventory/Cargo.toml",
                        "Guarded test inventory tests",
                    ),
                ] {
                    if root.join(manifest).is_file() {
                        steps.push(step(
                            label,
                            &tools.cargo,
                            &[
                                "test",
                                "--config",
                                "tests/runtime-tests.toml",
                                "--manifest-path",
                                manifest,
                                "--locked",
                            ],
                            options.timeout,
                        ));
                    }
                }
                let inventory = "tools/test-inventory/Cargo.toml";
                if root.join(inventory).is_file() {
                    for (mode, label) in [
                        ("rust", "Rust test inventory"),
                        ("language", "Language policy"),
                    ] {
                        steps.push(step(
                            label,
                            &tools.cargo,
                            &[
                                "run",
                                "--manifest-path",
                                inventory,
                                "--locked",
                                "--",
                                "--mode",
                                mode,
                            ],
                            options.timeout,
                        ));
                    }
                }
                for (label, prerequisite) in [
                    (
                        "Worker type check",
                        "worker/node_modules/typescript/package.json",
                    ),
                    (
                        "Browser script type check",
                        "worker/node_modules/typescript/package.json",
                    ),
                    (
                        "Gallery script type check",
                        "worker/node_modules/typescript/package.json",
                    ),
                    (
                        "Browser test type check",
                        "worker/node_modules/typescript/package.json",
                    ),
                    ("Worker tests", "worker/node_modules/vitest/package.json"),
                    (
                        "Worker runtime smoke tests",
                        "worker/node_modules/wrangler/package.json",
                    ),
                    (
                        "Browser tests",
                        "assets/node_modules/@playwright/test/package.json",
                    ),
                ] {
                    let reason = if !options.web {
                        Some("--no-web")
                    } else if tools.npm.is_none() {
                        Some("npm executable unavailable")
                    } else if !root.join(prerequisite).is_file() {
                        Some(prerequisite)
                    } else {
                        None
                    };
                    if let Some(reason) = reason {
                        skipped.push((label, reason));
                        continue;
                    }
                    let Some(npm) = &tools.npm else {
                        continue;
                    };
                    let config = root.join(match label {
                        "Gallery script type check" => "assets/tsconfig.gallery.json",
                        "Browser test type check" => "assets/tsconfig.tests.json",
                        _ => "assets/tsconfig.panel.json",
                    });
                    let argv: &[&str] = match label {
                        "Worker type check" => &["--prefix", "worker", "run", "typecheck"],
                        "Browser script type check"
                        | "Gallery script type check"
                        | "Browser test type check" => &[
                            "--prefix",
                            "worker",
                            "exec",
                            "--",
                            "tsc",
                            "-p",
                            config
                                .to_str()
                                .ok_or("browser configuration path must be UTF-8")?,
                            "--noEmit",
                        ],
                        "Worker tests" => &["--prefix", "worker", "test"],
                        "Worker runtime smoke tests" => {
                            &["run", "test:workerd", "--prefix", "worker"]
                        }
                        _ => &["--prefix", "assets", "test"],
                    };
                    steps.push(npm.step(label, argv, options.timeout));
                }
                let node = match &tools.npm {
                    Some(NpmCommand::Node { executable, .. }) => Some(executable.clone()),
                    _ => crate::codec_process::executable("node").ok(),
                };
                let launcher = "assets/tests/launcher-process.ts";
                let label = "Launcher process contracts";
                match (options.web, node, root.join(launcher).is_file()) {
                    (true, Some(node), true) => {
                        steps.push(step(label, &node, &["--test", launcher], options.timeout))
                    }
                    (false, _, _) => skipped.push((label, "--no-web")),
                    (_, None, _) => skipped.push((label, "Node executable unavailable")),
                    (_, _, false) => skipped.push((label, launcher)),
                }
            }
        }
        Command::Build { release } => steps.push(step(
            "Build standalone application",
            &tools.driver,
            if *release {
                &["__execute", "build"]
            } else {
                &["__execute", "build", "--debug"]
            },
            Duration::from_secs(1840),
        )),
        _ => return Err("this developer command has no external process plan".into()),
    }
    Ok((steps, skipped))
}

pub fn worker_limit(cores: Option<usize>, original: &BTreeMap<String, String>) -> usize {
    let mut limit = cores.unwrap_or(2).saturating_sub(2).clamp(1, 4);
    for key in ["NUMERA_MAX_TEST_WORKERS", "CARGO_BUILD_JOBS"] {
        if let Some(value) = original
            .get(key)
            .and_then(|value| value.trim().parse::<usize>().ok())
            .filter(|value| *value > 0)
        {
            limit = limit.min(value);
        }
    }
    limit
}
pub(super) const PREREQUISITES: &[&str] = &[
    "PATH",
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "PATHEXT",
    "SystemDrive",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "LD_LIBRARY_PATH",
    "LANG",
    "LC_ALL",
    "RUSTUP_HOME",
    "CARGO_HOME",
    "CARGO_BUILD_JOBS",
    "NUMERA_MAX_TEST_WORKERS",
    "CARGO_PROFILE_DEV_DEBUG",
    "CARGO_PROFILE_TEST_DEBUG",
    "CARGO_PROFILE_RELEASE_DEBUG",
    "CC",
    "CXX",
    "AR",
    "CMAKE",
    "INCLUDE",
    "LIB",
    "LIBPATH",
    "VSINSTALLDIR",
    "VCINSTALLDIR",
    "VCToolsInstallDir",
    "WindowsSdkDir",
    "WindowsSDKVersion",
    "UniversalCRTSdkDir",
    "UCRTVersion",
    "PKG_CONFIG_PATH",
    "NUMERA_BROWSER_EXECUTABLE",
    "NUMERA_EMOJI_MAPPER_BROWSER_CHANNEL",
    "PLAYWRIGHT_BROWSERS_PATH",
];
pub(super) fn toolchain() -> Result<&'static str, String> {
    include_str!("../../../rust-toolchain.toml")
        .lines()
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| key.trim() == "channel")
        .and_then(|(_, value)| value.trim().strip_prefix('"')?.strip_suffix('"'))
        .filter(|channel| !channel.is_empty())
        .ok_or_else(|| {
            "Rust toolchain channel is missing or malformed in rust-toolchain.toml".into()
        })
}

pub fn environment(
    root: &Path,
    original: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let selected = original
        .iter()
        .filter(|(key, _)| {
            PREREQUISITES
                .iter()
                .any(|allowed| key.eq_ignore_ascii_case(allowed))
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let mut environment = tooling_environment::environment(root, &selected, false)?;
    for (key, relative) in [
        ("CARGO_TARGET_DIR", "runtime/target"),
        ("npm_config_cache", ".cache/npm"),
    ] {
        let path = tooling_environment::confined_directory(root, relative, true)?;
        environment.insert(
            key.into(),
            path.to_str()
                .ok_or("developer cache path must be UTF-8")?
                .into(),
        );
    }
    let cargo_home = original
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("CARGO_HOME"))
        .map(|(_, value)| value.as_str())
        .filter(|path| Path::new(path).is_absolute() && std::fs::read_dir(path).is_ok());
    let cargo_home = match cargo_home {
        Some(path) => path.to_owned(),
        None => tooling_environment::confined_directory(root, ".cache/cargo", true)?
            .to_str()
            .ok_or("developer cache path must be UTF-8")?
            .to_owned(),
    };
    environment.retain(|key, _| !key.eq_ignore_ascii_case("CARGO_HOME"));
    environment.insert("CARGO_HOME".into(), cargo_home);
    for (key, value) in [
        ("RUSTUP_AUTO_INSTALL", "0"),
        ("RUSTUP_TOOLCHAIN", toolchain()?),
        ("NUMERA_EMOJI_MAPPER_NO_DOTENV", "1"),
        ("TELEGRAM_API_BASE", "http://127.0.0.1:9"),
        ("BRAND_LOGO_BOTS", ""),
        ("COLLECTION_PACK_BASE", "YourBrand_Emoji_Packs"),
        ("COIN_PACK_BASE", "cryptoemoji"),
        ("COIN_PACK_TITLE", "@YourBrand Crypto Emoji"),
        ("WRANGLER_SEND_METRICS", "false"),
    ] {
        environment.insert(key.into(), value.into());
    }
    environment.insert(
        "CARGO_BUILD_JOBS".into(),
        worker_limit(
            std::thread::available_parallelism().ok().map(usize::from),
            original,
        )
        .to_string(),
    );
    Ok(environment)
}

pub async fn execute(
    root: &Path,
    steps: &[Step],
    environment: &BTreeMap<String, String>,
    log: &RunLog,
) -> Result<i32, String> {
    execute_report(root, steps, environment, log, &mut Vec::new()).await
}

pub(super) async fn execute_report(
    root: &Path,
    steps: &[Step],
    environment: &BTreeMap<String, String>,
    log: &RunLog,
    outcomes: &mut Vec<(String, bool)>,
) -> Result<i32, String> {
    for step in steps {
        log.event("INFO", "developer", &format!("Starting {}", step.label));
        let result =
            tooling_process::capture(root, &step.argv, environment, step.wall, step.idle, log)
                .await;
        outcomes.push((
            step.label.clone(),
            result.as_ref().is_ok_and(|result| result.code == 0),
        ));
        let result = result?;
        for (text, stderr) in [(&result.stdout, false), (&result.stderr, true)] {
            let text = crate::logging::redact(text, &[]);
            if !text.is_empty() {
                log.event("INFO", "developer-output", &text);
                if stderr {
                    eprint!("{text}");
                } else {
                    print!("{text}");
                }
            }
        }
        log.event(
            if result.code == 0 { "INFO" } else { "ERROR" },
            "developer",
            &format!("{} exited {}", step.label, result.code),
        );
        if result.code != 0 {
            return Ok(result.code);
        }
    }
    Ok(0)
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    #[test]
    fn standard_windows_node_installation_enables_all_installed_web_checks() {
        let node = crate::codec_process::executable("node")
            .expect("Windows contributor checks require the installed Node runtime");
        let installation = node.parent().unwrap();
        assert!(
            installation.join("npm.cmd").is_file(),
            "the real Windows Node installation must supply its npm command shim"
        );
        assert!(
            installation
                .join("node_modules/npm/bin/npm-cli.js")
                .is_file(),
            "the real Windows Node installation must supply the npm CLI"
        );
        let tools = Tools::discover(toolchain().unwrap()).unwrap();
        assert!(
            tools.npm.is_some(),
            "installed Windows npm must not silently skip the browser and Worker checks"
        );
        let root = tempfile::Builder::new()
            .prefix("developer-windows-web-")
            .tempdir()
            .unwrap();
        for relative in [
            "worker/node_modules/typescript/package.json",
            "worker/node_modules/vitest/package.json",
            "worker/node_modules/wrangler/package.json",
            "assets/tests/launcher-process.ts",
            "assets/node_modules/@playwright/test/package.json",
        ] {
            let path = root.path().join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"{}").unwrap();
        }
        let steps = plan(
            root.path(),
            &Command::Check(crate::developer::Options::default()),
            &tools,
        )
        .unwrap();
        assert_eq!(
            steps
                .iter()
                .skip(4)
                .map(|step| step.label.as_str())
                .collect::<Vec<_>>(),
            [
                "Worker type check",
                "Browser script type check",
                "Gallery script type check",
                "Browser test type check",
                "Worker tests",
                "Worker runtime smoke tests",
                "Browser tests",
                "Launcher process contracts",
            ]
        );
    }
}
