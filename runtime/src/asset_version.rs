//! Asset cache keys use truncated SHA-256 hex digests for content versioning.
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

type Stamp = Vec<Option<(SystemTime, u64)>>;
type Versions = (String, String);
type CachedVersions = (PathBuf, Stamp, Versions);
static LAST: Mutex<Option<CachedVersions>> = Mutex::new(None);

fn stamp(assets: &Path) -> std::io::Result<Stamp> {
    PANEL_SCRIPTS
        .iter()
        .copied()
        .chain(["logo-128.png"])
        .map(|name| {
            match std::fs::metadata(assets.join(name)) {
                Ok(meta) => Ok(Some((meta.modified()?, meta.len()))),
                // Older loose asset trees still load; package verification requires the filter.
                Err(error)
                    if name == "panel-filter.js"
                        && error.kind() == std::io::ErrorKind::NotFound =>
                {
                    Ok(None)
                }
                Err(error) => Err(error),
            }
        })
        .collect()
}

/// Browser modules covered by the panel's immutable asset version.
pub const PANEL_SCRIPTS: &[&str] = &[
    "panel-grid.js",
    "panel-motion.js",
    "panel-save.js",
    "panel-drag.js",
    "panel-actions.js",
    "panel-holding.js",
    "panel-draft.js",
    "panel-filter.js",
];

pub fn versions(root: &Path) -> std::io::Result<(String, String)> {
    let assets = root.join("assets");
    let before = stamp(&assets)?;
    if let Ok(cache) = LAST.lock()
        && let Some((path, metadata, versions)) = cache.as_ref()
        && *path == assets
        && *metadata == before
    {
        return Ok(versions.clone());
    }
    let text = PANEL_SCRIPTS
        .iter()
        .zip(&before)
        .filter_map(|(name, stamp)| stamp.is_some().then_some(name))
        .map(|name| {
            std::fs::read_to_string(assets.join(name))
                .map(|text| text.replace("\r\n", "\n").replace('\r', "\n"))
        })
        .collect::<std::io::Result<Vec<_>>>()?
        .join("\n");
    let script = Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let icon = Sha256::digest(std::fs::read(assets.join("logo-128.png"))?)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let versions = (script[..12].to_owned(), icon[..12].to_owned());
    if stamp(&assets)? == before
        && let Ok(mut cache) = LAST.lock()
    {
        *cache = Some((assets, before, versions.clone()));
    }
    Ok(versions)
}
