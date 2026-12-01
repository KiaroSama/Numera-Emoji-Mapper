use super::{config, production, publication_support};
use production::media_native_adapter::NativeMediaAdapter;
use serde_json::{Value, json};
use std::path::Path;

fn media(root: &Path) -> NativeMediaAdapter {
    NativeMediaAdapter {
        executable: env!("CARGO_BIN_EXE_numera-emoji").into(),
        root: root.into(),
        scratch: root.join("codec"),
    }
}
pub(super) fn logo_source(path: &Path, color: [u8; 4]) {
    let mut image = image::RgbaImage::new(120, 120);
    for y in 20..100 {
        for x in 20..100 {
            image.put_pixel(x, y, image::Rgba(color));
        }
    }
    image.save(path).unwrap();
}
pub(super) fn prepare(root: &Path, source: &Path) -> Result<Value, String> {
    publication_support::runtime().block_on(production::brand_logo::prepare(
        &media(root),
        source,
        root,
        &config(root, &[]),
    ))
}
pub(super) fn prepared_path(value: &Value) -> &Path {
    Path::new(value["file_path"].as_str().unwrap())
}
pub(super) fn publish_branded(
    animated: bool,
    enabled: bool,
) -> (
    publication_support::Fixture,
    Value,
    publication_support::Bot,
) {
    use publication_support::*;
    let mut fixture = Fixture::empty();
    if animated {
        let mut cat = fixture.catalog();
        let mut keys = vec![];
        // The source case deliberately uses gzip-magic dummy artwork; blankness
        // admission for animated uploads must remain optional evidence.
        for i in 0..2 {
            let path = fixture.data.join(format!("media/animated/a{i}.tgs"));
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            let mut bytes = vec![0x1f, 0x8b];
            bytes.extend(vec![b'x'; 50 + i]);
            std::fs::write(&path, bytes).unwrap();
            let key =
                production::codec_lottie_identity::fingerprint_typed(&path).unwrap()["content_key"]
                    .as_str()
                    .unwrap()
                    .to_owned();
            cat.insert(&json!({"content_key":key,"fmt":"animated","file_path":path,"emojis":["😀"],"keywords":[format!("a{i}")]}),UTC).unwrap();
            cat.record_seen(&format!("UP-a{i}"), &key).unwrap();
            keys.push(key);
        }
        fixture.keys = keys;
    } else {
        let mut keys = vec![];
        let mut cat = fixture.catalog();
        for i in 0..2 {
            let path = fixture.data.join(format!("media/static/item{i}.png"));
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            logo_source(&path, [10, 20 * (i as u8 + 1), 200, 255]);
            let key = key(&path);
            cat.insert(&json!({"content_key":key,"fmt":"static","file_path":path,"emojis":["😀"],"keywords":[format!("item{i}")]}),UTC).unwrap();
            cat.record_seen(&format!("UP-item{i}"), &key).unwrap();
            keys.push(key);
        }
        fixture.keys = keys;
    }
    let bot = Bot::new(Model::ordinary());
    let mut state = fixture.state();
    let mut options = fixture.options();
    if animated {
        options.fmt = "animated".into();
    }
    if enabled {
        let path = fixture.data.join("logo.png");
        logo_source(&path, [0, 200, 0, 255]);
        options.logo = Some(prepare(&fixture.root.0, &path).unwrap());
    }
    let mut catalog = fixture.catalog();
    let rt = runtime();
    let telegram = bot.telegram();
    let adapter = media(&fixture.root.0);
    let config = fixture.config(&[]);
    let mut publisher = production::publication::Publisher {
        tg: &telegram,
        cat: &mut catalog,
        media: &adapter,
        data: fixture.data.clone(),
        runtime: &rt,
        config: Some(&config),
    };
    let result = production::publish_collection::publish(
        &mut publisher,
        &options,
        &fixture.keys,
        &mut state,
    )
    .unwrap();
    drop(catalog);
    assert_eq!(result["uploaded"], 2);
    assert_eq!(result["failed"], 0);
    (fixture, state, bot)
}
