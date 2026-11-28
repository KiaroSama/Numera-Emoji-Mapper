//! Content-only remap joins live signatures, local artwork and guarded atomic replacement.
use crate::coin_remap_cache::CacheIo;
use crate::coin_remap_policy::Options;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub struct Files {
    pub root: PathBuf,
    pub state: PathBuf,
    pub cache: PathBuf,
    pub images: PathBuf,
    pub output: PathBuf,
    pub candidates: PathBuf,
    pub base: String,
}

fn durable_path(path: &Path) -> Result<PathBuf, String> {
    crate::coin_manifest::output_path(path)?;
    crate::tooling_environment::canonical_existing_prefix(path)
        .map_err(|_| "cannot resolve remap durable path".into())
}

fn durable_path_key(path: PathBuf) -> Result<PathBuf, String> {
    #[cfg(windows)]
    let path = PathBuf::from(
        path.to_str()
            .ok_or("remap durable path is not UTF-8")?
            .to_lowercase(),
    );
    Ok(path)
}

#[derive(Clone, Copy)]
enum DurableRole {
    State,
    Cache,
    Output,
    Candidates,
    Backup,
}

impl DurableRole {
    fn permits_shared_file(self, other: Self) -> bool {
        matches!(
            (self, other),
            (Self::Output, Self::Backup) | (Self::Backup, Self::Output)
        )
    }
}

fn distinct_durable_paths(root: &Path, paths: &[(DurableRole, &Path)]) -> Result<(), String> {
    let locks = durable_path(&root.join(".locks"))?;
    let mut protected = std::collections::BTreeSet::new();
    match std::fs::read_dir(&locks) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|_| "cannot inspect remap lock storage")?;
                let path = entry.path();
                crate::coin_provider_stage::physical(&path)?;
                if entry
                    .file_type()
                    .map_err(|_| "cannot inspect remap lock entry")?
                    .is_file()
                    && let Some(identity) = crate::locks::existing_file_identity(&path)
                        .map_err(|_| "cannot identify remap lock storage")?
                {
                    protected.insert(identity);
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("cannot inspect remap lock storage".into()),
    }
    let lock_key = durable_path_key(locks)?;
    let mut destinations = std::collections::BTreeSet::new();
    let mut identities = std::collections::BTreeMap::<_, Vec<DurableRole>>::new();
    for &(role, path) in paths {
        let resolved = durable_path(path)?;
        let identity = crate::locks::existing_file_identity(&resolved)
            .map_err(|_| "cannot identify remap durable file")?;
        let key = durable_path_key(resolved)?;
        if key.starts_with(&lock_key)
            || identity.is_some_and(|identity| protected.contains(&identity))
        {
            return Err("remap durable paths must not use lock storage".into());
        }
        if !destinations.insert(key) {
            return Err("remap durable paths and backup must be distinct".into());
        }
        if let Some(identity) = identity {
            let previous = identities.entry(identity).or_default();
            if previous
                .iter()
                .any(|previous| !role.permits_shared_file(*previous))
            {
                return Err("remap durable paths and backup must be distinct".into());
            }
            // Preserve every role so a valid map/backup pair cannot admit a third alias.
            previous.push(role);
        }
    }
    Ok(())
}

struct Disk<'a> {
    tg: &'a crate::telegram::Telegram,
    path: &'a Path,
    log: &'a crate::logging::RunLog,
}
impl CacheIo for Disk<'_> {
    fn list(&mut self, name: &str) -> Result<Vec<Value>, String> {
        self.tg
            .read_call(
                "getStickerSet",
                &std::collections::BTreeMap::from([("name".into(), name.into())]),
            )
            .map_err(|e| e.command_error())?["stickers"]
            .as_array()
            .cloned()
            .ok_or_else(|| "live remap set has no stickers".into())
    }
    fn signature(&mut self, sticker: &Value) -> Result<Vec<u8>, String> {
        let data = self
            .tg
            .download_bytes(
                sticker["file_id"]
                    .as_str()
                    .ok_or("remap sticker has no file ID")?,
                5,
            )
            .map_err(|e| e.command_error())?;
        crate::codec_image::remap_signature(&data)
    }
    fn save(&mut self, cache: &Value) -> Result<(), String> {
        crate::atomic::write_json(self.path, cache)
            .map_err(|_| "cannot checkpoint remap signatures")?;
        self.log
            .event("INFO", "coins", "remap signatures checkpointed");
        Ok(())
    }
    fn wait(&mut self, duration: std::time::Duration) {
        std::thread::sleep(duration);
    }
}
struct LocalSignatures {
    tickers: Vec<String>,
    signatures: Vec<Vec<f32>>,
    failed_images: usize,
}

fn local(directory: &Path, log: &crate::logging::RunLog) -> Result<LocalSignatures, String> {
    let mut paths = std::fs::read_dir(directory)
        .map_err(|_| "cannot enumerate remap source logos")?
        .map(|entry| {
            entry
                .map(|entry| entry.path())
                .map_err(|_| "cannot inspect remap source entry")
        })
        .collect::<Result<Vec<_>, _>>()?;
    paths.sort();
    let mut local = LocalSignatures {
        tickers: Vec::new(),
        signatures: Vec::new(),
        failed_images: 0,
    };
    for path in paths
        .into_iter()
        .filter(|path| path.extension().is_some_and(|value| value == "png"))
    {
        crate::coin_provider_stage::physical(&path)?;
        let ticker = path
            .file_stem()
            .and_then(|value| value.to_str())
            .ok_or("remap source name is not UTF-8")?
            .to_lowercase();
        let data = std::fs::read(&path).map_err(|_| "cannot read remap source logo")?;
        match crate::codec_image::remap_signature(&data) {
            Ok(bytes) => {
                local.tickers.push(ticker);
                local
                    .signatures
                    .push(bytes.into_iter().map(f32::from).collect());
            }
            Err(_) => {
                local.failed_images += 1;
                log.event("WARNING", "coins", "unreadable local remap source omitted");
            }
        }
    }
    Ok(local)
}

pub fn persist(
    root: &Path,
    output: &Path,
    candidates: &Path,
    decision: &crate::coin_remap_policy::Decision,
) -> Result<(), String> {
    persist_with_lease(root, output, candidates, decision, |path| {
        crate::locks::Lease::acquire(path, &crate::logging::utc())
    })
}

fn persist_with_lease(
    root: &Path,
    output: &Path,
    candidates: &Path,
    decision: &crate::coin_remap_policy::Decision,
    acquire: impl FnOnce(&Path) -> std::io::Result<crate::locks::Lease>,
) -> Result<(), String> {
    let Some(destination) = decision.destination else {
        return Ok(());
    };
    let backup = output.with_extension("prebroken.json");
    distinct_durable_paths(
        root,
        &[
            (DurableRole::Output, output),
            (DurableRole::Candidates, candidates),
            (DurableRole::Backup, &backup),
        ],
    )?;
    crate::coin_provider_recover::object(&backup, true)?;
    let target = if destination == "candidate" {
        candidates
    } else {
        output
    };
    crate::coin_manifest::output_path(target)?;
    if destination == "candidate" {
        return crate::atomic::write_json(target, &Value::Object(decision.mapping.clone()))
            .map_err(|_| "cannot save reviewable remap candidates".into());
    }
    let lock = crate::locks::canonical_map_path(root);
    crate::coin_manifest::output_path(&lock)?;
    let _map = acquire(&lock).map_err(|_| "canonical map is busy or unavailable")?;
    // Validate/read the current map only under its lock; backup bytes describe what we replace.
    if std::fs::symlink_metadata(output).is_ok() {
        crate::coin_provider_stage::physical(output)?;
        crate::coin_provider_recover::object(output, false)?;
        crate::coin_manifest::output_path(&backup)?;
        crate::coin_provider_recover::object(&backup, true)?;
        if !backup.exists() {
            let bytes = std::fs::read(output).map_err(|_| "cannot read map for remap backup")?;
            // Exclusive sibling publication refuses a competing backup, never overwrites one.
            let staged = crate::codec_video_encode::Staged::new(&backup, "json")?;
            let result = crate::atomic::write_bytes(&staged.0, &bytes)
                .map_err(|_| "cannot stage remap backup".to_owned())
                .and_then(|_| staged.publish(&backup).map(|_| ()));
            staged.clean()?;
            result?;
        }
    }
    crate::atomic::write_json(output, &Value::Object(decision.mapping.clone()))
        .map_err(|_| "cannot replace canonical remap map".into())
}

pub fn run(
    files: &Files,
    tg: &crate::telegram::Telegram,
    options: Options,
    log: &crate::logging::RunLog,
) -> Result<u8, String> {
    run_with_nearest(files, tg, options, log, crate::coin_remap_math::nearest)
}
fn run_with_nearest(
    files: &Files,
    tg: &crate::telegram::Telegram,
    options: Options,
    log: &crate::logging::RunLog,
    nearest: impl FnOnce(&[Vec<f32>], &[Vec<f32>]) -> Result<crate::coin_remap_policy::Nearest, String>,
) -> Result<u8, String> {
    run_with_effects(files, tg, options, log, nearest, |path| {
        crate::locks::Lease::acquire(path, &crate::logging::utc())
    })
}

fn run_with_effects(
    files: &Files,
    tg: &crate::telegram::Telegram,
    mut options: Options,
    log: &crate::logging::RunLog,
    nearest: impl FnOnce(&[Vec<f32>], &[Vec<f32>]) -> Result<crate::coin_remap_policy::Nearest, String>,
    acquire: impl FnOnce(&Path) -> std::io::Result<crate::locks::Lease>,
) -> Result<u8, String> {
    for path in [&files.root, &files.state, &files.images] {
        crate::coin_provider_stage::physical(path)?;
    }
    if !files.images.is_dir() {
        return Err("remap image source must be a directory".into());
    }
    let backup = files.output.with_extension("prebroken.json");
    distinct_durable_paths(
        &files.root,
        &[
            (DurableRole::State, &files.state),
            (DurableRole::Cache, &files.cache),
            (DurableRole::Output, &files.output),
            (DurableRole::Candidates, &files.candidates),
            (DurableRole::Backup, &backup),
        ],
    )?;
    crate::coin_provider_recover::object(&backup, true)?;
    let family = crate::locks::pack_family_path(&files.root, &files.base);
    crate::coin_manifest::output_path(&family)?;
    let _family = match crate::locks::Lease::acquire(&family, &crate::logging::utc()) {
        Ok(lease) => lease,
        Err(_) => {
            log.event("ERROR", "coins", "remap pack family is busy or unavailable");
            return Ok(4);
        }
    };
    let state = crate::coin_provider_recover::object(&files.state, false)?;
    let mut sets = state
        .get("sets")
        .and_then(Value::as_array)
        .ok_or("remap state has no sets")?
        .clone();
    if sets.iter().any(|set| set["index"].as_i64().is_none()) {
        return Err("remap set index must be an integer".into());
    }
    sets.sort_by_key(|set| set["index"].as_i64());
    let raw = Value::Object(crate::coin_provider_recover::object(&files.cache, true)?);
    let mut cache = crate::coin_remap_cache::load(&raw)?;
    let (incomplete, stats) = crate::coin_remap_cache::reconcile_inventory(
        &mut cache,
        sets.iter().map(|set| set["name"].as_str()),
        &mut Disk {
            tg,
            path: &files.cache,
            log,
        },
    )?;
    log.event(
        "INFO",
        "coins",
        &format!(
            "remap_cache retired_sigs={} retired_errors={} retained_errors={}",
            stats.retired_sigs, stats.retired_errors, stats.retained_errors
        ),
    );
    let local = local(&files.images, log)?;
    log.event(
        "INFO",
        "coins",
        &format!(
            "remap_local readable={} local_failed={}",
            local.tickers.len(),
            local.failed_images
        ),
    );
    options.failed_images = stats.retained_errors + local.failed_images;
    let failure_counts = format!(
        "local_failed={} remote_failed={} failed_images={}",
        local.failed_images, stats.retained_errors, options.failed_images
    );
    let sigs = cache["sigs"]
        .as_object()
        .ok_or("invalid remap signatures")?;
    if local.tickers.is_empty() || sigs.is_empty() {
        let summary = format!(
            "remap matched=0 far=0 ambiguous=0 apply={} exit=4 {failure_counts}; no usable local or live images",
            options.apply
        );
        log.event("INFO", "coins", &summary);
        println!("{summary}");
        return Ok(4);
    }
    let cids = sigs.keys().cloned().collect::<Vec<_>>();
    let live = sigs
        .values()
        .map(|value| {
            let bytes = STANDARD
                .decode(value.as_str().ok_or("invalid remap signature")?)
                .map_err(|_| "invalid remap signature base64")?;
            if bytes.len() != 1024 {
                return Err("invalid remap signature length");
            }
            Ok(bytes.into_iter().map(f32::from).collect::<Vec<_>>())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let nearest = nearest(&local.signatures, &live)?;
    let matches = crate::coin_remap_policy::matches(&local.tickers, &cids, nearest)?;
    options.incomplete_sets = incomplete.len();
    let decision = crate::coin_remap_policy::decide(&matches, options)?;
    log.event(
        "INFO",
        "coins",
        &format!(
            "remap_matched={} omitted_far={} ambiguous={} incomplete={} {failure_counts}",
            decision.mapping.len(),
            decision.far.len(),
            decision.ambiguous.len(),
            incomplete.len()
        ),
    );
    persist_with_lease(
        &files.root,
        &files.output,
        &files.candidates,
        &decision,
        acquire,
    )?;
    println!(
        "remap matched={} far={} ambiguous={} apply={} exit={} {failure_counts}",
        decision.mapping.len(),
        decision.far.len(),
        decision.ambiguous.len(),
        options.apply,
        decision.code
    );
    if decision.code == 3 && decision.destination == Some("candidate") {
        let guidance = "Review the --candidates file and repair failed inputs before reapplying.";
        log.event("INFO", "coins", guidance);
        println!("{guidance}");
    }
    Ok(decision.code)
}

#[cfg(test)]
#[path = "../tests/baseline_coin_providers_support/remap_units.rs"]
mod baseline_remap_tests;

#[cfg(test)]
#[path = "../tests/baseline_coin_state_support/remap_backup_units.rs"]
mod baseline_coin_state_remap_tests;
