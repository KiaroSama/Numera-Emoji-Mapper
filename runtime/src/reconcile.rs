//! Identity-backed live reconciliation. Unexamined evidence is never a foreign sticker.
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

type Result<T> = std::result::Result<T, String>;
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn strings(v: Option<&Value>) -> Result<Vec<String>> {
    v.and_then(Value::as_array)
        .ok_or("keys must be a list")?
        .iter()
        .map(|v| {
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| "invalid key".into())
        })
        .collect()
}

#[derive(Debug, PartialEq)]
pub enum NearMatch {
    Missing,
    Unique(String),
    Ambiguous,
    Undecidable,
}

pub async fn near_catalog<F>(
    items: &[Value],
    fmt: &str,
    probe: Option<u64>,
    lookup: &str,
    mut compare: F,
) -> Result<NearMatch>
where
    F: AsyncFnMut(&Value) -> Result<Option<bool>>,
{
    let Some(probe) = probe else {
        return Ok(if fmt == "animated" {
            NearMatch::Missing
        } else {
            NearMatch::Undecidable
        });
    };
    let mut verified = Vec::new();
    let mut unknown = false;
    for item in items.iter().filter(|item| text(item, "fmt") == fmt) {
        let key = text(item, "content_key");
        let digest_match = fmt == "video"
            && (key == lookup
                || key.matches(':').count() == 2
                    && key.rsplit(':').next() == lookup.split_once(':').map(|(_, v)| v));
        let close = item.get("phash").is_none_or(Value::is_null)
            || item["phash"]
                .as_u64()
                .is_some_and(|hash| (hash ^ probe).count_ones() <= 2)
            || digest_match;
        if !close {
            continue;
        }
        match compare(item).await? {
            Some(true) => verified.push(key.to_owned()),
            None => unknown = true,
            Some(false) => {}
        }
    }
    Ok(if verified.len() > 1 {
        NearMatch::Ambiguous
    } else if unknown {
        NearMatch::Undecidable
    } else if let Some(key) = verified.pop() {
        NearMatch::Unique(key)
    } else {
        NearMatch::Missing
    })
}

pub fn open(set: &Value) -> bool {
    let keys = set
        .get("keys")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let logo = set.get("logo").and_then(Value::as_bool).unwrap_or(false);
    set.get("live").and_then(Value::as_u64) == Some(keys as u64 + u64::from(logo))
}
#[derive(serde::Deserialize, serde::Serialize)]
pub(crate) struct PublishReceipt {
    pub(crate) custom_emoji_id: String,
    pub(crate) file_unique_id: String,
    pub(crate) item_key: String,
    pub(crate) content_sha256: String,
    pub(crate) slot_index: usize,
    pub(crate) recorded_at_utc: String,
}

type Receipts = BTreeMap<String, Vec<PublishReceipt>>;

fn receipt_path(data: &std::path::Path) -> std::path::PathBuf {
    // Keep the sidecar out of legacy publish_*.json state discovery.
    data.join("receipts").join("publish_receipts.json")
}

fn read_receipts(path: &std::path::Path) -> Result<Receipts> {
    crate::tooling_environment::reject_links(path, "publish receipts cannot follow links")?;
    match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|e| format!("invalid publish receipts: {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("cannot read publish receipts: {e}")),
    }
}

pub(crate) fn publish_receipts(data: &std::path::Path, set: &str) -> Result<Vec<PublishReceipt>> {
    Ok(read_receipts(&receipt_path(data))?
        .remove(set)
        .unwrap_or_default())
}

pub(crate) fn save_publish_receipt(
    data: &std::path::Path,
    set: &str,
    key: &str,
    observed: &Value,
) -> Result<()> {
    let (file_unique_id, custom_emoji_id) = identity(&observed["sticker"]);
    let content_sha256 = text(observed, "content_sha256");
    let slot_index = observed["slot_index"]
        .as_u64()
        .and_then(|slot| usize::try_from(slot).ok());
    let Some(slot_index) = slot_index else {
        return Err("confirmed sticker lacks an observed slot".into());
    };
    if file_unique_id.is_empty()
        || custom_emoji_id.is_empty()
        || key.is_empty()
        || slot_index >= 200
        || content_sha256.len() != 64
        || !content_sha256.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("confirmed sticker lacks receipt identity".into());
    }
    let path = receipt_path(data);
    let directory = path.parent().ok_or("publish receipts have no directory")?;
    crate::tooling_environment::reject_links(directory, "publish receipts cannot follow links")?;
    std::fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    // Different pack families can share this data root. Serialize their short read/replace steps.
    let _lease =
        crate::locks::Lease::acquire(&directory.join("write.lock"), &crate::logging::utc())
            .map_err(|e| format!("cannot lock publish receipts: {e}"))?;
    let mut all = read_receipts(&path)?;
    let rows = all.entry(set.to_owned()).or_default();
    if rows.iter().any(|r| r.custom_emoji_id == custom_emoji_id) {
        if rows.iter().any(|r| {
            r.custom_emoji_id == custom_emoji_id
                && r.file_unique_id == file_unique_id
                && r.item_key == key
                && r.slot_index == slot_index
                && r.content_sha256 == content_sha256
        }) {
            return Ok(());
        }
        return Err("conflicting receipt for a confirmed custom emoji ID".into());
    }
    rows.push(PublishReceipt {
        custom_emoji_id,
        file_unique_id,
        item_key: key.into(),
        content_sha256: content_sha256.into(),
        slot_index,
        recorded_at_utc: crate::logging::iso_utc(),
    });
    rows.sort_by_key(|receipt| receipt.slot_index);
    crate::atomic::write_json(&path, &all).map_err(|e| format!("cannot save publish receipts: {e}"))
}

pub(crate) fn receipt_verdict(receipts: &[PublishReceipt], live: &[Value]) -> &'static str {
    if receipts.is_empty() {
        return "unverified_legacy";
    }
    let mut slots = BTreeSet::new();
    let mut incomplete = false;
    for receipt in receipts {
        if !slots.insert(receipt.slot_index) {
            return "drift_detected";
        }
        let Some(sticker) = live.get(receipt.slot_index) else {
            return "drift_detected";
        };
        let (fuid, cid) = identity(sticker);
        if (!fuid.is_empty() && fuid != receipt.file_unique_id)
            || (!cid.is_empty() && cid != receipt.custom_emoji_id)
        {
            return "drift_detected";
        }
        incomplete |= fuid.is_empty() || cid.is_empty();
    }
    if incomplete || slots.len() != live.len() {
        "unverified_legacy"
    } else {
        "verified_exact"
    }
}

#[cfg(test)]
#[test]
fn receipts_distinguish_exact_drift_and_unknown() {
    let receipt = PublishReceipt {
        custom_emoji_id: "1".into(),
        file_unique_id: "file".into(),
        item_key: "s:k".into(),
        content_sha256: "a".repeat(64),
        slot_index: 0,
        recorded_at_utc: "fixture".into(),
    };
    let live = json!({"custom_emoji_id":"1","file_unique_id":"file"});
    assert_eq!(
        receipt_verdict(&[], std::slice::from_ref(&live)),
        "unverified_legacy"
    );
    let rows = [receipt];
    assert_eq!(
        receipt_verdict(&rows, std::slice::from_ref(&live)),
        "verified_exact"
    );
    assert_eq!(
        receipt_verdict(&rows, &[json!({"custom_emoji_id":"1"})]),
        "unverified_legacy"
    );
    assert_eq!(
        receipt_verdict(
            &rows,
            &[
                json!({"custom_emoji_id":"2","file_unique_id":"other"}),
                live
            ]
        ),
        "drift_detected"
    );
}

pub fn identity(sticker: &Value) -> (String, String) {
    (
        text(sticker, "file_unique_id").into(),
        text(sticker, "custom_emoji_id").into(),
    )
}

// The I/O caller resolves content with the exact media adapter and supplies one
// result per sticker. Null is a proven miss; an error never enters this function.
pub fn reconcile(request: &Value) -> Result<Value> {
    let mut set = request.get("set").cloned().ok_or("missing set")?;
    let live = request
        .get("stickers")
        .and_then(Value::as_array)
        .ok_or("missing live stickers")?;
    let resolved = request
        .get("resolved")
        .and_then(Value::as_array)
        .ok_or("missing identity evidence")?;
    if resolved.len() != live.len() {
        return Err("incomplete identity evidence".into());
    }
    let publications = request
        .get("publications")
        .and_then(Value::as_object)
        .ok_or("missing publication identities")?;
    let seen = request
        .get("seen")
        .and_then(Value::as_object)
        .ok_or("missing known file identities")?;
    let mut keys = strings(set.get("keys"))?;
    let offset = usize::from(set.get("logo").and_then(Value::as_bool).unwrap_or(false));
    if live.len() < offset + keys.len() {
        return Err("live set is smaller than its recorded manifest".into());
    }
    for (i, key) in keys.iter().enumerate() {
        let sticker = &live[i + offset];
        let (fuid, cid) = identity(sticker);
        let recorded = publications.get(key).and_then(Value::as_str);
        let known = seen.get(&fuid).and_then(Value::as_str);
        if !cid.is_empty() && recorded == Some(&cid)
            || known == Some(key)
            || resolved[i + offset].as_str() == Some(key)
        {
            continue;
        }
        return Err(format!(
            "live position {} no longer proves recorded key {key}",
            i + offset
        ));
    }
    let start = offset + keys.len();
    let mut records = Vec::new();
    for (i, value) in resolved.iter().enumerate().skip(start) {
        if value.is_null() {
            if resolved[i + 1..].iter().any(|v| v.as_str().is_some()) {
                return Err("foreign sticker precedes an unrecorded catalog item; refusing positional attribution".into());
            }
            break;
        }
        let key = value.as_str().ok_or("unresolvable live identity")?;
        if keys.iter().any(|k| k == key) {
            return Err(format!("live set holds {key} twice"));
        }
        keys.push(key.into());
        records.push(json!({"content_key":key,"custom_emoji_id":live[i].get("custom_emoji_id").cloned().unwrap_or(Value::Null),
            "file_unique_id":live[i].get("file_unique_id").cloned().unwrap_or(Value::Null)}));
    }
    set["keys"] = json!(keys);
    set["live"] = json!(live.len());
    Ok(json!({"set":set,"publications":records}))
}

pub fn confirm(request: &Value) -> Result<Value> {
    let before = request
        .get("before")
        .and_then(Value::as_array)
        .ok_or("missing before identities")?;
    let after = request
        .get("after")
        .and_then(Value::as_array)
        .ok_or("missing after stickers")?;
    let old = before.iter().map(identity).collect::<BTreeSet<_>>();
    let new = after
        .iter()
        .filter(|s| {
            let id = identity(s);
            (!id.0.is_empty() || !id.1.is_empty()) && !old.contains(&id)
        })
        .collect::<Vec<_>>();
    if new.len() != 1 {
        return Err(format!(
            "{} new identities appeared; expected exactly one",
            new.len()
        ));
    }
    if request.get("same_image").and_then(Value::as_bool) != Some(true) {
        return Err("new sticker content cannot be proven ours".into());
    }
    let key = text(request, "content_key");
    if key.is_empty() {
        return Err("missing content key".into());
    }
    if let Some(owner) = request.get("known_owner").and_then(Value::as_str)
        && owner != key
    {
        return Err("new sticker already belongs to another key".into());
    }
    Ok(new[0].clone())
}

pub fn pending(
    items: &[Value],
    plan: &[String],
    published: &BTreeSet<String>,
    skipped: &BTreeSet<String>,
) -> Result<Vec<String>> {
    let map = items
        .iter()
        .map(|v| (text(v, "content_key"), v))
        .collect::<BTreeMap<_, _>>();
    let pos = items
        .iter()
        .enumerate()
        .map(|(i, v)| (text(v, "content_key"), i))
        .collect::<BTreeMap<_, _>>();
    let mut keys = plan
        .iter()
        .filter(|k| {
            map.get(k.as_str())
                .is_some_and(|v| v.get("included").and_then(Value::as_bool) == Some(true))
                && !published.contains(*k)
                && !skipped.contains(*k)
        })
        .cloned()
        .collect::<Vec<_>>();
    keys.sort_by_key(|k| pos.get(k.as_str()).copied().unwrap_or(pos.len()));
    Ok(keys)
}
