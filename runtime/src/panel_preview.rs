//! Native preview cache policy; the adapter only returns exact rendered codec bytes.
use crate::media_adapter::MediaCodec;
use crate::media_native_adapter::NativeMediaAdapter;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicU64, Ordering},
};
use tokio::sync::{Mutex, Semaphore};

static NEXT: AtomicU64 = AtomicU64::new(0);
const MEM_CACHE_MAX_BYTES: usize = 16 * 1024 * 1024;
const MEM_CACHE_MAX_ENTRY: usize = 2 * 1024 * 1024;

#[derive(Default)]
struct MemCache {
    bytes: usize,
    entries: HashMap<PathBuf, (u64, u128, Arc<[u8]>)>,
    order: VecDeque<PathBuf>,
}

fn mem_cache() -> &'static std::sync::Mutex<MemCache> {
    static CACHE: OnceLock<std::sync::Mutex<MemCache>> = OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(MemCache::default()))
}

pub(crate) fn file_stamp(path: &Path) -> Option<(u64, u128)> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    Some((meta.len(), mtime))
}

pub(crate) fn read_file_cached(path: &Path) -> Result<(Vec<u8>, u64, u128), String> {
    let (len, mtime) = file_stamp(path).ok_or_else(|| "file not found".to_owned())?;
    if len as usize <= MEM_CACHE_MAX_ENTRY
        && let Ok(mut cache) = mem_cache().lock()
        && let Some((c_len, c_mtime, data)) = cache.entries.get(path)
        && *c_len == len
        && *c_mtime == mtime
    {
        let out = data.to_vec();
        cache.order.retain(|p| p != path);
        cache.order.push_back(path.to_path_buf());
        return Ok((out, len, mtime));
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() <= MEM_CACHE_MAX_ENTRY
        && let Ok(mut cache) = mem_cache().lock()
    {
        let arc: Arc<[u8]> = Arc::from(bytes.as_slice());
        if let Some((_, _, old)) = cache.entries.remove(path) {
            cache.bytes = cache.bytes.saturating_sub(old.len());
            cache.order.retain(|p| p != path);
        }
        while cache.bytes + arc.len() > MEM_CACHE_MAX_BYTES {
            let Some(evicted) = cache.order.pop_front() else {
                break;
            };
            if let Some((_, _, old)) = cache.entries.remove(&evicted) {
                cache.bytes = cache.bytes.saturating_sub(old.len());
            }
        }
        cache.bytes += arc.len();
        cache.order.push_back(path.to_path_buf());
        cache.entries.insert(path.to_path_buf(), (len, mtime, arc));
    }
    Ok((bytes, len, mtime))
}

fn read_cached(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(meta) if meta.is_file() && meta.len() > 0 => {
            read_file_cached(path).map(|(b, _, _)| Some(b))
        }
        Ok(_) => Err("preview cache entry is not a regular file".into()),
        Err(e) => Err(e.to_string()),
    }
}

pub struct Previews<M = NativeMediaAdapter> {
    adapter: M,
    cache: PathBuf,
    renders: Semaphore,
    locks: Mutex<std::collections::BTreeMap<PathBuf, Arc<Mutex<()>>>>,
}
impl<M: MediaCodec> Previews<M> {
    pub fn new(adapter: M, data: &Path, workers: usize) -> Self {
        Self {
            adapter,
            cache: data.join("preview"),
            renders: Semaphore::new(workers.clamp(2, 8)),
            locks: Mutex::new(std::collections::BTreeMap::new()),
        }
    }
    fn destination(
        &self,
        key: &str,
        source: &Path,
        fps: u64,
        still: bool,
        size: u64,
    ) -> Result<PathBuf, String> {
        destination_path(&self.cache, key, source, fps, still, size)
    }
    pub async fn warm(&self, view: &serde_json::Value, maximum_fps: u64) -> serde_json::Value {
        self.warm_selected(view, maximum_fps, None).await
    }
    /// Prime a small first viewport with stills. Moving previews are rendered
    /// on demand, so opening a large catalog never starts a full animation batch.
    pub async fn warm_initial(
        &self,
        view: &serde_json::Value,
        maximum_fps: u64,
    ) -> serde_json::Value {
        self.warm_selected(view, maximum_fps, Some(8)).await
    }
    async fn warm_selected(
        &self,
        view: &serde_json::Value,
        maximum_fps: u64,
        initial_limit: Option<usize>,
    ) -> serde_json::Value {
        let (mut rendered, mut cached, mut failed) = (0, 0, 0);
        if let Some(cards) = view["view"].as_array() {
            let cards = cards
                .iter()
                .filter(|card| card["isLogo"] != true)
                .take(initial_limit.unwrap_or(usize::MAX))
                .collect::<Vec<_>>();
            for (size, fps) in [(104, maximum_fps.min(15)), (72, maximum_fps.min(10))] {
                for card in &cards {
                    let Some(key) = card["key"].as_str().filter(|key| !key.is_empty()) else {
                        continue;
                    };
                    let Some(raw_source) = view["by_key"][key].as_str() else {
                        continue;
                    };
                    let data_dir = self.cache.parent().unwrap_or(&self.cache);
                    let Some(resolved_source) =
                        crate::panel_view::resolve_media_path(data_dir, raw_source)
                    else {
                        continue;
                    };
                    let source = resolved_source.as_path();
                    let moving = matches!(card["fmt"].as_str(), Some("animated" | "video"));
                    let modes: &[bool] = if moving && initial_limit.is_some() {
                        &[true]
                    } else if moving {
                        &[true, false]
                    } else if size == 72 && card["included"] == false {
                        &[true]
                    } else {
                        &[]
                    };
                    for &still in modes {
                        if self
                            .destination(key, source, fps, still, size)
                            .is_ok_and(|p| p.is_file())
                        {
                            cached += 1;
                        } else if self.bytes(key, source, fps, still, size).await.is_ok() {
                            rendered += 1;
                        } else {
                            failed += 1;
                        }
                    }
                }
            }
        }
        serde_json::json!({"rendered":rendered,"cached":cached,"failed":failed})
    }
    pub fn preview_etag(
        &self,
        key: &str,
        source: &Path,
        fps: u64,
        still: bool,
        size: u64,
    ) -> Option<String> {
        let dest = destination_path(&self.cache, key, source, fps, still, size).ok()?;
        let (len, mtime) = file_stamp(&dest)?;
        Some(format!("\"{len:x}-{mtime:x}\""))
    }
    pub async fn bytes(
        &self,
        key: &str,
        source: &Path,
        fps: u64,
        still: bool,
        size: u64,
    ) -> Result<Vec<u8>, String> {
        let (owned_key, owned_source) = (key.to_owned(), source.to_path_buf());
        let cache = self.cache.clone();
        let dest = tokio::task::spawn_blocking(move || {
            destination_path(&cache, &owned_key, &owned_source, fps, still, size)
        })
        .await
        .map_err(|e| e.to_string())??;
        let ext = source
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let lock = {
            let mut locks = self.locks.lock().await;
            locks.retain(|_, lock| Arc::strong_count(lock) > 1);
            locks
                .entry(dest.clone())
                .or_insert_with(|| Arc::new(Mutex::new(())))
                .clone()
        };
        let guard = lock.lock().await;
        let result = async {
            let (cached, staged) = {
                let (dest, source, cache) =
                    (dest.clone(), source.to_path_buf(), self.cache.clone());
                tokio::task::spawn_blocking(move || -> Result<_, String> {
                    if let Some(bytes) = read_cached(&dest)? {
                        return Ok((Some(bytes), None));
                    }
                    if !std::fs::symlink_metadata(source).is_ok_and(|meta| meta.is_file()) {
                        return Err("preview source must be a regular non-symlink file".into());
                    }
                    std::fs::create_dir_all(cache).map_err(|e| e.to_string())?;
                    loop {
                        let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
                        let tmp = dest
                            .with_extension(format!("{}-{sequence}.tmp.webp", std::process::id()));
                        match std::fs::symlink_metadata(&tmp) {
                            Ok(_) => continue,
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                                return Ok((None, Some(Staged(tmp))));
                            }
                            Err(e) => return Err(e.to_string()),
                        }
                    }
                })
                .await
                .map_err(|e| e.to_string())??
            };
            if let Some(bytes) = cached {
                return Ok(bytes);
            }
            let staged = staged.ok_or("preview staging unavailable")?;
            let _render = self
                .renders
                .acquire()
                .await
                .map_err(|_| "preview renderer stopped")?;
            let fmt = match ext.as_str() {
                "tgs" => "animated",
                "webm" => "video",
                _ => "static",
            };
            self.adapter
                .call(
                    serde_json::json!({"operation":"preview","source":source,"format":fmt,
            "key":key,"fps":fps,"size":size,"still":still,"output":staged.0}),
                )
                .await?;
            let published = dest.clone();
            tokio::task::spawn_blocking(move || {
                let bytes = read_cached(&staged.0)?
                    .filter(|bytes| !bytes.is_empty())
                    .ok_or("empty preview renderer output")?;
                match crate::atomic::publish_new(&staged.0, &published) {
                    Ok(()) => Ok(bytes),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                        read_cached(&published)?
                            .filter(|bytes| !bytes.is_empty())
                            .ok_or_else(|| "preview cache winner is missing or empty".into())
                    }
                    Err(e) => Err(e.to_string()),
                }
            })
            .await
            .map_err(|e| e.to_string())?
        }
        .await;
        drop(guard);
        let mut locks = self.locks.lock().await;
        if Arc::strong_count(&lock) == 2 {
            locks.remove(&dest);
        }
        result
    }
}
fn destination_path(
    cache: &Path,
    key: &str,
    source: &Path,
    fps: u64,
    still: bool,
    size: u64,
) -> Result<PathBuf, String> {
    if key.contains('/')
        || key.contains('\\')
        || ![52, 72, 104].contains(&size)
        || !(1..=30).contains(&fps)
    {
        return Err("invalid preview parameters".into());
    }
    let ext = source
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext == "tgs" && size == 104 {
        let legacy = cache.join(format!(
            "{}@{}.webp",
            key.replace(':', "_"),
            if still {
                "still".into()
            } else {
                fps.to_string()
            }
        ));
        if legacy.is_file() {
            return Ok(legacy);
        }
    }
    let digest = Sha256::digest(key.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let tier = if still {
        "still".into()
    } else if ext == "webm" {
        format!("v{fps}")
    } else {
        fps.to_string()
    };
    Ok(cache.join(format!("{digest}@{tier}-{size}.webp")))
}
struct Staged(PathBuf);
impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(test)]
#[path = "../tests/baseline_panel_views_support/preview_private_tests.rs"]
mod baseline_preview_tests;
