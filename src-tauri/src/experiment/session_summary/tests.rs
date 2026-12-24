use super::*;
use crate::experiment::bdf_tests::Fixture;
use crate::scale_records::PROBE_SCALE_ID;

fn directory(parent: &Path, name: &str) -> std::path::PathBuf {
    let path = parent.join(name);
    fs::create_dir(&path).unwrap();
    path
}

fn write_json(path: std::path::PathBuf, data: Value) {
    fs::write(path, serde_json::to_vec(&data).unwrap()).unwrap()
}

fn sample(parent: &Path, id: &str, emotion: &str, method: &str, number: u32) -> SessionRun {
    let dir = directory(parent, &format!("task-{id}"));
    let mne = directory(&dir, "mne");
    let condition = if method == "baseline" {
        "natural_recovery"
    } else {
        "regulation"
    };
    let dimension = if emotion == "depression" {
        "sadness"
    } else {
        emotion
    };
    let run:Run=serde_json::from_value(json!({
        "session":5,"runId":id,"subjectId":"=<x>","userId":"owner","mode":"formal",
        "hardwareTest":false,"kind":"effect_evaluation","condition":condition,"emotion":emotion,
        "method":if method=="baseline"{None}else{Some(method)},"durationMinutes":1.0,
        "externalRecordingConfirmed":true,"startedAt":"2026-12-23T11:00:00Z","endedAt":"2026-12-23T11:02:00Z",
        "protocolVersion":"external_bdf_v1", "eventMappingVersion":"biosemi_events_v1",
        "status":"completed","bdfFiles":["never-open-this.bdf"]
    })).unwrap();
    let scales=[("pre_induction","beforeIntensity",2),("baseline","afterVideoIntensity",6),("post","afterConditionIntensity",3)].map(|(phase,key,value)| json!({
        "measurementTime":phase,
        "record":{"userId":"owner","experimentRunId":id,"subjectId":"=<x>","scaleId":PROBE_SCALE_ID,
            "phase":phase,"emotion":emotion,"condition":condition,"durationMinutes":1.0,
            "dimensionScores":{(dimension):value},"measuredDimensions":[dimension],
            "rawAnswers":{"timeframe":"now","ratings":{(key):value}}}
    }));
    write_json(
        dir.join("manifest.json"),
        json!({"run":run,"scales":scales}),
    );
    let audit = json!({"matched":true,"expected":10,"observed":10,"skippedCrossFileWindows":0});
    write_json(
        dir.join("bdf_audit.json"),
        json!({"summary":audit,"readComplete":true,"runId":id,"filePaths":run.bdf_files,"skippedCrossFileWindows":0}),
    );
    let kind = match method {
        "music" => "music_regulation",
        "video" => "video_regulation",
        _ => "natural_recovery",
    };
    let mut table="epoch_index\tstart_sample\tstop_sample_exclusive\tstatus_hz\trun_id\tfile_index\ttrial_type\tmedia_id\ttrial_id\tseries_id\tround\tsegment_index\ttarget_emotion\tquality\tsource\theld_ms\tstart_event_id\tstop_event_id\r\n".to_owned();
    let segments=["induction",kind].into_iter().enumerate().map(|(i,stage)|{
        let start=i*8192;
        let stop=start+2048;
        table.push_str(&format!("{i}\t{start}\t{stop}\t1024.0\t{id}\t1\t{stage}\t@media\tn/a\tn/a\tn/a\tn/a\t{emotion}\tn/a\tphase_transition\tn/a\tstart\tstop\r\n"));
        json!({"run_id":id,"file_index":"1","media_id":"@media","trial_type":stage,"start_sample":start,
               "stop_sample_exclusive":stop,"target_emotion":emotion,"trial_id":"n/a","series_id":"n/a",
               "round":"n/a","segment_index":"n/a","quality":"n/a","start_event_id":"start","stop_event_id":"stop"})
    }).collect::<Vec<_>>();
    fs::write(mne.join("epochs.tsv"), table).unwrap();
    write_json(
        mne.join("summary.json"),
        json!({"window_seconds":2.0,"epoch_count":2,"files":[{
            "file_index":1,"sfreq":1024.0,"eeg_channels":["A1"],"samples_per_epoch":2048,
            "epoch_count":2,"segments":segments,"dropped_epochs":0
        }]}),
    );
    for name in ["part-01-annot.fif", "part-01-epo.fif"] {
        fs::write(mne.join(name), "fixture").unwrap();
    }
    SessionRun {
        run,
        run_index: Some(number),
        path: Some(dir),
        audit,
        analysis: json!({"status":"completed","epochCount":2}),
        scores: Some([2., 6., 3.]),
    }
}

#[test]
fn retains_every_retest_and_computes_completion_per_emotion() {
    let f = Fixture::new();
    let rows = vec![
        sample(&f.0, "one", "anxiety", "baseline", 1),
        sample(&f.0, "two", "anxiety", "music", 1),
        sample(&f.0, "three", "anxiety", "video", 1),
        sample(&f.0, "four", "anxiety", "video", 2),
        sample(&f.0, "five", "depression", "music", 1),
        sample(&f.0, "six", "fear", "baseline", 1),
    ];
    let dest = directory(&f.0, "summary");
    let result = write(&dest, &rows).unwrap();
    assert_eq!(
        result,
        json!({"path":dest,"total":6,"included":6,"windows":12,"completeEmotions":1})
    );
    assert!(write(&dest, &rows).is_err());
    let second = directory(&f.0, "summary-rev-02");
    write(&second, &rows).unwrap();
    let csv = fs::read_to_string(dest.join("repeated_measures.csv")).unwrap();
    assert_eq!(csv.lines().count(), 7);
    assert_eq!(
        csv,
        fs::read_to_string(second.join("repeated_measures.csv")).unwrap()
    );
    assert!(csv.contains("four,'=<x>,ses-05,anxiety,regulation,video,2"));
    assert_eq!(csv.matches(",2,6,3,4,-3,2,").count(), 6);
    let index = fs::read_to_string(dest.join("eeg_windows_index.tsv")).unwrap();
    assert_eq!(index.lines().count(), 13);
    assert!(index.contains("\t'@media\t"));
    assert!(index.contains("epochs.tsv\t3\tnever-open-this.bdf\t"));
    let html = fs::read_to_string(dest.join("index.html")).unwrap();
    assert!(html.contains("=&lt;x&gt;") && !html.contains("<x>"));
    assert!(html.contains("三条件齐全"));
}

#[test]
fn no_test_aborted_stale_or_incomplete_runs_enter_analysis() {
    let f = Fixture::new();
    let mut rows = (1..=8)
        .map(|i| sample(&f.0, &format!("row{i}"), "fear", "video", i))
        .collect::<Vec<_>>();
    rows[0].run.input.hardware_test = true;
    rows[1].run.status = "aborted".into();
    rows[2].path = None;
    rows[3].audit["matched"] = json!(false);
    rows[4].analysis["status"] = json!("failed");
    rows[5].scores = Some([2., 5., 3.]);
    rows[6].run.bdf_files = vec!["another.bdf".into()];
    rows[7].analysis["epochCount"] = json!(0);
    let dest = directory(&f.0, "summary");
    let result = write(&dest, &rows).unwrap();
    assert_eq!(result["included"], 0);
    for file in ["repeated_measures.csv", "eeg_windows_index.tsv"] {
        assert_eq!(
            fs::read_to_string(dest.join(file)).unwrap().lines().count(),
            1
        );
    }
    let qc = fs::read_to_string(dest.join("quality_control.csv")).unwrap();
    assert_eq!(qc.lines().count(), 9);
    for reason in ["联调", "中止", "未归档", "标记核对", "分窗", "量表", "清单"] {
        assert!(qc.contains(reason));
    }
}

#[test]
fn rejects_foreign_paths_and_corrupt_last_epoch_without_partial_output() {
    let f = Fixture::new();
    let outside = Fixture::new();
    let a = sample(&outside.0, "outside", "anxiety", "music", 1);
    let b = sample(&f.0, "bad", "fear", "baseline", 1);
    let path = b.path.as_ref().unwrap().join("mne/epochs.tsv");
    let raw = fs::read_to_string(&path).unwrap();
    fs::write(path, raw.replace("8192\t10240", "8192\t9999")).unwrap();
    let c = sample(&f.0, "good", "fear", "music", 1);
    let dest = directory(&f.0, "summary");
    let result = write(&dest, &[a, b, c]).unwrap();
    assert_eq!(result["included"], 1);
    let lines = fs::read_to_string(dest.join("eeg_windows_index.tsv")).unwrap();
    assert_eq!(lines.lines().count(), 3);
    assert!(!lines.contains("bad") && !lines.contains("outside"));
}

#[test]
fn rejects_mixed_session_before_writing() {
    let f = Fixture::new();
    let a = sample(&f.0, "first", "fear", "music", 1);
    let mut b = sample(&f.0, "second", "fear", "video", 1);
    b.run.input.session = Some(6);
    let dest = directory(&f.0, "summary");
    assert!(write(&dest, &[a, b]).is_err());
    assert!(fs::read_dir(dest).unwrap().next().is_none());
}

#[test]
fn rejects_changed_manifest_authority_and_incomplete_eeg_artifacts() {
    let f = Fixture::new();
    let mut rows = Vec::new();
    for (key, value) in [
        ("runId", json!("another-run")),
        ("session", json!(9)),
        ("userId", json!("someone-else")),
        ("subjectId", json!("other")),
        ("hardwareTest", json!(true)),
        ("emotion", json!("depression")),
        ("condition", json!("natural_recovery")),
        ("method", json!("music")),
    ] {
        let row = sample(&f.0, key, "fear", "video", 1);
        let path = row.path.as_ref().unwrap().join("manifest.json");
        let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        data["run"][key] = value;
        write_json(path, data);
        rows.push(row);
    }
    let row = sample(&f.0, "empty", "fear", "music", 1);
    fs::write(row.path.as_ref().unwrap().join("mne/part-01-epo.fif"), []).unwrap();
    rows.push(row);
    let mut stale = sample(&f.0, "stale", "fear", "music", 2);
    stale.analysis["status"] = json!("stale");
    stale.analysis["message"] = json!("\t =not_a_formula");
    stale.path = None;
    rows.push(stale);
    let dest = directory(&f.0, "summary");
    let result = write(&dest, &rows).unwrap();
    assert_eq!(result["included"], 0);
    let qc = fs::read_to_string(dest.join("quality_control.csv")).unwrap();
    assert!(qc.contains("已更换 BDF"));
    assert!(qc.contains(",'  =not_a_formula"));
}
