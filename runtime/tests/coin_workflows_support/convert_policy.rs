use super::*;

#[test]
fn convert_completes_svg_then_runs_exactly_one_png_fallback() {
    let mut s = Script::new(vec![
        step(Phase::Svg, 0, None, "item\nDONE: svg ready\n"),
        step(Phase::Png, 0, None, "DONE: png ready\n"),
    ]);
    s.png();
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 0);
    assert_eq!(s.calls, [Phase::Svg, Phase::Png]);
    assert!(s.notes.iter().any(|s| s == "DONE: png ready"));
    s.drained();
}
#[test]
fn convert_retries_only_owned_idle_and_surfaces_killed_sources_for_review() {
    let mut s = Script::new(vec![
        step(
            Phase::Svg,
            124,
            None,
            "DONE: printed before the owned idle timeout\n",
        ),
        step(
            Phase::Svg,
            0,
            None,
            "QUARANTINE: stuck.svg\nREVIEW: stuck.svg\nDONE: rest ready\n",
        ),
    ]);
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, [Phase::Svg, Phase::Svg]);
    assert!(
        s.notes
            .iter()
            .any(|s| s.contains("REVIEW killed sources: stuck.svg"))
    );
    assert!(
        s.notes
            .iter()
            .any(|s| s == "[watchdog] QUARANTINE: stuck.svg")
    );
    s.drained();
}
#[test]
fn convert_one_hundred_idle_attempts_stop_with_review_without_png() {
    let mut s = Script::new(
        (0..100)
            .map(|_| step(Phase::Svg, 124, None, "working\n"))
            .collect(),
    );
    s.png();
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, vec![Phase::Svg; 100]);
    assert!(s.notes.iter().any(|s| s.contains("iter 100")));
    assert!(s.notes.last().unwrap().contains("did NOT complete"));
    s.drained();
}
#[test]
fn convert_wall_timeout_stops_without_retry_or_png() {
    for output in ["working\n", "DONE: printed before the wall timeout\n"] {
        let mut s = Script::new(vec![step(Phase::Svg, 125, None, output)]);
        s.png();
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 1);
        assert_eq!(s.calls, [Phase::Svg]);
        s.drained();
    }
    let mut s = Script::new(vec![
        step(Phase::Svg, 124, None, "working\n"),
        step(Phase::Svg, 125, None, "DONE: stale footer\n"),
    ]);
    s.png();
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, [Phase::Svg, Phase::Svg]);
    s.drained();
    assert_eq!(
        crate::tooling_convert::deadline_code(Duration::from_secs(3599), Duration::from_secs(119)),
        None
    );
    assert_eq!(
        crate::tooling_convert::deadline_code(Duration::from_secs(120), Duration::from_secs(120)),
        Some(124)
    );
    assert_eq!(
        crate::tooling_convert::deadline_code(Duration::from_secs(3600), Duration::from_secs(120)),
        Some(125)
    );
}
#[test]
fn convert_ordinary_exit_without_done_is_terminal_even_after_an_earlier_idle() {
    for code in [0, 1, 2, 4] {
        let mut s = Script::new(vec![step(Phase::Svg, code, None, "ordinary output\n")]);
        s.png();
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), code.max(1));
        assert_eq!(s.calls, [Phase::Svg]);
        s.drained();
    }
    let mut s = Script::new(vec![
        step(Phase::Svg, 124, None, "working\n"),
        step(Phase::Svg, 0, None, "no done\n"),
    ]);
    s.png();
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 3);
    assert_eq!(s.calls, [Phase::Svg, Phase::Svg]);
    s.drained();
}
#[test]
fn convert_done_must_be_the_final_line_and_prefixes_keep_powershell_case_semantics() {
    for text in [
        "DONE: early\nunfinished\n",
        "DONE: early\n\n",
        "notDONE: false\n",
    ] {
        let mut s = Script::new(vec![step(Phase::Svg, 0, None, text)]);
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 1);
        s.drained();
    }
    let mut s = Script::new(vec![step(
        Phase::Svg,
        0,
        None,
        "review: source.svg\ndone: complete\n",
    )]);
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 3);
    assert!(s.notes.iter().any(|s| s == "[watchdog] review: source.svg"));
    s.drained();
}
#[test]
fn convert_completed_converter_errors_and_review_keep_the_highest_exit() {
    for (code, text, expected) in [
        (4, "REVIEW: skipped\nDONE: finished\n", 4),
        (2, "DONE: finished\n", 2),
        (0, "QUARANTINE: skipped\nDONE: finished\n", 3),
    ] {
        let mut s = Script::new(vec![
            step(Phase::Svg, code, None, text),
            step(Phase::Png, 0, None, "ordinary PNG output without DONE\n"),
        ]);
        s.png();
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), expected);
        s.drained();
    }
}
#[test]
fn convert_png_timeouts_are_one_failure_and_never_retried() {
    for code in [124, 125] {
        let mut s = Script::new(vec![
            step(Phase::Svg, 0, None, "DONE: svg\n"),
            step(Phase::Png, code, None, "partial png\n"),
        ]);
        s.png();
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 1);
        assert_eq!(s.calls, [Phase::Svg, Phase::Png]);
        s.drained();
    }
    for code in [2, 4] {
        let mut s = Script::new(vec![
            step(Phase::Svg, 0, None, "DONE: svg\n"),
            step(Phase::Png, code, None, "ordinary PNG refusal\n"),
        ]);
        s.png();
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), code);
        assert_eq!(s.calls, [Phase::Svg, Phase::Png]);
        s.drained();
    }
    let mut s = Script::new(vec![
        step(Phase::Svg, 0, None, "REVIEW: prior\nDONE: svg\n"),
        step(Phase::Png, 125, None, "partial\n"),
    ]);
    s.png();
    assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 3);
    s.drained();
}
#[test]
fn convert_interrupt_never_starts_fallback_or_retry() {
    for phase in [Phase::Svg, Phase::Png] {
        let mut replies = vec![];
        if phase == Phase::Png {
            replies.push(step(Phase::Svg, 0, None, "DONE: svg\n"));
        }
        replies.push(step(phase, 130, None, ""));
        let mut s = Script::new(replies);
        s.png();
        assert_eq!(runtime().block_on(convert(&mut s)).unwrap(), 130);
        s.drained();
    }
}
