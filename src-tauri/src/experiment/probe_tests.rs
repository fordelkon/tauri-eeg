use super::*;
use crate::experiment::records::save_measurement;

pub(super) fn probe_rating(run: &Run, phase: &str, intensity: u64) -> SaveScaleRecordInput {
    let mut input = target_rating(run, phase, intensity);
    let key = match phase {
        "pre_induction" => "beforeIntensity",
        "baseline" => "afterVideoIntensity",
        "post" => "afterConditionIntensity",
        _ => unreachable!(),
    };
    input.scale_id = "effect_emotion_probe_zh_v1".into();
    input.raw_answers = json!({"ratings":{(key):intensity},"timeframe":"now"});
    input
}

#[test]
fn validates_one_specific_probe_for_each_phase_and_target() {
    let (_, _, mut run) = setup();
    for emotion in ["anxiety", "depression", "fear"] {
        run.input.emotion = Some(emotion.into());
        for (phase, wrong_phase) in [
            ("pre_induction", "post"),
            ("baseline", "pre_induction"),
            ("post", "baseline"),
        ] {
            let valid = probe_rating(&run, phase, 2);
            scale_records::validate_measurement(&valid).unwrap();
            for error in [
                "phase", "extra", "missing", "score", "marker", "time", "range", "fraction",
            ] {
                let mut bad = valid.clone();
                match error {
                    "phase" => bad.phase = wrong_phase.into(),
                    "extra" => bad.raw_answers["ratings"]["other"] = json!(2),
                    "missing" => bad.raw_answers["ratings"] = json!({}),
                    "score" => *bad.dimension_scores.values_mut().next().unwrap() = 3.0,
                    "marker" => bad.measured_dimensions = Some(vec!["other".into()]),
                    "time" => bad.raw_answers["timeframe"] = json!("before"),
                    "range" => bad = probe_rating(&run, phase, 8),
                    _ => {
                        *bad.raw_answers["ratings"]
                            .as_object_mut()
                            .unwrap()
                            .values_mut()
                            .next()
                            .unwrap() = json!(2.5)
                    }
                }
                assert!(
                    scale_records::validate_measurement(&bad).is_err(),
                    "{error}"
                );
            }
        }
    }
}

#[test]
fn distinct_prompts_compare_raw_intensity_scores_for_the_same_target() {
    let (db, service, run) = setup_music(0.5);
    let emit = |event: &str, phase: &str| {
        let input = EventInput {
            run_id: run.run_id.clone(),
            event_id: event.into(),
            event: event.into(),
            phase_instance_id: phase.into(),
            trial_id: None,
            media_id: Some("media".into()),
            software_time_ms: None,
            source: None,
            details: None,
        };
        service
            .call::<Event>(Box::new(move |w| w.emit(input)))
            .unwrap();
    };
    let save = |phase, score| {
        let input = probe_rating(&run, phase, score);
        let conn = db.lock().unwrap();
        save_measurement(&conn, &input).unwrap()
    };
    emit("pre_induction_scale_start", "t0");
    let first = save("pre_induction", 1);
    assert_eq!(save("pre_induction", 1).id, first.id);
    emit("pre_induction_scale_submit", "t0");
    emit("anxiety_video_start", "video");
    emit("induction_video_end", "video");
    emit("pre_scale_start", "t1");
    let mixed = target_rating(&run, "baseline", 5);
    assert!(save_measurement(&db.lock().unwrap(), &mixed).is_err());
    let baseline = save("baseline", 6);
    emit("pre_scale_submit", "t1");
    emit("music_regulation_start", "condition");
    emit("music_regulation_end", "condition");
    emit("post_scale_start", "t2");
    let post = save("post", 3);
    emit("post_scale_submit", "t2");
    let id = run.run_id.clone();
    service
        .call::<Run>(Box::new(move |w| w.finish(id, None)))
        .unwrap();
    let conn = db.lock().unwrap();
    let result = scale_records::effect_scores(&first, &baseline, &post).unwrap();
    let view = serde_json::to_value(&result).unwrap();
    assert_eq!(view["scaleId"], "effect_emotion_probe_zh_v1");
    assert_eq!(view["emotionChanges"].as_array().unwrap().len(), 1);
    assert_eq!(view["emotionChanges"][0]["inductionChange"], 5.0);
    assert_eq!(view["emotionChanges"][0]["conditionChange"], -3.0);
    let records = scale_records::completed_effect_records(&conn, "operator").unwrap();
    let history = scale_records::build_effect_history(&records);
    assert_eq!(history[0].scale_id, "effect_emotion_probe_zh_v1");
    assert_eq!(history[0].emotion_changes, result.emotion_changes);
    for (kind, format) in [("single", "json"), ("single", "csv"), ("batch", "csv")] {
        let request = serde_json::from_value(
            json!({"kind":kind,"userId":"operator","format":format,"path":"unused",
            "baselineRecordId":baseline.id,"postRecordId":post.id}),
        )
        .unwrap();
        let text = crate::effect_reports::build_report_content(&conn, request).unwrap();
        if format == "json" {
            let report: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(report["scaleId"], view["scaleId"]);
            assert_eq!(
                report["preInductionRawAnswers"]["ratings"],
                json!({"beforeIntensity":1})
            );
            assert_eq!(
                report["baselineRawAnswers"]["ratings"],
                json!({"afterVideoIntensity":6})
            );
            assert_eq!(
                report["postRawAnswers"]["ratings"],
                json!({"afterConditionIntensity":3})
            );
            assert_eq!(report["emotionChanges"], view["emotionChanges"]);
        } else {
            assert!(text.contains("scale_id"));
            assert!(text.contains(",5,-3,"));
            assert!(text.contains("effect_emotion_probe_zh_v1"));
            assert_eq!(text.lines().count(), 2);
        }
    }
    scale_records::delete_scale_record(&conn, &post.id).unwrap();
    assert!(scale_records::list_scale_records(&conn, None, None)
        .unwrap()
        .is_empty());
}
