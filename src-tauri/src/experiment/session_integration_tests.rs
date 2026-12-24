use super::*;
use crate::{experiment::session_index, scale_records};

fn add(f: &TestRun, session: u16, emotion: &str, method: &str) -> Run {
    let mut conn = f.db.lock().unwrap();
    scale_records::init_scale_records_schema(&conn).unwrap();
    let mut run = store::run(&conn, ID).unwrap();
    run.run_id = uuid::Uuid::new_v4().to_string();
    run.ended_at = Some("2026-01-01T00:00:10Z".into());
    run.input.session = Some(session);
    run.input.emotion = Some(emotion.into());
    run.input.duration_minutes = Some(1.0);
    let mut codes = CODES;
    let (dimension, start) = match emotion {
        "depression" => ("sadness", 1),
        "fear" => ("fear", 5),
        _ => ("anxiety", 2),
    };
    codes[1] = start;
    codes[5] = match method {
        "baseline" => 51,
        "video" => 41,
        _ => 31,
    };
    codes[6] = codes[5] + 1;
    run.input.condition = Some(
        if method == "baseline" {
            "natural_recovery"
        } else {
            "regulation"
        }
        .into(),
    );
    run.input.method = (method != "baseline").then(|| method.to_owned());
    let reserved = bdf_destination::reserve(&conn, &f.desktop.0, (&run.input).into()).unwrap();
    let dest = json!(reserved);
    let path = dest["path"].as_str().unwrap();
    recording(Path::new(path), &codes, 0, 10);
    run.input.expected_recording_name = Some(path.into());
    store::insert_run(&mut conn, &run).unwrap();
    for (i, code) in codes.into_iter().enumerate() {
        let event = EVENT_CODES.iter().find(|(_, c)| *c == code).unwrap().0;
        let row: Event = serde_json::from_value(json!({
            "eventId":format!("{}:{event}",run.run_id),"event":event,"phaseInstanceId":event,
            "runId":run.run_id,"code":code,"sequence":i+1,"receivedAt":"2026-01-01T00:00:00Z",
            "backendElapsedMs":SAMPLES[i] as f64*1000.0/256.0,"result":"written"
        }))
        .unwrap();
        store::save_event(&conn, &row).unwrap();
    }
    for (phase, key, value) in [
        ("pre_induction", "beforeIntensity", 2),
        ("baseline", "afterVideoIntensity", 6),
        ("post", "afterConditionIntensity", 3),
    ] {
        let rating=serde_json::from_value(json!({
            "userId":OWNER,"subjectId":"001","experimentRunId":run.run_id,"phase":phase,
            "scaleId":"effect_emotion_probe_zh_v1","durationMinutes":1,"condition":run.input.condition,
            "emotion":emotion,"dimensionScores":{(dimension):value},"measuredDimensions":[dimension],
            "rawAnswers":{"ratings":{(key):value},"timeframe":"now"}
        })).unwrap();
        let record = scale_records::save_scale_record(&conn, &rating).unwrap();
        conn.execute(
            "INSERT INTO experiment_scales VALUES(?1,?2,?3)",
            params![record.id, run.run_id, phase],
        )
        .unwrap();
    }
    run
}

fn process(f: &TestRun, run: &Run, analyze: impl FnOnce(&Path) -> Result<usize, String>) -> Value {
    archive::run(
        &f.db,
        &f.desktop.0,
        &run.run_id,
        OWNER,
        vec![run.input.expected_recording_name.clone().unwrap()],
        analyze,
    )
    .unwrap()
}

#[test]
fn snapshot_is_scoped_and_uses_the_latest_attempt_per_run() {
    let f = TestRun::new();
    let first = add(&f, 1, "anxiety", "music");
    let repeat = add(&f, 1, "anxiety", "music");
    let second = add(&f, 2, "anxiety", "music");
    assert!(first
        .input
        .expected_recording_name
        .as_ref()
        .unwrap()
        .contains("ses-01_task-effectmusic_acq-anxiety_run-01"));
    assert!(repeat
        .input
        .expected_recording_name
        .as_ref()
        .unwrap()
        .contains("run-02"));
    assert!(second
        .input
        .expected_recording_name
        .as_ref()
        .unwrap()
        .contains("ses-02_task-effectmusic_acq-anxiety_run-01"));
    process(&f, &first, |_| Err("offline".into()));
    let retry = process(&f, &first, |_| Ok(3));
    let conn = f.db.lock().unwrap();
    let one = session_index::snapshot(&conn, OWNER, "001", 1).unwrap();
    assert_eq!(one.len(), 2);
    assert_eq!(one[0].scores, Some([2., 6., 3.]));
    assert_eq!(
        one[0].path.as_ref().unwrap().to_str(),
        retry["path"].as_str()
    );
    assert_eq!(one[0].analysis["status"], "completed");
    assert!(one[1].path.is_none());
    assert_eq!(one[1].run_index, Some(2));
    assert_eq!(
        session_index::snapshot(&conn, OWNER, "001", 2)
            .unwrap()
            .len(),
        1
    );
    for (user, subject, visit) in [
        ("other", "001", 1),
        (OWNER, "01", 1),
        (OWNER, "001", 0),
        (OWNER, "001", 1000),
    ] {
        assert!(session_index::snapshot(&conn, user, subject, visit).is_err());
    }
    let mut changed = store::run(&conn, &first.run_id).unwrap();
    changed.bdf_files = vec!["replacement.bdf".into()];
    store::save_run(&conn, &changed).unwrap();
    assert_eq!(
        session_index::snapshot(&conn, OWNER, "001", 1).unwrap()[0].analysis["status"],
        "stale"
    );
}

#[test]
#[ignore = "requires local offline MNE"]
fn two_sessions_all_emotions_and_one_retest() {
    let f = TestRun::new();
    for session in [1, 2] {
        for emotion in ["anxiety", "depression", "fear"] {
            for method in ["baseline", "video", "music"] {
                let run = add(&f, session, emotion, method);
                let res = process(&f, &run, mne::analyze);
                assert_eq!(res["analysis"]["epochCount"], 3, "{res}");
            }
        }
        if session == 1 {
            let repeat = add(&f, 1, "anxiety", "music");
            process(&f, &repeat, mne::analyze);
        }
    }
    for (session, n) in [(1, 10), (2, 9)] {
        let report = session_index::export(&f.db, &f.desktop.0, OWNER, "001", session).unwrap();
        let dir = Path::new(report["path"].as_str().unwrap());
        let qc = fs::read_to_string(dir.join("quality_control.csv")).unwrap();
        assert_eq!(report["included"], n, "{report} {qc}");
        assert_eq!(report["total"], n);
        assert_eq!(report["completeEmotions"], 3);
        assert_eq!(report["windows"], n * 3);
        assert_eq!(
            fs::read_to_string(dir.join("repeated_measures.csv"))
                .unwrap()
                .lines()
                .count(),
            n + 1
        );
        assert_eq!(
            fs::read_to_string(dir.join("eeg_windows_index.tsv"))
                .unwrap()
                .lines()
                .count(),
            n * 3 + 1
        );
        assert!(dir.join("index.html").is_file());
        let again = session_index::export(&f.db, &f.desktop.0, OWNER, "001", session).unwrap();
        assert!(again["path"].as_str().unwrap().ends_with("summary-rev-02"));
    }
}
