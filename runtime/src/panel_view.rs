//! The panel's pure card model. Membership is never inferred from list position.
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

type Result<T> = std::result::Result<T, String>;
fn string<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v.get(k)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("missing {k}"))
}
fn first(v: &Value, k: &str) -> Option<String> {
    v.get(k)
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .map(str::to_owned)
}
fn format_order(fmt: &str) -> u8 {
    match fmt {
        "static" => 0,
        "video" => 1,
        "animated" => 2,
        _ => 9,
    }
}

pub fn packs_named(data: &std::path::Path, wanted: &[u64]) -> Result<Value> {
    let mut paths = std::fs::read_dir(data)
        .map_err(|e| e.to_string())?
        .filter_map(std::result::Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.starts_with("publish_") && s.ends_with(".json"))
        })
        .collect::<Vec<_>>();
    paths.sort();
    let mut out = serde_json::Map::new();
    for path in paths {
        let Ok(bytes) = std::fs::read(path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(sets) = doc.get("sets").and_then(Value::as_array) {
            for set in sets {
                if let (Some(n), Some(name)) = (
                    set.get("index").and_then(Value::as_u64),
                    set.get("name").and_then(Value::as_str),
                ) && wanted.contains(&n)
                    && !name.is_empty()
                {
                    out.insert(name.into(), json!(n));
                }
            }
        }
    }
    Ok(json!(out))
}

/// Infer the single owning bot username offline from published Telegram set names (`*_by_<bot>`).
/// Returns `None` when no sets are present, any name lacks a valid suffix, or owners differ.
pub fn bot_from_keep_sets(keep: &Value) -> Option<String> {
    let names = keep.as_object()?;
    if names.is_empty() {
        return None;
    }
    let mut found: Option<String> = None;
    for set_name in names.keys() {
        let (_, suffix) = set_name.rsplit_once("_by_")?;
        let candidate = suffix.trim().to_lowercase();
        if candidate.is_empty() {
            return None;
        }
        match &found {
            None => found = Some(candidate),
            Some(prev) if prev == &candidate => {}
            Some(_) => return None,
        }
    }
    found
}

pub fn copy_id(label: &str) -> String {
    let Some(raw) = label.strip_prefix("premium-id:") else {
        return String::new();
    };
    let raw = raw.strip_suffix('\n').unwrap_or(raw);
    if !raw.is_empty() && raw.chars().all(crate::emoji_ids::decimal) {
        raw.into()
    } else {
        String::new()
    }
}
pub fn copy_id_for_item(item: &Value, label: &str) -> String {
    if let Some(raw) = item.get("custom_emoji_id").and_then(Value::as_str) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && trimmed.chars().all(crate::emoji_ids::decimal) {
            return trimmed.into();
        }
    }
    copy_id(label)
}

pub fn similarity(items: &[Value]) -> Result<Vec<Value>> {
    let mut formats = Vec::new();
    for item in items {
        let fmt = string(item, "fmt")?;
        if !formats.contains(&fmt) {
            formats.push(fmt)
        }
    }
    formats.sort_by_key(|f| format_order(f));
    let mut out = Vec::new();
    for fmt in formats {
        let group = items
            .iter()
            .filter(|i| i.get("fmt").and_then(Value::as_str) == Some(fmt))
            .collect::<Vec<_>>();
        let mut hashes = Vec::new();
        let mut hashed = Vec::new();
        let mut plain = Vec::new();
        for item in group {
            match item.get("phash") {
                None | Some(Value::Null) => plain.push(item.clone()),
                Some(h) => {
                    hashes.push(h.as_u64().ok_or("invalid perceptual hash")?);
                    hashed.push(item);
                }
            }
        }
        for i in crate::similarity::greedy(&hashes) {
            out.push(hashed[i].clone())
        }
        out.extend(plain);
    }
    Ok(out)
}

pub fn resolve_media_path(data_dir: &std::path::Path, raw: &str) -> Option<std::path::PathBuf> {
    if raw.is_empty() || raw.contains('\0') {
        return None;
    }
    let normalized = raw.replace('\\', "/");
    let candidate = std::path::Path::new(&normalized);
    if candidate.is_absolute() {
        return Some(std::path::PathBuf::from(raw));
    }
    let mut clean = std::path::PathBuf::new();
    for component in candidate.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::Normal(part) => clean.push(part),
            std::path::Component::ParentDir
            | std::path::Component::RootDir
            | std::path::Component::Prefix(_) => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        return None;
    }
    let base = data_dir.canonicalize().ok()?;
    let joined = base.join(&clean);
    let resolved = joined.canonicalize().ok()?;
    (resolved.starts_with(&base) && resolved.is_file()).then_some(resolved)
}

pub fn build(request: Value) -> Result<Value> {
    let items = request
        .get("items")
        .and_then(Value::as_array)
        .ok_or("missing items")?;
    let published = request
        .get("published")
        .and_then(Value::as_array)
        .ok_or("missing published")?
        .iter()
        .map(|v| v.as_str().map(str::to_owned).ok_or("invalid published key"))
        .collect::<std::result::Result<BTreeSet<_>, _>>()?;
    let where_sets = request
        .get("published_sets")
        .and_then(Value::as_object)
        .ok_or("missing published_sets")?;
    let keep = request
        .get("keep_sets")
        .and_then(Value::as_object)
        .ok_or("missing keep_sets")?;
    let show = request
        .get("show_published")
        .and_then(Value::as_bool)
        .ok_or("missing show_published")?;
    let branded = request
        .get("branded")
        .and_then(Value::as_bool)
        .ok_or("missing branded")?;
    let logo_path = request
        .get("logo_path")
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut view = Vec::new();
    let mut paths = BTreeMap::new();
    let mut hidden = 0;
    if branded && keep.is_empty() {
        view.push(json!({"key":"__brand_logo__","fmt":"static","label":"Brand logo (auto-added on publish)","emoji":"","included":true,"isLogo":true}));
        paths.insert("__brand_logo__".to_owned(), logo_path.to_owned());
    }
    let mut seen = BTreeSet::new();
    for item in items {
        let key = string(item, "content_key")?;
        let set = where_sets.get(key).and_then(Value::as_str);
        let pack = if !show {
            set.and_then(|s| keep.get(s))
        } else {
            None
        };
        if !show && published.contains(key) && pack.is_none() {
            hidden += 1;
            continue;
        }
        let label = first(item, "keywords")
            .or_else(|| first(item, "emojis"))
            .unwrap_or_else(|| key.chars().skip(2).take(8).collect());
        let mut card = json!({"key":key,"fmt":string(item,"fmt")?,"label":label,"copyId":copy_id_for_item(item, &label),
            "emoji":first(item,"emojis").unwrap_or_default(),"included":item.get("included").and_then(Value::as_bool).ok_or("invalid inclusion")?});
        if let Some(sources) = item["sources"].as_array() {
            let source_sets = sources
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty() && !s.starts_with("local:") && *s != "bot-inventory")
                .collect::<Vec<_>>();
            if !source_sets.is_empty() {
                card["sourceSets"] = json!(source_sets);
            }
        }
        if let Some(n) = pack {
            let n = n.as_u64().filter(|n| *n > 0).ok_or("invalid pack index")?;
            card["pack"] = json!(n);
            if branded && !keep.is_empty() && seen.insert(n) {
                let logo_key = format!("__logo_pack_{n}__");
                view.push(json!({"key":logo_key,"fmt":"static","label":format!("Brand logo (live in pack {n})"),"emoji":"","included":true,"isLogo":true,"pack":n}));
                paths.insert(logo_key, logo_path.to_owned());
            }
        }
        paths.insert(key.to_owned(), string(item, "file_path")?.to_owned());
        view.push(card);
    }
    Ok(json!({"view":view,"by_key":paths,"hidden":hidden}))
}

#[cfg(test)]
mod path_resolution_tests {
    use super::{copy_id_for_item, resolve_media_path};
    use serde_json::json;

    #[test]
    fn copy_id_prefers_published_custom_emoji_id_with_label_fallback() {
        let published = json!({"custom_emoji_id": "5787539586083201101"});
        assert_eq!(copy_id_for_item(&published, "logo"), "5787539586083201101");
        assert_eq!(
            copy_id_for_item(&published, "premium-id:5226660202035554522"),
            "5787539586083201101"
        );
        let unpublished = json!({"custom_emoji_id": ""});
        assert_eq!(
            copy_id_for_item(&unpublished, "premium-id:5226660202035554522"),
            "5226660202035554522"
        );
        assert_eq!(copy_id_for_item(&json!({}), "logo"), "");
    }

    #[test]
    fn resolves_relative_catalog_paths_and_blocks_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("media").join("static");
        std::fs::create_dir_all(&nested).unwrap();
        let img = nested.join("sample.png");
        std::fs::write(&img, b"png").unwrap();

        let expected = img.canonicalize().unwrap();
        assert_eq!(
            resolve_media_path(dir.path(), r"media\static\sample.png"),
            Some(expected.clone())
        );
        assert_eq!(
            resolve_media_path(dir.path(), "./media/static/sample.png"),
            Some(expected.clone())
        );
        assert_eq!(
            resolve_media_path(dir.path(), &img.to_string_lossy()),
            Some(img)
        );
        assert_eq!(resolve_media_path(dir.path(), "../escape.png"), None);
        assert_eq!(
            resolve_media_path(dir.path(), r"media\..\..\escape.png"),
            None
        );
        assert_eq!(resolve_media_path(dir.path(), ""), None);
        assert_eq!(resolve_media_path(dir.path(), "media\0bad.png"), None);
    }
}
