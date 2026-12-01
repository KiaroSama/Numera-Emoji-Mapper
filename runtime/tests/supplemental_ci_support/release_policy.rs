pub(super) fn release_acceptance(workflow: &str) -> Result<(), &'static str> {
    for (name, field, expected) in [
        ("acceptance", "uses", "./.github/workflows/ci.yml"),
        (
            "secret-acceptance",
            "uses",
            "./.github/workflows/gitleaks.yml",
        ),
        (
            "signing",
            "needs",
            "[package, acceptance, secret-acceptance]",
        ),
        ("publish", "needs", "signing"),
    ] {
        let heading = format!("\n  {name}:\n");
        let (_, remaining) = workflow.split_once(&heading).ok_or("missing release job")?;
        let block = remaining
            .lines()
            .take_while(|line| {
                line.trim().is_empty() || !line.starts_with("  ") || line.starts_with("   ")
            })
            .collect::<Vec<_>>();
        let property = format!("    {field}: {expected}");
        if block.iter().filter(|line| **line == property).count() != 1 {
            return Err("release job lost its required acceptance dependency");
        }
        if block
            .iter()
            .any(|line| line.trim_start().starts_with("continue-on-error:"))
        {
            return Err("release acceptance failures must block signing and publication");
        }
        // Pin the reviewed conditions: any explicit status function suppresses
        // GitHub's implicit success() dependency check. A partial token scan
        // cannot safely validate folded or continued YAML expressions.
        let expected_condition = expected_condition(name);
        let mut conditions = block
            .iter()
            .enumerate()
            .filter(|(_, line)| line.starts_with("    if:"));
        let (index, condition) = conditions.next().ok_or("missing release job condition")?;
        let has_continuation = block
            .iter()
            .skip(index + 1)
            .find(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
            .is_some_and(|line| line.starts_with("     "));
        if *condition != expected_condition || conditions.next().is_some() || has_continuation {
            return Err("release jobs require the reviewed single-line success-gated condition");
        }
        if field == "uses" && !block.contains(&"      release_acceptance: true") {
            return Err("reused workflow must enforce release acceptance");
        }
    }
    Ok(())
}

pub(super) fn check_dependencies(release: &str) {
    for (old, new) in [
        (
            "needs: [package, acceptance, secret-acceptance]",
            "needs: package",
        ),
        ("needs: signing", "needs: package"),
        (
            "./.github/workflows/ci.yml",
            "./.github/workflows/release.yml",
        ),
        ("release_acceptance: true", "release_acceptance: false"),
        ("  signing:\n", "  signing:\n    continue-on-error: true\n"),
    ] {
        assert!(
            release_acceptance(&release.replace(old, new)).is_err(),
            "{old}"
        );
    }
}

fn expected_condition(job: &str) -> &'static str {
    if job == "publish" {
        "    if: startsWith(github.ref, 'refs/tags/v')"
    } else {
        "    if: github.event_name != 'pull_request' && (github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/v'))"
    }
}

fn replace_job_condition(workflow: &str, job: &str, replacement: &str) -> String {
    let heading = format!("\n  {job}:\n");
    let (_, remainder) = workflow.split_once(&heading).unwrap();
    let original = expected_condition(job);
    let mut offset = workflow.len() - remainder.len();
    for line in remainder.split_inclusive('\n') {
        if line.starts_with("  ") && !line.starts_with("   ") {
            break;
        }
        if line.trim_end() == original {
            return format!(
                "{}{replacement}{}",
                &workflow[..offset],
                &workflow[offset + line.trim_end().len()..]
            );
        }
        offset += line.len();
    }
    panic!("{job} has no reviewed condition");
}

pub(super) fn check_job_conditions(release: &str) {
    assert!(release_acceptance(release).is_ok());
    for job in ["acceptance", "secret-acceptance", "signing", "publish"] {
        for replacement in [
            "    if: ${{ !cancelled() }}".to_owned(),
            "    if: ${{ failure() }}".to_owned(),
            "    if: >-\n      ${{ always() }}".to_owned(),
            format!("{}\n      || always()", expected_condition(job)),
        ] {
            let changed = replace_job_condition(release, job, &replacement);
            assert_eq!(
                release_acceptance(&changed),
                Err("release jobs require the reviewed single-line success-gated condition"),
                "{job} accepted an unsafe status override: {replacement}"
            );
        }
    }
}
