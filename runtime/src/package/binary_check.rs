//! Byte-level PE/ELF architecture and embedded-logo verifier (zero unsafe).
use std::path::Path;

#[path = "pe.rs"]
mod pe;
#[path = "version.rs"]
mod version;

/// Verify every Windows version resource against this verifier's compiled package version.
pub fn verify_binary_version_bytes(bytes: &[u8]) -> Result<(), String> {
    version::verify(bytes, env!("CARGO_PKG_VERSION"))
}

pub fn verify_binary_version(executable: &Path) -> Result<(), String> {
    let bytes =
        std::fs::read(executable).map_err(|error| format!("cannot read binary: {error}"))?;
    verify_binary_version_bytes(&bytes)
}

const PE_MACHINE_X64: u16 = 0x8664;
const PE_MACHINE_ARM64: u16 = 0xAA64;
const ELF_MACHINE_X64: u16 = 62;
const ELF_MACHINE_ARM64: u16 = 183;
const LINUX_LOGO_SECTION: &[u8] = b".numera_logo";

fn u16_le(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let end = offset.checked_add(2).ok_or("ELF offset overflow")?;
    let slice = bytes
        .get(offset..end)
        .ok_or("binary truncated while reading u16")?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn u32_le(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let end = offset.checked_add(4).ok_or("ELF offset overflow")?;
    let slice = bytes
        .get(offset..end)
        .ok_or("binary truncated while reading u32")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn u64_le(bytes: &[u8], offset: usize) -> Result<u64, String> {
    let end = offset.checked_add(8).ok_or("ELF offset overflow")?;
    let slice = bytes
        .get(offset..end)
        .ok_or("binary truncated while reading u64")?;
    Ok(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

fn elf_usize(value: u64) -> Result<usize, String> {
    usize::try_from(value).map_err(|_| "ELF offset overflow".into())
}

fn verify_elf(bytes: &[u8], expected_machine: u16, expected_logo: &[u8]) -> Result<(), String> {
    if bytes.get(0..4) != Some(b"\x7fELF") {
        return Err("Linux executable is missing ELF magic".into());
    }
    if bytes.get(4) != Some(&2) || bytes.get(5) != Some(&1) {
        return Err("Linux executable must be 64-bit little-endian ELF".into());
    }
    let machine = u16_le(bytes, 18)?;
    if machine != expected_machine {
        return Err(format!(
            "ELF machine {machine} does not match expected {expected_machine}"
        ));
    }
    let shoff = elf_usize(u64_le(bytes, 40)?)?;
    let shentsize = u16_le(bytes, 58)? as usize;
    let shnum = u16_le(bytes, 60)? as usize;
    let shstrndx = u16_le(bytes, 62)? as usize;
    if shoff == 0 || shentsize < 64 || shstrndx >= shnum {
        return Err("ELF section header table is missing or invalid".into());
    }
    let shstr_hdr = shstrndx
        .checked_mul(shentsize)
        .and_then(|delta| shoff.checked_add(delta))
        .ok_or("ELF offset overflow")?;
    let shstr_off = elf_usize(u64_le(
        bytes,
        shstr_hdr.checked_add(24).ok_or("ELF offset overflow")?,
    )?)?;
    let shstr_size = elf_usize(u64_le(
        bytes,
        shstr_hdr.checked_add(32).ok_or("ELF offset overflow")?,
    )?)?;
    let shstr_end = shstr_off
        .checked_add(shstr_size)
        .ok_or("ELF offset overflow")?;
    let shstr = bytes
        .get(shstr_off..shstr_end)
        .ok_or("ELF section string table exceeds file bounds")?;
    for idx in 0..shnum {
        let hdr = idx
            .checked_mul(shentsize)
            .and_then(|delta| shoff.checked_add(delta))
            .ok_or("ELF offset overflow")?;
        let name_off = u32_le(bytes, hdr)? as usize;
        let Some(tail) = shstr.get(name_off..) else {
            continue;
        };
        let end = tail.iter().position(|b| *b == 0).unwrap_or(tail.len());
        if &tail[..end] == LINUX_LOGO_SECTION {
            let sec_off = elf_usize(u64_le(
                bytes,
                hdr.checked_add(24).ok_or("ELF offset overflow")?,
            )?)?;
            let sec_size = elf_usize(u64_le(
                bytes,
                hdr.checked_add(32).ok_or("ELF offset overflow")?,
            )?)?;
            let sec_end = sec_off.checked_add(sec_size).ok_or("ELF offset overflow")?;
            let sec_bytes = bytes
                .get(sec_off..sec_end)
                .ok_or("ELF logo section exceeds file bounds")?;
            if sec_bytes != expected_logo {
                return Err(
                    "Linux executable embedded logo section bytes differ from approved logo".into(),
                );
            }
            return Ok(());
        }
    }
    Err("Linux executable is missing .numera_logo embedded logo section".into())
}

pub fn verify_binary_artifact(
    executable: &Path,
    target: &str,
    expected_logo_png: &Path,
) -> Result<(), String> {
    let bytes = std::fs::read(executable).map_err(|e| format!("cannot read binary: {e}"))?;
    match target {
        "windows-x64" | "windows-arm64" => {
            let logo = std::fs::read(expected_logo_png)
                .map_err(|e| format!("cannot read approved logo: {e}"))?;
            let machine = if target == "windows-x64" {
                PE_MACHINE_X64
            } else {
                PE_MACHINE_ARM64
            };
            pe::verify(&bytes, machine, &logo)
        }
        "linux-x64" => {
            let logo = std::fs::read(expected_logo_png)
                .map_err(|e| format!("cannot read approved logo: {e}"))?;
            verify_elf(&bytes, ELF_MACHINE_X64, &logo)
        }
        "linux-arm64" => {
            let logo = std::fs::read(expected_logo_png)
                .map_err(|e| format!("cannot read approved logo: {e}"))?;
            verify_elf(&bytes, ELF_MACHINE_ARM64, &logo)
        }
        _ => Err("Unsupported package platform or architecture".into()),
    }
}

pub fn run_verify_binary_cli(
    values: &std::collections::BTreeMap<String, String>,
    resolve: &dyn Fn(&str) -> std::path::PathBuf,
) -> Result<(), String> {
    let executable = values
        .get("--executable")
        .ok_or("--executable is required")?;
    let target = values
        .get("--target")
        .map(String::as_str)
        .ok_or("--target is required")?;
    let logo = values
        .get("--logo")
        .map(|v| resolve(v))
        .unwrap_or_else(|| resolve("assets/numera-emoji-mapper-logo-circle.png"));
    verify_binary_artifact(&resolve(executable), target, &logo)
}

#[cfg(test)]
#[test]
fn verify_elf_rejects_overflowing_section_offsets() {
    let mut elf = vec![0_u8; 64];
    elf[0..4].copy_from_slice(b"\x7fELF");
    elf[4] = 2;
    elf[5] = 1;
    elf[18..20].copy_from_slice(&ELF_MACHINE_X64.to_le_bytes());
    elf[40..48].copy_from_slice(&(u64::MAX - 8).to_le_bytes());
    elf[58..60].copy_from_slice(&64_u16.to_le_bytes());
    elf[60..62].copy_from_slice(&2_u16.to_le_bytes());
    elf[62..64].copy_from_slice(&1_u16.to_le_bytes());
    assert_eq!(
        verify_elf(&elf, ELF_MACHINE_X64, b"logo").unwrap_err(),
        "ELF offset overflow"
    );
}
