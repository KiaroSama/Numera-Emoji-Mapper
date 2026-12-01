use super::lock;
use crate::support::Scratch;
use numera_runtime::locks::Lease;
use serde_json::{Value, json};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub(super) fn seconds() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs_f64()
}
pub(super) fn child_branch() -> bool {
    let Some(path) = std::env::var_os("NUMERA_RECOVERY_CHILD_LOCK") else {
        return false;
    };
    let journal = std::env::var_os("NUMERA_RECOVERY_CHILD_JOURNAL").unwrap();
    let start = std::env::var("NUMERA_RECOVERY_CHILD_START")
        .unwrap()
        .parse::<f64>()
        .unwrap();
    while seconds() < start {
        std::thread::sleep(Duration::from_millis(2));
    }
    let note = |what: &str| {
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&journal)
            .unwrap();
        writeln!(
            f,
            "{}",
            json!({"what":what,"pid":std::process::id(),"t":seconds()})
        )
        .unwrap();
    };
    match Lease::acquire(Path::new(&path), "real child") {
        Ok(_lease) => {
            note("enter");
            if std::env::var("NUMERA_RECOVERY_CHILD_CRASH").as_deref() == Ok("1") {
                std::process::exit(9)
            }
            std::thread::sleep(Duration::from_secs_f64(
                std::env::var("NUMERA_RECOVERY_CHILD_HOLD")
                    .unwrap()
                    .parse()
                    .unwrap(),
            ));
            note("exit");
        }
        Err(error) => {
            note("busy");
            eprintln!("{error}");
            std::process::exit(3);
        }
    };
    true
}
fn journal_records(bytes: &[u8], settled: bool) -> Result<Vec<Value>, String> {
    // A live append may expose any prefix, including otherwise valid JSON before
    // its newline. Only the newline commits an observable journal record.
    let complete = bytes
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map_or(0, |index| index + 1);
    let records = bytes[..complete]
        .split_inclusive(|byte| *byte == b'\n')
        .enumerate()
        .map(|(index, line)| {
            serde_json::from_slice(line)
                .map_err(|error| format!("journal record {}: {error}", index + 1))
        })
        .collect::<Result<Vec<Value>, _>>()?;
    if settled && complete != bytes.len() {
        return Err("settled journal has an unterminated record".into());
    }
    Ok(records)
}
pub(super) struct Harness {
    pub(super) scratch: Scratch,
    pub(super) path: PathBuf,
    pub(super) journals: Vec<PathBuf>,
    children: Vec<Child>,
}
impl Harness {
    pub(super) fn new() -> Self {
        let (scratch, path) = lock();
        Self {
            scratch,
            path,
            journals: vec![],
            children: vec![],
        }
    }
    pub(super) fn spawn(&mut self, hold: f64, start: f64, crash: bool) {
        let journal = self
            .scratch
            .0
            .join(format!("journal-{}.jsonl", self.children.len()));
        std::fs::write(&journal, b"").unwrap();
        let test = std::thread::current().name().unwrap().to_owned();
        let c = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &test, "--nocapture"])
            .env("NUMERA_RECOVERY_CHILD_LOCK", &self.path)
            .env("NUMERA_RECOVERY_CHILD_JOURNAL", &journal)
            .env("NUMERA_RECOVERY_CHILD_START", start.to_string())
            .env("NUMERA_RECOVERY_CHILD_HOLD", hold.to_string())
            .env("NUMERA_RECOVERY_CHILD_CRASH", if crash { "1" } else { "0" })
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        self.journals.push(journal);
        self.children.push(c);
    }
    pub(super) fn wait(&mut self) -> Vec<std::process::Output> {
        let deadline = Instant::now() + Duration::from_secs(60);
        for c in &mut self.children {
            while c.try_wait().unwrap().is_none() {
                assert!(Instant::now() < deadline, "lock child timeout");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        let output = self
            .children
            .drain(..)
            .map(|c| c.wait_with_output().unwrap())
            .collect();
        // No writer remains. Validate every final record even when the caller
        // needs only child statuses and does not inspect spans again.
        let _ = self.spans();
        output
    }
    pub(super) fn spans(&self) -> Vec<(u64, f64, f64)> {
        self.read_spans(self.children.is_empty())
    }
    fn read_spans(&self, settled: bool) -> Vec<(u64, f64, f64)> {
        let mut spans = std::collections::BTreeMap::<u64, (Option<f64>, f64)>::new();
        for p in &self.journals {
            let bytes = std::fs::read(p).unwrap();
            for v in journal_records(&bytes, settled)
                .unwrap_or_else(|error| panic!("{}: {error}", p.display()))
            {
                let t = v["t"].as_f64().unwrap();
                let s = spans
                    .entry(v["pid"].as_u64().unwrap())
                    .or_insert((None, f64::INFINITY));
                match v["what"].as_str().unwrap() {
                    "enter" => s.0 = Some(t),
                    "exit" => s.1 = t,
                    "busy" => (),
                    _ => panic!("unknown journal"),
                }
            }
        }
        spans
            .into_iter()
            .filter_map(|(p, (a, b))| a.map(|a| (p, a, b)))
            .collect()
    }
    pub(super) fn entered(&self) {
        let end = Instant::now() + Duration::from_secs(20);
        while self.spans().is_empty() {
            assert!(Instant::now() < end, "holder never acquired");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn live_journal_snapshots_observe_only_newline_committed_events() {
    let mut h = Harness::new();
    let journal = h.scratch.0.join("split-journal.jsonl");
    let enter = b"{\"pid\":4104,\"t\":10,\"what\":\"enter\"}\n";
    let exit = b"{\"pid\":4104,\"t\":11,\"what\":\"exit\"}\n";
    std::fs::write(&journal, &enter[..15]).unwrap();
    h.journals.push(journal.clone());
    assert!(h.read_spans(false).is_empty());
    let mut writer = std::fs::OpenOptions::new()
        .append(true)
        .open(&journal)
        .unwrap();
    writer.write_all(&enter[15..enter.len() - 1]).unwrap();
    assert!(h.read_spans(false).is_empty());
    writer.write_all(b"\n").unwrap();
    writer.write_all(&exit[..15]).unwrap();
    assert_eq!(h.read_spans(false), vec![(4104, 10.0, f64::INFINITY)]);
    writer.write_all(&exit[15..exit.len() - 1]).unwrap();
    assert_eq!(h.read_spans(false), vec![(4104, 10.0, f64::INFINITY)]);
    writer.write_all(b"\n").unwrap();
    drop(writer);
    assert_eq!(h.read_spans(false), vec![(4104, 10.0, 11.0)]);
    assert!(h.wait().is_empty());
    assert_eq!(h.spans(), vec![(4104, 10.0, 11.0)]);
}

#[test]
fn settled_journals_reject_uncommitted_or_malformed_evidence() {
    let mut h = Harness::new();
    let journal = h.scratch.0.join("invalid-journal.jsonl");
    h.journals.push(journal.clone());
    let pending: &[&[u8]] = &[
        b"{\"pid\":4104,\"t\"",
        b"{\"pid\":4104,\"t\":10,\"what\":\"enter\"}",
        b"{\"pid\":4104,\"t\":10,\"what\":\"enter\"}\n{\"pid\":4104,\"t\"",
        b"{\"pid\":4104,\"t\":10,\"what\":\"enter\"}\n\xff",
    ];
    for (index, bytes) in pending.iter().enumerate() {
        std::fs::write(&journal, bytes).unwrap();
        let expected = if index < 2 {
            vec![]
        } else {
            vec![(4104, 10.0, f64::INFINITY)]
        };
        assert_eq!(h.read_spans(false), expected);
        assert!(journal_records(bytes, true).is_err());
        assert!(
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| h.wait())).is_err(),
            "wait accepted uncommitted journal fixture {index}"
        );
    }
    let malformed: &[&[u8]] = &[
        b"{\n",
        b"{\"pid\":4104,\"t\":10,\"what\":\"enter\"}\n{\n{\"pid\":",
        b"{\"pid\":4104,\"t\":10,\"what\":\"\xff\"}\n",
        b"{\"t\":10,\"what\":\"enter\"}\n",
        b"{\"pid\":4104,\"t\":\"10\",\"what\":\"enter\"}\n",
        b"{\"pid\":4104,\"t\":10,\"what\":\"unknown\"}\n",
    ];
    for (index, bytes) in malformed.iter().enumerate() {
        std::fs::write(&journal, bytes).unwrap();
        for settled in [false, true] {
            assert!(
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| h.read_spans(settled)))
                    .is_err(),
                "accepted malformed journal fixture {index}, settled={settled}"
            );
        }
        assert!(
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| h.wait())).is_err(),
            "wait accepted malformed journal fixture {index}"
        );
    }
    std::fs::write(&journal, b"").unwrap();
    assert!(h.wait().is_empty());
}
impl Drop for Harness {
    fn drop(&mut self) {
        for c in &mut self.children {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}
pub(super) fn no_overlap(mut v: Vec<(u64, f64, f64)>) -> Result<(), String> {
    v.sort_by(|a, b| a.1.total_cmp(&b.1));
    for p in v.windows(2) {
        let overlap = p[0].2.min(p[1].2) - p[0].1.max(p[1].1);
        if overlap > 0.0 {
            return Err(format!(
                "pids {} and {} both held the lock for {overlap:.3}s",
                p[0].0, p[1].0
            ));
        }
    }
    Ok(())
}
