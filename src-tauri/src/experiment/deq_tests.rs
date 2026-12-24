use super::*;

#[test]
fn legacy_integer_duration_column_keeps_whole_and_half_minutes() {
    let (db, _, run) = setup();
    let conn = db.lock().unwrap();
    conn.execute_batch(
        "ALTER TABLE scale_records RENAME COLUMN duration_minutes TO unused_duration;
         ALTER TABLE scale_records ADD COLUMN duration_minutes INTEGER;",
    )
    .unwrap();
    let mut input = rating_input(&run, "baseline", 2);
    let old = scale_records::save_scale_record(&conn, &input).unwrap();
    scale_records::init_scale_records_schema(&conn).unwrap();
    input.duration_minutes = Some(0.5);
    let new = scale_records::save_scale_record(&conn, &input).unwrap();
    let records = scale_records::list_scale_records(&conn, None, None).unwrap();
    assert_eq!(records.len(), 2);
    assert!(records.contains(&old));
    assert!(records.contains(&new));
}

#[test]
fn rejects_measurements_outside_an_evaluation_run() {
    use crate::experiment::records::save_measurement;

    let (db, _, run) = setup();
    let conn = db.lock().unwrap();
    let mut input = rating_input(&run, "baseline", 2);
    input.experiment_run_id = None;
    assert!(save_measurement(&conn, &input).is_err());
    input.scale_id = "momentary_checkin_2_v1".into();
    assert!(save_measurement(&conn, &input).is_err());
    let count: i64 = conn
        .query_row("SELECT count(*) FROM scale_records", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn formal_pre_induction_event_is_logged_without_a_serial_device() {
    let (_, service, run) = setup();
    let event = EventInput {
        run_id: run.run_id,
        event_id: "t0-start".into(),
        event: "pre_induction_scale_start".into(),
        phase_instance_id: "t0".into(),
        trial_id: None,
        media_id: None,
        software_time_ms: None,
        source: None,
        details: None,
    };
    let logged: Event = service
        .call(Box::new(move |worker| {
            worker.lose_port_for_test();
            worker.emit(event)
        }))
        .unwrap();
    assert_eq!(logged.result, "logged");
    assert!(logged.code.is_none());
    assert!(logged.write_started_at.is_none() && logged.write_finished_at.is_none());
}

#[test]
fn target_deq_requires_the_configured_four_items_and_one_measured_dimension() {
    let (_, _, mut run) = setup();
    for emotion in ["anxiety", "depression", "fear"] {
        run.input.emotion = Some(emotion.into());
        let valid = target_rating(&run, "pre_induction", 3);
        scale_records::validate_deq(&valid).unwrap();
        for invalid in [
            "missing",
            "extra",
            "mismatch",
            "score",
            "marker",
            "missing-marker",
            "time",
        ] {
            let mut rating = valid.clone();
            let items = rating.raw_answers["deq"].as_object_mut().unwrap();
            let key = items.keys().next().unwrap().clone();
            match invalid {
                "missing" => {
                    items.remove(&key);
                }
                "extra" => {
                    items.insert("other".into(), json!(3));
                }
                "mismatch" => {
                    items.remove(&key);
                    items.insert("other".into(), json!(3));
                }
                "score" => {
                    items.insert(key, json!(4));
                }
                "marker" => rating.measured_dimensions = Some(vec!["other".into()]),
                "missing-marker" => rating.measured_dimensions = None,
                _ => rating.raw_answers["timeframe"] = json!("yesterday"),
            }
            assert!(scale_records::validate_deq(&rating).is_err(), "{invalid}");
        }
    }
}

#[test]
fn deq_saves_and_exports_three_ratings_from_one_run() {
    check_music_report(5.0, false);
    check_music_report(0.5, false);
    check_music_report(0.5, true);
}

fn check_music_report(minutes: f64, target: bool) {
    let (db, service, run) = setup_music(minutes);
    let dimensions = if target { 1 } else { 3 };
    let rating = if target { target_rating } else { rating_input };
    let other = if target { rating_input } else { target_rating };
    let emit = |name: &str, phase: &str| {
        let event = EventInput {
            run_id: run.run_id.clone(),
            event_id: name.into(),
            event: name.into(),
            phase_instance_id: phase.into(),
            trial_id: None,
            media_id: Some("example".into()),
            software_time_ms: None,
            source: None,
            details: None,
        };
        service.call::<Event>(Box::new(move |w| w.emit(event)))
    };
    let save = |phase: &str, intensity: u64| {
        let input = rating(&run, phase, intensity);
        crate::experiment::records::save_measurement(&db.lock().unwrap(), &input)
    };
    assert!(emit("anxiety_video_start", "video").is_err());
    let first_event = emit("pre_induction_scale_start", "t0").unwrap();
    assert_eq!(
        (first_event.code, first_event.result.as_str()),
        (None, "logged")
    );
    assert!(first_event.write_started_at.is_none());
    assert!(emit("pre_induction_scale_submit", "t0").is_err());
    assert!(save("pre_induction", 8).is_err());
    assert!(save("baseline", 5).is_err());
    let mut skipped = rating_input(&run, "pre_induction", 2);
    skipped.regulation_skipped = true;
    assert!(crate::experiment::records::save_measurement(&db.lock().unwrap(), &skipped).is_err());
    let mut mismatched = rating_input(&run, "pre_induction", 2);
    mismatched.duration_minutes = Some(1.0);
    assert!(
        crate::experiment::records::save_measurement(&db.lock().unwrap(), &mismatched).is_err()
    );
    let first = save("pre_induction", 2).unwrap();
    assert_eq!(save("pre_induction", 2).unwrap().id, first.id);
    assert!(save("pre_induction", 3).is_err());
    emit("pre_induction_scale_submit", "t0").unwrap();
    emit("anxiety_video_start", "video").unwrap();
    emit("induction_video_end", "video").unwrap();
    emit("pre_scale_start", "t1").unwrap();
    let mixed = other(&run, "baseline", 6);
    assert!(crate::experiment::records::save_measurement(&db.lock().unwrap(), &mixed).is_err());
    let baseline = save("baseline", 6).unwrap();
    emit("pre_scale_submit", "t1").unwrap();
    emit("music_regulation_start", "condition").unwrap();
    emit("music_regulation_end", "condition").unwrap();
    emit("post_scale_start", "t2").unwrap();
    let mixed = other(&run, "post", 3);
    assert!(crate::experiment::records::save_measurement(&db.lock().unwrap(), &mixed).is_err());
    let post = save("post", 3).unwrap();
    emit("post_scale_submit", "t2").unwrap();
    let saved = detail(&service, &run.run_id);
    assert_eq!(saved["run"]["durationMinutes"], minutes);
    let scales = saved["scales"].as_array().unwrap();
    assert_eq!(scales.len(), 3);
    for link in scales {
        assert_eq!(link["record"]["durationMinutes"], minutes);
        assert_eq!(link["record"]["experimentRunId"], run.run_id);
    }
    let conn = db.lock().unwrap();
    for format in ["json", "csv"] {
        let request = serde_json::from_value(
            json!({"kind":"single","userId":"operator","format":format,"path":"unused",
            "baselineRecordId":baseline.id,"postRecordId":post.id}),
        )
        .unwrap();
        let result = crate::effect_reports::build_report_content(&conn, request).unwrap();
        if format == "json" {
            let json: Value = serde_json::from_str(&result).unwrap();
            assert_eq!(json["durationMinutes"], minutes);
            assert_eq!(json["scaleId"], first.scale_id);
            assert_eq!(json["emotionChanges"].as_array().unwrap().len(), dimensions);
            assert_eq!(json["preInductionRecordId"], first.id);
            assert_eq!(json["emotionChanges"][0]["inductionChange"], 4.0);
            assert_eq!(json["emotionChanges"][0]["conditionChange"], -3.0);
            assert!(json.get("meetsThreshold").is_none());
        } else {
            assert_eq!(result.lines().count(), dimensions + 1);
            assert!(result.contains(&first.scale_id));
            assert!(result.contains(&format!("regulation,{minutes},false,anxiety,2,6,3,4,-3,")));
        }
    }
    assert!(scale_records::completed_effect_records(&conn, "operator")
        .unwrap()
        .is_empty());
    let mut finished = run.clone();
    finished.status = "completed".into();
    finished.input.mode = "rehearsal".into();
    store::save_run(&conn, &finished).unwrap();
    assert!(scale_records::completed_effect_records(&conn, "operator")
        .unwrap()
        .is_empty());
    finished.input.mode = "formal".into();
    store::save_run(&conn, &finished).unwrap();
    let history = scale_records::build_effect_history(
        &scale_records::completed_effect_records(&conn, "operator").unwrap(),
    );
    assert_eq!(history[0].emotion_changes.len(), dimensions);
    assert_eq!(history[0].scale_id, first.scale_id);
    assert_eq!(history[0].duration_minutes, Some(minutes));
    let csv = scale_records::build_batch_effect_report_csv(&history);
    assert!(csv.contains(&format!("regulation,{minutes},false,")));
    assert!(csv.ends_with(if target {
        ",4,-3,,,,"
    } else {
        ",4,-3,4,-3,4,-3"
    }));
    scale_records::delete_scale_record(&conn, &post.id).unwrap();
    assert!(scale_records::list_scale_records(&conn, None, None)
        .unwrap()
        .is_empty());
}
