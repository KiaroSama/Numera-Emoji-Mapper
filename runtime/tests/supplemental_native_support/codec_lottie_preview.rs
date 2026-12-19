// Retained supplemental regression from native/tests/codec_lottie_preview.rs; SHA256 507037ea1958ad7e7e17bac5f0aa2e9bb1d73e228e82a1729b0801bb1729ff11.
//! Actual rendered source bytes, short-clip policy and exclusive preview publication.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn lottie_previews_match_pinned_source_and_preserve_existing_outputs() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let path = root.join("tests/fixtures/native/lottie-preview.json");
    let fixture: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    super::fixture::verify_frozen_json("lottie-preview.json", &fixture);
    assert_eq!(
        fixture["source_revision"],
        "1a36a968b006236bd0665a1da65c541938c06061"
    );
    assert_eq!(
        fixture["source_sha256"],
        "5112b55f21d4d241ffe9660d5294de20487d4ea1e9772188fb6bd125f7fef63b"
    );
    let cases = fixture["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 3);
    let directory = Scratch(
        root.join("logs")
            .join(format!("lottie preview {}", std::process::id())),
    );
    std::fs::create_dir(&directory.0).unwrap();
    for case in cases {
        let source = root.join(case["input"].as_str().unwrap());
        let output = directory
            .0
            .join(format!("{}.webp", case["name"].as_str().unwrap()));
        let hash = |bytes: &[u8]| {
            Sha256::digest(bytes)
                .iter()
                .map(|v| format!("{v:02x}"))
                .collect::<String>()
        };
        assert_eq!(hash(&std::fs::read(&source).unwrap()), case["input_sha256"]);
        let request = serde_json::json!({"operation":"preview","source":source,
            "output":output,"format":"animated","key":"source-fixture",
            "size":case["size"],"fps":case["fps"],"still":case["still"]});
        let response = _native::codec_worker::execute_typed_at(None, &request).unwrap();
        let bytes = std::fs::read(&output).unwrap();
        assert!(!bytes.is_empty());
        assert_eq!(response, serde_json::json!({"bytes": bytes.len()}));
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WEBP");
        assert_eq!(
            u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize + 8,
            bytes.len()
        );
        let decoded = _native::native_raster::decode_animation(
            &bytes,
            _native::native_raster::DecodeLimits::default(),
        )
        .unwrap();
        let expected_frames = case["expected"]["frames"].as_array().unwrap();
        assert_eq!(
            decoded.frames.len(),
            expected_frames.len(),
            "{}",
            case["name"]
        );
        for (frame, expected) in decoded.frames.iter().zip(expected_frames) {
            assert_eq!(frame.rgba.dimensions(), (52, 52));
            assert_eq!(
                frame.duration_ms,
                expected["duration"].as_u64().unwrap() as u32,
                "{}",
                case["name"]
            );
            assert!(_native::native_raster::alpha_bounds(&frame.rgba).is_some());
            assert!(
                frame
                    .rgba
                    .pixels()
                    .any(|p| p[3] == 255 && p[0] >= 220 && p[1] <= 40 && p[2] <= 40),
                "{} must contain opaque red circle pixels",
                case["name"]
            );
        }
        assert!(_native::codec_worker::execute(&request).is_err());
        assert_eq!(std::fs::read(&output).unwrap(), bytes);
        std::fs::remove_file(&output).unwrap();
        let mut invalid = request.clone();
        invalid["size"] = serde_json::json!(true);
        assert_eq!(
            _native::codec_worker::execute(&invalid).unwrap_err(),
            "invalid preview parameters"
        );
        assert!(!output.exists());
    }
    let request = serde_json::json!({"operation":"preview","source":root.join("tests/fixtures/native/tgs-load/root-list.tgs"),
        "output":directory.0.join("failed.webp"),"format":"animated","key":"source-fixture"});
    assert!(
        _native::codec_worker::execute(&request)
            .unwrap_err()
            .contains("expected an object")
    );
    assert!(std::fs::read_dir(&directory.0).unwrap().next().is_none());
    let validation: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/native/lottie-file.json"
    ))
    .unwrap();
    for input in [
        "tests/fixtures/native/tgs-load/root-list.tgs",
        "tests/fixtures/native/animated-key/truncated.tgs",
    ] {
        let case = validation["validations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["input"] == input)
            .unwrap();
        let source = root.join(input);
        let before = std::fs::read(&source).unwrap();
        assert_eq!(
            _native::codec_format::file_sha256(&source).unwrap(),
            case["input_sha256"].as_str().unwrap()
        );
        let error = _native::codec_worker::execute_typed_at(
            None,
            &serde_json::json!({
                "operation":"preview","source":source,"format":"animated","key":"fixture",
                "output":directory.0.join("typed-failed.webp")
            }),
        )
        .unwrap_err();
        assert_eq!(error.kind, case["error_kind"].as_str().unwrap());
        assert_eq!(error.message, case["error"].as_str().unwrap());
        assert_eq!(error.handled, case["error_kind"] == "MediaError");
        assert_eq!(std::fs::read(&source).unwrap(), before);
        assert!(std::fs::read_dir(&directory.0).unwrap().next().is_none());
    }
}
