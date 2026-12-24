use super::{archive, bdf_tests::Fixture, mne, store, types::*};
#[path = "session_integration_tests.rs"]
mod session_integration_tests;
use crate::{bdf_destination, db::AppDb};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const OWNER: &str = "00000000-0000-4000-8000-000000000001";
const ID: &str = "00000000-0000-4000-8000-000000000002";
const CODES: [u8; 10] = [60, 2, 10, 70, 71, 31, 32, 72, 73, 61];
const SAMPLES: [usize; 10] = [16, 128, 704, 720, 832, 1024, 2112, 2128, 2320, 2352];

// Ten seconds at 256 Hz, equal sampling rates, two complete music windows
// and one induction window. Each pulse occupies two samples.
fn recording(path: &Path, codes: &[u8], origin: usize, seconds: usize) {
    let mut bytes = vec![b' '; 768];
    bytes[..8].copy_from_slice(b"\xffBIOSEMI");
    bytes[168..184].copy_from_slice(format!("01.01.2600.00.{origin:02}").as_bytes());
    bytes[184..187].copy_from_slice(b"768");
    bytes[192..197].copy_from_slice(b"24BIT");
    bytes[236..244].copy_from_slice(format!("{seconds:<8}").as_bytes());
    bytes[244] = b'1';
    bytes[252] = b'2';
    let mut offset = 256;
    for (size, eeg, status) in [
        (16, "A1", "Status"),
        (80, "", ""),
        (8, "uV", ""),
        (8, "-262144", "-8388608"),
        (8, "262143", "8388607"),
        (8, "-8388608", "-8388608"),
        (8, "8388607", "8388607"),
        (80, "", ""),
        (8, "256", "256"),
        (32, "", ""),
    ] {
        for field in [eeg, status] {
            bytes[offset..offset + field.len()].copy_from_slice(field.as_bytes());
            offset += size;
        }
    }
    for second in origin..origin + seconds {
        bytes.extend([0; 256 * 3]);
        for sample in second * 256..(second + 1) * 256 {
            let code = SAMPLES
                .iter()
                .zip(codes)
                .find(|(s, _)| (**s..**s + 2).contains(&sample))
                .map_or(0, |(_, code)| *code);
            bytes.extend([code, (sample % 2) as u8, 136]);
        }
    }
    fs::write(path, bytes).unwrap();
}

struct TestRun {
    desktop: Fixture,
    db: AppDb,
    path: PathBuf,
}

impl TestRun {
    fn new() -> Self {
        let desktop = Fixture::new();
        let path = desktop.0.join("模拟 录制.bdf");
        recording(&path, &CODES, 0, 10);
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT NOT NULL)")
            .unwrap();
        conn.execute("INSERT INTO users VALUES (?1,'sub-001')", [OWNER])
            .unwrap();
        store::init(&conn).unwrap();
        bdf_destination::init(&conn).unwrap();
        conn.execute(
            "INSERT INTO bdf_reservations VALUES (?1,'001',1,'effectmusic',3,?2)",
            params![OWNER, path.to_str().unwrap()],
        )
        .unwrap();
        let run: Run = serde_json::from_value(json!({
            "runId":ID, "userId":OWNER, "subjectId":"001", "kind":"effect_evaluation",
            "emotion":"anxiety", "condition":"regulation", "method":"music",
            "mode":"formal", "externalRecordingConfirmed":true, "status":"completed",
            "startedAt":"2026-01-01T00:00:00Z", "expectedRecordingName":path,
            "protocolVersion":"external_bdf_v1", "eventMappingVersion":"biosemi_events_v1",
            "bdfFiles":[]
        }))
        .unwrap();
        store::save_run(&conn, &run).unwrap();
        for (i, code) in CODES.into_iter().enumerate() {
            let event = EVENT_CODES.iter().find(|(_, c)| *c == code).unwrap().0;
            let row: Event = serde_json::from_value(json!({
                "eventId":event,"event":event,"phaseInstanceId":event,"runId":ID,
                "code":code,"sequence":i+1,"receivedAt":"2026-01-01T00:00:00Z",
                "backendElapsedMs":SAMPLES[i] as f64 * 1000.0 / 256.0,"result":"written"
            }))
            .unwrap();
            store::save_event(&conn, &row).unwrap();
        }
        Self {
            desktop,
            path,
            db: AppDb {
                conn: Arc::new(Mutex::new(conn)),
            },
        }
    }

    fn archive(
        &self,
        files: &[&Path],
        analyze: impl FnOnce(&Path) -> Result<usize, String>,
    ) -> Value {
        archive::run(
            &self.db,
            &self.desktop.0,
            ID,
            OWNER,
            files
                .iter()
                .map(|p| p.to_str().unwrap().to_owned())
                .collect(),
            analyze,
        )
        .unwrap()
    }
}

#[test]
fn archive_rechecks_before_publishing_and_preserves_prior_attempts() {
    let f = TestRun::new();
    let before = fs::read(&f.path).unwrap();
    let first = f.archive(&[&f.path], |dir| {
        assert!(f.db.conn.try_lock().is_ok());
        for file in [
            "manifest.json",
            "events.tsv",
            "trials.json",
            "bdf_events.tsv",
            "bdf_windows.tsv",
            "bdf_audit.json",
        ] {
            assert!(dir.join(file).is_file());
        }
        Err("本地环境未就绪".into())
    });
    assert_eq!(first["analysis"]["status"], "failed");
    assert_eq!(first["run"]["bdfFiles"], json!([f.path]));
    let base = f.desktop.0.join("EEG数据集/derivatives/sub-001/ses-01");
    let dir = base.join("task-effectmusic_run-03");
    assert_eq!(Path::new(first["path"].as_str().unwrap()), dir);
    let manifest = fs::read(dir.join("manifest.json")).unwrap();
    let next = f.archive(&[&f.path], |_| Ok(3));
    assert_eq!(next["analysis"]["status"], "completed");
    assert_eq!(next["analysis"]["epochCount"], 3);
    assert_eq!(
        Path::new(next["path"].as_str().unwrap()),
        base.join("task-effectmusic_run-03-rev-02")
    );
    assert_eq!(fs::read(dir.join("manifest.json")).unwrap(), manifest);
    assert_eq!(fs::read(&f.path).unwrap(), before);
}

#[test]
fn wrong_recording_preserves_association_and_writes_diagnostics_only() {
    let f = TestRun::new();
    f.archive(&[&f.path], |_| Ok(3));
    let wrong = f.desktop.0.join("wrong.bdf");
    recording(&wrong, &CODES[..9], 0, 10);
    let result = f.archive(&[&wrong], |_| panic!("must not analyze mismatched BDF"));
    assert_eq!(result["analysis"]["status"], "skipped");
    assert_eq!(result["bdfAudit"]["matched"], false);
    assert_eq!(result["run"]["bdfFiles"], json!([f.path]));
    assert_eq!(
        store::run(&f.db.lock().unwrap(), ID).unwrap().bdf_files,
        [f.path.to_str().unwrap()]
    );
    let dir = Path::new(result["path"].as_str().unwrap());
    assert!(dir.join("bdf_audit.json").is_file());
    assert!(!dir.join("bdf_windows.tsv").exists());
}

#[test]
fn missing_cross_volume_interval_blocks_analysis_even_when_all_codes_match() {
    let f = TestRun::new();
    let second = f.desktop.0.join("second.bdf");
    recording(&f.path, &CODES, 0, 6);
    recording(&second, &CODES, 6, 4);
    let result = f.archive(&[&f.path, &second], |_| panic!("cross-volume window"));
    assert_eq!(result["bdfAudit"]["matched"], true);
    assert_eq!(result["bdfAudit"]["skippedCrossFileWindows"], 1);
    assert_eq!(result["analysis"]["status"], "skipped");
}

#[test]
fn denies_foreign_unfinished_and_rehearsal_before_export() {
    let f = TestRun::new();
    for (user, mode, status) in [
        ("other", "formal", "completed"),
        (OWNER, "formal", "aborted"),
        (OWNER, "rehearsal", "completed"),
    ] {
        {
            let conn = f.db.lock().unwrap();
            let mut run = store::run(&conn, ID).unwrap();
            run.input.mode = mode.into();
            run.status = status.into();
            store::save_run(&conn, &run).unwrap();
        }
        assert!(archive::run(
            &f.db,
            &f.desktop.0,
            ID,
            user,
            vec![f.path.to_str().unwrap().to_owned()],
            |_| panic!()
        )
        .is_err());
    }
    assert!(!f.desktop.0.join("EEG数据集").exists());
}

#[test]
#[ignore = "requires an offline MNE environment"]
fn embedded_mne_writes_real_epochs_from_a_desktop_export() {
    let f = TestRun::new();
    let result = f.archive(&[&f.path], mne::analyze);
    assert_eq!(result["analysis"]["epochCount"], 3, "{result}");
    let output = Path::new(result["path"].as_str().unwrap()).join("mne");
    for file in [
        "summary.json",
        "epochs.tsv",
        "part-01-annot.fif",
        "part-01-epo.fif",
    ] {
        assert!(output.join(file).is_file());
    }
}
