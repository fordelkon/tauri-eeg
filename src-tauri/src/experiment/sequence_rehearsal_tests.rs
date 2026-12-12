use super::*;

#[test]
fn rehearsal_allows_one_skip_per_active_segment_and_condition_skip_requires_abort() {
    let (db, s) = database();
    let mut request = input();
    request.mode = "rehearsal".into();
    request.expected_recording_name = None;
    request.external_recording_confirmed = false;
    let run = start(&s, request).unwrap();
    let mark = |name: &str, phase: &str, id: &str| emit(&s, &run, name, phase, id);
    scale(&db, &s, &run, "pre_induction", false);
    assert!(mark("trial_skip", "induction:0", "a").is_err());
    for (phase, id) in [("induction:0", "a"), ("induction:1", "b")] {
        mark("anxiety_video_start", phase, id).unwrap();
        assert!(mark("trial_skip", phase, "wrong").is_err());
        mark("trial_skip", phase, id).unwrap();
        emit_details(&s,&run,"induction_video_end",phase,id,Some(json!({"index":if id=="a"{0}else{1},"skipped":true,"elapsedMs":120.5,"slotMs":null}))).unwrap();
    }
    scale(&db, &s, &run, "baseline", false);
    for (phase, id) in [("condition:0", "c"), ("condition:1", "d")] {
        mark("music_regulation_start", phase, id).unwrap();
        mark("trial_skip", phase, id).unwrap();
        emit_details(&s,&run,"music_regulation_end",phase,id,Some(json!({"index":if id=="c"{0}else{1},"skipped":true,"elapsedMs":101.5,"slotMs":150000}))).unwrap();
    }
    scale(&db, &s, &run, "post", true);
    assert!(finish(&s, &run, false).is_err());
    assert_eq!(finish(&s, &run, true).unwrap().status, "aborted");
    let data = detail(&s, &run.run_id);
    assert!(data["events"]
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["result"] == "rehearsal" || e["result"] == "logged"));
    assert_eq!(
        data["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["code"] == 92)
            .count(),
        4
    );
}

#[test]
fn natural_recovery_has_one_pair_and_a_skipped_rehearsal_can_continue_to_the_next_round() {
    let (db, s) = database();
    let mut request = input();
    request.mode = "rehearsal".into();
    request.condition = Some("natural_recovery".into());
    request.materials.as_mut().unwrap()["regulation"] = json!([]);
    request.materials.as_mut().unwrap()["induction"] = json!([{"mediaId":"a","path":"C:/a.mp4"}]);
    let run = start(&s, request.clone()).unwrap();
    let mark = |name: &str, phase: &str, id: &str| emit(&s, &run, name, phase, id);
    scale(&db, &s, &run, "pre_induction", false);
    mark("anxiety_video_start", "induction:0", "a").unwrap();
    mark("induction_video_end", "induction:0", "a").unwrap();
    scale(&db, &s, &run, "baseline", false);
    mark("natural_recovery_start", "condition", "").unwrap();
    mark("trial_skip", "condition_skip", "").unwrap();
    mark("natural_recovery_end", "condition", "").unwrap();
    scale(&db, &s, &run, "post", true);
    assert!(finish(&s, &run, false).is_err());
    finish(&s, &run, true).unwrap();
    request.materials.as_mut().unwrap()["round"] = json!(2);
    let next = start(&s, request).unwrap();
    assert_ne!(run.run_id, next.run_id);
    finish(&s, &next, true).unwrap();
}
