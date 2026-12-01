use super::TestContext;
use quote::ToTokens;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use syn::{Meta, visit::Visit};

fn default_feature_closure(features: &BTreeMap<String, Vec<String>>) -> BTreeSet<String> {
    let mut active = BTreeSet::new();
    let mut pending = vec!["default".to_owned()];
    while let Some(feature) = pending.pop() {
        if !features.contains_key(&feature) || !active.insert(feature.clone()) {
            continue;
        }
        for enabled in &features[&feature] {
            if let Some((dependency, _)) = enabled.split_once('/') {
                if !dependency.ends_with('?') {
                    pending.push(dependency.to_owned());
                }
            } else if !enabled.starts_with("dep:") {
                pending.push(enabled.clone());
            }
        }
    }
    active
}
pub(super) fn ci_context(root: &Path) -> Result<TestContext, String> {
    let text =
        std::fs::read_to_string(root.join("runtime/Cargo.toml")).map_err(|e| e.to_string())?;
    let value =
        toml_span::parse(&text).map_err(|_| "cannot parse runtime Cargo context".to_owned())?;
    let table = value
        .as_table()
        .ok_or("runtime Cargo context is not a table")?;
    let mut features = BTreeMap::new();
    if let Some(values) = table.get("features").and_then(|v| v.as_table()) {
        for (key, value) in values {
            let entries = value
                .as_array()
                .ok_or("Cargo feature is not an array")?
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .ok_or("Cargo feature member is not text")
                })
                .collect::<Result<Vec<_>, _>>()?;
            features.insert(key.name.to_string(), entries);
        }
    }
    let mut result = TestContext {
        default_features: default_feature_closure(&features),
        ..TestContext::default()
    };
    if let Some(release) = table
        .get("profile")
        .and_then(|v| v.as_table())
        .and_then(|v| v.get("release"))
        .and_then(|v| v.as_table())
        && let Some(debug) = release.get("debug-assertions")
    {
        result.debug_assertions = debug
            .as_bool()
            .ok_or("release debug-assertions must be boolean")?;
    }
    Ok(result)
}
#[derive(Clone, Copy)]
pub(crate) enum Platform {
    LinuxX64,
    LinuxArm64,
    WindowsX64,
    WindowsArm64,
    Macos,
}
#[derive(Default)]
pub(super) struct Facts {
    pub(super) assertions: usize,
    pub(super) calls: BTreeSet<String>,
}
impl<'a> Visit<'a> for Facts {
    fn visit_macro(&mut self, node: &'a syn::Macro) {
        if node.path.segments.last().is_some_and(|s| {
            ["assert", "assert_eq", "assert_ne", "panic"].contains(&s.ident.to_string().as_str())
        }) {
            self.assertions += 1;
        }
        syn::visit::visit_macro(self, node);
    }
    fn visit_expr_call(&mut self, node: &'a syn::ExprCall) {
        self.calls.insert(node.func.to_token_stream().to_string());
        syn::visit::visit_expr_call(self, node);
    }
    fn visit_expr_method_call(&mut self, node: &'a syn::ExprMethodCall) {
        self.calls.insert(format!(".{}", node.method));
        syn::visit::visit_expr_method_call(self, node);
    }
}
fn values(list: &syn::MetaList) -> Vec<Meta> {
    list.parse_args_with(syn::punctuated::Punctuated::<Meta, syn::Token![,]>::parse_terminated)
        .map(|p| p.into_iter().collect())
        .unwrap_or_default()
}
pub(super) fn string(meta: &Meta) -> Option<String> {
    let Meta::NameValue(value) = meta else {
        return None;
    };
    let syn::Expr::Lit(value) = &value.value else {
        return None;
    };
    let syn::Lit::Str(value) = &value.lit else {
        return None;
    };
    Some(value.value())
}
// Unknown custom predicates stay unknown through negation and cannot prove reachability.
fn predicate(meta: &Meta, platform: Platform, context: &TestContext) -> Option<bool> {
    match meta {
        Meta::Path(p) => match p.to_token_stream().to_string().as_str() {
            "test" => Some(true),
            "debug_assertions" => Some(context.debug_assertions),
            "unix" => Some(!matches!(
                platform,
                Platform::WindowsX64 | Platform::WindowsArm64
            )),
            "windows" => Some(matches!(
                platform,
                Platform::WindowsX64 | Platform::WindowsArm64
            )),
            "doc" | "doctest" | "miri" => Some(false),
            _ => None,
        },
        Meta::NameValue(p) => {
            let name = string(meta)?;
            let expected = match p.path.to_token_stream().to_string().as_str() {
                "target_os" => match platform {
                    Platform::LinuxX64 | Platform::LinuxArm64 => "linux",
                    Platform::WindowsX64 | Platform::WindowsArm64 => "windows",
                    Platform::Macos => "macos",
                },
                "target_arch" => match platform {
                    Platform::LinuxX64 | Platform::WindowsX64 | Platform::Macos => "x86_64",
                    Platform::LinuxArm64 | Platform::WindowsArm64 => "aarch64",
                },
                "target_family" => {
                    if matches!(platform, Platform::WindowsX64 | Platform::WindowsArm64) {
                        "windows"
                    } else {
                        "unix"
                    }
                }
                "target_env" => match platform {
                    Platform::LinuxX64 | Platform::LinuxArm64 => "gnu",
                    Platform::WindowsX64 | Platform::WindowsArm64 => "msvc",
                    Platform::Macos => "",
                },
                "target_vendor" => match platform {
                    Platform::LinuxX64 | Platform::LinuxArm64 => "unknown",
                    Platform::WindowsX64 | Platform::WindowsArm64 => "pc",
                    Platform::Macos => "apple",
                },
                "target_pointer_width" => "64",
                "target_endian" => "little",
                "target_abi" => "",
                "feature" => return Some(context.default_features.contains(&name)),
                _ => return None,
            };
            Some(name == expected)
        }
        Meta::List(list) => {
            let args = values(list);
            let evaluated = args
                .iter()
                .map(|value| predicate(value, platform, context))
                .collect::<Vec<_>>();
            match list.path.to_token_stream().to_string().as_str() {
                "all" if evaluated.contains(&Some(false)) => Some(false),
                "all" if evaluated.iter().all(|value| *value == Some(true)) => Some(true),
                "any" if evaluated.contains(&Some(true)) => Some(true),
                "any" if evaluated.iter().all(|value| *value == Some(false)) => Some(false),
                "not" if evaluated.len() == 1 => evaluated[0].map(|value| !value),
                _ => None,
            }
        }
    }
}
fn effective(
    attrs: &[syn::Attribute],
    platform: Platform,
    context: &TestContext,
) -> Option<Vec<Meta>> {
    fn add(
        meta: &Meta,
        platform: Platform,
        context: &TestContext,
        result: &mut Vec<Meta>,
    ) -> Option<()> {
        if meta.path().is_ident("cfg_attr") {
            let Meta::List(list) = meta else {
                return None;
            };
            let args = values(list);
            if predicate(args.first()?, platform, context)? {
                for value in args.iter().skip(1) {
                    add(value, platform, context, result)?;
                }
            }
        } else {
            result.push(meta.clone());
        }
        Some(())
    }
    let mut result = Vec::new();
    for attr in attrs {
        add(&attr.meta, platform, context, &mut result)?;
    }
    Some(result)
}
fn test_meta(meta: &Meta) -> bool {
    meta.path().is_ident("test")
        || meta
            .path()
            .segments
            .iter()
            .map(|s| s.ident.to_string())
            .collect::<Vec<_>>()
            == ["tokio", "test"]
}
pub(crate) fn test_attribute(attribute: &syn::Attribute) -> bool {
    fn potential(meta: &Meta) -> bool {
        test_meta(meta)
            || matches!(meta,Meta::List(list) if list.path.is_ident("cfg_attr") && values(list).iter().skip(1).any(potential))
    }
    potential(&attribute.meta)
}
pub(crate) fn test_enabled(
    attrs: &[syn::Attribute],
    platform: Platform,
    context: &TestContext,
) -> bool {
    effective(attrs, platform, context).is_some_and(|attrs| attrs.iter().any(test_meta))
}
pub(crate) fn admitted(
    attrs: &[syn::Attribute],
    platform: Platform,
    context: &TestContext,
) -> bool {
    effective(attrs, platform, context).is_some_and(|attrs| {
        attrs
            .iter()
            .filter(|m| m.path().is_ident("cfg"))
            .all(|m| match m {
                Meta::List(list) => list
                    .parse_args::<Meta>()
                    .is_ok_and(|p| predicate(&p, platform, context) == Some(true)),
                _ => false,
            })
    })
}
pub(super) fn ignored(
    attrs: &[syn::Attribute],
    platform: Platform,
    context: &TestContext,
) -> Option<String> {
    effective(attrs, platform, context)?
        .iter()
        .find(|m| m.path().is_ident("ignore"))
        .map(|m| string(m).unwrap_or_default())
}

pub(super) fn claims(lines: &[&str], start: usize, end: usize) -> BTreeSet<String> {
    let mut result = BTreeSet::new();
    for line in &lines[start..end] {
        let line = line.trim_start();
        if !line.starts_with("//") {
            continue;
        }
        // Only adjacent line comments are considered; strings and raw fixture bodies never enter here.
        for token in line.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.')) {
            let token = token.trim_matches('.');
            let normalized = if token.starts_with("tests.test_") {
                token.to_owned()
            } else if token.starts_with("test_") && token.matches('.').count() >= 2 {
                format!("tests.{token}")
            } else {
                continue;
            };
            if normalized.split('.').count() == 4 {
                result.insert(normalized);
            }
        }
    }
    result
}

pub(super) fn metadata_features(package: &serde_json::Value) -> Result<BTreeSet<String>, String> {
    let features: BTreeMap<String, Vec<String>> = package
        .get("features")
        .map(|features| serde_json::from_value(features.clone()))
        .transpose()
        .map_err(|_| "invalid Cargo feature definitions")?
        .unwrap_or_default();
    Ok(default_feature_closure(&features))
}
pub(super) fn roots_from_metadata(
    package: &serde_json::Value,
) -> Result<Vec<(PathBuf, String)>, String> {
    let mut roots = Vec::new();
    let active = metadata_features(package)?;
    for target in package["targets"]
        .as_array()
        .ok_or("Cargo package has no targets")?
    {
        if target["test"] != true {
            continue;
        }
        if let Some(required) = target.get("required-features") {
            let required = required
                .as_array()
                .ok_or("Cargo required-features is not an array")?;
            let mut enabled = true;
            for feature in required {
                enabled &= active.contains(
                    feature
                        .as_str()
                        .ok_or("Cargo required-feature is not text")?,
                );
            }
            if !enabled {
                continue;
            }
        }
        let kinds = target["kind"]
            .as_array()
            .ok_or("Cargo target has no kind")?;
        let kind = if kinds.iter().any(|k| k == "lib" || k == "rlib") {
            "lib"
        } else if kinds.iter().any(|k| k == "test") {
            "test"
        } else if kinds.iter().any(|k| k == "bin") {
            "bin"
        } else {
            continue;
        };
        let name = target["name"].as_str().ok_or("Cargo target has no name")?;
        let name = if kind == "lib" {
            "lib".into()
        } else if kind == "bin" {
            format!("bin:{name}")
        } else {
            name.into()
        };
        let path = PathBuf::from(
            target["src_path"]
                .as_str()
                .ok_or("Cargo target has no source path")?,
        );
        roots.push((path, name));
    }
    roots.sort();
    Ok(roots)
}
