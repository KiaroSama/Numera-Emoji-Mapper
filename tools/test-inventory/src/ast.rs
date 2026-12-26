use quote::ToTokens;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use syn::{spanned::Spanned, visit::Visit};

#[path = "ast_helpers.rs"]
mod helpers;

use helpers::{Facts, ci_context, claims, ignored, metadata_features, roots_from_metadata, string};
pub(crate) use helpers::{Platform, admitted, test_attribute, test_enabled};

pub fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
#[derive(Clone, Debug, Serialize)]
pub struct Function {
    pub file: String,
    pub target: String,
    pub function: String,
    pub source_line: usize,
    pub body_sha256: String,
    pub linux: bool,
    pub windows: bool,
    pub ignore_linux: Option<String>,
    pub ignore_windows: Option<String>,
    pub assertions: usize,
    pub calls: BTreeSet<String>,
    pub original_claims: BTreeSet<String>,
    pub nonempty: bool,
}
#[derive(Default, Debug, Serialize)]
pub struct Inventory {
    pub ci_context: TestContext,
    pub crate_roots: Vec<(String, String)>,
    pub functions: Vec<Function>,
    pub source_sha256: BTreeMap<String, String>,
    pub errors: Vec<String>,
}
/// The unfiltered CI command uses --release with Cargo's default features.
#[derive(Clone, Debug, Serialize)]
pub struct TestContext {
    pub profile: &'static str,
    pub debug_assertions: bool,
    pub default_features: BTreeSet<String>,
}
impl Default for TestContext {
    fn default() -> Self {
        Self {
            profile: "release",
            debug_assertions: false,
            default_features: BTreeSet::new(),
        }
    }
}
struct Parser {
    root: PathBuf,
    seen: BTreeSet<(PathBuf, String, String)>,
    output: Inventory,
}
impl Parser {
    fn file(
        &mut self,
        path: PathBuf,
        ns: Vec<String>,
        target: &str,
        mask: (bool, bool),
        directory_owned: bool,
    ) {
        let canonical = match path.canonicalize() {
            Ok(path) => path,
            Err(error) => {
                self.output.errors.push(format!(
                    "cannot read wired Rust module {}: {error}",
                    path.display()
                ));
                return;
            }
        };
        if !canonical.starts_with(&self.root) {
            self.output.errors.push(format!(
                "wired module escapes project root: {}",
                canonical.display()
            ));
            return;
        }
        if !self
            .seen
            .insert((canonical.clone(), ns.join("::"), target.to_owned()))
        {
            return;
        }
        let text = match std::fs::read_to_string(&canonical) {
            Ok(v) => v,
            Err(error) => {
                self.output.errors.push(error.to_string());
                return;
            }
        };
        let relative = canonical
            .strip_prefix(&self.root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        self.output
            .source_sha256
            .insert(relative, digest(text.as_bytes()));
        match syn::parse_file(&text) {
            Ok(file) => {
                let mask = (
                    mask.0
                        && admitted(&file.attrs, Platform::LinuxX64, &self.output.ci_context)
                        && admitted(&file.attrs, Platform::LinuxArm64, &self.output.ci_context),
                    mask.1
                        && admitted(&file.attrs, Platform::WindowsX64, &self.output.ci_context)
                        && admitted(&file.attrs, Platform::WindowsArm64, &self.output.ci_context),
                );
                let parent = canonical.parent().unwrap();
                let directory =
                    if directory_owned || canonical.file_stem().is_some_and(|n| n == "mod") {
                        parent.to_path_buf()
                    } else {
                        parent.join(canonical.file_stem().unwrap())
                    };
                self.items(
                    &file.items,
                    &canonical,
                    (&directory, parent),
                    &text,
                    ns,
                    (target, mask),
                )
            }
            Err(error) => self
                .output
                .errors
                .push(format!("{}: {error}", canonical.display())),
        }
    }
    fn items(
        &mut self,
        items: &[syn::Item],
        path: &Path,
        directories: (&Path, &Path),
        text: &str,
        ns: Vec<String>,
        context: (&str, (bool, bool)),
    ) {
        let (target, mask) = context;
        let (module_directory, explicit_directory) = directories;
        let lines = text.lines().collect::<Vec<_>>();
        for item in items {
            match item {
                syn::Item::Fn(f) if f.attrs.iter().any(test_attribute) => {
                    let linux = mask.0
                        && admitted(&f.attrs, Platform::LinuxX64, &self.output.ci_context)
                        && test_enabled(&f.attrs, Platform::LinuxX64, &self.output.ci_context)
                        && admitted(&f.attrs, Platform::LinuxArm64, &self.output.ci_context)
                        && test_enabled(&f.attrs, Platform::LinuxArm64, &self.output.ci_context);
                    let windows = mask.1
                        && admitted(&f.attrs, Platform::WindowsX64, &self.output.ci_context)
                        && test_enabled(&f.attrs, Platform::WindowsX64, &self.output.ci_context)
                        && admitted(&f.attrs, Platform::WindowsArm64, &self.output.ci_context)
                        && test_enabled(&f.attrs, Platform::WindowsArm64, &self.output.ci_context);
                    if linux || windows {
                        let mut identity = ns.clone();
                        identity.push(f.sig.ident.to_string());
                        let start = f.span().start().line.saturating_sub(1);
                        let mut facts = Facts::default();
                        facts.visit_block(&f.block);
                        self.output.functions.push(Function {
                            file: path
                                .strip_prefix(&self.root)
                                .unwrap()
                                .to_string_lossy()
                                .replace('\\', "/"),
                            target: target.into(),
                            function: identity.join("::"),
                            source_line: f.span().start().line,
                            body_sha256: digest(f.block.to_token_stream().to_string().as_bytes()),
                            linux,
                            windows,
                            ignore_linux: ignored(
                                &f.attrs,
                                Platform::LinuxX64,
                                &self.output.ci_context,
                            )
                            .or_else(|| {
                                ignored(&f.attrs, Platform::LinuxArm64, &self.output.ci_context)
                            }),
                            ignore_windows: ignored(
                                &f.attrs,
                                Platform::WindowsX64,
                                &self.output.ci_context,
                            )
                            .or_else(|| {
                                ignored(&f.attrs, Platform::WindowsArm64, &self.output.ci_context)
                            }),
                            assertions: facts.assertions,
                            calls: facts.calls,
                            original_claims: {
                                let mut begin = start;
                                while begin > 0 {
                                    let previous = lines[begin - 1].trim();
                                    if previous.is_empty() || previous.starts_with("//") {
                                        begin -= 1;
                                    } else {
                                        break;
                                    }
                                }
                                claims(&lines, begin, start)
                            },
                            nonempty: !f.block.stmts.is_empty(),
                        });
                    }
                }
                syn::Item::Mod(module) => {
                    let mask = (
                        mask.0
                            && admitted(&module.attrs, Platform::LinuxX64, &self.output.ci_context)
                            && admitted(
                                &module.attrs,
                                Platform::LinuxArm64,
                                &self.output.ci_context,
                            ),
                        mask.1
                            && admitted(
                                &module.attrs,
                                Platform::WindowsX64,
                                &self.output.ci_context,
                            )
                            && admitted(
                                &module.attrs,
                                Platform::WindowsArm64,
                                &self.output.ci_context,
                            ),
                    );
                    if mask.0 || mask.1 {
                        let mut child = ns.clone();
                        child.push(module.ident.to_string());
                        if let Some((_, items)) = &module.content {
                            self.items(
                                items,
                                path,
                                (
                                    &module_directory.join(module.ident.to_string()),
                                    &module_directory.join(module.ident.to_string()),
                                ),
                                text,
                                child,
                                (target, mask),
                            );
                        } else {
                            let explicit = module
                                .attrs
                                .iter()
                                .find(|a| a.path().is_ident("path"))
                                .and_then(|a| string(&a.meta));
                            let directory_owned = explicit.is_some();
                            let childpath = if let Some(explicit) = explicit {
                                explicit_directory.join(explicit)
                            } else {
                                let plain = module_directory.join(format!("{}.rs", module.ident));
                                if plain.exists() {
                                    plain
                                } else {
                                    module_directory
                                        .join(module.ident.to_string())
                                        .join("mod.rs")
                                }
                            };
                            self.file(childpath, child, target, mask, directory_owned);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}
fn collect_context(
    root: &Path,
    roots: &[(PathBuf, String)],
    context: Result<TestContext, String>,
) -> Inventory {
    let mut parser = Parser {
        root: root.canonicalize().unwrap_or_else(|_| root.into()),
        seen: BTreeSet::new(),
        output: Inventory::default(),
    };
    match context {
        Ok(context) => parser.output.ci_context = context,
        Err(error) => parser.output.errors.push(error),
    }
    for (path, target) in roots {
        parser.output.crate_roots.push((
            path.strip_prefix(&parser.root)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/"),
            target.clone(),
        ));
        parser.file(path.clone(), Vec::new(), target, (true, true), true);
    }
    parser
        .output
        .functions
        .sort_by(|a, b| (&a.target, &a.function, &a.file).cmp(&(&b.target, &b.function, &b.file)));
    parser.output
}
pub fn collect_targets(root: &Path, roots: &[(PathBuf, String)]) -> Inventory {
    collect_context(root, roots, ci_context(root))
}
pub struct CargoTargets {
    pub roots: Vec<(PathBuf, String)>,
    pub context: TestContext,
}
pub fn collect_cargo_targets(root: &Path, targets: &CargoTargets) -> Inventory {
    collect_context(root, &targets.roots, Ok(targets.context.clone()))
}

/// Fixture convenience API. Production CLI uses Cargo metadata's actual test targets.
pub fn collect(root: &Path) -> Inventory {
    let root = root.canonicalize().unwrap_or_else(|_| root.into());
    let mut roots = vec![(root.join("runtime/src/lib.rs"), "lib".into())];
    let mut extra_errors = Vec::new();
    let manifest = std::fs::read_to_string(root.join("runtime/Cargo.toml")).unwrap_or_default();
    if manifest
        .lines()
        .any(|l| l.replace(' ', "").starts_with("autotests=false"))
    {
        extra_errors.push("runtime Cargo disables automatic integration test discovery".into());
    }
    match std::fs::read_dir(root.join("runtime/tests")) {
        Ok(entries) => {
            for path in entries
                .filter_map(Result::ok)
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|e| e == "rs"))
            {
                let target = path.file_stem().unwrap().to_string_lossy().into_owned();
                roots.push((path, target));
            }
        }
        Err(error) => extra_errors.push(error.to_string()),
    }
    roots.sort();
    let mut result = collect_targets(&root, &roots);
    result.errors.extend(extra_errors);
    result
}

pub fn cargo_targets(root: &Path) -> Result<CargoTargets, String> {
    let manifest = root
        .join("runtime/Cargo.toml")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let cargo = std::env::var_os("CARGO")
        .or_else(|| option_env!("CARGO").map(Into::into))
        .unwrap_or_else(|| "cargo".into());
    let cargo_path = Path::new(&cargo);
    if cargo.is_empty()
        || cargo_path.to_string_lossy().contains('\0')
        || (cargo_path.is_absolute() && !cargo_path.is_file())
    {
        return Err("invalid CARGO executable path".into());
    }
    let output = std::process::Command::new(cargo_path)
        .args([
            "metadata",
            "--locked",
            "--offline",
            "--no-deps",
            "--format-version=1",
            "--manifest-path",
        ])
        .arg(&manifest)
        .output()
        .map_err(|e| format!("cannot inspect actual Cargo test target wiring: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "actual Cargo target inventory failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let metadata: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    let package = metadata["packages"]
        .as_array()
        .and_then(|packages| {
            packages.iter().find(|p| {
                p["manifest_path"].as_str().is_some_and(|p| {
                    Path::new(p).canonicalize().ok().as_deref() == Some(manifest.as_path())
                })
            })
        })
        .ok_or("runtime package missing from Cargo metadata")?;
    let mut context = ci_context(root)?;
    context.default_features = metadata_features(package)?;
    Ok(CargoTargets {
        roots: roots_from_metadata(package)?,
        context,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cargo_metadata_honors_actual_custom_paths_names_and_disabled_test_targets() {
        let roots=roots_from_metadata(&serde_json::json!({"targets":[
            {"name":"runtime","kind":["lib"],"test":true,"src_path":"/fixture/custom/library.rs"},
            {"name":"actual-name","kind":["test"],"test":true,"src_path":"/fixture/custom/check.rs"},
            {"name":"dead","kind":["test"],"test":false,"src_path":"/fixture/dead.rs"},
            {"name":"app","kind":["bin"],"test":true,"src_path":"/fixture/main.rs"}
        ]})).unwrap();
        assert_eq!(roots.len(), 3);
        assert!(roots.contains(&(
            PathBuf::from("/fixture/custom/check.rs"),
            "actual-name".into()
        )));
        assert!(roots.contains(&(PathBuf::from("/fixture/custom/library.rs"), "lib".into())));
    }
}
