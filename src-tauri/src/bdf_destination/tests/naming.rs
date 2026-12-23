use super::*;
use serde_json::{json, Value};

fn plan(emotion: &str) -> Value {
    json!({
        "userId": OWNER, "subjectId": "sub-01", "kind": "effect_evaluation",
        "condition": "natural_recovery", "emotion": emotion
    })
}

fn reserve_json(db: &Connection, desktop: &Path, data: &Value) -> Destination {
    reserve(db, desktop, ReservationInput::deserialize(data).unwrap()).unwrap()
}

#[test]
fn reserves_and_archives_separate_runs_by_task_emotion_and_purpose() {
    let f = Fixture::new();
    let db = f.connect();
    for (condition, method, task) in [
        ("natural_recovery", None, "effectbaseline"),
        ("regulation", Some("music"), "effectmusic"),
        ("regulation", Some("video"), "effectvideo"),
    ] {
        for emotion in ["anxiety", "depression", "fear"] {
            for (test, suffix) in [(false, ""), (true, "test")] {
                let mut data = plan(emotion);
                data["condition"] = json!(condition);
                data["method"] = json!(method);
                data["hardwareTest"] = json!(test);
                for index in 1..=2 {
                    let dest = reserve_json(&db, &f.0, &data);
                    let stem = format!("task-{task}_acq-{emotion}{suffix}_run-{index:02}");
                    assert_eq!(dest.run_index, index);
                    assert_eq!(dest.file_name, format!("sub-01_ses-01_{stem}_eeg.bdf"));
                    assert_eq!(
                        Path::new(&dest.path),
                        f.0.join("EEG数据集/sub-001/sub-01/ses-01/eeg")
                            .join(&stem)
                            .join(&dest.file_name)
                    );
                    data["expectedRecordingName"] = json!(dest.path);
                    let archived = archive_destination(&db, &f.0, &data).unwrap();
                    assert_eq!(
                        archived,
                        f.0.join("EEG数据集/derivatives/sub-001/sub-01/ses-01")
                            .join(&stem)
                    );
                    assert!(!archived.exists());
                }
            }
        }
    }
}

#[test]
fn preserves_zero_padding_and_leaves_legacy_reservations_in_place() {
    let f = Fixture::new();
    let db = f.connect();
    let old = reserve(&db, &f.0, input()).unwrap();
    let mut data = plan("fear");
    let short = reserve_json(&db, &f.0, &data);
    data["subjectId"] = json!("sub-001");
    let long = reserve_json(&db, &f.0, &data);
    assert_eq!((old.run_index, short.run_index, long.run_index), (1, 1, 1));
    assert_ne!(short.path, long.path);
    assert!(Path::new(&long.path).starts_with(f.0.join("EEG数据集/sub-001/ses-01/eeg")));
    data["expectedRecordingName"] = json!(short.path);
    assert!(archive_destination(&db, &f.0, &data).is_err());
    data["expectedRecordingName"] = json!(old.path);
    assert_eq!(
        archive_destination(&db, &f.0, &data).unwrap(),
        f.0.join("EEG数据集/derivatives/sub-001/ses-01/task-effectbaseline_run-01")
    );
    data["hardwareTest"] = json!(true);
    assert!(archive_destination(&db, &f.0, &data).is_err());
    assert_eq!(reserve(&db, &f.0, input()).unwrap().run_index, 2);
}

#[test]
fn rejects_untrusted_emotions_and_cross_context_archives() {
    let f = Fixture::new();
    let db = f.connect();
    for name in ["", "../x", "anxietytest", "calm", "fear_run-03"] {
        let input = ReservationInput::deserialize(plan(name)).unwrap();
        assert!(reserve(&db, &f.0, input).is_err());
    }
    assert!(!f.0.join("EEG数据集").exists());
    let mut data = plan("fear");
    let dest = reserve_json(&db, &f.0, &data);
    data["expectedRecordingName"] = json!(dest.path);
    for (key, value) in [
        ("emotion", json!("depression")),
        ("emotion", Value::Null),
        ("hardwareTest", json!(true)),
    ] {
        let mut changed = data.clone();
        changed[key] = value;
        assert!(archive_destination(&db, &f.0, &changed).is_err());
    }
    assert!(!f.0.join("EEG数据集/derivatives").exists());
}

#[test]
fn paradigms_only_receive_a_label_for_hardware_tests() {
    let f = Fixture::new();
    let db = f.connect();
    let mut data = plan("calm");
    data["kind"] = json!("personal_calibration");
    let original = reserve_json(&db, &f.0, &data);
    assert_eq!(
        original.file_name,
        "sub-01_ses-01_task-calibration_run-01_eeg.bdf"
    );
    data["hardwareTest"] = json!(true);
    let test = reserve_json(&db, &f.0, &data);
    assert_eq!(
        test.file_name,
        "sub-01_ses-01_task-calibration_acq-test_run-01_eeg.bdf"
    );
    data["expectedRecordingName"] = json!(test.path);
    data["hardwareTest"] = json!(false);
    assert!(archive_destination(&db, &f.0, &data).is_err());
}

#[test]
fn legacy_fallback_keeps_its_name_and_unreserved_hardware_tests_are_distinct() {
    let f = Fixture::new();
    let db = f.connect();
    let id = Uuid::new_v4();
    let mut data = plan("anxiety");
    data["runId"] = json!(id.to_string());
    let parent = f.0.join("EEG数据集/derivatives/sub-001/sub-01/ses-unknown");
    for (hardware, stem) in [
        (false, "task-effectbaseline"),
        (true, "task-effectbaseline_acq-anxietytest"),
    ] {
        data["hardwareTest"] = json!(hardware);
        assert_eq!(
            archive_destination(&db, &f.0, &data).unwrap(),
            parent.join(format!("{stem}_run-{id}"))
        );
    }
}

#[test]
fn starting_a_run_checks_the_same_reservation_as_the_wizard() {
    let mut data = plan("depression");
    data["mode"] = json!("formal");
    data["externalRecordingConfirmed"] = json!(true);
    data["hardwareTest"] = json!(true);
    let requested = ReservationInput::deserialize(&data).unwrap();
    let start = StartInput::deserialize(&data).unwrap();
    let actual = ReservationInput::from(&start);
    assert_eq!(actual.user_id, requested.user_id);
    assert_eq!(actual.subject_id, requested.subject_id);
    assert_eq!(actual.reservation_key(), requested.reservation_key());
    assert_eq!(
        actual.reservation_key().unwrap(),
        "effectbaseline_acq-depressiontest"
    );
}
