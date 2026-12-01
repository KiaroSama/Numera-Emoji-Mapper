//! Upload/readback effects shared by both builders without imposing catalog storage.
use crate::{
    media_adapter::{MediaAdapter, MediaCodec},
    telegram::{ApiError, SetState, Telegram, input_sticker, upload},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key].as_str().ok_or_else(|| format!("missing {key}"))
}
fn complete_identities(stickers: &[Value]) -> Option<BTreeSet<(String, String)>> {
    let mut fuids = BTreeSet::new();
    let mut cids = BTreeSet::new();
    let mut identities = BTreeSet::new();
    for sticker in stickers {
        let identity = crate::reconcile::identity(sticker);
        if identity.0.is_empty()
            || identity.1.is_empty()
            || !fuids.insert(identity.0.clone())
            || !cids.insert(identity.1.clone())
        {
            return None;
        }
        identities.insert(identity);
    }
    Some(identities)
}
pub struct UploadEffect<'a, M = MediaAdapter> {
    pub tg: &'a Telegram,
    pub media: &'a M,
    pub data: &'a Path,
    pub runtime: &'a tokio::runtime::Runtime,
}
impl<M: MediaCodec> UploadEffect<'_, M> {
    pub fn live(&self, name: &str) -> Result<Vec<Value>, String> {
        match self.tg.probe(name) {
            (SetState::Exists, Some(pack)) => pack["stickers"]
                .as_array()
                .cloned()
                .ok_or("live set has no stickers".into()),
            (SetState::Missing, _) => Err("recorded set is missing; refusing recreation".into()),
            _ => Err("live state unknown; refusing mutation".into()),
        }
    }
    pub fn same(&self, sticker: &Value, source: &Path, fmt: &str) -> Result<Option<bool>, String> {
        let bytes = self
            .tg
            .download_bytes(text(sticker, "file_id")?, 5)
            .map_err(|e| e.to_string())?;
        let scratch = crate::publication_download::Download::new(self.data, "verify", &bytes)?;
        let media = self.media.with_scratch(scratch.codec());
        let result = self
            .runtime
            .block_on(media.call(
                json!({"operation":"same_image","source":scratch.path,"other":source,"format":fmt}),
            ))
            .and_then(|result| {
                if result.is_null() {
                    Ok(None)
                } else {
                    result
                        .as_bool()
                        .map(Some)
                        .ok_or("invalid media comparison result".into())
                }
            });
        scratch.finish(result)
    }
    pub fn mutate(
        &self,
        item: &Value,
        name: &str,
        title: Option<&str>,
        user: u64,
        repaint: bool,
    ) -> Result<Value, ApiError> {
        let path = PathBuf::from(text(item, "file_path").map_err(ApiError::Invalid)?);
        let fmt = text(item, "fmt").map_err(ApiError::Invalid)?;
        let labels = |key: &str| -> Result<Vec<String>, ApiError> {
            item[key]
                .as_array()
                .ok_or_else(|| ApiError::Invalid(format!("missing {key}")))?
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .ok_or_else(|| ApiError::Invalid(format!("invalid {key}")))
                })
                .collect()
        };
        let input = input_sticker(fmt, &labels("emojis")?, &labels("keywords")?)?;
        let file = upload(&path, "file0")?;
        let content_sha256 = crate::native_raster::digest_hex(&file.bytes);
        let before = if title.is_some() {
            vec![]
        } else {
            self.live(name).map_err(ApiError::Ambiguous)?
        };
        let identities = complete_identities(&before);
        let mut data = BTreeMap::from([
            ("user_id".into(), user.to_string()),
            ("name".into(), name.into()),
        ]);
        let method = if let Some(title) = title {
            data.insert("title".into(), title.into());
            data.insert("sticker_type".into(), "custom_emoji".into());
            data.insert("stickers".into(), json!([input]).to_string());
            if repaint {
                data.insert("needs_repainting".into(), "true".into());
            }
            "createNewStickerSet"
        } else {
            data.insert("sticker".into(), input.to_string());
            "addStickerToSet"
        };
        let applied = || -> crate::telegram::Result<Option<bool>> {
            let (state, pack) = self.tg.probe(name);
            if state == SetState::Unknown {
                return Ok(None);
            }
            if state == SetState::Missing {
                return Ok(Some(false));
            }
            let Some(pack) = pack else { return Ok(None) };
            let Some(live) = pack["stickers"].as_array() else {
                return Ok(None);
            };
            let Some(now) = complete_identities(live) else {
                return Ok(None);
            };
            if title.is_some() {
                if live.len() != 1 {
                    return Ok(None);
                }
                return Ok(self.same(&live[0], &path, fmt).unwrap_or(None));
            }
            let Some(old) = &identities else {
                return Ok(None);
            };
            if old == &now {
                return Ok(Some(false));
            }
            if !old.is_subset(&now) {
                return Ok(None);
            }
            let new = live
                .iter()
                .filter(|sticker| !old.contains(&crate::reconcile::identity(sticker)))
                .collect::<Vec<_>>();
            if new.len() != 1 {
                return Ok(None);
            }
            Ok(self.same(new[0], &path, fmt).unwrap_or(None))
        };
        self.tg.call(method, &data, &[file], 5, Some(applied))?;
        // An answered request still needs identity proof. Do not route a failed
        // confirmation into the unanswered-transport recovery that can attribute a tail.
        let after = self.live(name).map_err(ApiError::Unproven)?;
        let (Some(old), Some(now)) = (&identities, complete_identities(&after)) else {
            return Err(ApiError::Unproven(
                "live snapshots have incomplete or duplicate sticker identities".into(),
            ));
        };
        if !old.is_subset(&now) {
            return Err(ApiError::Unproven(
                "live readback lost earlier sticker identities".into(),
            ));
        }
        let new = after
            .iter()
            .enumerate()
            .filter(|(_, sticker)| !old.contains(&crate::reconcile::identity(sticker)))
            .collect::<Vec<_>>();
        if new.len() != 1 {
            return Err(ApiError::Unproven(
                "cannot identify exactly one new sticker".into(),
            ));
        }
        let (slot, sticker) = new[0];
        if self.same(sticker, &path, fmt).unwrap_or(None) != Some(true) {
            return Err(ApiError::Unproven(
                "new live sticker content is not proven ours".into(),
            ));
        }
        Ok(
            json!({"sticker":sticker,"live":after.len(),"slot_index":slot,"content_sha256":content_sha256}),
        )
    }
}
