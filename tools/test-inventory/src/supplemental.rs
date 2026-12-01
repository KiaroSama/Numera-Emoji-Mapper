//! Every supplementary Rust test declaration must belong to a real Cargo test context.
use crate::ast::{
    Inventory, Platform, TestContext, admitted, digest, test_attribute, test_enabled,
};
use quote::ToTokens;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use syn::spanned::Spanned;
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Retirement {
    pub file: String,
    pub function: String,
    pub body_sha256: String,
    pub platform: String,
    pub reason: String,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Retirements {
    pub schema: u32,
    pub cases: Vec<Retirement>,
}
#[derive(Debug, Serialize)]
pub struct Declaration {
    pub file: String,
    pub function: String,
    pub source_line: usize,
    pub body_sha256: String,
    pub source_linux: bool,
    pub source_windows: bool,
    pub source_macos: bool,
    pub reachable_linux: bool,
    pub reachable_windows: bool,
    pub target_contexts: Vec<String>,
    pub retired: bool,
}
#[derive(Debug, Serialize)]
pub struct Report {
    pub declarations: Vec<Declaration>,
    pub errors: Vec<String>,
    pub counts_as_original_ids: bool,
    pub proves_execution: bool,
}
fn scan_items(
    items: &[syn::Item],
    file: &str,
    namespace: &[String],
    mask: (bool, bool, bool),
    out: &mut Vec<Declaration>,
    context: &TestContext,
) {
    for item in items {
        match item {
            syn::Item::Fn(function) if function.attrs.iter().any(test_attribute) => {
                let mut name = namespace.to_vec();
                name.push(function.sig.ident.to_string());
                out.push(Declaration {
                    file: file.into(),
                    function: name.join("::"),
                    source_line: function.span().start().line,
                    body_sha256: digest(function.block.to_token_stream().to_string().as_bytes()),
                    source_linux: mask.0
                        && admitted(&function.attrs, Platform::LinuxX64, context)
                        && test_enabled(&function.attrs, Platform::LinuxX64, context)
                        && admitted(&function.attrs, Platform::LinuxArm64, context)
                        && test_enabled(&function.attrs, Platform::LinuxArm64, context),
                    source_windows: mask.1
                        && admitted(&function.attrs, Platform::WindowsX64, context)
                        && test_enabled(&function.attrs, Platform::WindowsX64, context)
                        && admitted(&function.attrs, Platform::WindowsArm64, context)
                        && test_enabled(&function.attrs, Platform::WindowsArm64, context),
                    source_macos: mask.2
                        && admitted(&function.attrs, Platform::Macos, context)
                        && test_enabled(&function.attrs, Platform::Macos, context),
                    reachable_linux: false,
                    reachable_windows: false,
                    target_contexts: Vec::new(),
                    retired: false,
                });
            }
            syn::Item::Mod(module) => {
                if let Some((_, items)) = &module.content {
                    let mut name = namespace.to_vec();
                    name.push(module.ident.to_string());
                    scan_items(
                        items,
                        file,
                        &name,
                        (
                            mask.0
                                && admitted(&module.attrs, Platform::LinuxX64, context)
                                && admitted(&module.attrs, Platform::LinuxArm64, context),
                            mask.1
                                && admitted(&module.attrs, Platform::WindowsX64, context)
                                && admitted(&module.attrs, Platform::WindowsArm64, context),
                            mask.2 && admitted(&module.attrs, Platform::Macos, context),
                        ),
                        out,
                        context,
                    );
                }
            }
            _ => {}
        }
    }
}
fn source_files(root: &Path, path: &Path, out: &mut BTreeSet<PathBuf>, errors: &mut Vec<String>) {
    if path.canonicalize().is_ok_and(|p| !p.starts_with(root)) {
        errors.push(format!(
            "supplemental source path escapes project root: {}",
            path.display()
        ));
        return;
    }
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return;
    };
    if crate::language::linked(&metadata) {
        errors.push(format!(
            "supplemental source scan refuses linked path {}",
            path.display()
        ));
        return;
    }
    if metadata.is_dir() {
        match std::fs::read_dir(path) {
            Ok(entries) => {
                for entry in entries {
                    match entry {
                        Ok(entry) => source_files(root, &entry.path(), out, errors),
                        Err(error) => errors.push(error.to_string()),
                    }
                }
            }
            Err(error) => errors.push(error.to_string()),
        }
    } else if metadata.is_file()
        && path.file_name().is_some_and(|name| {
            let name = name.to_string_lossy();
            name.ends_with(".rs") || name.ends_with(".rs.in")
        })
        && path.starts_with(root)
    {
        out.insert(path.into());
    }
}
pub fn check(root: &Path, inventory: &Inventory, retirements: &Retirements) -> Report {
    let root = root.canonicalize().unwrap_or_else(|_| root.into());
    let mut report = Report {
        declarations: Vec::new(),
        errors: Vec::new(),
        counts_as_original_ids: false,
        proves_execution: false,
    };
    report.errors.extend(ordinary_run_configuration(&root));
    if retirements.schema != 1 {
        report
            .errors
            .push("unknown supplemental retirement schema".into());
    }
    let mut paths = BTreeSet::new();
    source_files(
        &root,
        &root.join("runtime/src"),
        &mut paths,
        &mut report.errors,
    );
    source_files(
        &root,
        &root.join("runtime/tests"),
        &mut paths,
        &mut report.errors,
    );
    // During consolidation, production/test roots can still reference shared first-party files.
    // They are scanned by actual graph membership, not by an obsolete native target whitelist.
    for path in inventory
        .source_sha256
        .keys()
        .filter(|p| p.starts_with("native/src/") || p.starts_with("native/tests/support/"))
    {
        paths.insert(root.join(path));
    }
    let mut observed: BTreeMap<(&str, usize), Vec<_>> = BTreeMap::new();
    for function in &inventory.functions {
        observed
            .entry((&function.file, function.source_line))
            .or_default()
            .push(function);
    }
    for path in paths {
        let relative = path
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let text = match std::fs::read_to_string(&path) {
            Ok(v) => v,
            Err(error) => {
                report.errors.push(format!("{relative}: {error}"));
                continue;
            }
        };
        match syn::parse_file(&text) {
            Ok(file) => scan_items(
                &file.items,
                &relative,
                &[],
                (
                    admitted(&file.attrs, Platform::LinuxX64, &inventory.ci_context)
                        && admitted(&file.attrs, Platform::LinuxArm64, &inventory.ci_context),
                    admitted(&file.attrs, Platform::WindowsX64, &inventory.ci_context)
                        && admitted(&file.attrs, Platform::WindowsArm64, &inventory.ci_context),
                    admitted(&file.attrs, Platform::Macos, &inventory.ci_context),
                ),
                &mut report.declarations,
                &inventory.ci_context,
            ),
            Err(error) => report.errors.push(format!(
                "cannot inspect supplementary declarations in{relative}: {error}"
            )),
        }
    }
    let mut used_retirements = BTreeSet::new();
    for declaration in &mut report.declarations {
        if let Some(contexts) = observed.get(&(declaration.file.as_str(), declaration.source_line))
        {
            declaration.reachable_linux = contexts.iter().any(|f| f.linux);
            declaration.reachable_windows = contexts.iter().any(|f| f.windows);
            declaration.target_contexts = contexts
                .iter()
                .map(|f| format!("{}::{}", f.target, f.function))
                .collect();
            declaration.target_contexts.sort();
            declaration.target_contexts.dedup();
        }
        if declaration.reachable_linux || declaration.reachable_windows {
            continue;
        }
        let candidates = retirements
            .cases
            .iter()
            .enumerate()
            .filter(|(_, r)| r.file == declaration.file && r.function == declaration.function)
            .collect::<Vec<_>>();
        if let [(index, retirement)] = candidates.as_slice()
            && retirement.platform == "macos"
            && !retirement.reason.trim().is_empty()
            && retirement.body_sha256 == declaration.body_sha256
            && declaration.source_macos
            && !declaration.source_linux
            && !declaration.source_windows
        {
            declaration.retired = true;
            used_retirements.insert(*index);
            continue;
        }
        report.errors.push(format!("unwired or disabled supplementary test declaration {}:{} {} has no actual Cargo test context on Linux/Windows",declaration.file,declaration.source_line,declaration.function));
    }
    for (index, retirement) in retirements.cases.iter().enumerate() {
        if !used_retirements.contains(&index) {
            report.errors.push(format!(
                "stale, unsupported or non-genuine supplemental retirement {}::{}",
                retirement.file, retirement.function
            ));
        }
    }
    report
        .declarations
        .sort_by(|a, b| (&a.file, a.source_line).cmp(&(&b.file, b.source_line)));
    report
}
pub fn default_retirements() -> Result<Retirements, String> {
    serde_json::from_str(include_str!("../supplemental-retirements.json"))
        .map_err(|e| e.to_string())
}

fn ordinary_run_configuration(root: &Path) -> Vec<String> {
    let mut errors = Vec::new();
    for name in [".cargo/config.toml", ".cargo/config"] {
        let path = root.join(name);
        if !path.exists() {
            continue;
        }
        let text = match std::fs::read_to_string(&path) {
            Ok(v) => v,
            Err(_) => {
                errors.push(format!(
                    "cannot inspect ordinary Cargo configuration {name}"
                ));
                continue;
            }
        };
        let value = match toml_span::parse(&text) {
            Ok(value) => value,
            Err(_) => {
                errors.push(format!("cannot parse ordinary Cargo configuration {name}"));
                continue;
            }
        };
        let has_runner = value
            .as_table()
            .and_then(|table| table.get("target"))
            .and_then(|targets| targets.as_table())
            .is_some_and(|targets| targets.values().any(|target| target.has_key("runner")));
        if has_runner {
            errors.push(format!("{name} installs a global Cargo target runner; ordinary Cargo run must remain direct; select isolated testing with an explicit test config"));
        }
    }
    errors
}

#[cfg(test)]
#[path = "supplemental_tests.rs"]
mod tests;
