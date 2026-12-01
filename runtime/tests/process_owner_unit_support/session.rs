use super::Session;

#[test]
fn reap_gate_waits_for_terminal_root_then_enrolls_late_children_before_reaping() {
    use std::cell::Cell;
    let owner = Session::new(10);
    owner
        .admit(&[(10, [100, 0])], |_| Ok(Some([100, 0])))
        .unwrap();
    let exited = Cell::new(false);
    assert!(
        !owner
            .before_reap(
                || {
                    // Root can fork and exit immediately after this live observation.
                    exited.set(true);
                    Ok(false)
                },
                || panic!("a live root must not authorize a reap"),
            )
            .unwrap()
    );
    assert!(exited.get());
    let sampled = Cell::new(false);
    assert!(
        owner
            .before_reap(
                || Ok(exited.get()),
                || {
                    assert!(!owner.is_reaped());
                    owner.admit(&[(10, [100, 0]), (11, [101, 0])], |_| Ok(Some([100, 0])))?;
                    sampled.set(true);
                    Ok(())
                },
            )
            .unwrap()
    );
    assert!(sampled.get());
    owner.root_reaped();
    owner
        .admit(&[(11, [101, 0])], |_| Ok(Some([101, 0])))
        .unwrap();
    assert!(
        owner
            .before_reap(
                || panic!("cached reaped status needs no root PID query"),
                || panic!("cached reaped status needs no enrollment"),
            )
            .unwrap()
    );
    let failed = Session::new(20);
    assert!(
        failed
            .before_reap(|| Err("unknown root".into()), || Ok(()))
            .is_err()
    );
    assert!(
        failed
            .before_reap(|| Ok(true), || Err("unknown cohort".into()))
            .is_err()
    );
    assert!(!failed.is_reaped());
}

#[test]
fn cohort_admission_refuses_reused_or_unknown_identity_after_root_reaping() {
    let owner = Session::new(10);
    let first = [(10, [100, 0]), (11, [101, 0])];
    owner
        .admit(&first, |pid| {
            Ok(first
                .iter()
                .find(|value| value.0 == pid)
                .map(|value| value.1))
        })
        .unwrap();
    owner.root_reaped();
    owner
        .admit(&[(11, [101, 0]), (12, [102, 0])], |_| Ok(Some([101, 0])))
        .unwrap();
    let before = owner.known.lock().unwrap().clone();
    assert!(
        owner
            .admit(&[(11, [999, 0])], |_| panic!(
                "no trusted anchor may be queried"
            ))
            .is_err()
    );
    assert!(
        owner
            .admit(&[(12, [102, 0])], |_| Err("permission denied".into()))
            .is_err()
    );
    assert!(owner.admit(&[(12, [102, 0])], |_| Ok(None)).is_err());
    assert!(
        owner
            .admit(&[(12, [102, 0])], |_| Ok(Some([999, 0])))
            .is_err()
    );
    assert_eq!(
        *owner.known.lock().unwrap(),
        before,
        "failed inspection must not enroll anything"
    );
    assert!(
        owner
            .admit(&[], |_| panic!("empty snapshot needs no signal"))
            .is_ok()
    );
    let never_sampled = Session::new(10);
    never_sampled.root_reaped();
    assert!(
        never_sampled
            .admit(&[(10, [100, 0])], |_| panic!("reaped root cannot pin PID"))
            .is_err()
    );
}
