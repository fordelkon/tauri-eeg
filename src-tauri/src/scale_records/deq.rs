use super::model::{SaveScaleRecordInput, ScaleRecord};
use super::queries::parse_dimension_scores;
use serde::Serialize;

pub const DEQ_SCALE_ID: &str = "deq_zh_state_12_v1";
pub const DEQ_TARGET_SCALE_ID: &str = "deq_zh_target_4_v1";
pub const PHASE_PRE_INDUCTION: &str = "pre_induction";
type Subscale = (&'static str, [&'static str; 4]);
pub const DEQ_ITEMS: [Subscale; 3] = [
    ("anxiety", ["dread", "anxiety", "worry", "nervous"]),
    ("sadness", ["sad", "empty", "grief", "lonely"]),
    ("fear", ["scared", "panic", "terror", "fear"]),
];

fn subscales(scale_id: &str, emotion: Option<&str>) -> Result<&'static [Subscale], String> {
    match scale_id {
        DEQ_SCALE_ID => Ok(&DEQ_ITEMS),
        DEQ_TARGET_SCALE_ID => {
            let target = super::evaluation::target_dimension(emotion)?;
            DEQ_ITEMS
                .iter()
                .find(|(name, _)| *name == target)
                .map(std::slice::from_ref)
                .ok_or_else(|| "Unknown DEQ subscale.".into())
        }
        _ => Err("Unsupported DEQ version.".into()),
    }
}

fn check_measured_dimensions(
    scales: &[Subscale],
    measured: Option<&[String]>,
) -> Result<(), String> {
    if let [(target, _)] = scales {
        if !matches!(measured, Some([name]) if name == *target) {
            return Err("Measured dimension does not match the DEQ target.".into());
        }
    }
    Ok(())
}

pub fn validate_deq(input: &SaveScaleRecordInput) -> Result<(), String> {
    let scales = subscales(input.scale_id.trim(), input.emotion.as_deref())?;
    check_measured_dimensions(scales, input.measured_dimensions.as_deref())?;
    let items = input
        .raw_answers
        .get("deq")
        .and_then(|v| v.as_object())
        .filter(|items| items.len() == scales.len() * 4)
        .ok_or("DEQ requires all four items of each selected subscale.")?;
    if input.raw_answers["timeframe"] != "now" || input.dimension_scores.len() != scales.len() {
        return Err("Invalid DEQ timeframe or dimensions.".into());
    }
    for &(dimension, keys) in scales {
        let mut total = 0;
        for key in keys {
            total += items
                .get(key)
                .and_then(|v| v.as_u64())
                .filter(|v| (1..=7).contains(v))
                .ok_or("Each DEQ response must be an integer from 1 to 7.")?;
        }
        if input.dimension_scores.get(dimension) != Some(&(total as f64 / 4.0)) {
            return Err("DEQ dimension score does not match the four item responses.".into());
        }
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmotionChange {
    pub dimension: String,
    pub pre_induction: f64,
    pub baseline: f64,
    pub post: f64,
    pub induction_change: f64,
    pub condition_change: f64,
}

impl EmotionChange {
    pub(super) fn new(dimension: &str, pre_induction: f64, baseline: f64, post: f64) -> Self {
        Self {
            dimension: dimension.into(),
            pre_induction,
            baseline,
            post,
            induction_change: baseline - pre_induction,
            condition_change: post - baseline,
        }
    }
}

pub(super) fn emotion_changes(
    first: &ScaleRecord,
    baseline: &ScaleRecord,
    post: &ScaleRecord,
) -> Result<Vec<EmotionChange>, String> {
    let scales = subscales(&first.scale_id, first.emotion.as_deref())?;
    let scores = [first, baseline, post].map(|r| {
        check_measured_dimensions(scales, r.measured_dimensions.as_deref())?;
        let values = parse_dimension_scores(&r.dimension_scores)?;
        if values.len() != scales.len() {
            return Err("Stored scores do not match the DEQ version.".to_string());
        }
        Ok(values)
    });
    let [a, b, c] = scores;
    let (a, b, c) = (a?, b?, c?);
    scales
        .iter()
        .map(|(dim, _)| {
            let values = [&a, &b, &c].map(|s| {
                s.get(*dim)
                    .copied()
                    .filter(|v| (1.0..=7.0).contains(v) && (v * 4.0).fract() == 0.0)
                    .ok_or("Invalid stored DEQ dimension score.")
            });
            let [t0, t1, t2] = values;
            Ok(EmotionChange::new(dim, t0?, t1?, t2?))
        })
        .collect()
}
