use super::*;
use serde_json::{json, Value};

fn run(expected: Option<&str>) -> Value {
    json!({
        "userId": OWNER,
        "subjectId": "sub-001",
        "kind": "effect_evaluation",
        "condition": "natural_recovery",
        "method": "music",
        "runId": Uuid::new_v4().to_string(),
        "expectedRecordingName": expected,
        "bdfFiles": ["moved.bdf"]
    })
}

#[test]
fn mirrors_the_reservation_for_each_task_without_creating_the_leaf() {
    let f = Fixture::new();
    let db = f.connect();
    for (kind, condition, method, task) in [
        ("personal_calibration", "", "", "calibration"),
        ("held_out_generation", "", "", "induction"),
        (
            "effect_evaluation",
            "natural_recovery",
            "",
            "effectbaseline",
        ),
        ("effect_evaluation", "regulation", "music", "effectmusic"),
        ("effect_evaluation", "regulation", "video", "effectvideo"),
    ] {
        let reserve_next = || {
            let plan = ReservationInput {
                kind: kind.into(),
                condition: Some(condition.into()),
                method: Some(method.into()),
                session: Some(3),
                ..input()
            };
            reserve(&db, &f.0, plan).unwrap()
        };
        reserve_next();
        let reserved = reserve_next();
        let mut data = run(Some(&reserved.path));
        data["kind"] = json!(kind);
        data["condition"] = json!(condition);
        data["method"] = json!(method);
        data["session"] = json!(3);
        let dest = archive_destination(&db, &f.0, &data).unwrap();
        assert_eq!(
            dest,
            f.0.join("EEG数据集/derivatives/sub-001/ses-03")
                .join(format!("task-{task}_run-02"))
        );
        assert!(dest.parent().unwrap().is_dir());
        assert!(!dest.exists());
    }
}

#[test]
fn repeated_archives_and_account_scopes_do_not_overwrite() {
    let f = Fixture::new();
    let db = f.connect();
    let reserved = reserve(
        &db,
        &f.0,
        ReservationInput {
            user_id: OTHER.into(),
            ..input()
        },
    )
    .unwrap();
    let mut data = run(Some(&reserved.path));
    data["userId"] = json!(OTHER);
    let parent =
        f.0.join("EEG数据集/derivatives")
            .join(format!("SUB-001_{OTHER}/sub-001/ses-01"));
    for suffix in ["", "-rev-02", "-rev-03"] {
        let path = archive_destination(&db, &f.0, &data).unwrap();
        assert_eq!(
            path,
            parent.join(format!("task-effectbaseline_run-01{suffix}"))
        );
        fs::create_dir(path).unwrap();
    }
}

#[test]
fn legacy_runs_use_their_id_even_if_a_path_looks_like_a_reservation() {
    let f = Fixture::new();
    let db = f.connect();
    let mut data = run(None);
    let expected =
        f.0.join("EEG数据集/derivatives/sub-001/ses-unknown")
            .join(format!(
                "task-effectbaseline_run-{}",
                data["runId"].as_str().unwrap()
            ));
    assert_eq!(archive_destination(&db, &f.0, &data).unwrap(), expected);
    data["expectedRecordingName"] = json!("../../ses-01/task-effectbaseline_run-01/x.bdf");
    assert_eq!(archive_destination(&db, &f.0, &data).unwrap(), expected);
    assert_ne!(
        archive_destination(&db, &f.0, &run(None)).unwrap(),
        expected
    );
    data["runId"] = json!("../bad");
    assert!(archive_destination(&db, &f.0, &data).is_err());
}

#[test]
fn mismatched_reservations_and_untrusted_paths_fail_before_writing() {
    let f = Fixture::new();
    let db = f.connect();
    let reserved = reserve(&db, &f.0, input()).unwrap();
    let data = run(Some(&reserved.path));
    for (key, value) in [
        ("userId", OTHER),
        ("subjectId", "sub-003"),
        ("subjectId", "../bad"),
        ("condition", "regulation"),
        ("kind", "unknown"),
    ] {
        let mut changed = data.clone();
        changed[key] = json!(value);
        assert!(archive_destination(&db, &f.0, &changed).is_err());
    }
    for location in [Path::new("relative"), &f.0.join("../desktop")] {
        assert!(archive_destination(&db, location, &data).is_err());
    }
    let derivatives = f.0.join("EEG数据集/derivatives");
    assert!(!derivatives.exists());
    fs::write(&derivatives, b"occupied").unwrap();
    assert!(archive_destination(&db, &f.0, &data).is_err());
    assert_eq!(fs::read(derivatives).unwrap(), b"occupied");
}

#[test]
fn refuses_an_intermediate_link() {
    let f = Fixture::new();
    let db = f.connect();
    let target = f.0.join("unrelated");
    let dataset = f.0.join("EEG数据集");
    fs::create_dir(&target).unwrap();
    fs::create_dir(&dataset).unwrap();
    let link = dataset.join("derivatives");
    #[cfg(windows)]
    if let Err(e) = std::os::windows::fs::symlink_dir(&target, &link) {
        if e.raw_os_error() == Some(1314) {
            // Windows without Developer Mode cannot create this fixture.
            eprintln!("Skipping link fixture: {e}");
            return;
        }
        panic!("{e}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link).unwrap();
    assert!(archive_destination(&db, &f.0, &run(None)).is_err());
    assert!(create_summary_directory(&db, &f.0, OWNER, "sub-001", 1).is_err());
    assert!(fs::read_dir(target).unwrap().next().is_none());
}
