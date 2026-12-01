use super::super::fixture;
use super::*;

#[test]
fn native_adapter_scrubs_bounds_reaps_and_refuses_hostile_outputs() {
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let parent =
        _native::tooling_environment::confined_directory(project, "logs/tmp", true).unwrap();
    // Separate test cohorts never enumerate each other's transient diagnostic directories.
    let root = parent.join(format!("hostile codec cohort {}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let executable = fixture::worker();
    assert!(executable.is_absolute() && executable.is_file());
    assert_eq!(fixture::worker(), executable);
    if let Some(configured) = std::env::var_os("NUMERA_MEDIA_FIXTURE_WORKER") {
        assert_eq!(executable, PathBuf::from(configured));
    } else {
        assert_ne!(
            executable.parent().unwrap(),
            parent.join(format!("supplemental-codec-worker-{}", std::process::id()))
        );
    }
    let mut environment = std::env::vars_os().collect::<std::collections::BTreeMap<_, _>>();
    for key in [
        "GENERAL_BOT_TOKEN",
        "UNRELATED_PRIVATE_VALUE",
        "PYTHONPATH",
        "PYTHONHOME",
        "PYTHONNOUSERSITE",
        "PYTHONSAFEPATH",
    ] {
        environment.insert(
            std::ffi::OsString::from(key),
            std::ffi::OsString::from("synthetic-not-forwarded"),
        );
    }
    environment.insert("EMOJI_FFMPEG_TIMEOUT".into(), "7".into());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut modes = vec![
        "environment",
        "idle",
        "wall",
        "cancel",
        "gallery-cancel",
        "descendant",
        "oversize",
        "missing-result",
        "false-success",
        "nonobject",
        "invalid-json",
        "uncaught",
        "error-secret",
        "response-directory",
        "output-missing",
        "output-directory",
    ];
    if cfg!(unix) {
        modes.push("response-link");
        modes.push("cleanup-refusal");
    }
    for (index, mode) in modes.into_iter().enumerate() {
        let id = format!("{}-{index}", std::process::id());
        let path = root.join("logs/tmp").join(format!("media-fixture-{id}"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::create_dir(&path).unwrap();
        let control = Scratch(path);
        let adapter = NativeMediaAdapter {
            executable: executable.clone(),
            root: root.clone(),
            scratch: control.0.join("envelopes"),
        };
        let output = control.0.join("destination.webp");
        let mut request = json!({"fixture_mode":mode,"fixture_id":id});
        if mode.starts_with("output-") || mode == "cleanup-refusal" {
            request["output"] = json!(output);
        }
        if mode == "gallery-cancel" {
            let source = project.join("tests/fixtures/native/static-codec/opaque.png");
            let original = std::fs::read(&source).unwrap();
            let cache = control.0.join("gallery");
            let art = std::collections::BTreeMap::from([("111111111".into(), source.clone())]);
            let doc = json!({"family":"general","set_name":"fixture","emoji":[
                {"custom_emoji_id":"111111111","format":"static"}
            ]});
            let codec = FixtureCodec {
                adapter: _native::media_adapter::MediaCodec::with_scratch(
                    &adapter,
                    adapter.scratch.clone(),
                ),
                environment: &environment,
                fixture_id: Some(&id),
            };
            let ids = runtime.block_on(async {
                let rendering = _native::pack_gallery::render(&doc, &codec, &art, &cache);
                tokio::pin!(rendering);
                let ids = tokio::select! {
                    ids = ready(&control.0) => ids,
                    answer = &mut rendering => panic!("gallery ended before cancellation: {answer:?}"),
                };
                let staging = std::fs::read_dir(&cache).unwrap()
                    .map(|entry| entry.unwrap().path()).collect::<Vec<_>>();
                assert_eq!(staging.len(), 1, "one active gallery render");
                let envelopes = std::fs::read_dir(staging[0].join("codec")).unwrap()
                    .map(|entry| entry.unwrap().path()).collect::<Vec<_>>();
                assert_eq!(envelopes.len(), 1, "one scoped codec envelope");
                assert!(envelopes[0].join("owner/codec-cleanup-pending.json").is_file());
                ids
                // Dropping rendering stops its owner before RenderStaging can clean.
            });
            ids.into_iter().filter(|pid| *pid != 0).for_each(dead);
            assert_eq!(std::fs::read_dir(&cache).unwrap().count(), 0);
            assert!(
                !adapter.scratch.exists(),
                "gallery ignored its scoped scratch"
            );
            assert_eq!(std::fs::read(&source).unwrap(), original);
            let retained = diagnostic(&root, &json!({"fixture_mode":"cancel","fixture_id":id}));
            assert_eq!(names(&retained.join("envelope")), ["request.json"]);
            clean_diagnostic(retained);
            control.clean();
            continue;
        }
        runtime.block_on(async {
            if mode=="cancel" || mode=="descendant" {
                let future=adapter.call_with_environment(request.clone(),Duration::from_secs(8),Duration::from_secs(6),&environment);
                tokio::pin!(future);
                let ids=tokio::select! { ids=ready(&control.0)=>ids,answer=&mut future=>panic!("fixture exited before cancellation: {answer:?}") };
                // Leaving this block drops the underlying future and OwnedProcess before PID checks.
                ids
            } else { Vec::new() }
        }).into_iter().filter(|pid|*pid!=0).for_each(dead);
        if mode != "cancel" && mode != "descendant" {
            let (wall, idle) = if mode == "wall" {
                (Duration::from_millis(300), Duration::from_secs(5))
            } else if mode == "idle" {
                (Duration::from_secs(5), Duration::from_millis(300))
            } else {
                (Duration::from_secs(5), Duration::from_secs(3))
            };
            let answer =
                runtime.block_on(adapter.call_with_environment(request, wall, idle, &environment));
            if mode == "environment" {
                assert_eq!(answer.unwrap(), json!({"scrubbed":true}));
            } else if mode == "cleanup-refusal" {
                // Check the refusal before repairing the owned fault or removing its evidence.
                assert!(!output.exists(), "cleanup failure published output");
                assert!(
                    answer.unwrap_err().contains("clean"),
                    "cleanup fault must be reported"
                );
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let blocked = PathBuf::from(
                        std::fs::read_to_string(control.0.join("blocked-path")).unwrap(),
                    );
                    if blocked.exists() {
                        std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0o700))
                            .unwrap();
                    }
                    for entry in std::fs::read_dir(&adapter.scratch).unwrap() {
                        let envelope = entry.unwrap().path();
                        assert!(!_native::process_owner::cleanup_pending(&envelope));
                        std::fs::remove_dir_all(envelope).unwrap();
                    }
                    let retained = diagnostic(&root, &json!({"fixture_mode":mode,"fixture_id":id}));
                    assert_eq!(
                        names(&retained.join("envelope")),
                        ["request.json", "response.json"]
                    );
                    assert_eq!(
                        std::fs::read(retained.join("envelope/response.json")).unwrap(),
                        br#"{"ok":true,"result":{"bytes":7}}"#
                    );
                    clean_diagnostic(retained);
                }
            } else {
                let error = answer.unwrap_err();
                for (name, expected) in [
                    ("false-success", "refused fixture"),
                    ("nonobject", "media adapter failed"),
                    ("invalid-json", "invalid media adapter response"),
                    ("missing-result", "media adapter response has no result"),
                    ("oversize", "media adapter response exceeds64KiB"),
                ] {
                    if mode == name {
                        assert_eq!(error, expected);
                    }
                }
                if mode == "idle" {
                    assert!(error.contains("no CPU/IO progress"), "{error}");
                }
                if mode == "wall" {
                    assert!(error.contains("wall budget"), "{error}");
                }
                if mode == "error-secret" {
                    assert!(error.contains("[REDACTED]"));
                    assert!(!error.contains("abcdefghijklmnopqrstuvwxyz"));
                }
            }
            if matches!(mode, "idle" | "wall") {
                for pid in std::fs::read_to_string(control.0.join("ready"))
                    .unwrap()
                    .lines()
                    .map(|line| line.parse::<u32>().unwrap())
                    .filter(|pid| *pid != 0)
                {
                    dead(pid);
                }
            }
        }
        if mode != "environment" && mode != "cleanup-refusal" {
            let retained = diagnostic(&root, &json!({"fixture_mode":mode,"fixture_id":id}));
            let envelope = retained.join("envelope");
            let actual: serde_json::Value =
                serde_json::from_slice(&std::fs::read(envelope.join("request.json")).unwrap())
                    .unwrap();
            let mut expected_request = json!({"fixture_mode":mode,"fixture_id":id});
            if mode.starts_with("output-") {
                let staged = actual["output"].as_str().map(Path::new).unwrap();
                assert_eq!(staged.file_name().unwrap(), "destination.webp");
                assert!(staged.starts_with(&adapter.scratch));
                expected_request["output"] = actual["output"].clone();
            }
            assert_eq!(actual, expected_request);
            let response = envelope.join("response.json");
            match mode {
                "idle" | "wall" | "cancel" | "descendant" | "uncaught" => {
                    assert_eq!(names(&envelope), ["request.json"]);
                }
                "response-directory" => assert_eq!(names(&response), Vec::<String>::new()),
                "response-link" => {
                    let target = control.0.join("preserved.json");
                    assert_eq!(std::fs::read_link(&response).unwrap(), target);
                    assert_eq!(
                        std::fs::read(&target).unwrap(),
                        br#"{"ok":true,"result":true}"#
                    );
                }
                _ => {
                    let expected = match mode {
                        "oversize" => vec![b'x'; 65537],
                        "missing-result" => br#"{"ok":true}"#.to_vec(),
                        "false-success" => br#"{"ok":false,"error":"refused fixture"}"#.to_vec(),
                        "nonobject" => b"[]".to_vec(),
                        "invalid-json" => b"not json".to_vec(),
                        "error-secret" => br#"{"ok":false,"error":"fixture 123456789:abcdefghijklmnopqrstuvwxyz0123456789 refused"}"#.to_vec(),
                        "output-missing" | "output-directory" => br#"{"ok":true,"result":{"bytes":7}}"#.to_vec(),
                        _ => unreachable!(),
                    };
                    assert_eq!(std::fs::read(&response).unwrap(), expected);
                }
            }
            if mode == "output-directory" {
                assert_eq!(
                    names(&envelope),
                    ["destination.webp", "request.json", "response.json"]
                );
                assert_eq!(
                    names(&envelope.join("destination.webp")),
                    Vec::<String>::new()
                );
            } else if !matches!(mode, "idle" | "wall" | "cancel" | "descendant" | "uncaught") {
                assert_eq!(names(&envelope), ["request.json", "response.json"]);
            }
            // Only this exact, inspected fixture envelope is disposable, after all PID checks.
            clean_diagnostic(retained);
        }
        assert_eq!(
            std::fs::read_dir(&adapter.scratch).unwrap().count(),
            0,
            "{mode}"
        );
        assert!(!output.exists(), "unproved output published: {mode}");
        control.clean();
    }
    assert_eq!(names(&root), ["logs"]);
    assert_eq!(names(&root.join("logs")), ["tmp"]);
    assert!(names(&root.join("logs/tmp")).is_empty());
    std::fs::remove_dir(root.join("logs/tmp")).unwrap();
    std::fs::remove_dir(root.join("logs")).unwrap();
    std::fs::remove_dir(root).unwrap();
}
