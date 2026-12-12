use super::*;
use crate::{
    db::AppDb,
    effect_reports::{export_report, ExportEffectReportResult},
};
use std::path::Path;

fn run_round(db: &Mutex<Connection>, s: &Service, round: u8) -> Run {
    let mut request = input();
    request.subject_id = "=formula,subject".into();
    request.expected_recording_name = Some(format!("C:/round{round}.bdf"));
    let plan = request.materials.as_mut().unwrap();
    plan["round"] = json!(round);
    plan["rounds"] = json!(3);
    let run = start(s, request).unwrap();
    let submit = |stage: &str, phase: &str, score: u64| {
        emit(s, &run, &format!("{stage}_start"), stage, "").unwrap();
        let mut rating = rating_input(&run, phase, score);
        rating.subject_id = Some(run.input.subject_id.clone());
        save_measurement(&db.lock().unwrap(), &rating).unwrap();
        emit(s, &run, &format!("{stage}_submit"), stage, "").unwrap();
    };
    submit("pre_induction_scale", "pre_induction", round.into());
    for (phase, id) in [("induction:0", "a"), ("induction:1", "b")] {
        emit(s, &run, "anxiety_video_start", phase, id).unwrap();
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
    assert!(lines[0].starts_with("\u{feff}series_id,round,rounds,run_id,subject_id,emotion,condition,method,duration_minutes,induction_count,regulation_count"));
    for dimension in ["anxiety", "sadness", "fear"] {
        assert!(lines[0].contains(&format!("{dimension}_t0,{dimension}_t1,{dimension}_t2,{dimension}_induction_change,{dimension}_condition_change")));
    }
    assert!(lines[1].starts_with(&format!(
        "series-A,1,3,{},\"'=formula,subject\",anxiety,regulation,music,5,2,2,",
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
            json!({"kind":"single","baselineRecordId":link("baseline"),"postRecordId":link("post"),"path":f.0.join("single.json")}),
        ),
        (
            "batch.csv",
            json!({"kind":"batch","path":f.0.join("batch.csv")}),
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
