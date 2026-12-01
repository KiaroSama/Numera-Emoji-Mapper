use super::{Scratch, age, child, common, file, is_child, rt};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

pub struct Fault {
    pub root: PathBuf,
    pub mode: PathBuf,
    pub count: PathBuf,
    pub ffmpeg: PathBuf,
    pub pids: PathBuf,
}
impl Fault {
    pub fn set(&self, mode: &str) {
        std::fs::write(&self.mode, mode).unwrap();
        std::fs::write(&self.count, "0").unwrap();
    }
    pub fn reset_tool(&self) {
        self.set("healthy");
        age(&self.ffmpeg, 1700000600);
    }
    pub fn count(&self) -> u32 {
        std::fs::read_to_string(&self.count)
            .unwrap()
            .parse()
            .unwrap()
    }
}
pub fn fault_case(name: &str) -> Option<Fault> {
    if is_child() {
        return Some(Fault {
            root: std::env::var_os("NUMERA_VIDEO_FIXTURE_ROOT")
                .unwrap()
                .into(),
            mode: std::env::var_os("NUMERA_VIDEO_MODE").unwrap().into(),
            count: std::env::var_os("NUMERA_VIDEO_COUNT").unwrap().into(),
            ffmpeg: std::env::var_os("NUMERA_VIDEO_WRAPPER").unwrap().into(),
            pids: std::env::var_os("NUMERA_VIDEO_PIDS").unwrap().into(),
        });
    }
    let t = Scratch::new();
    let binary = t.join(if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    });
    let compiler = env!("NUMERA_BASELINE_RUSTC");
    let (status, _, errors) = common::bounded(
        &t.0,
        Command::new(compiler)
            .args(["--edition=2024"])
            .arg(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("tests/baseline_video_support/codec_fixture.rs"),
            )
            .arg("-o")
            .arg(&binary),
    );
    assert!(
        status.success(),
        "compile Rust media fault fixture: {}",
        String::from_utf8_lossy(&errors)
    );
    std::fs::copy(
        &binary,
        t.join(if cfg!(windows) {
            "ffprobe.exe"
        } else {
            "ffprobe"
        }),
    )
    .unwrap();
    let mode = file(&t.join("mode"), b"healthy");
    let count = file(&t.join("count"), b"0");
    let real = rt::codec_process::executable("ffmpeg").unwrap();
    let probe = rt::codec_process::executable("ffprobe").unwrap();
    let path = std::env::join_paths(
        std::iter::once(t.0.clone())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    child(
        name,
        &t.0,
        &[
            ("PATH", path.to_string_lossy().into()),
            ("NUMERA_VIDEO_REAL_FFMPEG", real.to_string_lossy().into()),
            ("NUMERA_VIDEO_REAL_FFPROBE", probe.to_string_lossy().into()),
            ("NUMERA_VIDEO_FIXTURE_ROOT", t.0.to_string_lossy().into()),
            ("NUMERA_VIDEO_MODE", mode.to_string_lossy().into()),
            ("NUMERA_VIDEO_COUNT", count.to_string_lossy().into()),
            ("NUMERA_VIDEO_WRAPPER", binary.to_string_lossy().into()),
            ("NUMERA_VIDEO_PIDS", t.join("pids").to_string_lossy().into()),
            ("EMOJI_FFMPEG_TIMEOUT", "1".into()),
        ],
    );
    None
}
