// Embed approved Windows binary icon/metadata and resolve compiler sysroot metadata; no Python or CMake is used.
#[cfg(windows)]
fn msvc_compiler_metadata(target: &str) {
    if !target.ends_with("-windows-msvc") {
        return;
    }
    let arch = match target {
        "x86_64-pc-windows-msvc" => "x86_64",
        "aarch64-pc-windows-msvc" => "aarch64",
        _ => panic!("unsupported MSVC target: {target}"),
    };
    struct DiscoveryEnvironment;
    impl find_msvc_tools::EnvGetter for DiscoveryEnvironment {
        fn get_env(&self, name: &'static str) -> Option<find_msvc_tools::Env> {
            // Force installation discovery instead of a developer-prompt PATH
            // shortcut; never append ambient search paths to SDK metadata.
            if matches!(
                name,
                "VCINSTALLDIR" | "VSTEL_MSBuildProjectFullPath" | "PATH" | "LIB" | "INCLUDE"
            ) {
                return None;
            }
            println!("cargo:rerun-if-env-changed={name}");
            std::env::var_os(name).map(find_msvc_tools::Env::Owned)
        }
    }
    let tool = find_msvc_tools::find_tool_with_env(arch, "link.exe", &DiscoveryEnvironment)
        .expect("installed MSVC linker and Windows SDK are required");
    let linker = tool.path();
    assert!(
        linker.is_absolute()
            && linker.is_file()
            && linker
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("link.exe")),
        "discovered MSVC linker must be an absolute existing link.exe"
    );
    let libraries = tool
        .env()
        .into_iter()
        .find_map(|(name, value)| (name == "LIB").then_some(value))
        .expect("discovered MSVC tool must provide library search directories");
    // The crate appends an empty inherited tail when LIB is absent. Do not
    // admit that implicit current-directory search into the isolated runner.
    let directories = std::env::split_paths(libraries)
        .filter(|path| !path.as_os_str().is_empty())
        .collect::<Vec<_>>();
    assert!(
        !directories.is_empty()
            && directories
                .iter()
                .all(|path| path.is_absolute() && path.is_dir()),
        "discovered MSVC library directories must be absolute and available"
    );
    let libraries = std::env::join_paths(directories).expect("MSVC library search path");
    for (name, value) in [
        ("NUMERA_BASELINE_MSVC_LINKER", linker.as_os_str()),
        ("NUMERA_BASELINE_MSVC_LIB", libraries.as_os_str()),
    ] {
        let value = value.to_str().expect("UTF-8 MSVC build metadata");
        assert!(
            !value.contains(['\r', '\n']),
            "MSVC build metadata must remain a single Cargo directive"
        );
        println!("cargo:rustc-env={name}={value}");
    }
}

#[cfg(windows)]
fn embed_windows_resources(target: &str) {
    if !target.contains("windows") {
        return;
    }
    let icon = std::path::Path::new("../assets/numera-emoji-mapper.ico");
    println!("cargo:rerun-if-changed={}", icon.display());
    assert!(
        icon.is_file(),
        "approved Windows icon assets/numera-emoji-mapper.ico is missing"
    );
    let mut res = winresource::WindowsResource::new();
    res.set_icon(icon.to_str().expect("UTF-8 icon path"))
        .set("ProductName", "Numera Emoji Mapper")
        .set(
            "FileDescription",
            "Numera Emoji Mapper: Telegram custom-emoji pack toolkit",
        )
        .set("CompanyName", "KiaroSama")
        .set("LegalCopyright", "KiaroSama (GPL-3.0-or-later)");
    res.compile()
        .expect("compile Windows PE icon and version resources");
}

#[cfg(not(windows))]
fn embed_windows_resources(_target: &str) {}

fn main() {
    // Test fixtures need the actual compiler after the runner removes Rustup's
    // user configuration. Resolve Cargo's compiler before entering isolation.
    println!("cargo:rerun-if-env-changed=RUSTC");
    let compiler_raw = std::env::var_os("RUSTC").expect("Cargo selects the actual compiler");
    let compiler_path = std::path::PathBuf::from(&compiler_raw);
    assert!(
        !compiler_raw.is_empty() && !compiler_path.to_string_lossy().contains('\0'),
        "RUSTC path must be non-empty and free of NUL bytes"
    );
    let output = std::process::Command::new(&compiler_path)
        .args(["--print", "sysroot"])
        .output()
        .expect("inspect actual compiler sysroot");
    assert!(
        output.status.success(),
        "compiler sysroot inspection failed"
    );
    let sysroot = String::from_utf8(output.stdout).expect("UTF-8 compiler sysroot");
    let compiler = std::path::Path::new(sysroot.trim())
        .join("bin")
        .join(format!("rustc{}", std::env::consts::EXE_SUFFIX));
    assert!(compiler.is_file(), "actual compiler component is missing");
    println!(
        "cargo:rustc-env=NUMERA_BASELINE_RUSTC={}",
        compiler.display()
    );

    let target = std::env::var("TARGET").expect("Cargo target");
    #[cfg(windows)]
    msvc_compiler_metadata(&target);
    embed_windows_resources(&target);
}
