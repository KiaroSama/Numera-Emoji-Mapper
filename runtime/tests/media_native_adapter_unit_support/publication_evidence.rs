use super::*;
const REQUEST: &[u8] = br#"{"operation":"preview","output":"owned-render.webp"}"#;
const RESPONSE: &[u8] = b"{ \"ok\": true, \"result\": {\"bytes\":7} }\n";

fn root() -> PathBuf {
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let parent = crate::tooling_environment::confined_directory(project, "logs/tmp", true).unwrap();
    let root = parent.join(format!(
        "codec publication evidence {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir(&root).unwrap();
    root
}

fn original(root: &Path) -> Workspace {
    let directory = root.join("original");
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join("request.json"), REQUEST).unwrap();
    std::fs::write(directory.join("response.json"), RESPONSE).unwrap();
    Workspace {
        create_directory: crate::private_codec_workspace::create_private_evidence,
        directory,
        diagnostics_root: Some(root.into()),
        cleanup_attempted: false,
        retained_in_place: false,
    }
}

#[test]
fn final_publication_retains_exact_evidence_without_moving_cleanup_after_publish() {
    for mode in [
        "success",
        "collision",
        "missing-stage",
        "cleanup-blocked",
        "persistence-blocked",
        "no-output",
    ] {
        let root = root();
        let mut workspace = original(&root);
        let output = root.join("destination.webp");
        let stage = crate::codec_video_encode::Staged::new(&output, "tmp").unwrap();
        std::fs::write(&stage.0, b"rendered").unwrap();
        let stage_path = stage.0.clone();
        if mode == "collision" {
            std::fs::write(&output, b"caller bytes").unwrap();
        }
        if mode == "missing-stage" {
            std::fs::remove_file(&stage.0).unwrap();
        }
        if mode == "cleanup-blocked" {
            std::fs::write(
                workspace.directory.join("codec-cleanup-pending.json"),
                b"synthetic owner",
            )
            .unwrap();
        }
        if matches!(mode, "persistence-blocked" | "no-output") {
            std::fs::write(root.join("logs"), b"caller diagnostics blocker").unwrap();
        }
        let publication = if mode == "no-output" {
            drop(stage);
            None
        } else {
            Some((stage, output.clone()))
        };
        let result = finalize(&root, &mut workspace, publication, REQUEST, RESPONSE);
        if mode == "success" {
            result.unwrap();
            assert_eq!(std::fs::read(&output).unwrap(), b"rendered");
            assert!(!workspace.directory.exists());
            assert_eq!(std::fs::read_dir(root.join("logs")).unwrap().count(), 0);
        } else if mode == "no-output" {
            result.unwrap();
            assert!(!workspace.directory.exists());
            assert_eq!(
                std::fs::read(root.join("logs")).unwrap(),
                b"caller diagnostics blocker"
            );
            assert!(!output.exists());
        } else {
            let error = result.unwrap_err();
            if mode == "collision" {
                assert_eq!(error, "codec destination already exists");
            }
            if mode == "missing-stage" {
                assert_eq!(error, "cannot inspect staged video output");
            }
            if mode == "persistence-blocked" {
                assert_eq!(
                    std::fs::read(root.join("logs")).unwrap(),
                    b"caller diagnostics blocker"
                );
            } else {
                let retained = std::fs::read_dir(root.join("logs"))
                    .unwrap()
                    .map(|entry| entry.unwrap().path())
                    .collect::<Vec<_>>();
                assert_eq!(retained.len(), 1);
                let envelope = retained[0].join("envelope");
                assert_eq!(
                    std::fs::read(envelope.join("request.json")).unwrap(),
                    REQUEST
                );
                assert_eq!(
                    std::fs::read(envelope.join("response.json")).unwrap(),
                    RESPONSE
                );
                for name in ["request.json", "response.json"] {
                    evidence_access::assert_private(&retained[0], &envelope.join(name));
                }
                assert_eq!(std::fs::read_dir(envelope).unwrap().count(), 2);
            }
            if matches!(mode, "cleanup-blocked" | "persistence-blocked") {
                assert_eq!(
                    std::fs::read(workspace.directory.join("request.json")).unwrap(),
                    REQUEST
                );
                assert_eq!(
                    std::fs::read(workspace.directory.join("response.json")).unwrap(),
                    RESPONSE
                );
            } else {
                assert!(!workspace.directory.exists());
            }
            if mode == "collision" {
                assert_eq!(std::fs::read(&output).unwrap(), b"caller bytes");
            } else {
                assert!(!output.exists());
            }
        }
        assert!(
            !stage_path.exists(),
            "owned sibling stage must close on every path"
        );
        if mode == "cleanup-blocked" {
            // Only this fixture's synthetic marker exists; no process was launched.
            assert!(workspace.cleanup_attempted);
            std::fs::remove_file(workspace.directory.join("codec-cleanup-pending.json")).unwrap();
        }
        if workspace.directory.exists() {
            workspace.clean().unwrap();
        }
        drop(workspace);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn partial_witness_persistence_never_overwrites_or_deletes_original_evidence() {
    let root = root();
    let mut workspace = original(&root);
    let mut witness = Workspace::witness(&root, workspace.create_directory).unwrap();
    let retained = witness.directory.clone();
    assert!(
        witness
            .persist(&vec![b'x'; ENVELOPE_LIMIT + 1], RESPONSE)
            .is_err()
    );
    assert!(
        witness
            .persist(REQUEST, &vec![b'x'; ENVELOPE_LIMIT + 1])
            .is_err()
    );
    assert_eq!(
        std::fs::read_dir(retained.join("envelope"))
            .unwrap()
            .count(),
        0
    );
    let response = retained.join("envelope/response.json");
    std::fs::write(&response, b"caller evidence").unwrap();
    assert!(witness.persist(REQUEST, RESPONSE).is_err());
    let marker = retained.join("codec-cleanup-pending.json");
    std::fs::write(&marker, b"synthetic cleanup stop").unwrap();
    assert!(witness.clean().is_err());
    assert!(witness.cleanup_attempted && witness.retained_in_place);
    drop(witness);
    assert_eq!(std::fs::read(&marker).unwrap(), b"synthetic cleanup stop");
    assert_eq!(
        std::fs::read(retained.join("envelope/request.json")).unwrap(),
        REQUEST
    );
    assert_eq!(std::fs::read(response).unwrap(), b"caller evidence");
    assert_eq!(
        std::fs::read(workspace.directory.join("response.json")).unwrap(),
        RESPONSE
    );
    workspace.clean().unwrap();
    drop(workspace);
    std::fs::remove_dir_all(root).unwrap();
}
