use super::*;

#[test]
fn rebuild_runs_build_then_map_then_links_and_finishes_only_after_all_three() {
    let mut s = Script::new(vec![
        step(Phase::Build, 0, None, ""),
        step(Phase::Map, 0, None, ""),
        step(Phase::Links, 0, None, ""),
    ]);
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 0);
    assert_eq!(s.calls, [Phase::Build, Phase::Map, Phase::Links]);
    assert!(s.sleeps.is_empty());
    assert_eq!(s.notes.last().unwrap(), "=== ALL DONE ===");
    s.drained();
}
#[test]
fn rebuild_retries_only_progressing_three_and_backs_off_fifteen_seconds() {
    let mut s = Script::new(vec![
        step(Phase::Build, 3, Some(1), ""),
        step(Phase::Build, 3, Some(2), ""),
        step(Phase::Build, 0, None, ""),
        step(Phase::Map, 0, None, ""),
        step(Phase::Links, 0, None, ""),
    ]);
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 0);
    assert_eq!(s.sleeps, [Duration::from_secs(15); 2]);
    assert_eq!(
        s.calls,
        [
            Phase::Build,
            Phase::Build,
            Phase::Build,
            Phase::Map,
            Phase::Links
        ]
    );
    s.drained();
}
#[test]
fn rebuild_two_stalled_checkpoints_stop_before_another_sleep_or_phase() {
    let mut s = Script::new(vec![
        step(Phase::Build, 3, Some(0), ""),
        step(Phase::Build, 3, Some(0), ""),
    ]);
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, [Phase::Build, Phase::Build]);
    assert_eq!(s.sleeps, [Duration::from_secs(15)]);
    assert!(s.notes.iter().any(|s| s.contains("for 2 checkpoints")));
    assert!(s.notes.last().unwrap().contains("map + links skipped"));
    s.drained();
}
#[test]
fn rebuild_progress_resets_the_stall_counter() {
    let mut s = Script::new(
        [0, 1, 1, 2, 2, 2]
            .into_iter()
            .map(|cursor| step(Phase::Build, 3, Some(cursor), ""))
            .collect(),
    );
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, vec![Phase::Build; 6]);
    assert_eq!(s.sleeps, vec![Duration::from_secs(15); 5]);
    s.drained();
}
#[test]
fn rebuild_exactly_two_hundred_progressing_attempts_bound_the_retry_loop() {
    let mut s = Script::new(
        (1..=200)
            .map(|cursor| step(Phase::Build, 3, Some(cursor), ""))
            .collect(),
    );
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, vec![Phase::Build; 200]);
    assert_eq!(s.sleeps, vec![Duration::from_secs(15); 199]);
    assert!(
        s.notes
            .iter()
            .any(|s| s.contains("gave up after 200 attempts"))
    );
    s.drained();
}
#[test]
fn rebuild_propagates_every_terminal_build_status_without_retry() {
    for code in [1, 2, 4, 124, 125, 130, 255, -1073741819] {
        let mut s = Script::new(vec![step(Phase::Build, code, Some(1), "")]);
        assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), code);
        assert_eq!(s.calls, [Phase::Build]);
        assert!(s.sleeps.is_empty());
        s.drained();
    }
}
#[test]
fn rebuild_map_refusal_including_three_never_sends_links() {
    for code in [2, 3, 4, 130] {
        let mut s = Script::new(vec![
            step(Phase::Build, 0, None, ""),
            step(Phase::Map, code, None, ""),
        ]);
        assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), code);
        assert_eq!(s.calls, [Phase::Build, Phase::Map]);
        assert!(s.notes.last().unwrap().contains("links skipped"));
        s.drained();
    }
}
#[test]
fn rebuild_links_failure_propagates_without_success_note() {
    let mut s = Script::new(vec![
        step(Phase::Build, 0, None, ""),
        step(Phase::Map, 0, None, ""),
        step(Phase::Links, 4, None, ""),
    ]);
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 4);
    assert!(!s.notes.iter().any(|s| s.contains("ALL DONE")));
    s.drained();
}
#[test]
fn rebuild_interrupt_during_backoff_never_starts_the_next_attempt() {
    let mut s = Script::new(vec![step(Phase::Build, 3, Some(1), "")]);
    s.interrupted = true;
    assert_eq!(runtime().block_on(rebuild(&mut s)).unwrap(), 130);
    assert_eq!(s.calls, [Phase::Build]);
    assert_eq!(s.sleeps, [Duration::from_secs(15)]);
    s.drained();
    let config = Config::load_with_environment(s.root.0.clone(), &Default::default()).unwrap();
    let log = RunLog::open(&s.root.0, "actual-backoff-cancel", vec![]);
    let mut native = Native {
        config: &config,
        log: &log,
        coin: s.root.0.clone(),
        output: s.root.0.join("output"),
        forwarded: vec![],
        append: None,
        cancel: Box::pin(async { Ok(()) }),
    };
    assert!(
        !runtime()
            .block_on(async {
                tokio::time::timeout(
                    Duration::from_millis(200),
                    native.backoff(Duration::from_secs(15)),
                )
                .await
                .expect("default native backoff ignored cancellation")
            })
            .unwrap()
    );
}
#[test]
fn cursor_observes_real_state_and_preserves_the_script_integer_cast() {
    let root = Scratch::new();
    let path = root.0.join("state.json");
    assert_eq!(cursor(&path), -1);
    for (bytes, expected) in [
        ("{bad", -1),
        ("{}", 0),
        ("{\"cursor\":null}", 0),
        ("{\"cursor\":42}", 42),
        ("{\"cursor\":\"42\"}", 42),
        ("{\"cursor\":\" \"}", 0),
        ("{\"cursor\":true}", 1),
        ("{\"cursor\":2.5}", 2),
        ("{\"cursor\":3.5}", 4),
        ("{\"cursor\":2147483648}", -1),
    ] {
        std::fs::write(&path, bytes).unwrap();
        assert_eq!(cursor(&path), expected, "{bytes}");
    }
}
