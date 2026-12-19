use super::types::{EventInput, Run, StartInput};
use rusqlite::{params, Connection};

pub(super) fn validate_duration(input: &StartInput) -> Result<(), String> {
    let Some(minutes) = input.duration_minutes else {
        return Ok(());
    };
    if (1.0..=30.0).contains(&minutes)
        && (input.kind != "effect_evaluation" || minutes.fract() == 0.0)
    {
        return Ok(());
    }
    // Only the original single-material protocol accepts a 30-second window.
    if minutes == 0.5
        && input.kind == "effect_evaluation"
        && input.condition.as_deref() == Some("regulation")
        && input.method.as_deref() == Some("music")
        && input
            .materials
            .as_ref()
            .is_none_or(|value| value.is_array())
    {
        return Ok(());
    }
    Err("时长须为 1 到 30 分钟，单轮音乐调控还可选择 30 秒。".into())
}

// The UNIQUE(run_id,phase_id,event) index resolves a boundary without
// deserializing all earlier trials on the time-critical trigger worker.
fn phase_started(conn: &Connection, input: &EventInput, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM experiment_events WHERE run_id=?1 AND phase_id=?2 AND event=?3)",
        params![input.run_id,input.phase_instance_id,name], |r| r.get(0)
    ).map_err(|e|e.to_string())
}

pub fn require_measurement(conn: &Connection, run: &Run, name: &str) -> Result<(), String> {
    let phase = match name {
        "pre_induction_scale_submit" => "pre_induction",
        "pre_scale_submit" => "baseline",
        "post_scale_submit" => "post",
        _ => return Ok(()),
    };
    if super::records::phase_record_id(conn, &run.run_id, phase)?.is_none() {
        return Err("该时点的作答尚未保存。".into());
    }
    Ok(())
}

pub fn validate(conn: &Connection, run: &Run, input: &EventInput) -> Result<(), String> {
    let name = input.event.as_str();
    if name == "trial_skip" && !super::is_development_rehearsal(&run.input.mode) {
        return Err("仅开发版排练允许跳过实验步骤。".into());
    }
    if run.input.mode == "formal" && ["media_pause", "media_resume", "media_change"].contains(&name)
    {
        return Err(
            "Formal experiments use fixed material without pause, resume or replacement.".into(),
        );
    }
    let trial_events = [
        "baseline_rest_start",
        "baseline_rest_end",
        "hint_start",
        "post_rest_start",
        "sam_start",
        "sam_submit",
        "trial_start",
        "trial_end",
    ];
    let condition_events = [
        "pre_induction_scale_start",
        "pre_induction_scale_submit",
        "music_regulation_start",
        "music_regulation_end",
        "video_regulation_start",
        "video_regulation_end",
        "natural_recovery_start",
        "natural_recovery_end",
        "pre_scale_start",
        "pre_scale_submit",
        "post_scale_start",
        "post_scale_submit",
    ];
    if (run.input.kind == "effect_evaluation" && trial_events.contains(&name))
        || (run.input.kind != "effect_evaluation" && condition_events.contains(&name))
    {
        return Err("Event is not allowed in this experiment kind.".into());
    }
    if (name.ends_with("video_start")
        || name == "music_regulation_start"
        || name == "video_regulation_start")
        && input
            .media_id
            .as_deref()
            .is_none_or(|id| id.trim().is_empty())
    {
        return Err("Media start requires a material ID.".into());
    }
    if run.input.kind == "effect_evaluation" {
        let expected = match name {
            "depression_video_start" => Some(("emotion", "depression")),
            "anxiety_video_start" => Some(("emotion", "anxiety")),
            "fear_video_start" => Some(("emotion", "fear")),
            "music_regulation_start" | "music_regulation_end" => Some(("method", "music")),
            "video_regulation_start" | "video_regulation_end" => Some(("method", "video")),
            _ => None,
        };
        if name == "calm_video_start" {
            return Err("Calm calibration is a separate paradigm.".into());
        }
        if let Some((field, expected)) = expected {
            let actual = if field == "emotion" {
                run.input.emotion.as_deref()
            } else {
                run.input.method.as_deref()
            };
            if actual != Some(expected) {
                return Err("Event conflicts with frozen run parameters.".into());
            }
        }
        if name.starts_with("natural_recovery_")
            && run.input.condition.as_deref() != Some("natural_recovery")
        {
            return Err("Run is not natural recovery.".into());
        }
        if name.contains("regulation_") && run.input.condition.as_deref() != Some("regulation") {
            return Err("Run has no regulation condition.".into());
        }
    }
    if run.input.kind == "effect_evaluation" {
        let mut stmt = conn
            .prepare("SELECT event FROM experiment_events WHERE run_id=?1")
            .map_err(|e| e.to_string())?;
        let previous = stmt
            .query_map([&run.run_id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let has = |event: &str| previous.iter().any(|e| e == event);
        let presented = previous.iter().any(|e| e.ends_with("video_start"));
        if name.starts_with("pre_induction_scale_") && (has(name) || presented) {
            return Err("Pre-induction rating is only available once before the induction.".into());
        }
        if name.ends_with("video_start") && !has("pre_induction_scale_submit") {
            return Err("请先提交诱发前评分。".into());
        }
        require_measurement(conn, run, name)?;
        if name.ends_with("video_start") && (has("induction_video_end") || presented) {
            return Err("Induction was already presented or closed.".into());
        }
        let required = match name {
            "pre_scale_start" => Some("induction_video_end"),
            "music_regulation_start" | "video_regulation_start" | "natural_recovery_start" => {
                Some("pre_scale_submit")
            }
            _ => None,
        };
        if required.is_some_and(|event| !has(event)) {
            return Err("Event arrived before its preceding stage completed.".into());
        }
        if name == "post_scale_start"
            && ![
                "music_regulation_end",
                "video_regulation_end",
                "natural_recovery_end",
            ]
            .iter()
            .any(|event| has(event))
        {
            return Err("Post measurement requires the condition end.".into());
        }
        if name == "run_end" && !has("post_scale_submit") {
            return Err("Complete post-measurement before finishing the experiment.".into());
        }
    }
    let required = match name {
        "pre_induction_scale_submit" => Some("pre_induction_scale_start"),
        "music_regulation_end" => Some("music_regulation_start"),
        "video_regulation_end" => Some("video_regulation_start"),
        "natural_recovery_end" => Some("natural_recovery_start"),
        "pre_scale_submit" => Some("pre_scale_start"),
        "post_scale_submit" => Some("post_scale_start"),
        "sam_submit" => Some("sam_start"),
        "trial_end" => Some("trial_start"),
        _ => None,
    };
    if let Some(required) = required {
        if !phase_started(conn, input, required)? {
            return Err("End or submit has no matching phase start.".into());
        }
    }
    if name == "induction_video_end" {
        let started:bool=conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM experiment_events WHERE run_id=?1 AND phase_id=?2
             AND event IN ('depression_video_start','anxiety_video_start','fear_video_start','calm_video_start'))",
            params![input.run_id,input.phase_instance_id], |r|r.get(0)
        ).map_err(|e|e.to_string())?;
        if !started {
            return Err("Induction end has no matching onset.".into());
        }
    }
    Ok(())
}
