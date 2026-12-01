//! Dedicated Linux subreaper scope; normal application group/session owners are unchanged.
use super::platform::{Member, member};
use std::collections::BTreeSet;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::sync::atomic::{AtomicBool, Ordering};

static ACTIVE: AtomicBool = AtomicBool::new(false);
const MAX_PROCESSES: usize = 65_536;

fn no_children() -> Result<bool, String> {
    let mut info = std::mem::MaybeUninit::<libc::siginfo_t>::uninit();
    // SAFETY: libc supplies the output layout; WNOWAIT preserves the std Child root status.
    let result = unsafe {
        libc::waitid(
            libc::P_ALL,
            0,
            info.as_mut_ptr(),
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    };
    if result == 0 {
        return Ok(false);
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::ECHILD) => Ok(true), // ECHILD proves absence; a /proc snapshot alone cannot.
        Some(libc::EINTR) => Ok(false), // EINTR is not absence.
        _ => Err("cannot verify kernel test-child absence".into()),
    }
}

pub(super) struct Descendants {
    parent: i32,
    previous: i32,
    root_reaped: AtomicBool,
    restored: AtomicBool,
}

fn snapshot() -> Result<Vec<Member>, String> {
    let mut values = Vec::new();
    for entry in std::fs::read_dir("/proc").map_err(|_| "cannot enumerate test descendants")? {
        let entry = entry.map_err(|_| "cannot enumerate test descendant identity")?;
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<i32>().ok())
        else {
            continue;
        };
        if let Some(value) = member(pid)? {
            values.push(value);
            if values.len() > MAX_PROCESSES {
                return Err("test descendant accounting exceeds 65536 processes".into());
            }
        }
    }
    values.sort_by_key(|value| value.pid);
    Ok(values)
}

impl Descendants {
    pub(super) fn new() -> Result<Self, String> {
        if ACTIVE
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("test descendant owner requires a dedicated process".into());
        }
        let result = (|| {
            if !cfg!(all(
                any(target_arch = "x86_64", target_arch = "aarch64"),
                target_env = "gnu",
                target_pointer_width = "64"
            )) {
                return Err(
                    "test descendant scope requires a supported GNU Linux 64-bit ABI".into(),
                );
            }
            let parent = std::process::id() as i32;
            let mut action = std::mem::MaybeUninit::<libc::sigaction>::zeroed();
            // SAFETY: supported GNU Linux LP64 ABI checked above; query-only sigaction fills a live output struct.
            if unsafe { libc::sigaction(libc::SIGCHLD, std::ptr::null(), action.as_mut_ptr()) } != 0
            {
                return Err("cannot inspect test runner SIGCHLD action".into());
            }
            // SAFETY: libc::sigaction returned 0, so `action` is initialized by the kernel.
            let action = unsafe { action.assume_init() };
            if action.sa_sigaction != libc::SIG_DFL || action.sa_flags & libc::SA_NOCLDWAIT != 0 {
                return Err(
                    "test descendant owner requires default SIGCHLD without SA_NOCLDWAIT".into(),
                );
            }
            if !no_children()? || snapshot()?.iter().any(|value| value.parent == parent) {
                return Err("test descendant owner refuses preexisting child processes".into());
            }
            let mut previous = 0_i32;
            // SAFETY: live int output, admitted LP64 ABI; glibc reads all four ulong arguments.
            if unsafe {
                libc::prctl(
                    libc::PR_GET_CHILD_SUBREAPER,
                    (&mut previous as *mut i32) as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                )
            } != 0
            {
                return Err("cannot inspect Linux child-subreaper support".into());
            }
            // Probe the kernel capability before any child can require descriptor-based rescue.
            // SAFETY: current process is alive; flags0 opens only its close-on-exec identity.
            let probe =
                unsafe { libc::syscall(libc::SYS_pidfd_open, parent, 0_u32) as libc::c_int };
            if probe < 0 {
                return Err("Linux test runner requires pidfd support".into());
            }
            // SAFETY: successful pidfd_open transfers one fresh descriptor.
            let probe = unsafe { OwnedFd::from_raw_fd(probe) };
            // SAFETY: signal0 checks permission/support without delivering a signal.
            if unsafe {
                libc::syscall(
                    libc::SYS_pidfd_send_signal,
                    probe.as_raw_fd(),
                    0_i32,
                    std::ptr::null::<libc::siginfo_t>(),
                    0_u32,
                )
            } != 0
            {
                return Err("Linux test runner requires pidfd signaling support".into());
            }
            // SAFETY: fixed option36 and four explicit unsigned-long arguments, no pointers.
            if unsafe {
                libc::prctl(
                    libc::PR_SET_CHILD_SUBREAPER,
                    1 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                )
            } != 0
            {
                return Err("cannot establish Linux test child-subreaper".into());
            }
            Ok(Self {
                parent,
                previous,
                root_reaped: AtomicBool::new(false),
                restored: AtomicBool::new(false),
            })
        })();
        if result.is_err() {
            ACTIVE.store(false, Ordering::SeqCst);
        }
        result
    }

    pub(super) fn sample(&self) -> Result<Vec<u64>, String> {
        let processes = snapshot()?;
        let mut cohort = BTreeSet::from([self.parent]);
        loop {
            let before = cohort.len();
            for value in &processes {
                if cohort.contains(&value.parent) {
                    cohort.insert(value.pid);
                }
            }
            if cohort.len() == before {
                break;
            }
        }
        Ok(processes
            .into_iter()
            .filter(|value| value.pid != self.parent && cohort.contains(&value.pid) && value.live)
            .flat_map(|value| [value.pid as u64, value.birth, value.cpu[0], value.cpu[1]])
            .collect())
    }

    pub(super) fn root_reaped(&self) {
        self.root_reaped.store(true, Ordering::SeqCst);
    }

    pub(super) fn terminate(&self, root: i32) -> Result<(), String> {
        for expected in snapshot()?
            .into_iter()
            .filter(|value| value.parent == self.parent)
        {
            // Direct children cannot be PID-recycled while this dedicated parent holds wait ownership.
            // SAFETY: positive inspected child PID; flags0 requests a close-on-exec process descriptor.
            let raw =
                unsafe { libc::syscall(libc::SYS_pidfd_open, expected.pid, 0_u32) as libc::c_int };
            if raw < 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
                    continue;
                }
                return Err("cannot pin Linux test descendant".into());
            }
            // SAFETY: pidfd_open returned one fresh owned descriptor.
            let descriptor = unsafe { OwnedFd::from_raw_fd(raw) };
            let Some(current) = member(expected.pid)? else {
                continue;
            };
            if current.parent != self.parent || current.birth != expected.birth {
                return Err("test descendant identity changed before termination".into());
            }
            if current.live {
                // SAFETY: stable process descriptor, SIGKILL9, no caller-supplied siginfo or flags.
                if unsafe {
                    libc::syscall(
                        libc::SYS_pidfd_send_signal,
                        descriptor.as_raw_fd(),
                        libc::SIGKILL,
                        std::ptr::null::<libc::siginfo_t>(),
                        0_u32,
                    )
                } != 0
                    && std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
                {
                    return Err("cannot terminate pinned test descendant".into());
                }
            }
            if current.pid != root || self.root_reaped.load(Ordering::SeqCst) {
                let mut status = 0_i32;
                // SAFETY: only this exact adopted child is reaped, never the std Child root or -1.
                let result = unsafe { libc::waitpid(current.pid, &mut status, libc::WNOHANG) };
                if result < 0 && std::io::Error::last_os_error().raw_os_error() != Some(libc::EINTR)
                {
                    return Err("cannot reap adopted test descendant".into());
                }
            }
        }
        Ok(())
    }

    pub(super) fn quiescent(&self) -> Result<bool, String> {
        if !no_children()? || snapshot()?.iter().any(|value| value.parent == self.parent) {
            return Ok(false);
        }
        if !self.restored.load(Ordering::SeqCst) {
            // SAFETY: restore only the process-local attribute observed before this sole child cohort.
            if unsafe {
                libc::prctl(
                    libc::PR_SET_CHILD_SUBREAPER,
                    self.previous as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                    0 as std::ffi::c_ulong,
                )
            } != 0
            {
                return Err("cannot restore Linux child-subreaper state".into());
            }
            self.restored.store(true, Ordering::SeqCst);
            ACTIVE.store(false, Ordering::SeqCst);
        }
        Ok(true)
    }
}

impl Drop for Descendants {
    fn drop(&mut self) {
        if !self.restored.load(Ordering::SeqCst) && self.quiescent() != Ok(true) {
            // Keep subreaper custody and the active refusal after unresolved cleanup.
            eprintln!("ERROR: test descendants remain unresolved; subreaper custody retained");
        }
    }
}
