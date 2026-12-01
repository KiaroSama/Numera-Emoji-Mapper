//! Offline verification of the release workflow's detached RSA/SHA-256 signatures.
use aws_lc_rs::{digest, signature};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

const USAGE: &str = "Usage: numera-emoji verify-release <archive> [--sig PATH] [--sha256 PATH] [--publisher-key PATH]";
const PUBLISHER: &str = include_str!("../../../docs/signing/publisher.json");

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

fn regular(path: &Path, label: &str) -> Result<File, String> {
    super::reject_links(path).map_err(|_| format!("{label} cannot follow links"))?;
    let file = File::open(path).map_err(|e| format!("cannot open {label}: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("cannot inspect {label}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{label} is missing or is not a regular file"));
    }
    Ok(file)
}

fn read(path: &Path, label: &str, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    regular(path, label)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("cannot read {label}: {e}"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("{label} exceeds its size limit"));
    }
    Ok(bytes)
}

fn public_key(pem: &str) -> Result<Vec<u8>, String> {
    let mut lines = pem.trim().lines();
    if lines.next() != Some("-----BEGIN PUBLIC KEY-----")
        || lines.next_back() != Some("-----END PUBLIC KEY-----")
    {
        return Err("publisher key must be a PUBLIC KEY PEM".into());
    }
    STANDARD
        .decode(lines.collect::<String>())
        .map_err(|_| "invalid publisher public key".into())
}

fn checksum<'a>(input: &'a [u8], archive: &Path) -> Result<&'a str, String> {
    let expected = std::str::from_utf8(input).map_err(|_| "invalid checksum encoding")?;
    let mut fields = expected.trim().splitn(2, char::is_whitespace);
    let hash = fields.next().unwrap_or_default();
    let name = fields
        .next()
        .map(|s| s.trim_start().strip_prefix('*').unwrap_or(s.trim_start()));
    if hash.len() != 64
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        || name.is_some_and(|name| archive.file_name().and_then(|f| f.to_str()) != Some(name))
    {
        return Err("checksum must contain one SHA-256 digest for the supplied archive".into());
    }
    Ok(hash)
}

fn verify(archive: &Path, sig: &Path, sum: &Path, key: Option<&Path>) -> Result<(), String> {
    let publisher = if let Some(key) = key {
        String::from_utf8(read(key, "publisher key", 16 * 1024)?)
            .map_err(|_| "invalid publisher key encoding")?
    } else {
        serde_json::from_str::<serde_json::Value>(PUBLISHER)
            .map_err(|_| "invalid embedded publisher record")?["public_key_pem"]
            .as_str()
            .ok_or("embedded publisher key is missing")?
            .to_owned()
    };
    let key = public_key(&publisher)?;
    let sig = read(sig, "archive signature", 1024)?;
    let sum = read(sum, "archive checksum", 4096)?;
    let expected = checksum(&sum, archive)?;
    let mut file = regular(archive, "release archive")?;
    let mut context = digest::Context::new(&digest::SHA256);
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|e| format!("cannot read release archive: {e}"))?;
        if count == 0 {
            break;
        }
        context.update(&buffer[..count]);
    }
    let hash = context.finish();
    if !hash
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
        .eq_ignore_ascii_case(expected)
    {
        return Err("release archive SHA-256 mismatch".into());
    }
    signature::UnparsedPublicKey::new(&signature::RSA_PKCS1_2048_8192_SHA256, key)
        .verify_digest(&hash, &sig)
        .map_err(|_| "release archive signature did not match the publisher key".into())
}

pub fn run(args: &[String]) -> Result<(), String> {
    if args == ["--help"] || args == ["-h"] {
        println!("{USAGE}");
        return Ok(());
    }
    let (archive, options) = args.split_first().ok_or(USAGE)?;
    if archive.is_empty() || archive.starts_with("--") || !options.len().is_multiple_of(2) {
        return Err(USAGE.into());
    }
    let (mut sig, mut sum, mut key) = (None, None, None);
    for pair in options.as_chunks::<2>().0 {
        let option = match pair[0].as_str() {
            "--sig" => &mut sig,
            "--sha256" => &mut sum,
            "--publisher-key" => &mut key,
            _ => return Err(USAGE.into()),
        };
        if option.is_some() || pair[1].is_empty() || pair[1].starts_with("--") {
            return Err(USAGE.into());
        }
        *option = Some(Path::new(&pair[1]));
    }
    let archive = Path::new(archive);
    let default_sig = sidecar(archive, ".sig");
    let default_sum = sidecar(archive, ".sha256");
    verify(
        archive,
        sig.unwrap_or(&default_sig),
        sum.unwrap_or(&default_sum),
        key,
    )?;
    println!("Release archive checksum and publisher signature verified.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksum_rejects_another_archive() {
        let expected = "a".repeat(64);
        let sum = format!("{expected}  release.zip\n");
        assert_eq!(
            checksum(sum.as_bytes(), Path::new("release.zip")).unwrap(),
            expected
        );
        assert!(checksum(sum.as_bytes(), Path::new("other.zip")).is_err());
        assert!(checksum(b"not a checksum", Path::new("release.zip")).is_err());
    }

    #[test]
    fn embedded_publisher_key_decodes_and_rejects_bad_signature() {
        let record: serde_json::Value = serde_json::from_str(PUBLISHER).unwrap();
        let pem = record["public_key_pem"].as_str().unwrap();
        let key = public_key(pem).unwrap();
        assert!(key.len() > 300);
        let hash = digest::digest(&digest::SHA256, b"fixture archive bytes");
        assert!(
            signature::UnparsedPublicKey::new(&signature::RSA_PKCS1_2048_8192_SHA256, &key)
                .verify_digest(&hash, &[0_u8; 384])
                .is_err()
        );
    }
}
