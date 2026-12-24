use super::*;
use crate::{
    db::AppDb,
    effect_reports::{export_report, ExportEffectReportResult},
};
use std::path::Path;

fn run_round(db: &Mutex<Connection>, s: &Service, round: u8) -> Run {
    run_rating_round(db, s, round, scale_records::DEQ_SCALE_ID)
}

fn run_rating_round(db: &Mutex<Connection>, s: &Service, round: u8, scale_id: &str) -> Run {
    let mut request = input();
    let target = scale_id != scale_records::DEQ_SCALE_ID;
    if target {
        request.emotion = Some("depression".into());
    }
    request.subject_id = "=formula,subject".into();
    request.expected_recording_name = Some(format!("C:/round{round}.bdf"));
    let plan = request.materials.as_mut().unwrap();
    plan["round"] = json!(round);
    plan["rounds"] = json!(3);
    let run = start(s, request).unwrap();
    let submit = |stage: &str, phase: &str, score: u64| {
        emit(s, &run, &format!("{stage}_start"), stage, "").unwrap();
        let mut rating = match scale_id {
            scale_records::PROBE_SCALE_ID => probe_tests::probe_rating(&run, phase, score),
            scale_records::DEQ_TARGET_SCALE_ID => target_rating(&run, phase, score),
            _ => rating_input(&run, phase, score),
        };
        rating.subject_id = Some(run.input.subject_id.clone());
        save_measurement(&db.lock().unwrap(), &rating).unwrap();
        emit(s, &run, &format!("{stage}_submit"), stage, "").unwrap();
    };
    submit("pre_induction_scale", "pre_induction", round.into());
    for (phase, id) in [("induction:0", "a"), ("induction:1", "b")] {
        let onset = if target {
            "depression_video_start"
        } else {
            "anxiety_video_start"
        };
        emit(s, &run, onset, phase, id).unwrap();
        emit(s, &run, "induction_video_end", phase, id).unwrap();
    }
    submit("pre_scale", "baseline", 6);
    for (phase, id) in [("condition:0", "c"), ("condition:1", "d")] {
        emit(s, &run, "music_regulation_start", phase, id).unwrap();
        emit(s, &run, "music_regulation_end", phase, id).unwrap();
    }
    submit("post_scale", "post", 2);
    finish(s, &run, false).unwrap()
}

#[test]
fn target_series_and_batch_keep_sadness_in_its_own_columns() {
    for scale_id in ["effect_emotion_probe_zh_v1", "deq_zh_target_4_v1"] {
        verify_target_report(scale_id);
    }
}

fn verify_target_report(scale_id: &str) {
    let (db, service) = database();
    let run = run_rating_round(&db, &service, 1, scale_id);
    let data = detail(&service, &run.run_id);
    crate::experiment::effect_sequence::audit(&data).unwrap();
    let mut mixed = data.clone();
    mixed["scales"][1]["record"]["scaleId"] = json!("deq_zh_state_12_v1");
    assert!(crate::experiment::effect_sequence::audit(&mixed).is_err());
    let conn = db.lock().unwrap();
    let (csv, count) =
        crate::experiment::report::series_csv(&conn, "operator", &run.run_id).unwrap();
    assert_eq!(count, 1);
    let row = csv.lines().nth(1).unwrap();
    assert!(
        row.ends_with(&format!(",2,2,{scale_id},,,,,,1,6,2,5,-4,,,,,")),
        "{row}"
    );
    let records = scale_records::completed_effect_records(&conn, "operator").unwrap();
    let history = scale_records::build_effect_history(&records);
    assert_eq!(history[0].emotion_changes[0].dimension, "sadness");
    let batch = scale_records::build_batch_effect_report_csv(&history);
    assert!(batch.ends_with(&format!(",{scale_id},,,5,-4,,")), "{batch}");
}

fn export(
    db: &Arc<Mutex<Connection>>,
    user: &str,
    id: &str,
    path: &Path,
) -> Result<ExportEffectReportResult, String> {
    let input =
        serde_json::from_value(json!({"kind":"series","userId":user,"runId":id,"path":path}))
            .unwrap();
    export_report(&AppDb { conn: db.clone() }, input)
}

#[test]
fn series_csv_keeps_each_full_formal_round_in_numeric_order() {
    let (db, s) = database();
    let f = Fixture::new();
    let second = run_round(&db, &s, 2);
    let first = run_round(&db, &s, 1);
    let path = f.0.join("summary.csv");
    let result = export(&db, "operator", &second.run_id, &path).unwrap();
    let csv = f.read("summary.csv");
    assert_eq!(result.bytes, csv.len() as u64);
    assert_eq!(serde_json::to_value(result).unwrap()["exportedRounds"], 2);
    let lines: Vec<_> = csv.lines().collect();
    assert_eq!(lines.len(), 3);
    assert!(lines[0].starts_with("\u{feff}series_id,round,rounds,run_id,subject_id,session,emotion,condition,method,duration_minutes,induction_count,regulation_count"));
    for dimension in ["anxiety", "sadness", "fear"] {
        assert!(lines[0].contains(&format!("{dimension}_t0,{dimension}_t1,{dimension}_t2,{dimension}_induction_change,{dimension}_condition_change")));
    }
    assert!(lines[1].starts_with(&format!(
        "series-A,1,3,{},\"'=formula,subject\",ses-01,anxiety,regulation,music,5,2,2,",
        first.run_id
    )));
    assert!(lines[2].starts_with(&format!("series-A,2,3,{},", second.run_id)));
    assert!(lines[1].ends_with(&",1,6,2,5,-4".repeat(3)));
    assert!(lines[2].ends_with(&",2,6,2,4,-4".repeat(3)));
    let third = run_round(&db, &s, 3);
    for (i, change) in [
        "other-user",
        "subject",
        "series",
        "rehearsal",
        "aborted",
        "v1",
        "incomplete",
    ]
    .iter()
    .enumerate()
    {
        let mut row = third.clone();
        match *change {
            "other-user" => row.input.user_id = "other".into(),
            "subject" => row.input.subject_id = "other".into(),
            "series" => row.input.materials.as_mut().unwrap()["seriesId"] = json!("else"),
            "rehearsal" => row.input.mode = "rehearsal".into(),
            "aborted" => row.status = "aborted".into(),
            "v1" => row.protocol_version = "external_bdf_v1".into(),
            _ => {
                db.lock()
                    .unwrap()
                    .execute(
                        "DELETE FROM experiment_scales WHERE run_id=?1 AND measurement_time='post'",
                        [&row.run_id],
                    )
                    .unwrap();
            }
        }
        store::save_run(&db.lock().unwrap(), &row).unwrap();
        if *change == "series" {
            let other = export(&db, "operator", &row.run_id, &f.0.join("other.csv")).unwrap();
            assert_eq!(other.exported_rounds, Some(1));
            assert!(f.read("other.csv").contains(&row.run_id));
        } else {
            assert!(
                export(&db, "operator", &row.run_id, &f.0.join("invalid.csv")).is_err(),
                "{change}"
            );
            assert!(!f.0.join("invalid.csv").exists());
        }
        let subset = format!("subset{i}.CSV");
        export(&db, "operator", &first.run_id, &f.0.join(&subset)).unwrap();
        assert_eq!(f.read(&subset), csv, "{change}");
    }
}

#[test]
fn series_report_refuses_foreign_accounts_and_never_overwrites_an_existing_file() {
    let (db, s) = database();
    let f = Fixture::new();
    let run = run_round(&db, &s, 1);
    for user in ["other", ""] {
        assert!(export(&db, user, &run.run_id, &f.0.join("wrong.csv")).is_err());
    }
    assert!(!f.0.join("wrong.csv").exists());
    for name in [
        "data.bdf",
        "data.BDF",
        "report.json",
        "report",
        "../report.csv",
        "recording.bdf:stream.csv",
    ] {
        assert!(
            export(&db, "operator", &run.run_id, &f.0.join(name)).is_err(),
            "{name}"
        );
    }
    let path = f.0.join("keep.csv");
    std::fs::write(&path, "already saved").unwrap();
    assert!(export(&db, "operator", &run.run_id, &path).is_err());
    assert_eq!(f.read("keep.csv"), "already saved");
}

#[test]
fn old_exports_do_not_introduce_an_exported_round_count() {
    let (db, s) = database();
    let f = Fixture::new();
    let run = run_round(&db, &s, 1);
    let link = |phase: &str| {
        crate::experiment::records::phase_record_id(&db.lock().unwrap(), &run.run_id, phase)
            .unwrap()
            .unwrap()
    };
    for (name, req) in [
        (
            "single.json",
            json!({"kind":"single","userId":"operator","baselineRecordId":link("baseline"),"postRecordId":link("post"),"path":f.0.join("single.json")}),
        ),
        (
            "batch.csv",
            json!({"kind":"batch","userId":"operator","path":f.0.join("batch.csv")}),
        ),
    ] {
        let result = export_report(
            &AppDb { conn: db.clone() },
            serde_json::from_value(req).unwrap(),
        )
        .unwrap();
        let value = serde_json::to_value(result).unwrap();
        assert!(value.get("exportedRounds").is_none());
        assert_eq!(value["bytes"], f.read(name).len());
    }
}

#[test]
fn hardware_tests_are_isolated_from_statistics_but_exportable_by_id() {
    let (db, s) = database();
    let live = run_round(&db, &s, 1);
    let mut test = run_round(&db, &s, 2);
    test.input.hardware_test = true;
    let conn = db.lock().unwrap();
    store::save_run(&conn, &test).unwrap();
    // A pre-upgrade run has no hardwareTest field.
    conn.execute(
        "UPDATE experiment_runs SET data=json_remove(data,'$.hardwareTest') WHERE run_id=?1",
        [&live.run_id],
    )
    .unwrap();
    let history = scale_records::build_effect_history(
        &scale_records::completed_effect_records(&conn, "operator").unwrap(),
    );
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].experiment_run_id, live.run_id);
    let report = |options| {
        crate::effect_reports::build_report_content(&conn, serde_json::from_value(options).unwrap())
            .unwrap()
    };
    let batch = report(json!({"kind":"batch","userId":"operator","path":"unused"}));
    assert!(batch.contains(&live.run_id));
    assert!(!batch.contains(&test.run_id));
    for (included, excluded) in [(&live, &test), (&test, &live)] {
        let (series, count) =
            crate::experiment::report::series_csv(&conn, "operator", &included.run_id).unwrap();
        assert_eq!(count, 1);
        assert!(series.contains(&included.run_id));
        assert!(!series.contains(&excluded.run_id));
        if included.input.hardware_test {
            assert!(series.lines().next().unwrap().ends_with(",hardware_test"));
            assert!(series.lines().nth(1).unwrap().ends_with(",true"));
        }
    }
    let link = |phase: &str| {
        crate::experiment::records::phase_record_id(&conn, &test.run_id, phase)
            .unwrap()
            .unwrap()
    };
    let single = |format: &str| {
        report(json!({
            "kind":"single","userId":"operator","format":format,"path":"unused",
            "baselineRecordId":link("baseline"),"postRecordId":link("post"),
            "hardwareTest":false
        }))
    };
    let parsed: serde_json::Value = serde_json::from_str(&single("json")).unwrap();
    assert_eq!(parsed["hardwareTest"], true);
    assert_eq!(parsed["method"], "music");
    assert_eq!(parsed["session"], 1);
    assert_eq!(parsed["runId"], test.run_id);
    let csv = single("csv");
    assert!(csv.contains(&format!(",ses-01,{},", test.run_id)));
    assert!(csv.lines().next().unwrap().ends_with(",hardware_test"));
    assert!(csv.lines().skip(1).all(|line| line.ends_with(",true")));
    let detail = crate::experiment::records::detail(&conn, &test.run_id).unwrap();
    assert_eq!(detail["run"]["hardwareTest"], true);
    assert_eq!(detail["scales"].as_array().unwrap().len(), 3);
}

#[test]
fn batch_preserves_every_session_and_retest_while_series_excludes_other_visits() {
    let (db, s) = database();
    let old = run_round(&db, &s, 1);
    let mut video = run_round(&db, &s, 2);
    let mut music = run_round(&db, &s, 3);
    let conn = db.lock().unwrap();
    // All three music measurements are valid, including a repeat in session 1.
    music.input.session = Some(2);
    store::save_run(&conn, &music).unwrap();
    let report = |options| {
        crate::effect_reports::build_report_content(&conn, serde_json::from_value(options).unwrap())
    };
    let batch = report(json!({"kind":"batch","userId":"operator","path":"unused"})).unwrap();
    assert_eq!(batch.lines().count(), 4);
    assert!(batch
        .lines()
        .next()
        .unwrap()
        .contains("subject_id,session,"));
    for (id, session) in [(&old.run_id, 1), (&video.run_id, 1), (&music.run_id, 2)] {
        let row = batch.lines().find(|line| line.contains(id)).unwrap();
        assert!(row.contains(&format!(",ses-{session:02},anxiety,regulation,")));
        assert!(row.contains(",music,"));
    }
    let (series, count) =
        crate::experiment::report::series_csv(&conn, "operator", &music.run_id).unwrap();
    assert_eq!(count, 1);
    assert!(series.contains(",ses-02,anxiety,regulation,music,"));
    assert!(!series.contains(&old.run_id));
    let other = report(json!({"kind":"batch","userId":"other","path":"unused"})).unwrap();
    assert_eq!(other.lines().count(), 1);
    assert!(report(json!({"kind":"batch","path":"unused"})).is_err());
    let link = |phase| {
        crate::experiment::records::phase_record_id(&conn, &music.run_id, phase)
            .unwrap()
            .unwrap()
    };
    assert!(report(json!({
        "kind":"single","userId":"other","path":"unused",
        "baselineRecordId":link("baseline"),"postRecordId":link("post")
    }))
    .is_err());
    assert!(scale_records::completed_effect_records(&conn, "other")
        .unwrap()
        .is_empty());
    assert!(scale_records::completed_effect_records(&conn, "").is_err());
    video.input.method = Some("video".into());
    store::save_run(&conn, &video).unwrap();
    let ratings = scale_records::completed_effect_records(&conn, "operator").unwrap();
    let history = scale_records::build_effect_history(&ratings);
    assert_eq!(history.len(), 3);
    let mut baseline = ratings[0].record.clone();
    baseline.condition = Some("natural_recovery".into());
    let linked = scale_records::LinkedMeasurement::new(
        baseline,
        old.run_id.clone(),
        Some(1),
        Some("music".into()),
        false,
    );
    assert_eq!(linked.method, None);
    let unknown = scale_records::LinkedMeasurement::new(
        ratings[0].record.clone(),
        old.run_id.clone(),
        None,
        None,
        false,
    );
    assert_eq!(unknown.method, None);
    let csv = scale_records::build_batch_effect_report_csv(&history);
    assert!(csv.lines().next().unwrap().contains(",method,"));
    assert!(csv.contains(&old.run_id));
    for (id, method) in [(video.run_id, "video"), (music.run_id, "music")] {
        let row = csv.lines().find(|line| line.contains(&id)).unwrap();
        assert!(row.contains(&format!(",{method},")));
    }
}

#[test]
fn batch_keeps_padded_ids_and_filters_foreign_records_in_the_same_session() {
    let (db, s) = database();
    let runs = [
        run_round(&db, &s, 1),
        run_round(&db, &s, 2),
        run_round(&db, &s, 3),
    ];
    let conn = db.lock().unwrap();
    for (run, owner, subject) in [
        (&runs[0], "operator", "sub-01"),
        (&runs[1], "operator", "sub-001"),
        (&runs[2], "other", "sub-001"),
    ] {
        conn.execute(
            "UPDATE experiment_runs SET user_id=?1, data=json_set(data, '$.userId',?1,'$.subjectId',?2)
             WHERE run_id=?3",
            rusqlite::params![owner, subject, run.run_id],
        ).unwrap();
        conn.execute(
            "UPDATE scale_records SET user_id=?1,subject_id=?2
             WHERE id IN (SELECT record_id FROM experiment_scales WHERE run_id=?3)",
            rusqlite::params![owner, subject, run.run_id],
        )
        .unwrap();
    }
    let batch = |user| {
        let req = json!({"kind":"batch","userId":user,"path":"unused"});
        crate::effect_reports::build_report_content(&conn, serde_json::from_value(req).unwrap())
            .unwrap()
    };
    let csv = batch("operator");
    assert_eq!(csv.lines().count(), 3);
    assert!(csv.contains("\nsub-001,ses-01,"));
    assert!(csv.contains("\nsub-01,ses-01,"));
    assert!(!csv.contains(&runs[2].run_id));
    let other = batch("other");
    assert_eq!(other.lines().count(), 2);
    assert!(other.contains(&runs[2].run_id));
}
