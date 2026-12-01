use super::*;

#[test]
fn production_fallback_refuses_old_installations_and_selects_standalone_locations() {
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let parent = crate::tooling_environment::confined_directory(project, "logs/tmp", true).unwrap();
    let root = parent.join(format!(
        "standalone binary selection {}",
        std::process::id()
    ));
    std::fs::create_dir(&root).unwrap();
    let name = if cfg!(windows) {
        "numera-emoji.exe"
    } else {
        "numera-emoji"
    };
    let old_binary = root.join("native/runtime").join(name);
    std::fs::create_dir_all(old_binary.parent().unwrap()).unwrap();
    std::fs::write(
        &old_binary,
        b"old compatibility installation; must never be selected",
    )
    .unwrap();
    let host = root.join("embedding/host");
    assert!(native_executable(&root, &host).is_err());
    let debug = root.join("runtime/target/debug").join(name);
    std::fs::create_dir_all(debug.parent().unwrap()).unwrap();
    std::fs::write(&debug, b"production debug location").unwrap();
    assert_eq!(native_executable(&root, &host).unwrap(), debug);
    let release = root.join("runtime/target/release").join(name);
    std::fs::create_dir_all(release.parent().unwrap()).unwrap();
    std::fs::write(&release, b"production release location").unwrap();
    assert_eq!(native_executable(&root, &host).unwrap(), release);
    let installed = root.join(name);
    std::fs::write(&installed, b"installed standalone location").unwrap();
    assert_eq!(native_executable(&root, &host).unwrap(), installed);
    assert_eq!(
        std::fs::read(old_binary).unwrap(),
        b"old compatibility installation; must never be selected"
    );
    assert!(!root.join("pyproject.toml").exists());
    assert!(!root.join(".venv").exists());
    std::fs::remove_dir_all(root).unwrap();
}
