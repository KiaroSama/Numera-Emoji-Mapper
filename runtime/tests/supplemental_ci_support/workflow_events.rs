use super::root;

fn initiating_events(workflow: &str, expected: &[&str]) -> Result<(), &'static str> {
    let lines = workflow.lines().collect::<Vec<_>>();
    let start = lines
        .iter()
        .position(|line| *line == "on:")
        .ok_or("missing events")?;
    let mut events = Vec::new();
    for line in &lines[start + 1..] {
        if !line.trim().is_empty() && !line.starts_with(' ') && !line.starts_with('#') {
            break;
        }
        if line.starts_with("  ") && !line.starts_with("   ") && !line.trim().starts_with('#') {
            events.push(line.trim());
        }
    }
    events.sort_unstable();
    if events.as_slice() != expected {
        return Err("workflow triggers must preserve their build, security or manual policy");
    }
    Ok(())
}

const BUILD_EVENTS: &[&str] = &["pull_request:", "push:", "workflow_dispatch:"];
const REUSABLE_BUILD_EVENTS: &[&str] = &[
    "pull_request:",
    "push:",
    "workflow_call:",
    "workflow_dispatch:",
];
const MANUAL_EVENTS: &[&str] = &["workflow_dispatch:"];
const SECURITY_EVENTS: &[&str] = &[
    "pull_request:",
    "push:",
    "schedule:",
    "workflow_call:",
    "workflow_dispatch:",
];

pub(super) fn check_workflow_events() {
    let root = root();
    let mut count = 0;
    for entry in std::fs::read_dir(root.join(".github/workflows")).unwrap() {
        let path = entry.unwrap().path();
        if matches!(
            path.extension().and_then(|value| value.to_str()),
            Some("yml" | "yaml")
        ) {
            let text = std::fs::read_to_string(&path).unwrap();
            let name = path.file_name().and_then(|name| name.to_str());
            let automatic = matches!(name, Some("ci.yml" | "release.yml" | "coverage.yml"));
            // The inherited security scan also runs on a schedule. Build and
            // checkpoint workflows retain their existing, stricter event sets.
            let expected = match name {
                Some("ci.yml") => REUSABLE_BUILD_EVENTS,
                Some("release.yml" | "coverage.yml") => BUILD_EVENTS,
                Some("gitleaks.yml") => SECURITY_EVENTS,
                _ => MANUAL_EVENTS,
            };
            initiating_events(&text, expected)
                .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            if automatic {
                assert!(
                    text.lines().any(|line| {
                        line.trim_start().starts_with("group:")
                            && line.contains("github.event_name")
                    }),
                    "{}: push and pull-request runs must not cancel each other",
                    path.display()
                );
            }
            if name == Some("gitleaks.yml") {
                assert!(
                    text.lines().any(|line| {
                        line.trim_start().starts_with("group:")
                            && line.contains("github.ref")
                            && line.contains("github.event_name")
                    }),
                    "security runs must retain event- and ref-scoped concurrency groups"
                );
            }
            count += 1;
        }
    }
    assert!(
        count >= 4,
        "workflow discovery must not silently match nothing"
    );
    let valid = "on:\n  push:\n  pull_request:\n  workflow_dispatch:\njobs:\n";
    assert!(initiating_events(valid, BUILD_EVENTS).is_ok());
    for event in ["push:", "pull_request:", "workflow_dispatch:"] {
        assert!(
            initiating_events(&valid.replace(&format!("  {event}\n"), ""), BUILD_EVENTS).is_err()
        );
    }
    for event in [
        "pull_request_target:",
        "schedule:",
        "workflow_run:",
        "push:",
    ] {
        assert!(
            initiating_events(
                &valid.replace("jobs:", &format!("  {event}\njobs:")),
                BUILD_EVENTS
            )
            .is_err()
        );
    }
    assert!(
        initiating_events(
            "on:\n  # workflow_dispatch:\n  push:\njobs:\n",
            BUILD_EVENTS
        )
        .is_err()
    );
    let reusable = valid.replace("jobs:", "  workflow_call:\njobs:");
    assert!(initiating_events(&reusable, REUSABLE_BUILD_EVENTS).is_ok());
    assert!(initiating_events(valid, REUSABLE_BUILD_EVENTS).is_err());
    assert!(initiating_events(&reusable, BUILD_EVENTS).is_err());
    for event in ["pull_request_target:", "workflow_run:", "workflow_call:"] {
        assert!(
            initiating_events(
                &reusable.replace("jobs:", &format!("  {event}\njobs:")),
                REUSABLE_BUILD_EVENTS
            )
            .is_err()
        );
    }
    let security = reusable.replace("jobs:", "  schedule:\n    - cron: '21 4 * * 4'\njobs:");
    assert!(initiating_events(&security, SECURITY_EVENTS).is_ok());
    assert!(initiating_events(&security, BUILD_EVENTS).is_err());
    assert!(initiating_events(valid, SECURITY_EVENTS).is_err());
    for event in SECURITY_EVENTS {
        assert!(
            initiating_events(
                &security.replace(&format!("  {event}\n"), ""),
                SECURITY_EVENTS
            )
            .is_err()
        );
    }
    for event in ["pull_request_target:", "workflow_run:", "schedule:"] {
        assert!(
            initiating_events(
                &security.replace("jobs:", &format!("  {event}\njobs:")),
                SECURITY_EVENTS
            )
            .is_err()
        );
    }
}
