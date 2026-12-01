use super::root;
use std::path::PathBuf;
use syn::visit::Visit;

fn module_file(name: &str) -> PathBuf {
    let directory = root().join("runtime/src");
    let library =
        syn::parse_file(&std::fs::read_to_string(directory.join("lib.rs")).unwrap()).unwrap();
    let module = library
        .items
        .iter()
        .find_map(|item| {
            let syn::Item::Mod(module) = item else {
                return None;
            };
            (module.ident == name).then_some(module)
        })
        .unwrap_or_else(|| panic!("missing actual production module {name}"));
    for attr in &module.attrs {
        if attr.path().is_ident("path") {
            let syn::Meta::NameValue(value) = &attr.meta else {
                panic!("invalid module path");
            };
            let syn::Expr::Lit(value) = &value.value else {
                panic!("nonliteral module path");
            };
            let syn::Lit::Str(value) = &value.lit else {
                panic!("nonstring module path");
            };
            return directory.join(value.value());
        }
    }
    directory.join(format!("{name}.rs"))
}

#[derive(Default)]
struct LoggerCalls {
    opens: usize,
    hooks: usize,
}
impl<'ast> Visit<'ast> for LoggerCalls {
    fn visit_expr_call(&mut self, call: &'ast syn::ExprCall) {
        if let syn::Expr::Path(path) = call.func.as_ref() {
            let names = path
                .path
                .segments
                .iter()
                .map(|part| part.ident.to_string())
                .collect::<Vec<_>>();
            if names.len() >= 2 && names[names.len() - 2..] == ["RunLog", "open"] {
                self.opens += 1;
            }
        }
        syn::visit::visit_expr_call(self, call);
    }
    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        if call.method == "install_panic_hook" {
            self.hooks += 1;
        }
        syn::visit::visit_expr_method_call(self, call);
    }
}
fn logger_policy(source: &str) -> Result<(), &'static str> {
    let parsed = syn::parse_file(source).map_err(|_| "invalid production Rust")?;
    let functions = parsed
        .items
        .iter()
        .filter_map(|item| match item {
            syn::Item::Fn(function) if function.sig.ident == "run" => Some(function),
            _ => None,
        })
        .collect::<Vec<_>>();
    let [function] = functions.as_slice() else {
        return Err("expected one actual command entry");
    };
    let mut calls = LoggerCalls::default();
    calls.visit_block(&function.block);
    if calls.opens == 0 || calls.opens != calls.hooks {
        return Err("every command log owner needs panic capture");
    }
    Ok(())
}

pub(super) fn check_logger_policy() {
    for module in [
        "entry",
        "codec_worker",
        "developer",
        "tooling_doctor",
        "tooling_menu_cli",
    ] {
        let source = std::fs::read_to_string(module_file(module)).unwrap();
        logger_policy(&source).unwrap_or_else(|error| panic!("{module}: {error}"));
        assert!(
            logger_policy(&source.replace("log.install_panic_hook();", "")).is_err(),
            "missing-hook negative must affect the actual entry"
        );
    }
    let mut library = LoggerCalls::default();
    library.visit_file(
        &syn::parse_file(&std::fs::read_to_string(root().join("runtime/src/lib.rs")).unwrap())
            .unwrap(),
    );
    assert_eq!(
        library.hooks, 0,
        "loading the production library must not replace a caller's panic hook"
    );
    assert!(logger_policy("fn run(){ let log=RunLog::open(); log.install_panic_hook(); }").is_ok());
    assert!(
        logger_policy("fn run(){ let log=RunLog::open(); /* log.install_panic_hook(); */ }")
            .is_err()
    );
    assert!(logger_policy("fn run(){}").is_err());
}
