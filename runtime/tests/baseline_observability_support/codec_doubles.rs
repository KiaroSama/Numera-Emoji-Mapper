use std::path::{Path, PathBuf};

pub(super) struct CodecImplementations(pub(super) Vec<(PathBuf, Vec<(String, usize)>)>);
impl<'ast> syn::visit::Visit<'ast> for CodecImplementations {
    fn visit_item_impl(&mut self, item: &'ast syn::ItemImpl) {
        if item
            .trait_
            .as_ref()
            .is_some_and(|(path, _)| path.segments.last().unwrap().ident == "MediaCodec")
        {
            let methods = item
                .items
                .iter()
                .filter_map(|item| {
                    if let syn::ImplItem::Fn(method) = item {
                        Some((method.sig.ident.to_string(), method.sig.inputs.len()))
                    } else {
                        None
                    }
                })
                .collect();
            self.0.push((PathBuf::new(), methods));
        }
        syn::visit::visit_item_impl(self, item);
    }
}
fn rust_sources(root: &Path, result: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(root).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_sources(&path, result);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            result.push(path);
        }
    }
}
pub(super) fn implementations() -> CodecImplementations {
    use syn::visit::Visit;
    let runtime = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut sources = vec![];
    rust_sources(&runtime.join("tests"), &mut sources);
    rust_sources(&runtime.join("src"), &mut sources);
    let mut out = CodecImplementations(vec![]);
    for path in sources {
        let tree = syn::parse_file(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let start = out.0.len();
        out.visit_file(&tree);
        for implementation in &mut out.0[start..] {
            implementation.0 = path.clone();
        }
    }
    out
}
pub(super) fn codec_contract() -> Vec<(String, usize, bool)> {
    let source =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/media_adapter.rs"))
            .unwrap();
    let tree = syn::parse_file(&source).unwrap();
    let contract = tree
        .items
        .iter()
        .find_map(|item| {
            if let syn::Item::Trait(item) = item {
                (item.ident == "MediaCodec").then_some(item)
            } else {
                None
            }
        })
        .unwrap();
    contract
        .items
        .iter()
        .filter_map(|item| {
            if let syn::TraitItem::Fn(method) = item {
                Some((
                    method.sig.ident.to_string(),
                    method.sig.inputs.len(),
                    method.default.is_none(),
                ))
            } else {
                None
            }
        })
        .collect()
}
pub(super) fn missing_methods(
    methods: &[(String, usize)],
    contract: &[(String, usize, bool)],
) -> Vec<String> {
    contract
        .iter()
        .filter(|(name, _, required)| {
            *required && !methods.iter().any(|(actual, _)| actual == name)
        })
        .map(|(name, _, _)| name.clone())
        .collect()
}
pub(super) fn wrong_arities(
    methods: &[(String, usize)],
    contract: &[(String, usize, bool)],
) -> Vec<String> {
    methods
        .iter()
        .filter(|(name, count)| {
            contract
                .iter()
                .any(|(required, wanted, _)| required == name && wanted != count)
        })
        .map(|(name, _)| name.clone())
        .collect()
}
