use super::{output::tsv_row, Review};
use crate::scale_records::{validate_measurement, SaveScaleRecordInput, PROBE_SCALE_ID};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::Read, path::Path};

pub(super) const HEADER:&str="run_id\tsubject_id\tsession\temotion\tcondition\tmethod\trun_index\tarchive_path\tsource_index\tsource_row\tbdf_file\tepochs_file\tfile_index\tepoch_index\tstart_sample\tstop_sample_exclusive\tstatus_hz\ttrial_type\tmedia_id\ttrial_id\tseries_id\tround\tsegment_index\tstart_event_id\tstop_event_id";
const INVALID: &str = "归档目录、文件或分卷不完整，或存在链接";
const SCORES: &str = "量表与本轮记录或三时点评分不一致";
const WINDOWS: &str = "MNE 索引、采样点或窗口数量与归档不符";
const META: &[&str] = &[
    "run_id",
    "file_index",
    "trial_type",
    "media_id",
    "trial_id",
    "series_id",
    "round",
    "segment_index",
    "target_emotion",
    "quality",
    "start_event_id",
    "stop_event_id",
];

// The upstream BDF export replaces tab/newline controls with spaces before
// Python's TSV writer quotes fields containing a literal double quote.
fn tsv_field(value: &str) -> String {
    if let Some(inner) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
        inner.replace("\"\"", "\"")
    } else {
        value.to_owned()
    }
}

fn safe(path: &Path, dir: bool) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.file_type().is_symlink()
        && if dir {
            meta.is_dir()
        } else {
            meta.is_file() && meta.len() > 0
        }
}

pub(super) fn directory(path: &Path) -> bool {
    safe(path, true)
}

fn read(path: &Path) -> Result<String, &'static str> {
    const LIMIT: u64 = 32 * 1024 * 1024;
    if !safe(path, false) {
        return Err(INVALID);
    }
    let mut text = String::new();
    let size = fs::File::open(path)
        .map_err(|_| INVALID)?
        .take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| INVALID)?;
    if size > LIMIT as usize {
        return Err("单个归档索引超过 32 MiB，请单独核对");
    }
    Ok(text)
}

fn read_json(path: &Path) -> Result<Value, &'static str> {
    serde_json::from_str(&read(path)?).map_err(|_| "归档 JSON 无法解析")
}

fn check_manifest(dir: &Path, review: &Review, emotion: &str) -> Result<(), &'static str> {
    let row = review.row;
    let run = &row.run;
    let data = read_json(&dir.join("manifest.json"))?;
    if data["run"] != json!(run) || run.bdf_files.is_empty() {
        return Err("归档清单与本轮信息或 BDF 关联不一致");
    }
    let scales = data["scales"]
        .as_array()
        .filter(|v| v.len() == 3)
        .ok_or(SCORES)?;
    let scores = row.scores.ok_or(SCORES)?;
    let dimension = if emotion == "depression" {
        "sadness"
    } else {
        emotion
    };
    for (i, phase) in ["pre_induction", "baseline", "post"]
        .into_iter()
        .enumerate()
    {
        let item = scales
            .iter()
            .find(|s| s["measurementTime"] == phase)
            .ok_or(SCORES)?;
        let rating: SaveScaleRecordInput =
            serde_json::from_value(item["record"].clone()).map_err(|_| SCORES)?;
        if rating.experiment_run_id.as_ref() != Some(&run.run_id)
            || rating.phase != phase
            || rating.user_id != run.input.user_id
            || rating.subject_id.as_ref() != Some(&run.input.subject_id)
            || rating.condition != run.input.condition
            || rating.emotion != run.input.emotion
            || rating.duration_minutes != run.input.duration_minutes
            || rating.regulation_skipped
            || rating.scale_id != PROBE_SCALE_ID
            || rating.dimension_scores.get(dimension) != Some(&scores[i])
            || validate_measurement(&rating).is_err()
        {
            return Err(SCORES);
        }
    }
    let audit = read_json(&dir.join("bdf_audit.json"))?;
    if audit["readComplete"] != true
        || audit["summary"] != row.audit
        || audit["runId"] != run.run_id
        || audit["filePaths"] != json!(run.bdf_files)
        || audit["skippedCrossFileWindows"] != 0
    {
        return Err("BDF 核验报告已改变或与运行不一致");
    }
    Ok(())
}

pub(super) fn validate(
    parent: &Path,
    review: &Review,
    emotion: &str,
    condition: &str,
) -> Result<(usize, String), &'static str> {
    let dir = review.row.path.as_deref().ok_or(INVALID)?;
    let leaf = dir.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
    // No user-supplied path from the manifest or TSV is ever opened.
    if dir.parent() != Some(parent)
        || !leaf.starts_with("task-")
        || !leaf
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        || !directory(dir)
        || !directory(&dir.join("mne"))
    {
        return Err(INVALID);
    }
    check_manifest(dir, review, emotion)?;
    read_epochs(dir, review, emotion, condition)
}

fn read_epochs(
    dir: &Path,
    review: &Review,
    emotion: &str,
    condition: &str,
) -> Result<(usize, String), &'static str> {
    let row = review.row;
    let run = &row.run;
    let mne = dir.join("mne");
    let summary = read_json(&mne.join("summary.json"))?;
    let parts = summary["files"].as_array().ok_or(WINDOWS)?;
    if parts.len() != run.bdf_files.len()
        || summary["window_seconds"].as_f64() != Some(2.)
        || summary["epoch_count"] != row.analysis["epochCount"]
    {
        return Err(WINDOWS);
    }
    let path = mne.join("epochs.tsv");
    let text = read(&path)?;
    let mut lines = text.lines();
    let header = lines
        .next()
        .ok_or(WINDOWS)?
        .trim_start_matches('\u{feff}')
        .split('\t')
        .collect::<Vec<_>>();
    if header.iter().collect::<HashSet<_>>().len() != header.len() {
        return Err(WINDOWS);
    }
    let mut out = String::new();
    let mut count = 0usize;
    let mut induction = false;
    let mut regulation = false;
    for (ix, part) in parts.iter().enumerate() {
        let file = ix + 1;
        let n = part["epoch_count"].as_u64().ok_or(WINDOWS)?;
        let hz = part["sfreq"]
            .as_f64()
            .filter(|v| v.is_finite() && *v > 0.)
            .ok_or(WINDOWS)?;
        let size = part["samples_per_epoch"]
            .as_u64()
            .filter(|&s| s > 0 && (s as f64 - 2. * hz).abs() < 1e-7)
            .ok_or(WINDOWS)?;
        let segments = part["segments"].as_array().ok_or(WINDOWS)?;
        if part["file_index"] != file
            || part["eeg_channels"].as_array().is_none_or(Vec::is_empty)
            || part["dropped_epochs"] != 0
        {
            return Err("分卷信息异常、无 EEG 通道或有被剔除的窗口");
        }
        let expected = segments.iter().try_fold(0u64, |total, segment| {
            let start = segment["start_sample"].as_u64()?;
            let stop = segment["stop_sample_exclusive"].as_u64()?;
            total.checked_add(stop.checked_sub(start)? / size)
        });
        if expected != Some(n) {
            return Err(WINDOWS);
        }
        let epochs = mne.join(format!("part-{file:02}-epo.fif"));
        if !safe(&mne.join(format!("part-{file:02}-annot.fif")), false)
            || (n > 0 && !safe(&epochs, false))
        {
            return Err(INVALID);
        }
        let mut last_end = 0;
        for epoch in 0..n {
            let line = lines.next().ok_or(WINDOWS)?;
            let fields = line.split('\t').map(tsv_field).collect::<Vec<_>>();
            if fields.len() != header.len() {
                return Err(WINDOWS);
            }
            let get = |key: &str| -> Result<&str, &'static str> {
                header
                    .iter()
                    .position(|&s| s == key)
                    .map(|i| fields[i].as_str())
                    .ok_or(WINDOWS)
            };
            let number = |key| get(key)?.parse::<u64>().map_err(|_| WINDOWS);
            let start = number("start_sample")?;
            let end = number("stop_sample_exclusive")?;
            let kind = get("trial_type")?;
            if get("run_id")? != run.run_id
                || get("target_emotion")? != emotion
                || number("file_index")? != file as u64
                || number("epoch_index")? != epoch
                || start < last_end
                || start.checked_add(size) != Some(end)
                || get("status_hz")?.parse::<f64>().ok() != Some(hz)
                || !matches!(get("quality")?, "accepted" | "n/a")
                || !segments.iter().any(|s| {
                    s["start_sample"]
                        .as_u64()
                        .is_some_and(|a| start >= a && (start - a) % size == 0)
                        && s["stop_sample_exclusive"]
                            .as_u64()
                            .is_some_and(|b| end <= b)
                        && META.iter().all(|&key| get(key).is_ok_and(|v| s[key] == v))
                })
            {
                return Err(WINDOWS);
            }
            if kind == "induction" {
                induction = true;
            } else if kind == condition {
                regulation = true;
            } else {
                return Err(WINDOWS);
            }
            last_end = end;
            count += 1;
            let mut cells = review.keys();
            cells.extend([
                dir.display().to_string(),
                path.display().to_string(),
                (count + 1).to_string(),
                run.bdf_files[ix].clone(),
                epochs.display().to_string(),
                file.to_string(),
                epoch.to_string(),
                start.to_string(),
                end.to_string(),
                hz.to_string(),
                kind.to_string(),
                get("media_id")?.into(),
                get("trial_id")?.into(),
                get("series_id")?.into(),
                get("round")?.into(),
                get("segment_index")?.into(),
                get("start_event_id")?.into(),
                get("stop_event_id")?.into(),
            ]);
            tsv_row(&mut out, &cells);
        }
    }
    if lines.next().is_some() || summary["epoch_count"] != count || !induction || !regulation {
        return Err(WINDOWS);
    }
    Ok((count, out))
}
