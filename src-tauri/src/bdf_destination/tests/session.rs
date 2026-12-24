use super::*;
use serde_json::json;

#[test]
fn each_visit_numbers_tasks_independently_and_retries_consume_new_numbers() {
    let f = Fixture::new();
    let db = f.connect();
    for (condition, method, task) in [
        ("natural_recovery", None, "effectbaseline"),
        ("regulation", Some("music"), "effectmusic"),
        ("regulation", Some("video"), "effectvideo"),
    ] {
        for (session, index) in [(1, 1), (2, 1), (1, 2), (999, 1), (2, 2)] {
            let mut run = json!({
                "userId": OWNER, "subjectId":"sub-001", "kind":"effect_evaluation",
                "condition": condition, "method":method, "emotion":"anxiety", "session":session,
            });
            let destination =
                reserve(&db, &f.0, ReservationInput::deserialize(&run).unwrap()).unwrap();
            let ses = format!("ses-{session:02}");
            let stem = format!("task-{task}_acq-anxiety_run-{index:02}");
            let filename = format!("sub-001_{ses}_{stem}_eeg.bdf");
            assert_eq!(destination.run_index, index);
            assert_eq!(
                Path::new(&destination.path),
                f.0.join("EEG数据集/sub-001")
                    .join(&ses)
                    .join("eeg")
                    .join(&stem)
                    .join(filename)
            );
            run["expectedRecordingName"] = json!(destination.path);
            let archive = archive_destination(&db, &f.0, &run).unwrap();
            let parent = f.0.join("EEG数据集/derivatives/sub-001").join(&ses);
            assert_eq!(archive, parent.join(&stem));
            fs::create_dir(&archive).unwrap();
            assert_eq!(
                archive_destination(&db, &f.0, &run).unwrap(),
                parent.join(format!("{stem}-rev-02"))
            );
        }
    }
}

#[test]
fn explicit_sessions_require_matching_reservations() {
    let f = Fixture::new();
    let db = f.connect();
    let mut data = json!({
        "userId": OWNER, "subjectId":"sub-001", "kind":"effect_evaluation",
        "condition":"natural_recovery","emotion":"fear", "session":2, "runId":Uuid::new_v4().to_string()
    });
    assert!(archive_destination(&db, &f.0, &data).is_err());
    let reserved = reserve(&db, &f.0, ReservationInput::deserialize(&data).unwrap()).unwrap();
    data["expectedRecordingName"] = json!(reserved.path);
    for invalid in [json!(1), json!(3), json!(0), json!(1000), json!(null)] {
        data["session"] = invalid;
        assert!(archive_destination(&db, &f.0, &data).is_err());
    }
    assert!(!f.0.join("EEG数据集/derivatives").exists());
}

#[test]
fn invalid_inputs_cannot_create_summary_or_recording_directories() {
    let f = Fixture::new();
    let db = f.connect();
    for session in [0, 1000, u16::MAX] {
        let plan = ReservationInput {
            session: Some(session),
            ..input()
        };
        assert!(reserve(&db, &f.0, plan).is_err());
        assert!(create_summary_directory(&db, &f.0, OWNER, "sub-001", session).is_err());
    }
    for subject in ["", "../tmp", "sub-", "x/y"] {
        assert!(create_summary_directory(&db, &f.0, OWNER, subject, 1).is_err());
    }
    for desktop in [Path::new("relative"), &f.0.join("../other")] {
        assert!(create_summary_directory(&db, desktop, OWNER, "sub-001", 1).is_err());
    }
    assert!(
        create_summary_directory(&db, &f.0, &Uuid::new_v4().to_string(), "sub-001", 1).is_err()
    );
    assert!(!f.0.join("EEG数据集").exists());
}

#[test]
fn summaries_are_exclusive_and_scoped_to_the_account_subject_and_session() {
    let f = Fixture::new();
    let db = f.connect();
    let first = create_summary_directory(&db, &f.0, OWNER, "sub-001", 1).unwrap();
    let root = f.0.join("EEG数据集/derivatives/sub-001");
    assert_eq!(first, root.join("ses-01/summary"));
    fs::write(first.join("note"), b"first").unwrap();
    std::thread::scope(|scope| {
        let create = || create_summary_directory(&f.connect(), &f.0, OWNER, "sub-001", 1).unwrap();
        let a = scope.spawn(create);
        let b = scope.spawn(create);
        let mut paths = [a.join().unwrap(), b.join().unwrap()];
        paths.sort();
        assert_eq!(
            paths,
            [
                root.join("ses-01/summary-rev-02"),
                root.join("ses-01/summary-rev-03")
            ]
        );
        for path in paths {
            assert!(fs::read_dir(path).unwrap().next().is_none());
        }
    });
    assert_eq!(fs::read(first.join("note")).unwrap(), b"first");
    assert_eq!(
        create_summary_directory(&db, &f.0, OWNER, "sub-01", 2).unwrap(),
        root.join("sub-01/ses-02/summary")
    );
    assert!(create_summary_directory(&db, &f.0, OTHER, "sub-001", 1)
        .unwrap()
        .starts_with(f.0.join(format!("EEG数据集/derivatives/SUB-001_{OTHER}"))));
    let occupied = root.join("ses-01/summary-rev-04");
    fs::write(&occupied, b"preserved").unwrap();
    assert!(create_summary_directory(&db, &f.0, OWNER, "sub-001", 1).is_err());
    assert_eq!(fs::read(occupied).unwrap(), b"preserved");
}
