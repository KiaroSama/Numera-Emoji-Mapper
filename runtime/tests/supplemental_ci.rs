//! Retained native CI policy tails; original application identities stay separate.
use std::path::Path;

#[path = "supplemental_ci_support/action_pins.rs"]
mod action_pins;
#[path = "supplemental_ci_support/logger.rs"]
mod logger;
#[path = "supplemental_ci_support/native_discovery.rs"]
mod native_discovery;
#[path = "supplemental_ci_support/release_policy.rs"]
mod release_policy;
#[path = "support/test_admission.rs"]
mod test_admission;
#[path = "supplemental_ci_support/windows_media.rs"]
mod windows_media;

#[path = "supplemental_ci_support/workflow_events.rs"]
mod workflow_events;
#[path = "supplemental_ci_support/workflow_steps.rs"]
mod workflow_steps;

use release_policy::release_acceptance;
use windows_media::windows_media_prerequisites;
use workflow_steps::{required_step_run, step_run};

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
}

#[test]
fn private_namespace_profiles_follow_both_configured_rust_test_runners() {
    let action =
        std::fs::read_to_string(root().join(".github/actions/test-network/action.yml")).unwrap();
    assert!(
        !root().join(".cargo/config.toml").exists(),
        "test isolation must not change ordinary Cargo run"
    );
    let config = std::fs::read_to_string(root().join("tests/runtime-tests.toml")).unwrap();
    let mut runners = 0;
    for line in config
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("runner ="))
    {
        let value = line.strip_prefix("runner =").unwrap().trim();
        assert!(
            value.starts_with('"') && value.ends_with('"'),
            "runner must be scalar, avoiding Cargo array concatenation"
        );
        let runner = value.trim_matches('"');
        assert!(matches!(
            runner,
            "runtime/target/release/numera-runtime-tests"
                | "runtime/target/release/numera-runtime-tests.exe"
        ));
        let name = runner.rsplit('/').next().unwrap().trim_end_matches(".exe");
        assert!(action.contains(&format!("\"$GITHUB_WORKSPACE/**/{name}\"")));
        runners += 1;
    }
    assert_eq!(
        runners, 2,
        "both supported platform configurations need the guard"
    );
    assert!(config.contains("[target.'cfg(windows)']"));
    assert!(config.contains("[target.'cfg(unix)']"));
}

#[test]
fn executable_log_owners_install_panic_capture_without_changing_extension_imports() {
    logger::check_logger_policy();
}

#[test]
fn secret_scan_triage_cannot_hide_future_matches_or_disclose_values() {
    // Actual triage, summary privacy, synthetic Git provenance and bounded-process
    // behaviors moved from embedded Python to the always-run Rust tools/ci tests.
    // This original CI guard retains ownership of their event and execution policy.
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let workflow = include_str!("../../.github/workflows/gitleaks.yml");
    assert!(!workflow.contains("python3"));
    assert!(!workflow.contains("<<'PYTHON'"));
    let tests = workflow
        .split_once("\n  security-tool-tests:")
        .unwrap()
        .1
        .split_once("\n  gitleaks:")
        .unwrap()
        .0;
    let policy = tests.split_once("    steps:").unwrap().0;
    assert!(
        !policy
            .lines()
            .any(|line| line.trim_start().starts_with("if:")),
        "security regression behavior must run for every inherited workflow event"
    );
    assert_eq!(
        required_step_run(tests, "Rust security tooling behavior tests").unwrap(),
        "cargo test --config tests/runtime-tests.toml --manifest-path tools/ci/Cargo.toml --locked"
    );
    let scanner = workflow.split_once("\n  gitleaks:").unwrap().1;
    assert!(scanner.contains("needs: security-tool-tests"));
    assert_eq!(
        required_step_run(scanner, "Scan Git history with the verified Gitleaks CLI").unwrap(),
        "cargo run --manifest-path tools/ci/Cargo.toml --locked --bin gitleaks"
    );
    let implementation = format!(
        "{}\n{}",
        std::fs::read_to_string(root.join("tools/ci/src/lib.rs")).unwrap(),
        std::fs::read_to_string(root.join("tools/ci/src/tests.rs")).unwrap()
    );
    for case in [
        "exact_reviewed_identities_only",
        "malformed_or_incomplete_metadata_cannot_claim_reviewed_identity",
        "merge_origin_requires_valid_single_line_metadata_and_exact_reviewed_origin",
        "summary_escapes_metadata_and_discards_secret_bearing_fields",
        "scanner_status_output_git_status_and_report_must_agree",
        "archive_extraction_selects_only_one_regular_expected_member",
        "real_git_proves_only_unchanged_merge_line_origins",
        "private_child_output_and_process_tree_are_bounded",
    ] {
        assert!(
            implementation.contains(&format!("fn {case}()")),
            "relocated security regression is missing: {case}"
        );
    }
}

#[test]
fn every_ci_and_package_workflow_requires_push_pull_request_and_manual_dispatch() {
    workflow_events::check_workflow_events();
}

#[test]
fn signing_and_publication_require_complete_ci_and_secret_acceptance() {
    let release = include_str!("../../.github/workflows/release.yml");
    assert!(release_acceptance(release).is_ok());
    release_policy::check_dependencies(release);
    let security = include_str!("../../.github/workflows/gitleaks.yml");
    let (_, scan) = security.split_once("\n  gitleaks:\n").unwrap();
    let (header, _) = scan.split_once("\n    steps:\n").unwrap();
    let mut conditions = header
        .lines()
        .filter(|line| line.trim_start().starts_with("if:"));
    assert_eq!(
        conditions.next(),
        Some(
            "    if: ${{ success() || (github.event_name == 'push' && !inputs.release_acceptance && !cancelled()) }}"
        ),
    );
    assert!(conditions.next().is_none());
    let (_, concurrency) = security.split_once("\nconcurrency:\n").unwrap();
    let (concurrency, _) = concurrency.split_once("\n\njobs:").unwrap();
    assert!(concurrency.lines().any(|line| line == "  group: gitleaks-${{ inputs.release_acceptance && 'release' || 'standalone' }}-${{ github.event_name }}-${{ github.workflow }}-${{ github.event_name == 'push' && !inputs.release_acceptance && github.run_id || github.ref }}"));
    for source in [include_str!("../../.github/workflows/ci.yml"), security] {
        assert!(source.contains("inputs.release_acceptance && 'release' || 'standalone'"));
    }
}

#[test]
fn release_acceptance_rejects_status_overrides_in_valid_job_conditions() {
    release_policy::check_job_conditions(include_str!("../../.github/workflows/release.yml"));
}

#[test]
fn standalone_runtime_builds_and_packages_on_every_retained_platform_without_python() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let workflow = std::fs::read_to_string(root.join(".github/workflows/ci.yml")).unwrap();
    let production = workflow
        .split_once("\n  native-build:")
        .unwrap()
        .1
        .split_once("\n  worker:")
        .unwrap()
        .0;
    for platform in ["linux-x64", "linux-arm64", "windows-x64", "windows-arm64"] {
        assert!(production.contains(&format!("platform: {platform}")));
    }
    let platforms = production
        .lines()
        .filter_map(|line| line.trim().strip_prefix("platform: "))
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(
        platforms,
        std::collections::BTreeSet::from([
            "linux-arm64",
            "linux-x64",
            "windows-arm64",
            "windows-x64",
        ])
    );
    assert!(!production.contains("platform: linux-x86"));
    assert!(!production.contains("platform: windows-x86"));
    assert!(!production.contains("setup-python"));
    assert!(!production.contains("PYO3_PYTHON"));
    let compiler = required_step_run(production, "Select Rust compiler").unwrap();
    assert!(
        compiler
            .lines()
            .any(|line| line == "rustup show active-toolchain")
    );
    assert!(
        compiler
            .lines()
            .any(|line| line == "rustup component add rustfmt clippy")
    );
    assert!(
        production.find("name: Select Rust compiler").unwrap()
            < production.find("name: Rust format and lint").unwrap()
    );
    assert!(step_run(production, "Install Linux video prerequisites").is_ok());
    windows_media_prerequisites(production, "All Rust tests through the isolated runner").unwrap();
    let video = required_step_run(production, "Require actual video tools").unwrap();
    assert!(video.lines().any(|line| line == "ffmpeg -version"));
    assert!(video.lines().any(|line| line == "ffprobe -version"));
    let build = required_step_run(production, "Build standalone release executables").unwrap();
    assert_eq!(
        build,
        "cargo build --manifest-path runtime/Cargo.toml --locked --release --bins"
    );
    let tests =
        required_step_run(production, "All Rust tests through the isolated runner").unwrap();
    assert_eq!(
        tests,
        "mkdir -p logs/checkpoint\ncargo test --config tests/runtime-tests.toml --manifest-path runtime/Cargo.toml --locked --release --no-fail-fast -- --test-threads=1 2>&1 | tee logs/checkpoint/runtime-tests.log"
    );
    let runner = std::fs::read_to_string(root.join("tests/runtime-tests.toml")).unwrap();
    assert!(runner.contains("runtime/target/release/numera-runtime-tests.exe"));
    assert!(runner.contains("runtime/target/release/numera-runtime-tests\""));
    let helper = std::fs::read_to_string(root.join("runtime/src/test_main.rs")).unwrap();
    for guard in [
        "OwnedProcess::spawn_descendants",
        "network::run",
        "Duration::from_secs(900)",
        "Duration::from_secs(180)",
        ".env_clear()",
        "8 * 1024 * 1024",
        "tooling_environment::physical_root(root)",
        "migration_bundle::resolved(Path::new(executable))",
    ] {
        assert!(
            helper.contains(guard),
            "standalone runtime guard missing: {guard}"
        );
    }
    let release = std::fs::read_to_string(root.join(".github/workflows/release.yml")).unwrap();
    let package = release
        .split_once("\n  package:")
        .unwrap()
        .1
        .split_once("\n  publish:")
        .unwrap()
        .0;
    let platforms = package
        .lines()
        .filter_map(|line| line.trim().strip_prefix("platform: "))
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(
        platforms,
        std::collections::BTreeSet::from([
            "linux-arm64",
            "linux-x64",
            "windows-arm64",
            "windows-x64",
        ])
    );
    assert!(!package.contains("platform: linux-x86"));
    assert!(!package.contains("platform: windows-x86"));
    assert!(!package.contains("setup-python"));
    assert!(!package.contains("maturin"));
    assert!(!package.contains(".venv"));
    for platform in ["linux-x64", "linux-arm64", "windows-x64", "windows-arm64"] {
        assert!(package.contains(&format!("platform: {platform}")));
    }
    assert!(
        required_step_run(
            package,
            "Offline package integrity, replacement and native conversion"
        )
        .unwrap()
        .contains("--release --test standalone_package")
    );
    assert!(!release.contains("\n  compatibility:"));
}
