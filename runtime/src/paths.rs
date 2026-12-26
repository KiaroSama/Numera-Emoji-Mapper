//! Preserve explicit data-relative paths, legacy project-relative paths and external archives.
use std::path::{Component, Path, PathBuf};

fn absolute(path: &Path) -> std::io::Result<PathBuf> {
    if path.is_absolute() {
        Ok(path.to_path_buf())
    } else {
        Ok(std::env::current_dir()?.join(path))
    }
}

pub fn resolve(data_dir: &Path, stored: &str, project_root: &Path) -> PathBuf {
    if let Some(relative) = stored.strip_prefix("./") {
        return data_dir.join(relative);
    }
    let path = Path::new(stored);
    if path.is_absolute() {
        return path.to_path_buf();
    }
    let project_path = project_root.join(path);
    if project_path.exists() {
        return project_path;
    }
    if let Some(data_path) = safe_data_relative(data_dir, stored)
        && data_path.exists()
    {
        return data_path;
    }
    project_path
}

fn safe_data_relative(data_dir: &Path, stored: &str) -> Option<PathBuf> {
    if stored.is_empty() || stored.contains('\0') {
        return None;
    }
    let normalized = stored.replace('\\', "/");
    let mut clean = PathBuf::new();
    for component in Path::new(&normalized).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => clean.push(part),
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    (!clean.as_os_str().is_empty()).then(|| data_dir.join(clean))
}

fn equal_component(a: Component<'_>, b: Component<'_>) -> bool {
    #[cfg(windows)]
    {
        a.as_os_str().to_string_lossy().to_lowercase()
            == b.as_os_str().to_string_lossy().to_lowercase()
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

pub fn store(data_dir: &Path, path: &Path) -> std::io::Result<String> {
    let path = absolute(path)?;
    let base = absolute(data_dir)?;
    let components = path.components().collect::<Vec<_>>();
    let prefix = base.components().collect::<Vec<_>>();
    if components.len() >= prefix.len()
        && prefix
            .iter()
            .zip(&components)
            .all(|(a, b)| equal_component(*a, *b))
    {
        let relative = components[prefix.len()..].iter().collect::<PathBuf>();
        let value = relative.to_str().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidData, "media path is not UTF-8")
        })?;
        return Ok(format!(
            "./{}",
            if value.is_empty() {
                ".".into()
            } else {
                value.replace('\\', "/")
            }
        ));
    }
    path.to_str().map(str::to_owned).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidData, "media path is not UTF-8")
    })
}

#[cfg(test)]
mod tests {
    use super::resolve;

    #[test]
    fn resolves_project_relative_bare_data_relative_and_blocks_traversal() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("collection");
        let nested = data.join("media").join("static");
        std::fs::create_dir_all(&nested).unwrap();
        let sample = nested.join("sample.png");
        std::fs::write(&sample, b"png").unwrap();

        let proj_file = root.path().join("legacy.png");
        std::fs::write(&proj_file, b"legacy").unwrap();

        assert_eq!(
            resolve(data.as_path(), "legacy.png", root.path()),
            proj_file
        );
        assert_eq!(
            resolve(data.as_path(), r"media\static\sample.png", root.path()),
            sample
        );
        assert_eq!(
            resolve(data.as_path(), "./media/static/sample.png", root.path()),
            data.join("media/static/sample.png")
        );
        let escaped = resolve(data.as_path(), r"..\legacy.png", root.path());
        assert!(!escaped.starts_with(&data));
    }
}
