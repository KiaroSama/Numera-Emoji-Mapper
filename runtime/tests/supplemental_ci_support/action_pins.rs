use super::root;

#[test]
fn workflow_actions_and_reusable_workflows_use_immutable_refs() {
    assert!(validate_pins("    uses: ./.github/workflows/ci.yml").is_ok());
    assert!(
        validate_pins("  - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v7")
            .is_ok()
    );
    for mutable in [
        "  - uses: actions/checkout@v7",
        "    uses: example/repo/.github/workflows/ci.yml@main",
        "  - 'uses': \"actions/checkout@v7\"",
        "    uses: actions/checkout@0123456789abcdef",
        "    uses: actions/checkout",
    ] {
        assert!(validate_pins(mutable).is_err(), "accepted {mutable}");
    }
    let mut count = 0;
    for entry in std::fs::read_dir(root().join(".github/workflows")).unwrap() {
        let path = entry.unwrap().path();
        if matches!(
            path.extension().and_then(|ext| ext.to_str()),
            Some("yml" | "yaml")
        ) {
            let source = std::fs::read_to_string(&path).unwrap();
            validate_pins(&source).unwrap_or_else(|error| panic!("{}:{error}", path.display()));
            count += 1;
        }
    }
    assert!(
        count >= 4,
        "workflow discovery must not silently match nothing"
    );
}

fn validate_pins(workflow: &str) -> Result<(), String> {
    // shortcut: checks GitHub's block-style uses entries, use a YAML parser if flow-style steps enter the repo.
    for (index, line) in workflow.lines().enumerate() {
        let line = line.trim_start();
        let line = line.strip_prefix("- ").unwrap_or(line).trim_start();
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        if key.trim_end().trim_matches(['\'', '"']) != "uses" {
            continue;
        }
        let value = value
            .split('#')
            .next()
            .unwrap()
            .trim()
            .trim_matches(['\'', '"']);
        if value.starts_with("./") && !value.contains('@') {
            continue;
        }
        if !value.rsplit_once('@').is_some_and(|(_, revision)| {
            revision.len() == 40 && revision.bytes().all(|byte| byte.is_ascii_hexdigit())
        }) {
            return Err(format!("{}: pin {value} to a full commit SHA", index + 1));
        }
    }
    Ok(())
}
