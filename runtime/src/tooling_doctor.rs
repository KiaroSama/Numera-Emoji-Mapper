//! Native installation/configuration checks, without a separate language runtime.
use crate::{config::Config, logging::RunLog, native_raster, tooling_environment};
use serde_json::{Value, json};
use std::path::Path;

pub(crate) fn report_json(ok: bool, checks: &[Value]) {
    println!(
        "{}",
        json!({"schema":1,"version":env!("CARGO_PKG_VERSION"),"ok":ok,"checks":checks})
    );
}

pub(crate) fn check(name: &str, status: &str, detail: &str, secrets: &[String]) -> Value {
    json!({"name":name,"status":status,"detail":crate::logging::redact(detail,secrets).replace('', "")})
}

pub fn unset_keys(template: &str, mut present: impl FnMut(&str) -> bool) -> Vec<String> {
    template
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.starts_with('#') {
                return None;
            }
            let (key, _) = line.split_once('=')?;
            let key = key.trim();
            if key.is_empty()
                || !key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            {
                return None;
            }
            (!present(key)).then(|| key.to_owned())
        })
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn codec_roundtrip() -> Result<(), String> {
    let pixels = image::RgbaImage::from_raw(2, 1, vec![7, 11, 13, 0, 251, 3, 5, 255])
        .ok_or("cannot construct native codec check")?;
    let png = native_raster::encode_png(&pixels).map_err(|error| error.to_string())?;
    let decoded = native_raster::decode(&png).map_err(|error| error.to_string())?;
    if decoded.rgba != pixels {
        return Err("native PNG pixel roundtrip failed".into());
    }
    // WebP may discard hidden RGB at alpha zero; visible premultiplied pixels remain exact.
    let webp = native_raster::encode_webp(&pixels, Default::default())
        .map_err(|error| error.to_string())?;
    let decoded = native_raster::decode(&webp).map_err(|error| error.to_string())?;
    if native_raster::premultiplied_pixels(&decoded.rgba)
        != native_raster::premultiplied_pixels(&pixels)
    {
        return Err("native WebP pixel roundtrip failed".into());
    }
    Ok(())
}

fn data_argument(args: &[String]) -> Result<&str, &'static str> {
    let mut data = None;
    let mut arguments = args.iter();
    while let Some(argument) = arguments.next() {
        if argument != "--data-dir" {
            return Err("doctor accepts only --data-dir DIR");
        }
        if data.is_some() {
            return Err("doctor --data-dir must be supplied only once");
        }
        let value = arguments
            .next()
            .ok_or("doctor --data-dir requires a directory")?;
        if value.trim_matches(crate::emoji_ids::whitespace).is_empty() || value.starts_with('-') {
            return Err(
                "doctor --data-dir requires a nonempty directory; prefix a dash-leading relative path with ./",
            );
        }
        data = Some(value.as_str());
    }
    Ok(data.unwrap_or("collection"))
}

pub fn run(root: &Path, args: &[String]) -> i32 {
    if args == ["--help"] || args == ["-h"] {
        println!(
            "Usage: numera-emoji doctor [--data-dir DIR] [--json]\nCheck native codecs, panel assets and local configuration. Catalog selection defaults to collection, relative to the installation. No installation or network access."
        );
        return 0;
    }
    let machine = args.iter().any(|arg| arg == "--json");
    let mut cleaned = args.to_vec();
    if let Some(index) = cleaned.iter().position(|arg| arg == "--json") {
        cleaned.remove(index);
    }
    let data = match data_argument(&cleaned) {
        Ok(data) => data,
        Err(error) => {
            if machine {
                report_json(false, &[check("arguments", "error", error, &[])]);
            } else {
                eprintln!("[{}] [ERROR] [doctor] {error}", crate::logging::utc());
            }
            return 1;
        }
    };
    let config = match Config::load(root.into()) {
        Ok(config) => config,
        Err(error) => {
            if machine {
                report_json(false, &[check("configuration", "error", &error, &[])]);
            } else {
                eprintln!("ERROR: {}", crate::logging::redact(&error, &[]));
            }
            return 1;
        }
    };
    let log = std::sync::Arc::new(RunLog::open(root, "doctor", config.secret_values()));
    log.install_panic_hook();
    let secrets = config.secret_values();
    let mut checks = Vec::new();
    let result = (|| -> Result<(), String> {
        let mut emit = |name, status, detail: &str, human: &str| {
            let row = check(name, status, detail, &secrets);
            if !machine {
                println!("{}", crate::logging::redact(human, &secrets));
            }
            checks.push(row);
        };
        let root = tooling_environment::physical_root(root)?;
        let panel = root.join("assets/panel.html");
        tooling_environment::reject_links(&panel, "panel asset cannot follow links")?;
        if !panel.is_file() {
            return Err("panel assets are missing beside this installation".into());
        }
        codec_roundtrip()?;
        emit(
            "codecs",
            "ok",
            "Native PNG and WebP codecs passed pixel roundtrips.",
            "[OK] Native PNG and WebP codecs passed pixel roundtrips.",
        );
        if root.join("package.json").is_file() {
            crate::package::verify(&root)?;
            emit(
                "package",
                "ok",
                "Installed package contents match their manifest.",
                "[OK] Installed package contents match their manifest.",
            );
        }
        if !["ffmpeg", "ffprobe"]
            .iter()
            .all(|name| crate::codec_process::executable(name).is_ok())
        {
            emit(
                "video_tools",
                "warning",
                "ffmpeg/ffprobe not found: video emoji disabled.",
                "[!] ffmpeg/ffprobe not found: video emoji disabled.",
            );
        } else if machine {
            emit("video_tools", "ok", "ffmpeg and ffprobe available.", "");
        }
        let template = root.join(".env.example");
        if template.is_file() {
            tooling_environment::reject_links(
                &template,
                "configuration template cannot follow links",
            )?;
            let text = std::fs::read_to_string(template).map_err(|error| error.to_string())?;
            for key in unset_keys(&text, |key| !config.value(key).is_empty()) {
                if key == "PACK_OWNER_USER_ID" {
                    emit(
                        "required_config",
                        "warning",
                        &key,
                        &format!("[!] unset: {key}"),
                    );
                } else {
                    emit(
                        "optional_config",
                        "info",
                        &key,
                        &format!("[INFO] optional unset: {key}"),
                    );
                }
            }
        }
        let data = config.path(data);
        let catalog = tooling_environment::describe_directory(&data).map_or_else(
            |error| format!("unresolved ({error})"),
            |path| path.join("catalog.db").display().to_string(),
        );
        let workspace = crate::private_codec_workspace::describe_for_data(&root, &data)
            .map_or_else(
                |error| format!("unresolved ({error})"),
                |path| {
                    path.map_or_else(
                        || "not required (data directory is inside project root)".into(),
                        |path| path.display().to_string(),
                    )
                },
            );
        emit(
            "catalog",
            "info",
            &catalog,
            &format!("[INFO] Catalog path: {catalog}"),
        );
        emit(
            "workspace",
            "info",
            &workspace,
            &format!("[INFO] Private codec workspace: {workspace}"),
        );
        if !machine {
            println!("[OK] Environment check complete.");
        }
        Ok(())
    })();
    let code = match result {
        Ok(()) => 0,
        Err(error) => {
            checks.push(check("doctor", "error", &error, &secrets));
            log.event("ERROR", "doctor", &error);
            1
        }
    };
    if machine {
        report_json(code == 0, &checks);
    }
    log.finish(code);
    code
}
