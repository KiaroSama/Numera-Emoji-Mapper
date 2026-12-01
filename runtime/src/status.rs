//! Offline status cannot migrate a catalog or mutate the user's packs.
use crate::{config::Config, logging::RunLog};
fn catalog_pending(path: &std::path::Path, base: &str) -> Result<Option<u64>, String> {
    if base.is_empty() {
        return Ok(None);
    }
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("catalog unreadable: {error}")),
        Ok(_) => crate::catalog_read::pending(path, base)
            .map(Some)
            .map_err(|error| format!("catalog unreadable: {error}")),
    }
}

#[cfg(test)]
#[test]
fn corrupt_catalog_is_distinct_from_a_missing_catalog() {
    let project = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap();
    let parent = crate::tooling_environment::confined_directory(project, "logs/tmp", true).unwrap();
    let scratch = tempfile::Builder::new()
        .prefix("status-catalog-")
        .tempdir_in(parent)
        .unwrap();
    let path = scratch.path().join("catalog.db");
    assert_eq!(catalog_pending(&path, "fixture").unwrap(), None);
    std::fs::write(&path, b"invalid SQLite fixture").unwrap();
    assert!(
        catalog_pending(&path, "fixture")
            .unwrap_err()
            .starts_with("catalog unreadable:")
    );
}

pub fn run(config: &Config, args: &[String], log: &RunLog) -> Result<u8, String> {
    if args == ["--json"] {
        return json_status(config, log);
    }
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("Usage: numera-emoji status [--json]");
        return Ok(0);
    }
    if !args.is_empty() {
        return Err("status takes no options".into());
    }
    let (mut stale, why) = crate::roster_cli::stale(config)?;
    if stale {
        println!("STALE roster: {why}\n      fix: numera-emoji pack-manifest --refresh");
    } else {
        println!("ok    roster: {why}");
    }
    if config.value("EMOJI_ARCHIVE_DIR").is_empty() {
        println!("skip  archive: EMOJI_ARCHIVE_DIR is not set, so it was not checked");
    } else {
        let (archive_stale, reasons) = crate::archive_check::check(config)?;
        if archive_stale {
            stale = true;
            println!(
                "STALE archive: {}\n      fix: numera-emoji pack-archive --sync",
                reasons.join("; ")
            );
        } else {
            println!("ok    archive: every full pack is archived");
        }
    }
    let base = config.value("COLLECTION_PACK_BASE");
    let pending = match catalog_pending(&config.root.join("collection/catalog.db"), base) {
        Ok(pending) => pending,
        Err(error) => {
            log.event("WARNING", "status", &error);
            None
        }
    };
    match pending {
        None => println!("skip  catalog: no readable catalog or COLLECTION_PACK_BASE unset"),
        Some(0) => println!("ok    catalog: every included emoji is published to {base}"),
        Some(count) => println!(
            "info  catalog: {count} included emoji not yet published to {base}\n      publish: numera-emoji build-collection --base {base} --title ... --dry-run"
        ),
    }
    log.event(
        "INFO",
        "status",
        if stale {
            "offline state is stale"
        } else {
            "offline state is current"
        },
    );
    Ok(if stale { 3 } else { 0 })
}

fn json_status(config: &Config, log: &RunLog) -> Result<u8, String> {
    let secrets = config.secret_values();
    let make =
        |name, status, detail: &str| crate::tooling_doctor::check(name, status, detail, &secrets);
    let mut code = 0;
    let mut checks = Vec::new();
    {
        let mut row = |name, result: Result<(bool, String), String>| {
            let (status, detail) = match result {
                Ok((true, detail)) => {
                    if code == 0 {
                        code = 3;
                    }
                    ("stale", detail)
                }
                Ok((false, detail)) => ("ok", detail),
                Err(error) => {
                    code = 2;
                    ("error", error)
                }
            };
            checks.push(make(name, status, &detail));
        };
        row("roster", crate::roster_cli::stale(config));
        if !config.value("EMOJI_ARCHIVE_DIR").is_empty() {
            row(
                "archive",
                crate::archive_check::check(config).map(|(stale, reasons)| {
                    (
                        stale,
                        if stale {
                            reasons.join("; ")
                        } else {
                            "Every full pack is archived.".into()
                        },
                    )
                }),
            );
        }
        let base = config.value("COLLECTION_PACK_BASE");
        row(
            "catalog",
            catalog_pending(&config.root.join("collection/catalog.db"), base).map(|pending| {
                (
                    false,
                    pending.map_or_else(
                        || "Catalog unavailable or COLLECTION_PACK_BASE unset.".into(),
                        |count| format!("{count} included emoji awaiting publication"),
                    ),
                )
            }),
        );
    }
    if config.value("EMOJI_ARCHIVE_DIR").is_empty() {
        checks.push(make("archive", "skipped", "EMOJI_ARCHIVE_DIR is not set."));
    }
    crate::tooling_doctor::report_json(code == 0, &checks);
    log.event(
        "INFO",
        "status",
        if code == 0 {
            "offline state is current"
        } else {
            "offline checks did not pass"
        },
    );
    Ok(code)
}
