//! Frozen event boundaries for a single round of a multi-clip effect evaluation.
//! The worker and the offline audit use the same expected event sequence.
use super::types::{code, EventInput, Run, StartInput, SOFTWARE_EVENTS};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

pub const VERSION: &str = "effect_sequence_v2";

#[derive(PartialEq)]
pub(super) struct Series {
    pub id: String,
    pub rounds: u8,
    pub induction_count: usize,
    pub regulation_count: usize,
}

pub(super) fn series_round(run: &Run) -> Result<(Series, u8), String> {
    let plan = Materials::deserialize(run.input.materials.as_ref().ok_or("缺少本轮材料。")?)
        .map_err(|_| "缺少本轮材料。")?;
    plan.check(&run.input)?;
    Ok((
        Series {
            id: plan.series_id.to_owned(),
            rounds: plan.rounds,
            induction_count: plan.induction.len(),
            regulation_count: plan.regulation.len(),
        },
        plan.round,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Clip<'a> {
    media_id: &'a str,
    path: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Materials<'a> {
    protocol: &'a str,
    series_id: &'a str,
    round: u8,
    rounds: u8,
    #[serde(borrow)]
    induction: Vec<Clip<'a>>,
    #[serde(borrow)]
    regulation: Vec<Clip<'a>>,
}

fn valid_text(s: &str) -> bool {
    !s.is_empty() && s == s.trim() && !s.chars().any(char::is_control)
}

// Paths are metadata only. Never open a stimulus from the IPC payload.
fn valid_path(path: &str) -> bool {
    valid_text(path)
        && (std::path::Path::new(path).is_absolute()
            || path.starts_with('/')
            || (path.as_bytes()[0].is_ascii_alphabetic()
                && matches!(path.as_bytes().get(1..3), Some(b":/" | b":\\"))))
        && !path.ends_with(['/', '\\'])
        && !path.split(['/', '\\']).any(|s| matches!(s, "." | ".."))
}

impl Materials<'_> {
    fn check(&self, input: &StartInput) -> Result<(), String> {
        if self.protocol != VERSION
            || input.kind != "effect_evaluation"
            || !input
                .duration_minutes
                .is_some_and(|m| (1.0..=30.0).contains(&m) && m.fract() == 0.)
            || !valid_text(self.series_id)
            || !(1..=6).contains(&self.rounds)
            || !(1..=self.rounds).contains(&self.round)
            || !(1..=3).contains(&self.induction.len())
            || !match input.condition.as_deref() {
                Some("natural_recovery") => self.regulation.is_empty(),
                Some("regulation") => (1..=12).contains(&self.regulation.len()),
                _ => false,
            }
        {
            return Err("多素材实验的协议、轮次或片段数量不符。".into());
        }
        let mut paths = HashSet::new();
        for clips in [&self.induction, &self.regulation] {
            let mut ids = HashSet::new();
            for clip in clips {
                if !valid_text(clip.media_id)
                    || !valid_path(clip.path)
                    || !ids.insert(clip.media_id)
                    || !paths.insert(clip.path.replace('\\', "/").to_lowercase())
                {
                    return Err("素材标识或路径无效、重复，请重新准备本轮素材。".into());
                }
            }
        }
        Ok(())
    }

    fn check_new_run(&self, conn: &Connection, input: &StartInput) -> Result<(), String> {
        let recording = if input.mode == "formal" {
            let path = input
                .expected_recording_name
                .as_deref()
                .filter(|p| valid_path(p) && p.to_ascii_lowercase().ends_with(".bdf"))
                .ok_or("请为本轮重新准备并确认正式 BDF 路径。")?;
            Some(path.replace('\\', "/"))
        } else {
            None
        };
        let duplicate: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM experiment_runs
             WHERE (user_id=?1 AND status='completed' AND json_extract(data,'$.materials.seriesId')=?2
                       AND json_extract(data,'$.materials.round')=?3)
                OR (?4 IS NOT NULL AND json_extract(data,'$.mode')='formal' AND
                     (replace(json_extract(data,'$.expectedRecordingName'),char(92),'/')=?4 COLLATE NOCASE
                      OR EXISTS(SELECT 1 FROM json_each(data,'$.bdfFiles')
                                WHERE replace(value,char(92),'/')=?4 COLLATE NOCASE))))",
            params![input.user_id, self.series_id, self.round, recording],
            |r| r.get(0),
        ).map_err(|e| e.to_string())?;
        if duplicate {
            return Err("本轮已完成或 BDF 路径已用过，请核对实验轮次并使用新路径。".into());
        }
        Ok(())
    }
}

struct Boundary {
    event: &'static str,
    phase_id: String,
    media_id: Option<String>,
    media_path: Option<String>,
    slot_ms: Option<f64>,
}

impl Boundary {
    fn check(&self, input: &EventInput, skipped: bool) -> Result<(), String> {
        if input.event != self.event
            || input.phase_instance_id != self.phase_id
            || input.media_id != self.media_id
            || input.trial_id.is_some()
        {
            return Err(format!("本轮阶段或素材不匹配，当前应记录 {}。", self.event));
        }
        if let Some(path) = &self.media_path {
            let info = input.details.as_ref().ok_or("缺少片段播放信息。")?;
            let slot = info.get("slotMs").ok_or("缺少片段时长信息。")?;
            // The webview and serde_json may round non-integral slot lengths differently.
            const EPSILON_MS: f64 = 0.001;
            let slot_matches = match self.slot_ms {
                Some(ms) => slot.as_f64().is_some_and(|t| (ms - t).abs() <= EPSILON_MS),
                None => slot.is_null(),
            };
            let detail_matches = if self.event.ends_with("_start") {
                info["path"] == *path
            } else {
                info["skipped"] == skipped
                    && info["elapsedMs"].as_f64().is_some_and(|t| {
                        t >= 0. && (skipped || self.slot_ms.is_none_or(|ms| t + EPSILON_MS >= ms))
                    })
            };
            if !slot_matches
                || !detail_matches
                || info["index"]
                    .as_u64()
                    .is_none_or(|i| !self.phase_id.ends_with(&format!(":{i}")))
            {
                return Err("片段序号、路径、计时或跳过状态与本轮记录不符。".into());
            }
        }
        Ok(())
    }
}

pub struct Sequence {
    boundaries: Vec<Boundary>,
    cursor: usize,
    skipped: bool,
    condition_skipped: bool,
    failed: bool,
}

impl Sequence {
    pub fn prepare(
        conn: &Connection,
        run_id: &str,
        input: &StartInput,
    ) -> Result<Option<Self>, String> {
        let Some(value) = input.materials.as_ref() else {
            return Ok(None);
        };
        if input.kind != "effect_evaluation" {
            if value.get("protocol").is_some() || value.get("seriesId").is_some() {
                return Err("多素材序列仅适用于效果评价。".into());
            }
            return Ok(None);
        }
        // Keep the v1 induction material list unchanged.
        if value.is_array() {
            return Ok(None);
        }
        let materials = Materials::deserialize(value).map_err(|_| "多素材实验配置不完整。")?;
        let sequence = Self::build(&materials, run_id, input)?;
        materials.check_new_run(conn, input)?;
        Ok(Some(sequence))
    }

    fn build(materials: &Materials<'_>, run_id: &str, input: &StartInput) -> Result<Self, String> {
        materials.check(input)?;
        let video = match input.emotion.as_deref() {
            Some("anxiety") => "anxiety_video_start",
            Some("depression") => "depression_video_start",
            Some("fear") => "fear_video_start",
            _ => return Err("无法识别诱发类别。".into()),
        };
        let (start, end) = match input.method.as_deref() {
            None if input.condition.as_deref() == Some("natural_recovery") => {
                ("natural_recovery_start", "natural_recovery_end")
            }
            Some("video") => ("video_regulation_start", "video_regulation_end"),
            Some("music") => ("music_regulation_start", "music_regulation_end"),
            _ => return Err("无法识别调控方式。".into()),
        };
        let mut boundaries = Vec::new();
        let slot_ms = input
            .duration_minutes
            .map(|m| m * 60_000.0 / materials.regulation.len().max(1) as f64);
        let mut add = |event, phase: &str, clip: Option<&Clip>| {
            boundaries.push(Boundary {
                event,
                phase_id: format!("{run_id}:{phase}"),
                media_id: clip.map(|c| c.media_id.to_owned()),
                media_path: clip.map(|c| c.path.to_owned()),
                slot_ms: if phase.starts_with("condition:") {
                    slot_ms
                } else {
                    None
                },
            })
        };
        add("run_start", "lifecycle", None);
        add("pre_induction_scale_start", "pre_induction_scale", None);
        add("pre_induction_scale_submit", "pre_induction_scale", None);
        for (i, clip) in materials.induction.iter().enumerate() {
            let phase = format!("induction:{i}");
            add(video, &phase, Some(clip));
            add("induction_video_end", &phase, Some(clip));
        }
        add("pre_scale_start", "pre_scale", None);
        add("pre_scale_submit", "pre_scale", None);
        if materials.regulation.is_empty() {
            add("natural_recovery_start", "condition", None);
            add("natural_recovery_end", "condition", None);
        }
        for (i, clip) in materials.regulation.iter().enumerate() {
            let phase = format!("condition:{i}");
            add(start, &phase, Some(clip));
            add(end, &phase, Some(clip));
        }
        add("post_scale_start", "post_scale", None);
        add("post_scale_submit", "post_scale", None);
        add("run_end", "lifecycle", None);
        Ok(Self {
            boundaries,
            cursor: 0,
            skipped: false,
            condition_skipped: false,
            failed: false,
        })
    }

    pub fn check(&self, input: &EventInput, rehearsal: bool) -> Result<(), String> {
        if input.event == "run_abort" {
            return Ok(());
        }
        if self.failed {
            return Err("本轮播放失败，只能中止实验。".into());
        }
        let next = self.boundaries.get(self.cursor).ok_or("本轮已结束。")?;
        if input.event == "playback_error" {
            if input.phase_instance_id != format!("{}:playback_error", input.run_id)
                || input.media_id.is_some() && input.media_id != next.media_id
            {
                return Err("播放错误与当前片段不符。".into());
            }
            if let Some(info) = &input.details {
                if let (Some(phase), Some(index)) = (info["phase"].as_str(), info["index"].as_u64())
                {
                    if next.phase_id != format!("{}:{phase}:{index}", input.run_id) {
                        return Err("播放错误与当前序号不符。".into());
                    }
                }
            }
            return Ok(());
        }
        if input.event == "trial_skip" {
            let natural = next.event == "natural_recovery_end"
                && input.phase_instance_id == format!("{}:condition_skip", input.run_id);
            let clip = next.media_id.is_some()
                && next.event.ends_with("_end")
                && input.phase_instance_id == next.phase_id;
            if !rehearsal
                || self.skipped
                || !(natural || clip)
                || input.media_id != next.media_id
                || input.trial_id.is_some()
            {
                return Err("仅排练时可跳过当前正在进行的片段。".into());
            }
            return Ok(());
        }
        if input.event == "run_end" && self.condition_skipped {
            return Err("跳过调控的排练须按中止关闭。".into());
        }
        next.check(input, self.skipped)
    }

    // Advance only after the write result is durable. An idempotent replay never advances.
    pub fn recorded(&mut self, event: &str) {
        match event {
            "playback_error" => self.failed = true,
            "trial_skip" => {
                self.skipped = true;
                self.condition_skipped |=
                    self.boundaries[self.cursor].event != "induction_video_end";
            }
            "run_abort" => (),
            _ => {
                self.cursor += 1;
                self.skipped = false;
            }
        }
    }
}

/// Check the unfiltered log, including T0. Matching just the low-byte sequence
/// cannot distinguish two same-emotion clips in the wrong order.
pub fn audit(data: &Value) -> Result<(), String> {
    let run: Run =
        serde_json::from_value(data["run"].clone()).map_err(|_| "多素材实验记录不完整。")?;
    let materials = Materials::deserialize(&data["run"]["materials"])
        .map_err(|_| "多素材实验缺少完整的本轮素材。")?;
    let sequence = Sequence::build(&materials, &run.run_id, &run.input)?;
    let rows = data["events"].as_array().ok_or("缺少本轮事件。")?;
    if rows.len() != sequence.boundaries.len() {
        return Err("本轮事件数量不匹配，请核对三时点评分和每段素材。".into());
    }
    let mut ids = HashSet::new();
    for (i, (row, boundary)) in rows.iter().zip(&sequence.boundaries).enumerate() {
        let input = EventInput::deserialize(row).map_err(|_| "本轮事件缺少标识。")?;
        boundary.check(&input, false)?;
        let written = if SOFTWARE_EVENTS.contains(&boundary.event) {
            row["code"].is_null() && row["result"] == "logged"
        } else {
            row["code"] == code(boundary.event)? && row["result"] == "written"
        };
        if !written
            || input.run_id != run.run_id
            || row["sequence"] != i + 1
            || !valid_text(&input.event_id)
            || !ids.insert(input.event_id)
        {
            return Err(format!("第 {} 个事件的写入结果、编号或顺序不符。", i + 1));
        }
    }
    let scales = data["scales"].as_array().ok_or("缺少本轮量表记录。")?;
    let scale_id = &data["scales"][0]["record"]["scaleId"];
    let mut scale_ids = HashSet::new();
    if scales.len() != 3
        || ["pre_induction", "baseline", "post"].iter().any(|phase| {
            !scales.iter().any(|item| {
                let rec = &item["record"];
                item["measurementTime"] == *phase
                    && rec["phase"] == *phase
                    && item["recordId"] == rec["id"]
                    && rec["id"]
                        .as_str()
                        .is_some_and(|id| valid_text(id) && scale_ids.insert(id))
                    && rec["experimentRunId"] == run.run_id
                    && rec["userId"] == run.input.user_id
                    && rec["subjectId"] == run.input.subject_id
                    && rec["scaleId"] == *scale_id
                    && crate::scale_records::SaveScaleRecordInput::deserialize(rec).is_ok_and(
                        |rating| crate::scale_records::validate_measurement(&rating).is_ok(),
                    )
                    && rec["emotion"] == data["run"]["emotion"]
                    && rec["condition"] == data["run"]["condition"]
                    && rec["regulationSkipped"] == false
                    && rec["durationMinutes"].as_f64() == run.input.duration_minutes
            })
        })
    {
        return Err("本轮三时点评分缺失或关联不匹配。".into());
    }
    Ok(())
}
