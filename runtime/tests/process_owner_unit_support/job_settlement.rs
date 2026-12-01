use super::{complete_job_inventory, job_settled};

#[test]
fn zero_active_count_cannot_certify_a_still_unsignaled_pinned_process() {
    assert!(!job_settled(0, [Ok(false)]).unwrap());
    assert!(!job_settled(1, [Ok(true)]).unwrap());
    assert!(job_settled(0, [Ok(true), Ok(true)]).unwrap());
    assert!(job_settled(0, []).unwrap());
    assert!(job_settled(0, [Ok(false), Err("unknown process signal".into())]).is_err());
}

#[test]
fn partial_job_inventory_is_retried_and_never_returned() {
    for assigned in [1, 3] {
        let mut queries = 0;
        let complete = complete_job_inventory(8192, || {
            queries += 1;
            Ok(if queries == 1 {
                (assigned, 2, vec![10, 20])
            } else {
                (2, 2, vec![20, 30])
            })
        })
        .unwrap();
        assert_eq!(queries, 2);
        assert_eq!(complete, (2, vec![20, 30]));
    }
}

#[test]
fn persistent_partial_job_inventory_is_bounded_and_reports_counts() {
    let mut queries = 0;
    let error = complete_job_inventory(8192, || {
        queries += 1;
        Ok((4, 3, ()))
    })
    .unwrap_err();
    assert_eq!(queries, 8);
    assert!(error.contains("assigned=4, listed=3, slots=8192, attempts=8"));
}

#[test]
fn job_inventory_bound_and_unknown_query_still_fail_closed() {
    for (assigned, listed) in [(8193, 8192), (8192, 8193)] {
        let mut queries = 0;
        let error = complete_job_inventory(8192, || {
            queries += 1;
            Ok((assigned, listed, ()))
        })
        .unwrap_err();
        assert_eq!(queries, 1);
        assert!(error.contains("exceeds its bound"));
        assert!(error.contains("slots=8192, attempts=1"));
    }
    let mut queries = 0;
    let error = complete_job_inventory(8192, || {
        queries += 1;
        if queries == 1 {
            Ok((2, 1, ()))
        } else {
            Err("cannot inspect inventory".into())
        }
    })
    .unwrap_err();
    assert_eq!(queries, 2);
    assert_eq!(error, "cannot inspect inventory");
}
