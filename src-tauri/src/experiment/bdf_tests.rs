use super::{types::EVENT_CODES, write_export};
use serde_json::{json, Value};
use std::path::PathBuf;

pub(super) struct Fixture(pub(super) PathBuf);

impl Fixture {
    pub(super) fn new() -> Self {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        Self(dir)
    }

    pub(super) fn recording(&self, codes: &[u8]) -> PathBuf {
        // 2 records with different samples/channel. Status is deliberately
        // not last. The second pulse crosses a data record boundary.
        let mut bytes = vec![b' '; 1024];
        bytes[..8].copy_from_slice(b"\xffBIOSEMI");
        bytes[184..188].copy_from_slice(b"1024");
        bytes[236] = b'2';
        bytes[244..248].copy_from_slice(b"0.25");
        bytes[252] = b'3';
        bytes[256..258].copy_from_slice(b"A1");
        bytes[272..278].copy_from_slice(b"Status");
        bytes[288..291].copy_from_slice(b"EX1");
        bytes[904] = b'8';
        bytes[912..915].copy_from_slice(b"256");
        bytes[920..922].copy_from_slice(b"16");
        let records = (252 + codes.len() * 12).div_ceil(256).max(2);
        bytes[236..244].copy_from_slice(format!("{records:<8}").as_bytes());
        for record in 0..records {
            bytes.extend([0; 24]);
            for i in 0..256 {
                let sample = record * 256 + i;
                let low = if (10..18).contains(&sample) {
                    codes[0]
                } else if sample >= 252 && (sample - 252) % 12 < 8 {
                    *codes.get(1 + (sample - 252) / 12).unwrap_or(&0)
                } else {
                    0
                };
                bytes.extend([low, 170, (sample % 2) as u8 + 136]);
            }
            bytes.extend([0; 48]);
        }
        let path = self.0.join("formal.bdf");
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn export(&self, codes: &[u8], folder: &str, edit: impl FnOnce(&mut Value)) -> Value {
        let path = self.recording(codes);
        let bytes = std::fs::read(&path).unwrap();
        let mut data = effect();
        data["run"]["bdfFiles"] = json!([path]);
        edit(&mut data);
        let result = write_export(&self.0.join(folder), data).unwrap();
        assert_eq!(bytes, std::fs::read(path).unwrap());
        result
    }
    pub(super) fn read(&self, path: &str) -> String {
        std::fs::read_to_string(self.0.join(path)).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

const EFFECT: [u8; 10] = [60, 2, 10, 70, 71, 51, 52, 72, 73, 61];

/// Re-run the production audit on a local export without modifying the source.
#[test]
#[ignore = "requires BDF_RUN_MANIFEST and a new BDF_AUDIT_OUT directory"]
fn local_run_audit() {
    let source = std::env::var_os("BDF_RUN_MANIFEST").unwrap();
    let dest = PathBuf::from(std::env::var_os("BDF_AUDIT_OUT").unwrap());
    let data: Value = serde_json::from_slice(&std::fs::read(source).unwrap()).unwrap();
    std::fs::create_dir(&dest).unwrap();
    let summary = super::bdf_audit::export(&dest, &data).unwrap().unwrap();
    assert_eq!(summary["matched"], true, "{summary}");
    let audit: Value =
        serde_json::from_slice(&std::fs::read(dest.join("bdf_audit.json")).unwrap()).unwrap();
    assert_eq!(audit["skippedCrossFileWindows"], 0);
    println!("{summary} {}", audit["timing"]);
}

fn effect() -> Value {
    let mut events = Vec::new();
    for code in EFFECT {
        let name = EVENT_CODES.iter().find(|(_, c)| *c == code).unwrap().0;
        events.push(
            json!({"sequence":events.len()+1, "event":name,"result":"written","code":code,
            "runId":"run","eventId":name,"mediaId":"clip","source":"html_video_frame","backendElapsedMs":events.len()*12}),
        );
        if code == 60 {
            for name in ["pre_induction_scale_start", "pre_induction_scale_submit"] {
                events.push(json!({"sequence":events.len()+1, "event":name,"result":"logged","code":null,"runId":"run"}));
            }
        }
    }
    json!({"run":{"runId":"run","kind":"effect_evaluation","emotion":"anxiety","condition":"natural_recovery",
        "mode":"formal","eventMappingVersion":"biosemi_events_v1","status":"completed","bdfFiles":[]},
        "events":events,"trials":[],"scales":[],"hardwareReceiptVerified":false})
}

#[test]
fn export_pairs_hardware_only_and_uses_status_samples_without_touching_raw_data() {
    let f = Fixture::new();
    let result = f.export(&EFFECT, "good", |_| {});
    assert_eq!(result["bdfAudit"]["matched"], true, "{result}");
    assert!(result["bdfAudit"]["message"]
        .as_str()
        .unwrap()
        .contains("最短回零间隔 4 个采样点"));
    let report: Value = serde_json::from_str(&f.read("good/bdf_audit.json")).unwrap();
    assert_eq!(report["files"][0]["statusHz"], 1024.0);
    assert_eq!(report["files"][0]["pulses"][1]["widthSamples"], 8);
    assert_eq!(report["files"][0]["pulses"][1]["sample"], 252);
    assert_eq!(report["files"][0]["channels"][0]["hz"], 32.0);
    assert_eq!(
        report["timing"],
        json!({"minLowGapSamples":4,"minPulseWidthMs":7.8125,"maxPulseWidthMs":7.8125})
    );
    let events = f.read("good/bdf_events.tsv");
    assert_eq!(events.lines().count(), 11);
    let gaps: Vec<_> = events
        .lines()
        .map(|l| l.rsplit('\t').next().unwrap())
        .collect();
    assert_eq!(&gaps[..4], ["low_gap_samples", "n/a", "234", "4"]);
    assert!(events.contains("0.24609375\t0\tanxiety_video_start\t2\t252\t"));
    assert!(!events.contains("pre_induction_scale"));
    assert!(f.read("good/events.tsv").contains("pre_induction_scale"));
    let windows = f.read("good/bdf_windows.tsv");
    assert!(windows.lines().next().unwrap().ends_with("\theld_ms"));
    assert!(windows.lines().skip(1).all(|l| l.ends_with("\tn/a")));
    assert!(windows.contains("0.24609375\t0.01171875\tinduction\t252\t264\t"));
    assert!(windows.contains("natural_recovery"));
    assert!(!windows.contains("music"));
}

#[test]
fn no_inferred_labels_on_bad_recording_or_incomplete_run() {
    let f = Fixture::new();
    for (name, codes) in [
        ("loss", &EFFECT[..9]),
        ("extra", &[60, 254, 2, 10, 70, 71, 51, 52, 72, 73, 61]),
        ("order", &[60, 2, 10, 71, 70, 51, 52, 72, 73, 61]),
        ("empty", &[0]),
    ] {
        let result = f.export(codes, name, |_| {});
        assert_eq!(result["bdfAudit"]["matched"], false);
        assert!(!f.0.join(name).join("bdf_events.tsv").exists());
        assert!(!f.0.join(name).join("bdf_windows.tsv").exists());
        assert!(f.0.join(name).join("events.tsv").exists());
    }
    for name in [
        "unknown",
        "interrupted",
        "missing",
        "wrong condition",
        "wrong timing",
        "wrong mapping",
    ] {
        let result = f.export(&EFFECT, name, |data| match name {
            "unknown" => data["events"][3]["result"] = json!("unknown"),
            "interrupted" => data["run"]["status"] = json!("interrupted"),
            "missing" => data["run"]["bdfFiles"] = json!([f.0.join("gone.bdf")]),
            "wrong condition" => data["run"]["condition"] = json!("regulation"),
            "wrong timing" => data["events"][3]["backendElapsedMs"] = json!(2030),
            _ => data["run"]["eventMappingVersion"] = json!("other"),
        });
        assert_eq!(result["bdfAudit"]["matched"], false);
        assert!(!f.0.join(name).join("bdf_windows.tsv").exists());
        assert!(f.0.join(name).join("manifest.json").exists());
    }
    let empty: Value = serde_json::from_str(&f.read("empty/bdf_audit.json")).unwrap();
    assert_eq!(
        empty["timing"],
        json!({"minLowGapSamples":null,"minPulseWidthMs":null,"maxPulseWidthMs":null})
    );
    let result = write_export(&f.0.join("unlinked"), effect()).unwrap();
    assert!(result.get("bdfAudit").is_none());
    assert!(!f.0.join("unlinked/bdf_audit.json").exists());
}

#[test]
fn music_and_video_recovery_are_distinct_from_induction() {
    let f = Fixture::new();
    for (method, code) in [("music", 31), ("video", 41)] {
        let mut codes = EFFECT;
        codes[5] = code;
        codes[6] = code + 1;
        let result = f.export(&codes, method, |data| {
            data["run"]["condition"] = json!("regulation");
            data["run"]["method"] = json!(method);
            data["events"][7]["details"] = json!({"media":{"heldMs":50}});
            data["events"][8]["details"] = json!({"media":{"heldMs":13.75}});
            for (i, verb) in [(0, "start"), (1, "end")] {
                let e = &mut data["events"][7 + i];
                e["code"] = json!(codes[5 + i]);
                e["event"] = json!(format!("{method}_regulation_{verb}"));
            }
        });
        assert_eq!(result["bdfAudit"]["matched"], true, "{result}");
        let windows = f.read(&format!("{method}/bdf_windows.tsv"));
        assert!(windows.lines().any(
            |line| line.contains(&format!("{method}_regulation")) && line.ends_with("\t13.75")
        ));
        assert!(windows.contains("induction"));
    }
}

#[test]
fn multi_volume_keeps_file_local_time_and_never_invents_a_cross_volume_interval() {
    let f = Fixture::new();
    let first = f.0.join("first.bdf");
    std::fs::copy(f.recording(&EFFECT[..2]), &first).unwrap();
    let second = f.recording(&EFFECT[2..]);
    let stamp = |file: &PathBuf, time: &[u8]| {
        let mut bytes = std::fs::read(file).unwrap();
        bytes[168..176].copy_from_slice(b"12.12.26");
        bytes[176..184].copy_from_slice(time);
        std::fs::write(file, bytes).unwrap();
    };
    stamp(&first, b"12.00.02");
    stamp(&second, b"12.00.01");
    let mut data = effect();
    data["run"]["bdfFiles"] = json!([first, second]);
    let reversed = write_export(&f.0.join("reversed"), data.clone()).unwrap();
    assert_eq!(reversed["bdfAudit"]["matched"], false);
    stamp(&first, b"12.00.00");
    let result = write_export(&f.0.join("split"), data).unwrap();
    assert_eq!(result["bdfAudit"]["matched"], true);
    assert!(result["bdfAudit"]["message"]
        .as_str()
        .unwrap()
        .contains("1 个跨卷"));
    assert!(!f.read("split/bdf_windows.tsv").contains("\tinduction\t"));
    let points = f.read("split/bdf_events.tsv");
    let first_in_second = points.lines().nth(3).unwrap();
    assert!(first_in_second.contains("induction_video_end\t10\t10\t2\t1024"));
    assert!(first_in_second.ends_with("\tn/a"));
    let report: Value = serde_json::from_str(&f.read("split/bdf_audit.json")).unwrap();
    assert_eq!(report["timing"]["minLowGapSamples"], 4);
}

#[test]
fn calibration_and_induction_link_sam_and_quality_by_trial_not_by_filename() {
    let f = Fixture::new();
    for kind in ["personal_calibration", "held_out_generation"] {
        let mut data = effect();
        data["run"]["kind"] = json!(kind);
        let mut events = vec![data["events"][0].clone()];
        let mut codes = vec![60];
        let mut trials = Vec::new();
        for i in 0..if kind == "personal_calibration" {
            5
        } else {
            15
        } {
            let (emotion, video) = if kind == "personal_calibration" {
                ("calm", 3)
            } else {
                [("anxiety", 2), ("depression", 1), ("fear", 5)][i / 5]
            };
            let id = format!("run:trial:{i}");
            trials.push(json!({"trialId":id,"trialIndex":i,"emotion":emotion,"triggerClass":video,"videoId":"duplicate",
                "presentationStatus":"completed","selfReport":{"valence":i%9+1,"arousal":5},"quality":"uncertain"}));
            for code in [93, 20, 23, 21, video, 10, 22, 94, 74, 75] {
                let name = EVENT_CODES.iter().find(|(_, c)| *c == code).unwrap().0;
                events.push(json!({"runId":"run","event":name,"code":code,"result":"written","trialId":id,"mediaId":"duplicate",
                    "eventId":format!("{id}:{name}"), "backendElapsedMs":events.len()*12}));
                codes.push(code);
            }
        }
        codes.push(61);
        let mut end = data["events"][11].clone();
        end["backendElapsedMs"] = json!(events.len() * 12);
        events.push(end);
        data["trials"] = json!(trials);
        data["events"] = json!(events);
        data["run"]["bdfFiles"] = json!([f.recording(&codes)]);
        let result = write_export(&f.0.join(kind), data.clone()).unwrap();
        assert_eq!(result["bdfAudit"]["matched"], true, "{result}");
        let windows = f.read(&format!("{kind}/bdf_windows.tsv"));
        assert_eq!(windows.lines().count(), trials.len() * 5 + 1);
        assert!(windows.contains("\tuncertain\t5\t5\tn/a\t"));
        assert_eq!(windows.matches("\tinduction\t").count(), trials.len());
        data["events"][5]["trialId"] = json!("other");
        let rejected = write_export(&f.0.join(format!("{kind}-wrong")), data).unwrap();
        assert_eq!(rejected["bdfAudit"]["matched"], false);
    }
}

#[test]
fn invalid_status_and_overlapping_pulses_are_not_silently_aligned() {
    let f = Fixture::new();
    for (name, offset, byte) in [
        ("no-status", 272, b'X'),
        ("bad-duration", 244, b'-'),
        ("boundary", 1048, 60),
        ("no-gap", 1048 + 248 * 3, 60),
    ] {
        let path = f.recording(&EFFECT);
        let mut contents = std::fs::read(&path).unwrap();
        contents[offset] = byte;
        if name == "no-gap" {
            for i in 18..252 {
                contents[1048 + i * 3] = 60;
            }
        }
        std::fs::write(&path, contents).unwrap();
        let mut data = effect();
        data["run"]["bdfFiles"] = json!([path]);
        let result = write_export(&f.0.join(name), data).unwrap();
        assert_eq!(result["bdfAudit"]["matched"], false, "{name}");
        if name == "no-gap" {
            let report: Value = serde_json::from_str(&f.read("no-gap/bdf_audit.json")).unwrap();
            assert_eq!(report["timing"]["minLowGapSamples"], 0);
            assert_eq!(report["timing"]["minPulseWidthMs"], 7.8125);
            assert_eq!(report["timing"]["maxPulseWidthMs"], 242.0 * 1000.0 / 1024.0);
        }
    }
}

#[test]
fn worker_to_sqlite_to_bdf_export_preserves_all_trial_boundaries() {
    use super::{
        store,
        types::{Event, EventInput, Run, StartInput},
        worker::Service,
    };
    use std::sync::{Arc, Mutex};
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    store::init(&conn).unwrap();
    crate::bdf_destination::init(&conn).unwrap();
    let service = Service::new(Arc::new(Mutex::new(conn)));
    let run: Run = service
        .call(Box::new(|w| {
            w.start_formal_for_test(StartInput {
                session: Some(1),
                hardware_test: false,
                user_id: "operator".into(),
                subject_id: "test".into(),
                kind: "personal_calibration".into(),
                emotion: None,
                condition: None,
                method: None,
                duration_minutes: None,
                mode: "formal".into(),
                external_recording_confirmed: true,
                expected_recording_name: None,
                materials: None,
            })
        }))
        .unwrap();
    let mut codes = vec![60];
    for i in 0..5 {
        let trial_id = format!("{}:trial:{i}", run.run_id);
        let media = format!("calm-{i}");
        let row = json!({"trialId":trial_id,"trialIndex":i,"videoId":media,"emotion":"calm",
            "triggerClass":3,"quality":"accepted","selfReport":{"valence":6,"arousal":2},
            "presentationStatus":"completed"});
        for (name, phase) in [
            ("trial_start", "trial"),
            ("baseline_rest_start", "baseline_rest_start"),
            ("baseline_rest_end", "baseline_rest_end"),
            ("hint_start", "hint_start"),
            ("calm_video_start", "induction"),
            ("induction_video_end", "induction"),
            ("post_rest_start", "post_rest_start"),
            ("trial_end", "trial"),
            ("sam_start", "sam"),
            ("sam_submit", "sam"),
        ] {
            if name == "sam_submit" {
                let id = run.run_id.clone();
                let record = row.clone();
                service
                    .call::<Value>(Box::new(move |w| w.save_trial(id, record)))
                    .unwrap();
            }
            let event = EventInput {
                event_id: format!("{trial_id}:{name}"),
                event: name.into(),
                phase_instance_id: format!("{trial_id}:{phase}"),
                run_id: run.run_id.clone(),
                trial_id: Some(trial_id.clone()),
                media_id: Some(media.clone()),
                software_time_ms: None,
                source: None,
                details: None,
            };
            let saved: Event = service.call(Box::new(move |w| w.emit(event))).unwrap();
            assert_eq!(saved.sequence as usize, codes.len() + 1);
            codes.push(saved.code.unwrap());
        }
    }
    let id = run.run_id.clone();
    service
        .call::<Run>(Box::new(move |w| w.finish(id, None)))
        .unwrap();
    codes.push(61);
    let f = Fixture::new();
    let path = f.recording(&codes).to_string_lossy().to_string();
    let id = run.run_id.clone();
    service
        .call::<Run>(Box::new(move |w| {
            w.associate_bdf(id, "operator".into(), vec![path])
        }))
        .unwrap();
    let data: Value = service
        .call(Box::new(move |w| w.record_detail(run.run_id)))
        .unwrap();
    let result = write_export(&f.0.join("export"), data).unwrap();
    assert_eq!(result["bdfAudit"]["matched"], true, "{result}");
    assert_eq!(result["bdfAudit"]["observed"], 52);
    assert_eq!(f.read("export/bdf_windows.tsv").lines().count(), 26);
}

#[test]
#[ignore = "requires BioSemi BDFtestfiles.zip extracted in BDF_TEST_DIR"]
fn vendor_samples() {
    let folder = PathBuf::from(std::env::var_os("BDF_TEST_DIR").unwrap());
    for (hz, count, sample) in [(2048, 80, 1450), (256, 81, 212)] {
        let scan = super::bdf_verify::scan(&folder.join(format!("Newtest17-{hz}.bdf"))).unwrap();
        assert_eq!(scan.channels.len(), 17);
        assert_eq!(scan.status_hz, hz as f64);
        assert_eq!(scan.pulses.len(), count);
        assert_eq!(scan.pulses[1].sample, sample);
        assert_eq!(scan.pulses[1].code, 254);
        assert!(scan.boundary_high && scan.nonzero_transitions > 0);
    }
}
