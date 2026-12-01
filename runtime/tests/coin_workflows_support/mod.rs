//! New orchestration controls, separate from the1516 historical business identities.
use super::*;
use crate::baseline_catalog_support::Scratch;
use serde_json::json;
use std::collections::VecDeque;

mod conversion_session_proof;
mod convert_policy;
mod rebuild_policy;

struct Reply {
    phase: Phase,
    code: i32,
    cursor: Option<i32>,
    capture: String,
}
fn step(phase: Phase, code: i32, cursor: Option<i32>, capture: &str) -> Reply {
    Reply {
        phase,
        code,
        cursor,
        capture: capture.into(),
    }
}
struct Script {
    root: Scratch,
    replies: VecDeque<Reply>,
    calls: Vec<Phase>,
    sleeps: Vec<Duration>,
    notes: Vec<String>,
    interrupted: bool,
    marker: String,
}
impl Script {
    fn new(replies: Vec<Reply>) -> Self {
        let root = Scratch::new();
        std::fs::write(root.0.join("state.json"), "{\"cursor\":0}").unwrap();
        Self {
            root,
            replies: replies.into(),
            calls: vec![],
            sleeps: vec![],
            notes: vec![],
            interrupted: false,
            marker: "stuck.svg".into(),
        }
    }
    fn capture_path(&self, phase: Phase) -> PathBuf {
        self.root.0.join(if phase == Phase::Png {
            "png.log"
        } else {
            "svg.log"
        })
    }
    fn png(&self) {
        std::fs::create_dir(self.root.0.join("png")).unwrap();
    }
    fn drained(&self) {
        assert!(self.replies.is_empty(), "unused phase outcomes");
    }
}
impl Steps for Script {
    async fn phase(&mut self, phase: Phase) -> Result<i32> {
        let r = self.replies.pop_front().expect("unplanned extra phase");
        assert_eq!(r.phase, phase);
        self.calls.push(phase);
        if let Some(cursor) = r.cursor {
            crate::atomic::write_json(&self.root.0.join("state.json"), &json!({"cursor":cursor}))
                .unwrap();
        }
        std::fs::write(self.capture_path(phase), r.capture).unwrap();
        Ok(r.code)
    }
    async fn backoff(&mut self, d: Duration) -> Result<bool> {
        self.sleeps.push(d);
        Ok(!self.interrupted)
    }
    fn cursor(&mut self) -> i32 {
        cursor(&self.root.0.join("state.json"))
    }
    fn marker(&mut self) -> String {
        self.marker.clone()
    }
    fn capture(&mut self, p: Phase) -> Transcript {
        transcript(&self.capture_path(p))
    }
    fn png_exists(&self) -> bool {
        self.root.0.join("png").exists()
    }
    fn skip_file(&self) -> PathBuf {
        self.root.0.join(".svg_skip.txt")
    }
    fn note(&mut self, text: &str) -> Result<()> {
        self.notes.push(text.into());
        Ok(())
    }
}
fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn an_already_cancelled_owned_phase_has_no_spawn_or_capture_side_effects() {
    let root = Scratch::new();
    let launch = tooling_launch::Launch {
        root: root.0.clone(),
        argv: vec!["must-not-be-spawned".into()],
        environment: Default::default(),
    };
    let log = RunLog::open(&root.0, "workflow-cancel", vec![]);
    let mut cancel: Pin<Box<dyn Future<Output = Result<()>>>> = Box::pin(async { Ok(()) });
    assert_eq!(
        runtime()
            .block_on(owned(
                &launch,
                Some(&root.0.join("capture.log")),
                &mut cancel,
                &log
            ))
            .unwrap(),
        130
    );
    assert!(!root.0.join("capture.log").exists());
    assert!(!root.0.join("logs/tmp").exists());
}
#[test]
fn owned_capture_setup_failure_cleans_its_unspawned_workspace() {
    let root = Scratch::new();
    let directory = root.0.join("not-a-log-file");
    std::fs::create_dir(&directory).unwrap();
    let launch = tooling_launch::Launch {
        root: root.0.clone(),
        argv: vec![
            std::env::current_exe().unwrap().into_os_string(),
            "--help".into(),
        ],
        environment: std::env::vars().collect(),
    };
    let log = RunLog::open(&root.0, "workflow-setup", vec![]);
    let mut cancel: Pin<Box<dyn Future<Output = Result<()>>>> = Box::pin(std::future::pending());
    assert!(
        runtime()
            .block_on(owned(&launch, Some(&directory), &mut cancel, &log))
            .is_err()
    );
    assert!(
        std::fs::read_dir(root.0.join("logs/tmp/tooling"))
            .unwrap()
            .next()
            .is_none()
    );
}
fn child_role() -> bool {
    let Ok(role) = std::env::var("NUMERA_COIN_WORKFLOW_CHILD") else {
        return false;
    };
    if role == "grandchild" {
        loop {
            std::thread::sleep(Duration::from_secs(60));
        }
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "coin_workflows::tests::owned_cancellation_stops_the_actual_child_and_grandchild",
            "--nocapture",
        ])
        .env("NUMERA_COIN_WORKFLOW_CHILD", "grandchild")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let ready = std::env::var_os("NUMERA_COIN_WORKFLOW_READY").unwrap();
    let mut pending = ready.clone();
    pending.push(".tmp");
    // Publish both PID records together before the observer may cancel us.
    std::fs::write(
        &pending,
        format!("{}\n{}\n", std::process::id(), child.id()),
    )
    .unwrap();
    std::fs::rename(pending, ready).unwrap();
    let _ = child.wait();
    true
}
#[allow(unsafe_code)]
fn assert_process(pid: u32, stopped: bool) {
    #[cfg(target_os = "linux")]
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => assert_eq!(
            stat.rsplit_once(") ").unwrap().1.starts_with('Z'),
            stopped,
            "fixture PID{pid} state: {stat}"
        ),
        Err(error) => assert!(
            stopped
                && (error.kind() == std::io::ErrorKind::NotFound
                    || error.raw_os_error() == Some(3)),
            "cannot account for fixture PID{pid}: {error}"
        ),
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        use windows_sys::Win32::Foundation::{
            ERROR_INVALID_PARAMETER, GetLastError, WAIT_OBJECT_0, WAIT_TIMEOUT,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
        };
        // Inspect only acknowledged fixture IDs, with a noninheritable read-only synchronization handle.
        unsafe {
            let raw = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if raw.is_null() {
                assert!(stopped);
                assert_eq!(GetLastError(), ERROR_INVALID_PARAMETER);
            } else {
                let _handle = OwnedHandle::from_raw_handle(raw);
                assert_eq!(
                    WaitForSingleObject(raw, 0),
                    if stopped { WAIT_OBJECT_0 } else { WAIT_TIMEOUT }
                );
            }
        }
    }
}
#[test]
fn owned_cancellation_stops_the_actual_child_and_grandchild() {
    if child_role() {
        return;
    }
    let root = Scratch::new();
    let ready = root.0.join("ready");
    let mut environment = std::env::vars().collect::<std::collections::BTreeMap<_, _>>();
    environment.insert("NUMERA_COIN_WORKFLOW_CHILD".into(), "parent".into());
    environment.insert(
        "NUMERA_COIN_WORKFLOW_READY".into(),
        ready.to_str().unwrap().into(),
    );
    let launch = tooling_launch::Launch {
        root: root.0.clone(),
        argv: vec![
            std::env::current_exe().unwrap().into_os_string(),
            "--exact".into(),
            "coin_workflows::tests::owned_cancellation_stops_the_actual_child_and_grandchild"
                .into(),
            "--nocapture".into(),
        ],
        environment,
    };
    let observed = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u32>::new()));
    let seen = observed.clone();
    let mut cancel: Pin<Box<dyn Future<Output = Result<()>>>> = Box::pin(async move {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            if ready.is_file() {
                let pids = std::fs::read_to_string(&ready)
                    .unwrap()
                    .lines()
                    .map(|s| s.parse::<u32>().unwrap())
                    .collect::<Vec<_>>();
                assert_eq!(pids.len(), 2);
                for p in &pids {
                    assert_process(*p, false);
                }
                *seen.lock().unwrap() = pids;
                return Ok(());
            }
            if std::time::Instant::now() >= deadline {
                return Err("controlled child never became ready".into());
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    });
    let log = RunLog::open(&root.0, "actual-workflow-cancel", vec![]);
    assert_eq!(
        runtime()
            .block_on(owned(&launch, None, &mut cancel, &log))
            .unwrap(),
        130
    );
    for pid in observed.lock().unwrap().iter() {
        assert_process(*pid, true);
    }
    assert!(
        std::fs::read_dir(root.0.join("logs/tmp/tooling"))
            .unwrap()
            .next()
            .is_none()
    );
}
fn installed(root: &Path) -> PathBuf {
    let name = if cfg!(windows) {
        "numera-emoji.exe"
    } else {
        "numera-emoji"
    };
    let current = std::env::current_exe().unwrap();
    let source = current
        .ancestors()
        .skip(1)
        .map(|p| p.join(name))
        .find(|p| p.is_file())
        .expect("Cargo must build the actual primary binary");
    let binary = root.join(name);
    std::fs::copy(source, &binary).unwrap();
    std::fs::create_dir(root.join("assets")).unwrap();
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    std::fs::copy(
        project.join("assets/panel.html"),
        root.join("assets/panel.html"),
    )
    .unwrap();
    binary
}
#[test]
fn actual_primary_conversion_quarantines_a_pending_marker_and_runs_png_fallback() {
    let root = Scratch::new();
    let binary = installed(&root.0);
    let coin = root.0.join("coins");
    for dir in ["logos/svg", "logos/png", "logos/emoji"] {
        std::fs::create_dir_all(coin.join(dir)).unwrap();
    }
    let svg=b"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"8\" height=\"8\"><rect width=\"8\" height=\"8\" fill=\"blue\"/></svg>";
    std::fs::write(coin.join("logos/svg/art.svg"), svg).unwrap();
    std::fs::write(coin.join("logos/svg/stuck.svg"), svg).unwrap();
    std::fs::write(coin.join("logos/emoji/.svg_cur"), "stuck").unwrap();
    image::RgbaImage::from_pixel(8, 8, image::Rgba([0u8, 180, 90, 255]))
        .save(coin.join("logos/png/raster.png"))
        .unwrap();
    let mut environment = std::env::vars().collect::<std::collections::BTreeMap<_, _>>();
    environment.insert("NUMERA_EMOJI_MAPPER_NO_DOTENV".into(), "1".into());
    let launch = tooling_launch::Launch {
        root: root.0.clone(),
        argv: vec![binary.into_os_string(), "coin-convert".into()],
        environment,
    };
    let log = RunLog::open(&root.0, "real-coin-convert", vec![]);
    let capture = root.0.join("primary-output.txt");
    let mut cancel: Pin<Box<dyn Future<Output = Result<()>>>> = Box::pin(async {
        tokio::time::sleep(Duration::from_secs(30)).await;
        Err("actual conversion exceeded its30s test bound".into())
    });
    assert_eq!(
        runtime()
            .block_on(owned(&launch, Some(&capture), &mut cancel, &log))
            .unwrap(),
        3
    );
    let out = std::fs::read_to_string(&capture).unwrap();
    assert!(out.contains("SVG conversion complete: DONE:"), "{out}");
    assert!(out.contains("REVIEW:"), "{out}");
    assert!(
        std::fs::read_to_string(coin.join("logos/emoji/.svg_skip.txt"))
            .unwrap()
            .lines()
            .any(|s| s == "stuck")
    );
    assert!(!coin.join("logos/emoji/.svg_cur").exists());
    assert!(!coin.join("logos/emoji/stuck.png").exists());
    for name in ["art.png", "raster.png"] {
        let image = image::open(coin.join("logos/emoji").join(name)).unwrap();
        assert_eq!((image.width(), image.height()), (100, 100));
    }
    assert_eq!(
        std::fs::read(coin.join("logos/svg/stuck.svg")).unwrap(),
        svg
    );
    assert!(coin.join("emoji_png_log.txt").is_file());
    assert!(
        transcript(&coin.join("emoji_png_log.txt"))
            .last
            .unwrap()
            .starts_with("DONE:")
    );
    assert!(!crate::process_owner::cleanup_pending(
        &root.0.join("logs/tmp")
    ));
}
#[test]
fn help_and_bad_arguments_never_start_an_operator_phase() {
    let root = Scratch::new();
    let config = Config::load_with_environment(
        root.0.clone(),
        &std::collections::BTreeMap::from([("NUMERA_EMOJI_MAPPER_NO_DOTENV".into(), "1".into())]),
    )
    .unwrap();
    let log = RunLog::open(&root.0, "workflow-help", vec![]);
    for command in ["coin-convert", "coin-rebuild-loop"] {
        assert_eq!(run(&config, command, &["--help".into()], &log).unwrap(), 0);
    }
    assert!(
        run(&config, "coin-rebuild-loop", &["--typo".into()], &log)
            .unwrap_err()
            .contains("unknown")
    );
    assert!(
        run(
            &config,
            "coin-convert",
            &["--in".into(), "source".into()],
            &log
        )
        .is_err()
    );
    assert!(!root.0.join("logs/tmp").exists());
}
