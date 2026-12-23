use super::{
    bdf_verify::{scan, Pulse, StatusScan},
    effect_sequence,
    types::{code, SOFTWARE_EVENTS},
};
use serde_json::{json, Value};
use std::{fs, path::Path};

// Conservative mismatch guard for two recordings with the same code order.
// This is not a physical latency estimate or an ERP acceptance threshold.
const MAX_GAP_DIFFERENCE_MS: f64 = 1000.0;

struct Edge<'a> {
    file: usize,
    hz: f64,
    pulse: &'a Pulse,
    gap_difference_ms: Option<f64>,
    low_gap_samples: Option<u64>,
}

fn field(v: &Value) -> String {
    match v {
        Value::Null => "n/a".into(),
        Value::String(s) => s.replace(['\t', '\r', '\n'], " "),
        _ => v.to_string(),
    }
}

fn protocol(data: &Value, events: &[&Value]) -> Result<(), String> {
    let run = &data["run"];
    if run["mode"] != "formal"
        || run["status"] != "completed"
        || run["eventMappingVersion"] != "biosemi_events_v1"
    {
        return Err("仅对已完成且编码版本已知的正式实验生成切段表。".into());
    }
    for e in events {
        if e["result"] != "written"
            || e["runId"] != run["runId"]
            || code(e["event"].as_str().unwrap_or(""))
                .ok()
                .is_none_or(|c| e["code"] != c)
        {
            return Err("日志中存在未确认写入或与码表不符的标记。".into());
        }
    }
    if run["protocolVersion"] == effect_sequence::VERSION {
        return effect_sequence::audit(data);
    }
    if run["materials"].get("protocol").is_some()
        || (run["kind"] == "effect_evaluation" && run["materials"].is_object())
    {
        return Err("素材序列与实验协议版本不匹配。".into());
    }
    let mut expected = vec![60u8];
    match run["kind"].as_str() {
        Some("effect_evaluation") => {
            let video = match run["emotion"].as_str() {
                Some("depression") => 1,
                Some("anxiety") => 2,
                Some("fear") => 5,
                _ => return Err("无法识别诱发类别。".into()),
            };
            let condition = match (run["condition"].as_str(), run["method"].as_str()) {
                (Some("natural_recovery"), _) => 51,
                (Some("regulation"), Some("video")) => 41,
                (Some("regulation"), Some("music")) => 31,
                _ => return Err("无法识别实验条件。".into()),
            };
            expected.extend([video, 10, 70, 71, condition, condition + 1, 72, 73]);
        }
        Some("personal_calibration" | "held_out_generation") => {
            let blocks: &[u8] = if run["kind"] == "personal_calibration" {
                &[3]
            } else {
                &[2, 1, 5]
            };
            let trials = data["trials"].as_array().ok_or("缺少试次记录。")?;
            if trials.len() != blocks.len() * 5 {
                return Err("试次数不符合本次范式。".into());
            }
            for (index, trial) in trials.iter().enumerate() {
                let video = blocks[index / 5];
                let offset = expected.len();
                expected.extend([93, 20, 23, 21, video, 10, 22, 94, 74, 75]);
                let id = trial["trialId"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or("试次编号缺失。")?;
                if trial["trialIndex"] != index
                    || trial["presentationStatus"] != "completed"
                    || trial["triggerClass"] != video
                    || trial["videoId"].as_str().is_none_or(str::is_empty)
                    || code(&format!(
                        "{}_video_start",
                        trial["emotion"].as_str().unwrap_or("")
                    ))
                    .ok()
                        != Some(video)
                    || events.get(offset..expected.len()).is_none_or(|rows| {
                        rows.iter()
                            .any(|e| e["trialId"] != id || e["mediaId"] != trial["videoId"])
                    })
                {
                    return Err(format!("第 {} 个试次与事件、素材或类别不符。", index + 1));
                }
            }
        }
        _ => return Err("无法识别实验类型。".into()),
    }
    expected.push(61);
    if expected.len() != events.len() || expected.iter().zip(events).any(|(c, e)| e["code"] != *c) {
        return Err("软件标记序列与实验方案不符。".into());
    }
    Ok(())
}

fn check(
    data: &Value,
    events: &[&Value],
    scans: &[StatusScan],
    edges: &mut [Edge],
) -> Result<(), String> {
    for pair in scans.windows(2) {
        if pair[0].starts_at()? >= pair[1].starts_at()? {
            return Err("BDF 分卷开始时间重复或逆序，请按实际采集顺序重新关联。".into());
        }
    }
    for i in 0..events.len().max(edges.len()) {
        let want = events.get(i).and_then(|e| e["code"].as_u64());
        let got = edges.get(i).map(|e| u64::from(e.pulse.code));
        if want != got {
            let label =
                |value: Option<u64>| value.map_or_else(|| "缺失".to_owned(), |v| v.to_string());
            return Err(format!(
                "第 {} 个标记起不一致，日志 {}，BDF {}。请核对文件与标记。",
                i + 1,
                label(want),
                label(got)
            ));
        }
    }
    for s in scans {
        if s.boundary_high || s.nonzero_transitions > 0 {
            return Err("文件边界存在未闭合脉冲，或相邻标记间未回零。请人工核对。".into());
        }
        if s.channels != scans[0].channels || s.pulses.is_empty() {
            return Err("分卷通道不一致或存在无标记分卷，请核对关联顺序和文件归属。".into());
        }
    }
    protocol(data, events)?;
    for i in 0..edges.len().saturating_sub(1) {
        let pair = &edges[i..=i + 1];
        if pair[0].file != pair[1].file {
            continue;
        }
        let gap = (pair[1].pulse.sample - pair[0].pulse.sample) as f64 * 1000.0 / pair[0].hz;
        let (Some(a), Some(b)) = (
            events[i]["backendElapsedMs"].as_f64(),
            events[i + 1]["backendElapsedMs"].as_f64(),
        ) else {
            return Err("缺少后端单调时间，无法交叉核验事件间隔。".into());
        };
        if b < a || (gap - (b - a)).abs() > MAX_GAP_DIFFERENCE_MS {
            return Err(format!(
                "第 {} 和 {} 个标记间隔异常，日志 {:.1} ms，BDF {:.1} ms。请核对运行与文件。",
                i + 1,
                i + 2,
                b - a,
                gap
            ));
        }
        edges[i + 1].gap_difference_ms = Some(gap - (b - a));
    }
    Ok(())
}

fn window(code: u8) -> Option<&'static str> {
    match code {
        1 | 2 | 3 | 5 => Some("induction"),
        20 => Some("baseline_rest"),
        21 => Some("hint_to_video"),
        22 => Some("post_rest"),
        31 => Some("music_regulation"),
        41 => Some("video_regulation"),
        51 => Some("natural_recovery"),
        70 => Some("pre_scale"),
        72 => Some("post_scale"),
        74 => Some("sam"),
        _ => None,
    }
}

// Protocol validation ensures each listed start is immediately followed by
// its own end (or first video edge for the hint-to-video interval).
fn write_tables(
    dest: &Path,
    data: &Value,
    events: &[&Value],
    edges: &[Edge],
) -> Result<usize, String> {
    let run = &data["run"];
    let mut points=String::from("onset\tduration\ttrial_type\tvalue\tstatus_sample\tfile_index\tstatus_hz\twidth_samples\twidth_ms\trun_id\tsequence\tevent_id\ttrial_id\tmedia_id\tsource\tframe_wait_ms\tqueue_wait_ms\tgap_difference_ms");
    let mut periods=String::from("onset\tduration\ttrial_type\tstart_status_sample\tstop_status_sample_exclusive\tfile_index\tstatus_hz\trun_id\ttrial_id\tmedia_id\ttarget_emotion\tquality\tsam_valence\tsam_arousal\tsam_dominance\tstart_event_id\tstop_event_id\tsource");
    let sequence =
        (run["protocolVersion"] == effect_sequence::VERSION).then_some(&run["materials"]);
    if sequence.is_some() {
        for header in [&mut points, &mut periods] {
            header.push_str("\tseries_id\tround\tsegment_index");
        }
    }
    points.push_str("\tlow_gap_samples\n");
    periods.push_str("\theld_ms\n");
    let mut split = 0;
    for (i, (e, edge)) in events.iter().zip(edges).enumerate() {
        let columns = if let Some(plan) = sequence {
            // audit() has already verified the exact phase and media identifiers.
            let segment = if e["mediaId"].is_string() {
                e["phaseInstanceId"]
                    .as_str()
                    .and_then(|phase| phase.rsplit(':').next())
                    .unwrap_or("n/a")
            } else {
                "n/a"
            };
            format!(
                "\t{}\t{}\t{}",
                field(&plan["seriesId"]),
                field(&plan["round"]),
                segment
            )
        } else {
            String::new()
        };
        let p = edge.pulse;
        let onset = p.sample as f64 / edge.hz;
        let gap_difference = edge
            .gap_difference_ms
            .map_or_else(|| "n/a".into(), |v| format!("{v:.3}"));
        points.push_str(&format!(
            "{}\t0\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}{columns}\t{}\n",
            onset,
            field(&e["event"]),
            p.code,
            p.sample,
            edge.file,
            edge.hz,
            p.width_samples,
            p.width_ms,
            field(&e["runId"]),
            field(&e["sequence"]),
            field(&e["eventId"]),
            field(&e["trialId"]),
            field(&e["mediaId"]),
            field(&e["source"]),
            field(&e["details"]["onset"]["observedAfterPlayingMs"]),
            field(&e["queueWaitMs"]),
            gap_difference,
            edge.low_gap_samples
                .map_or_else(|| "n/a".into(), |n| n.to_string())
        ));
        let Some(kind) = window(p.code) else {
            continue;
        };
        let end = &edges[i + 1];
        if edge.file != end.file {
            split += 1;
            continue;
        }
        let duration = (end.pulse.sample - p.sample) as f64 / edge.hz;
        let trial = data["trials"]
            .as_array()
            .and_then(|t| t.iter().find(|v| v["trialId"] == e["trialId"]))
            .unwrap_or(&Value::Null);
        let sam = &trial["selfReport"];
        let target = if trial.is_null() {
            &run["emotion"]
        } else {
            &trial["emotion"]
        };
        // Playback telemetry is optional. Keep the measured BDF interval unchanged.
        let held_ms = events[i + 1]["details"]["media"]["heldMs"]
            .as_f64()
            .filter(|ms| *ms >= 0.0)
            .map_or_else(|| "n/a".into(), |ms| ms.to_string());
        periods.push_str(&format!(
            "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}{columns}\t{held_ms}\n",
            onset,
            duration,
            kind,
            p.sample,
            end.pulse.sample,
            edge.file,
            edge.hz,
            field(&e["runId"]),
            field(&e["trialId"]),
            field(&e["mediaId"]),
            field(target),
            field(&trial["quality"]),
            field(&sam["valence"]),
            field(&sam["arousal"]),
            field(&sam["dominance"]),
            field(&e["eventId"]),
            field(&events[i + 1]["eventId"]),
            field(&e["source"])
        ));
    }
    fs::write(dest.join("bdf_events.tsv"), points).map_err(|e| e.to_string())?;
    fs::write(dest.join("bdf_windows.tsv"), periods).map_err(|e| e.to_string())?;
    Ok(split)
}

pub fn export(dest: &Path, data: &Value) -> Result<Option<Value>, String> {
    let Some(paths) = data["run"]["bdfFiles"].as_array().filter(|p| !p.is_empty()) else {
        return Ok(None);
    };
    let events: Vec<_> = data["events"]
        .as_array()
        .ok_or("缺少事件记录。")?
        .iter()
        .filter(|e| {
            !e["code"].is_null() || !SOFTWARE_EVENTS.contains(&e["event"].as_str().unwrap_or(""))
        })
        .collect();
    let mut scans = Vec::new();
    let mut error = None;
    for (i, path) in paths.iter().enumerate() {
        match scan(Path::new(path.as_str().unwrap_or(""))) {
            Ok(s) => scans.push(s),
            Err(reason) => {
                error = Some(format!(
                    "第 {} 个 BDF 无法核对。{reason} 仅统计此前已读文件。",
                    i + 1
                ));
                break;
            }
        }
    }
    let mut edges: Vec<_> = scans
        .iter()
        .enumerate()
        .flat_map(|(index, s)| {
            s.pulses.iter().enumerate().map(move |(i, pulse)| Edge {
                file: index + 1,
                hz: s.status_hz,
                pulse,
                gap_difference_ms: None,
                low_gap_samples: i.checked_sub(1).map(|j| {
                    let prev = &s.pulses[j];
                    pulse.sample - prev.sample - prev.width_samples
                }),
            })
        })
        .collect();
    let result = match error {
        Some(msg) => Err(msg),
        None => check(data, &events, &scans, &mut edges),
    };
    let mut skipped = 0;
    let mut message = match &result {
        Ok(()) => {
            skipped = write_tables(dest, data, &events, &edges)?;
            if skipped > 0 {
                format!("标记序列一致。已跳过 {skipped} 个跨卷区间，请人工核对。")
            } else {
                "标记序列一致。已导出采样点和区间，请另查文件归属、刺激时序与脑电质量。".into()
            }
        }
        Err(msg) => format!("{msg} 未生成自动切段表。"),
    };
    let min_gap = edges.iter().filter_map(|e| e.low_gap_samples).min();
    let min_width = edges.iter().map(|e| e.pulse.width_ms).reduce(f64::min);
    let max_width = edges.iter().map(|e| e.pulse.width_ms).reduce(f64::max);
    if result.is_ok() {
        if let (Some(gap), Some(low), Some(high)) = (min_gap, min_width, max_width) {
            message.push_str(&format!(
                "脉宽 {low:.2}–{high:.2} ms，卷内最短回零间隔 {gap} 个采样点。"
            ));
        }
    }
    let summary = json!({"matched":result.is_ok(),"expected":events.len(),"observed":edges.len(),
        "message":message, "skippedCrossFileWindows":skipped});
    let timing = json!({
        "minLowGapSamples": min_gap,
        "minPulseWidthMs": min_width,
        "maxPulseWidthMs": max_width,
    });
    let audit = json!({"summary":summary,"timing":timing,"runId":data["run"]["runId"],"mask":255,"sampleBase":0,"fileIndexBase":1,
        "maxGapDifferenceMs":MAX_GAP_DIFFERENCE_MS,"expectedCodes":events.iter().map(|e|&e["code"]).collect::<Vec<_>>(),
        "filePaths":paths,"readComplete":paths.len()==scans.len(),"skippedCrossFileWindows":skipped,"files":scans});
    fs::write(
        dest.join("bdf_audit.json"),
        serde_json::to_vec_pretty(&audit).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(summary))
}
