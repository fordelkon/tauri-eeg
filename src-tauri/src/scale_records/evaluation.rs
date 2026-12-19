use super::{
    deq, parse_dimension_scores, EmotionChange, SaveScaleRecordInput, ScaleRecord, DEQ_SCALE_ID,
    DEQ_TARGET_SCALE_ID, PHASE_BASELINE, PHASE_POST, PHASE_PRE_INDUCTION,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

pub const PROBE_SCALE_ID: &str = "effect_emotion_probe_zh_v1";
pub const EFFECT_SCALES: [&str; 3] = [DEQ_SCALE_ID, DEQ_TARGET_SCALE_ID, PROBE_SCALE_ID];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectScores {
    pub subject_id: Option<String>,
    pub scale_id: String,
    pub emotion_changes: Vec<EmotionChange>,
}

pub(super) fn target_dimension(emotion: Option<&str>) -> Result<&'static str, String> {
    match emotion {
        Some("anxiety") => Ok("anxiety"),
        Some("depression") => Ok("sadness"),
        Some("fear") => Ok("fear"),
        _ => Err("Invalid target emotion.".into()),
    }
}

fn probe_score(
    target: &str,
    phase: &str,
    measured: Option<&[String]>,
    scores: &BTreeMap<String, f64>,
    raw: &Value,
) -> Result<f64, String> {
    let key = match phase {
        PHASE_PRE_INDUCTION => "beforeIntensity",
        PHASE_BASELINE => "afterVideoIntensity",
        PHASE_POST => "afterConditionIntensity",
        _ => return Err("评分时点无效。".into()),
    };
    if !matches!(measured, Some([name]) if name == target)
        || scores.len() != 1
        || raw["timeframe"] != "now"
        || raw["ratings"]
            .as_object()
            .is_none_or(|values| values.len() != 1)
    {
        return Err("请按当前时点的目标情绪问题填写评分。".into());
    }
    raw["ratings"][key]
        .as_u64()
        .filter(|n| (1..=7).contains(n) && scores.get(target) == Some(&(*n as f64)))
        .map(|n| n as f64)
        .ok_or_else(|| "题目作答与分数不匹配，评分须为 1 到 7 的整数。".into())
}

pub fn validate_measurement(input: &SaveScaleRecordInput) -> Result<(), String> {
    if input.scale_id.trim() != PROBE_SCALE_ID {
        return deq::validate_deq(input);
    }
    probe_score(
        target_dimension(input.emotion.as_deref())?,
        input.phase.trim(),
        input.measured_dimensions.as_deref(),
        &input.dimension_scores,
        &input.raw_answers,
    )?;
    Ok(())
}

/// Different prompts about the same emotion support exploratory raw-score
/// comparisons. Keep their instrument ID distinct from the original DEQ.
pub fn effect_scores(
    first: &ScaleRecord,
    baseline: &ScaleRecord,
    post: &ScaleRecord,
) -> Result<EffectScores, String> {
    if first.phase != PHASE_PRE_INDUCTION
        || baseline.phase != PHASE_BASELINE
        || post.phase != PHASE_POST
        || [baseline, post].iter().any(|r| {
            r.scale_id != first.scale_id
                || r.user_id != first.user_id
                || r.subject_id != first.subject_id
                || r.condition != first.condition
                || r.emotion != first.emotion
                || r.experiment_run_id != first.experiment_run_id
        })
    {
        return Err("三次评分必须属于同一实验并使用同一版本的量表。".into());
    }
    let emotion_changes = if first.scale_id == PROBE_SCALE_ID {
        let target = target_dimension(first.emotion.as_deref())?;
        let read = |record: &ScaleRecord| {
            probe_score(
                target,
                &record.phase,
                record.measured_dimensions.as_deref(),
                &parse_dimension_scores(&record.dimension_scores)?,
                &record.raw_answers.value()?,
            )
        };
        vec![EmotionChange::new(
            target,
            read(first)?,
            read(baseline)?,
            read(post)?,
        )]
    } else {
        deq::emotion_changes(first, baseline, post)?
    };
    Ok(EffectScores {
        subject_id: post.subject_id.clone(),
        scale_id: post.scale_id.clone(),
        emotion_changes,
    })
}
