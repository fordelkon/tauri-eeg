use super::*;
use crate::experiment::{bdf_tests::Fixture, records::save_measurement, write_export};

#[path = "series_tests.rs"]
mod series_tests;

fn input() -> StartInput {
    StartInput {
        session: Some(1),
        hardware_test: false,
        user_id: "operator".into(),
        subject_id: "subject".into(),
        kind: "effect_evaluation".into(),
        emotion: Some("anxiety".into()),
        condition: Some("regulation".into()),
        method: Some("music".into()),
        duration_minutes: Some(5.0),
        mode: "formal".into(),
        external_recording_confirmed: true,
        expected_recording_name: Some("C:/experiment/round1.bdf".into()),
        materials: Some(json!({
            "protocol":"effect_sequence_v2", "seriesId":"series-A", "round":1, "rounds":2,
            "induction":[{"mediaId":"a","path":"C:/media/a.mp4"},{"mediaId":"b","path":"C:/media/b.mp4"}],
            "regulation":[{"mediaId":"c","path":"C:/media/c.wav"},{"mediaId":"d","path":"C:/media/d.wav"}]
        })),
    }
}

fn start(s: &Service, input: StartInput) -> Result<Run, String> {
    s.call(Box::new(move |w| {
        if input.mode == "formal" {
            w.start_formal_for_test(input)
        } else {
            w.start(input)
        }
    }))
}

fn emit(s: &Service, run: &Run, name: &str, phase: &str, id: &str) -> Result<Event, String> {
    let details = phase.split_once(':').map(|(stage, n)| {
        let index: usize = n.parse().unwrap();
        let plan = run.input.materials.as_ref().unwrap();
        let regulation = stage == "condition";
        let key = if regulation {
            "regulation"
        } else {
            "induction"
        };
        let slot = regulation.then(|| {
            run.input.duration_minutes.unwrap() * 60000.0
                / plan[key].as_array().unwrap().len() as f64
        });
        if name.ends_with("_start") {
            json!({"index":index,"slotMs":slot,"path":plan[key][index]["path"]})
        } else {
            json!({"index":index,"slotMs":slot,"elapsedMs":slot.unwrap_or(50000.),"skipped":false})
        }
    });
    emit_details(s, run, name, phase, id, details)
}

fn emit_details(
    s: &Service,
    run: &Run,
    name: &str,
    phase: &str,
    id: &str,
    details: Option<Value>,
) -> Result<Event, String> {
    let event = EventInput {
        run_id: run.run_id.clone(),
        event_id: format!("{}:{phase}:{name}", run.run_id),
        event: name.into(),
        phase_instance_id: format!("{}:{phase}", run.run_id),
        media_id: (!id.is_empty()).then(|| id.into()),
        trial_id: None,
        source: None,
        software_time_ms: None,
        details,
    };
    s.call(Box::new(move |w| w.emit(event)))
}

fn finish(s: &Service, run: &Run, abort: bool) -> Result<Run, String> {
    let id = run.run_id.clone();
    s.call(Box::new(move |w| {
        w.finish(id, abort.then(|| "stop".into()))
    }))
}

fn scale(db: &Mutex<Connection>, s: &Service, run: &Run, phase: &str, skipped: bool) {
    let stage = match phase {
        "pre_induction" => "pre_induction_scale",
        "baseline" => "pre_scale",
        _ => "post_scale",
    };
    let submit = format!("{stage}_submit");
    emit(s, run, &format!("{stage}_start"), stage, "").unwrap();
    assert!(emit(s, run, &submit, stage, "").is_err());
    let mut rating = rating_input(run, phase, 3);
    rating.condition = run.input.condition.clone();
    if skipped {
        assert!(save_measurement(&db.lock().unwrap(), &rating).is_err());
    }
    rating.regulation_skipped = skipped;
    save_measurement(&db.lock().unwrap(), &rating).unwrap();
    emit(s, run, &submit, stage, "").unwrap();
}

#[test]
fn malformed_v2_never_saves_a_run_or_starts_recording() {
    let (db, s) = database();
    for (key, value) in [
        ("protocol", json!("unknown")),
        ("seriesId", json!(" ")),
        ("round", json!(0)),
        ("round", json!(3)),
        ("rounds", json!(7)),
        ("rounds", json!(1.5)),
        ("induction", json!([])),
        ("regulation", json!(null)),
        ("regulation", json!([])),
        ("induction", json!([{"mediaId":"a","path":"../a.mp4"}])),
        ("induction", json!([{"mediaId":" ","path":"C:/a.mp4"}])),
        (
            "induction",
            json!([{"mediaId":"a","path":"C:/a.mp4"},{"mediaId":"a","path":"C:/b.mp4"}]),
        ),
        (
            "regulation",
            json!([{"mediaId":"a","path":"C:/a.wav"},{"mediaId":"b","path":"c:\\A.wav"}]),
        ),
    ] {
        let mut request = input();
        request.materials.as_mut().unwrap()[key] = value;
        assert!(start(&s, request).is_err(), "{key}");
    }
    for (group, size) in [("induction", 4), ("regulation", 13)] {
        let mut request = input();
        request.materials.as_mut().unwrap()[group] = Value::Array(
            (0..size)
                .map(|n| json!({"mediaId":n.to_string(),"path":format!("C:/{n}.mp4")}))
                .collect(),
        );
        assert!(start(&s, request).is_err());
    }
    for key in [
        "protocol",
        "seriesId",
        "round",
        "rounds",
        "induction",
        "regulation",
    ] {
        let mut request = input();
        request
            .materials
            .as_mut()
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove(key);
        assert!(start(&s, request).is_err());
    }
    let mut request = input();
    request.kind = "personal_calibration".into();
    assert!(start(&s, request).is_err());
    let mut request = input();
    request.condition = Some("natural_recovery".into());
    assert!(start(&s, request).is_err());
    let mut request = input();
    request.expected_recording_name = None;
    assert!(start(&s, request).is_err());
    let mut request = input();
    request.materials.as_mut().unwrap()["regulation"][0]["path"] = json!("C:/media/a.mp4");
    assert!(start(&s, request).is_err());
    for duration in [None, Some(0.5), Some(1.5)] {
        let mut request = input();
        request.duration_minutes = duration;
        assert!(start(&s, request).is_err());
    }
    assert!(crate::experiment::records::list(&db.lock().unwrap(), None)
        .unwrap()
        .is_empty());
}

#[test]
fn thirty_seconds_is_exclusive_to_single_music_regulation() {
    let (_, service) = database();
    for (condition, method, minutes) in [
        ("regulation", "video", 0.5),
        ("natural_recovery", "music", 0.5),
        ("regulation", "music", 0.25),
    ] {
        let mut request = input();
        request.materials = Some(json!([]));
        request.condition = Some(condition.into());
        request.method = Some(method.into());
        request.duration_minutes = Some(minutes);
        assert!(start(&service, request).is_err());
    }
    let mut request = input();
    request.materials = Some(json!([{"phase":"induction","mediaId":"a","path":"C:/media/a.mp4"}]));
    request.duration_minutes = Some(0.5);
    let run = start(&service, request).unwrap();
    assert_eq!(run.protocol_version, "external_bdf_v1");
}

#[test]
fn ordered_media_boundaries_preserve_run_and_round_identity() {
    for (method, code) in [("music", 31), ("video", 41), ("natural", 51)] {
        let (db, s) = database();
        crate::bdf_destination::init(&db.lock().unwrap()).unwrap();
        let mut request = input();
        if method == "natural" {
            request.condition = Some("natural_recovery".into());
            request.materials.as_mut().unwrap()["regulation"] = json!([]);
        } else {
            request.method = Some(method.into());
        }
        let run = start(&s, request.clone()).unwrap();
        assert_eq!(run.protocol_version, "effect_sequence_v2");
        assert_eq!(run.event_mapping_version, "biosemi_events_v1");
        let mark = |name: &str, phase: &str, id: &str| emit(&s, &run, name, phase, id);
        assert!(mark("anxiety_video_start", "induction:0", "a").is_err());
        scale(&db, &s, &run, "pre_induction", false);
        assert!(mark("anxiety_video_start", "induction:1", "b").is_err());
        assert!(mark("anxiety_video_start", "induction:0", "b").is_err());
        assert!(mark("fear_video_start", "induction:0", "a").is_err());
        assert!(emit_details(&s, &run, "anxiety_video_start", "induction:0", "a", None).is_err());
        for (phase, id) in [("induction:0", "a"), ("induction:1", "b")] {
            assert!(mark("pre_scale_start", "pre_scale", "").is_err());
            let first = mark("anxiety_video_start", phase, id).unwrap();
            assert_eq!(
                mark("anxiety_video_start", phase, id).unwrap().sequence,
                first.sequence
            );
            assert!(mark("trial_skip", phase, id).is_err());
            assert!(mark("induction_video_end", phase, "wrong").is_err());
            mark("induction_video_end", phase, id).unwrap();
        }
        scale(&db, &s, &run, "baseline", false);
        let mut codes = vec![60, 2, 10, 2, 10, 70, 71];
        if method == "natural" {
            mark("natural_recovery_start", "condition", "").unwrap();
            mark("natural_recovery_end", "condition", "").unwrap();
            codes.extend([51, 52]);
        } else {
            for (i, (phase, id)) in [("condition:0", "c"), ("condition:1", "d")]
                .into_iter()
                .enumerate()
            {
                assert!(mark("post_scale_start", "post_scale", "").is_err());
                let onset = format!("{method}_regulation_start");
                let end = format!("{method}_regulation_end");
                let path = format!("C:/media/{id}.wav");
                for bad in [
                    json!({"path":"C:/wrong","index":i,"slotMs":150000}),
                    json!({"index":21,"path":path,"slotMs":150000}),
                    json!({"slotMs":125000,"path":path,"index":i}),
                ] {
                    assert!(emit_details(&s, &run, &onset, phase, id, Some(bad)).is_err());
                }
                emit_details(
                    &s,
                    &run,
                    &onset,
                    phase,
                    id,
                    Some(json!({"index":i,"path":path,"slotMs":150000.00001})),
                )
                .unwrap();
                assert!(mark(&format!("{method}_regulation_end"), phase, "").is_err());
                assert!(emit_details(
                    &s,
                    &run,
                    &end,
                    phase,
                    id,
                    Some(json!({"index":i,"elapsedMs":149999,"skipped":false,"slotMs":150000}))
                )
                .is_err());
                assert!(emit_details(
                    &s,
                    &run,
                    &end,
                    phase,
                    id,
                    Some(json!({"index":i,"skipped":true,"elapsedMs":150001,"slotMs":150000}))
                )
                .is_err());
                emit_details(
                    &s,
                    &run,
                    &end,
                    phase,
                    id,
                    Some(
                        json!({"index":i,"elapsedMs":150001,"slotMs":150000,"skipped":false,
                        "media":{"heldMs":12.5}}),
                    ),
                )
                .unwrap();
                codes.extend([code, code + 1]);
            }
        }
        assert!(finish(&s, &run, false).is_err());
        scale(&db, &s, &run, "post", false);
        finish(&s, &run, false).unwrap();
        codes.extend([72, 73, 61]);
        let f = Fixture::new();
        let path = f.recording(&codes);
        associate(&s, &run.run_id, vec![path.to_str().unwrap()]).unwrap();
        let data = detail(&s, &run.run_id);
        let audit = write_export(&f.0.join("ok"), data.clone()).unwrap();
        assert_eq!(audit["bdfAudit"]["matched"], true, "{audit}");
        for (table, column, b, c) in [
            ("bdf_events.tsv", "low_gap_samples", "4", "4"),
            ("bdf_windows.tsv", "held_ms", "n/a", "12.5"),
        ] {
            let contents = f.read(&format!("ok/{table}"));
            assert!(contents
                .lines()
                .next()
                .unwrap()
                .ends_with(&format!("\tseries_id\tround\tsegment_index\t{column}")));
            assert!(contents
                .lines()
                .any(|l| l.contains("\tb\t") && l.ends_with(&format!("\tseries-A\t1\t1\t{b}"))));
            if method != "natural" {
                assert!(
                    contents
                        .lines()
                        .any(|l| l.contains("\tc\t")
                            && l.ends_with(&format!("\tseries-A\t1\t0\t{c}")))
                );
            }
        }
        for key in [
            "mediaId",
            "phaseInstanceId",
            "details",
            "sequence",
            "runId",
            "event",
            "code",
            "result",
        ] {
            let mut bad = data.clone();
            bad["events"][5][key] = json!("wrong");
            let result = write_export(&f.0.join(key), bad).unwrap();
            assert_eq!(result["bdfAudit"]["matched"], false, "{key}");
            assert!(!f.0.join(key).join("bdf_windows.tsv").exists());
        }
        for key in ["version", "plan", "t0", "scales"] {
            let mut bad = data.clone();
            match key {
                "version" => bad["run"]["protocolVersion"] = json!("external_bdf_v1"),
                "plan" => bad["run"]["materials"]["induction"][0]["mediaId"] = json!("other"),
                "t0" => {
                    bad["events"].as_array_mut().unwrap().remove(1);
                }
                _ => bad["scales"] = json!([]),
            }
            let result = write_export(&f.0.join(key), bad).unwrap();
            assert_eq!(result["bdfAudit"]["matched"], false, "{key}");
        }
        let mut wrong = codes.clone();
        wrong[3] = 5;
        f.recording(&wrong);
        assert_eq!(
            write_export(&f.0.join("mismatch"), data).unwrap()["bdfAudit"]["matched"],
            false
        );
        request.materials.as_mut().unwrap()["round"] = json!(2);
        assert!(start(&s, request.clone()).is_err());
        request.expected_recording_name = Some("C:/experiment/round2.bdf".into());
        request.materials.as_mut().unwrap()["round"] = json!(1);
        assert!(start(&s, request.clone()).is_err());
        request.materials.as_mut().unwrap()["round"] = json!(2);
        let next = start(&s, request).unwrap();
        assert_ne!(run.run_id, next.run_id);
        finish(&s, &next, true).unwrap();
    }
}

#[test]
fn playback_failure_allows_only_abort_and_does_not_repeat_markers() {
    let (db, s) = database();
    let run = start(&s, input()).unwrap();
    scale(&db, &s, &run, "pre_induction", false);
    emit(&s, &run, "anxiety_video_start", "induction:0", "a").unwrap();
    assert!(emit_details(
        &s,
        &run,
        "playback_error",
        "playback_error",
        "a",
        Some(json!({"phase":"induction","index":1}))
    )
    .is_err());
    emit_details(
        &s,
        &run,
        "playback_error",
        "playback_error",
        "a",
        Some(json!({"phase":"induction","index":0})),
    )
    .unwrap();
    assert!(emit(&s, &run, "induction_video_end", "induction:0", "a").is_err());
    assert!(finish(&s, &run, false).is_err());
    finish(&s, &run, true).unwrap();
    let codes: Vec<_> = detail(&s, &run.run_id)["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["code"].as_u64())
        .collect();
    assert_eq!(codes, [60, 2, 90, 91]);
}

#[cfg(dev)]
#[path = "sequence_rehearsal_tests.rs"]
mod rehearsal;

#[test]
fn max_round_supports_three_inductions_and_twelve_tracks_even_with_same_ids_across_phases() {
    let (db, s) = database();
    let mut request = input();
    request.emotion = Some("anxiety".into());
    let plan = request.materials.as_mut().unwrap();
    plan["round"] = json!(6);
    plan["rounds"] = json!(6);
    for (group, size) in [("induction", 3), ("regulation", 12)] {
        plan[group] = Value::Array(
            (0..size)
                .map(|i| json!({"mediaId":i.to_string(),"path":format!("C:/{group}/{i}")}))
                .collect(),
        );
    }
    let run = start(&s, request).unwrap();
    scale(&db, &s, &run, "pre_induction", false);
    for i in 0..3 {
        for boundary in ["anxiety_video_start", "induction_video_end"] {
            emit(
                &s,
                &run,
                boundary,
                &format!("induction:{i}"),
                &i.to_string(),
            )
            .unwrap();
        }
    }
    scale(&db, &s, &run, "baseline", false);
    for i in 0..12 {
        for boundary in ["music_regulation_start", "music_regulation_end"] {
            emit(
                &s,
                &run,
                boundary,
                &format!("condition:{i}"),
                &i.to_string(),
            )
            .unwrap();
        }
    }
    scale(&db, &s, &run, "post", false);
    finish(&s, &run, false).unwrap();
    assert_eq!(
        detail(&s, &run.run_id)["events"].as_array().unwrap().len(),
        38
    );
}
