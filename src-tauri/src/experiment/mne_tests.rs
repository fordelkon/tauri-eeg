use super::super::bdf_tests::Fixture;
use super::*;
use serde_json::json;

/// Read a previously verified local run without writing into its archive.
#[test]
#[ignore = "requires an authorized BDF_CHECK_EXPORT and an offline MNE environment"]
fn replay_local_export() {
    let source = PathBuf::from(env::var_os("BDF_CHECK_EXPORT").unwrap());
    let fixture = Fixture::new();
    for name in ["bdf_audit.json", "bdf_events.tsv", "bdf_windows.tsv"] {
        fs::copy(source.join(name), fixture.0.join(name)).unwrap();
    }
    let windows = analyze(&fixture.0).unwrap();
    let rows = fixture.read("mne/epochs.tsv");
    assert_eq!(rows.lines().count(), windows + 1);
    println!("verified {windows} windows");
}

#[test]
fn scripts_are_embedded_and_only_the_export_argument_is_user_data() {
    let scripts = Scripts::create().unwrap();
    let dir = scripts.0.clone();
    assert_eq!(fs::read(dir.join("segment.py")).unwrap(), SEGMENT);
    assert_eq!(fs::read(dir.join("audit.py")).unwrap(), AUDIT);
    let export = dir.join("被试 1 & (run) %PATH%");
    for uv in [false, true] {
        let cmd = command(Path::new("runner"), uv, &dir, &export);
        assert_eq!(cmd.get_current_dir(), Some(dir.as_path()));
        let argv: Vec<_> = cmd.get_args().collect();
        assert_eq!(argv[argv.len() - 2], dir.join("segment.py"));
        assert_eq!(argv[argv.len() - 1], export);
        assert_eq!(argv.iter().any(|arg| *arg == "--offline"), uv);
        if uv {
            for dep in ["mne==1.13.2", "numpy>=2"] {
                assert!(argv.iter().any(|arg| *arg == dep));
                assert!(std::str::from_utf8(SEGMENT).unwrap().contains(dep));
            }
        }
    }
    drop(scripts);
    assert!(!dir.exists());
}

#[test]
fn never_overwrites_an_existing_analysis_or_accepts_relative_paths() {
    let fixture = Fixture::new();
    let output = fixture.0.join("mne");
    fs::create_dir(&output).unwrap();
    fs::write(output.join("summary.json"), "previous").unwrap();
    assert!(analyze(&fixture.0).is_err());
    assert!(analyze(Path::new("relative")).is_err());
    assert_eq!(fixture.read("mne/summary.json"), "previous");
}

#[test]
fn validate_checks_volumes_counts_and_empty_windows() {
    let fixture = Fixture::new();
    let path = &fixture.0;
    let set_summary = |count, second| {
        let summary = json!({"window_seconds":2, "epoch_count": count, "files":[
            {"file_index":1,"epoch_count":0},{"file_index":second,"epoch_count":count}
        ]});
        fs::write(path.join("summary.json"), summary.to_string()).unwrap();
    };
    assert!(validate(path).is_err());
    set_summary(0, 2);
    for name in ["part-01-annot.fif", "part-02-annot.fif", "epochs.tsv"] {
        assert!(validate(path).is_err());
        fs::write(path.join(name), "fixture").unwrap();
    }
    assert_eq!(validate(path), Ok(0));
    set_summary(2, 2);
    fs::write(path.join("part-02-epo.fif"), "").unwrap();
    assert!(validate(path).is_err());
    fs::write(path.join("part-02-epo.fif"), "fixture").unwrap();
    assert_eq!(validate(path), Ok(2));
    set_summary(2, 1);
    assert!(validate(path).is_err());
}

#[test]
fn bounded_wait_handles_success_and_failure() {
    for arg in ["--list", "--invalid-synthetic-test-argument"] {
        let child = Command::new(env::current_exe().unwrap())
            .arg(arg)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        assert_eq!(wait(child, Duration::from_secs(10)), Ok(arg == "--list"));
    }
}

#[test]
fn timed_out_child_is_reaped() {
    const CHILD: &str = "TAURI_EEG_TIMEOUT_FIXTURE";
    if env::var_os(CHILD).is_some() {
        thread::sleep(Duration::from_secs(5));
        return;
    }
    let child = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "experiment::mne::tests::timed_out_child_is_reaped",
        ])
        .env(CHILD, "1")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    assert!(wait(child, Duration::from_millis(50))
        .unwrap_err()
        .contains("超时"));
}

#[test]
#[ignore = "requires offline uv cache or Python with MNE"]
fn embedded_mne_on_synthetic_recording() {
    let fixture = Fixture::new();
    let export = fixture.0.join("合成 EEG & samples");
    let script = fixture.0.join("fixture.py");
    let source = concat!(
        include_str!("../../../tools/eeg/tests/bdf_fixture.py"),
        "\nimport sys\nmake_export(Path(sys.argv[1]), multi=True, split=True)\n"
    );
    fs::write(&script, source).unwrap();
    let python = executable("python")
        .or_else(|| executable("python3"))
        .unwrap();
    let status = Command::new(python)
        .args(["-E", "-B", "-X", "utf8"])
        .arg(script)
        .arg(&export)
        .status()
        .unwrap();
    assert!(status.success());
    // Neither the temporary working directory nor Python's imports should use this file.
    fs::write(export.join("audit.py"), "raise ImportError('wrong audit')").unwrap();
    assert_eq!(analyze(&export), Ok(5));
    assert!(export.join("mne/part-02-epo.fif").is_file());
    assert!(analyze(&export).is_err());
    let invalid = fixture.0.join("unverified");
    fs::create_dir(&invalid).unwrap();
    fs::write(invalid.join("bdf_audit.json"), r#"{"readComplete":false}"#).unwrap();
    let reason = analyze(&invalid).unwrap_err();
    assert!(reason.contains("分窗失败"), "{reason}");
    assert!(!invalid.join("mne").exists());
}
