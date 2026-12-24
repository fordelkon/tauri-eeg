use super::{EffectHistoryEntry, EmotionChange, LinkedMeasurement, ScaleRecord, DEQ_ITEMS};
use chrono::Utc;

/// Quotes a CSV field when it contains a separator, quote, or line break;
/// embedded quotes are doubled per RFC 4180.
pub(crate) fn csv_field(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

pub(crate) const CSV_BOM: &str = "\u{FEFF}";

pub(crate) fn session_cell(session: Option<u16>) -> String {
    session.map(|id| format!("ses-{id:02}")).unwrap_or_default()
}

// Both wide CSV formats keep the legacy column order. Unmeasured changes
// must stay blank since zero means a measured score did not change.
pub(crate) fn emotion_columns(changes: &[EmotionChange]) -> [Option<&EmotionChange>; 3] {
    DEQ_ITEMS.map(|(name, _)| changes.iter().find(|change| change.dimension == name))
}

pub fn build_batch_effect_report_csv(entries: &[EffectHistoryEntry]) -> String {
    let mut header = "subject_id,session,emotion,condition,duration_minutes,regulation_skipped,run_id,baseline_created_at,post_created_at,exported_at,method,scale_id".to_string();
    for (dimension, _) in DEQ_ITEMS {
        header.push_str(&format!(
            ",{dimension}_induction_change,{dimension}_condition_change"
        ));
    }
    let exported_at = Utc::now().to_rfc3339();
    let mut lines = vec![header];
    for entry in entries {
        let mut fields = vec![
            csv_field(&entry.subject_id),
            session_cell(entry.session),
            csv_field(entry.emotion.as_deref().unwrap_or_default()),
            csv_field(entry.condition.as_deref().unwrap_or_default()),
            entry
                .duration_minutes
                .map(|v| v.to_string())
                .unwrap_or_default(),
            entry.regulation_skipped.to_string(),
            csv_field(&entry.experiment_run_id),
            csv_field(&entry.baseline_created_at),
            csv_field(&entry.post_created_at),
            csv_field(&exported_at),
            csv_field(entry.method.as_deref().unwrap_or_default()),
            csv_field(&entry.scale_id),
        ];
        for change in emotion_columns(&entry.emotion_changes) {
            fields.extend(
                change
                    .map(|c| {
                        [
                            c.induction_change.to_string(),
                            c.condition_change.to_string(),
                        ]
                    })
                    .unwrap_or_default(),
            );
        }
        lines.push(fields.join(","));
    }
    format!("{CSV_BOM}{}", lines.join("\r\n"))
}

pub fn export_evaluation(
    linked: &LinkedMeasurement,
    baseline: &ScaleRecord,
    post: &ScaleRecord,
    csv: bool,
) -> Result<String, String> {
    let first = &linked.record;
    let changes = super::effect_scores(first, baseline, post)?.emotion_changes;
    let exported_at = chrono::Utc::now().to_rfc3339();
    if csv {
        let mut lines = vec!["subject_id,session,run_id,scale_id,emotion,condition,duration_minutes,regulation_skipped,dimension,pre_induction,baseline,post,induction_change,condition_change,pre_induction_record_id,baseline_record_id,post_record_id,pre_induction_created_at,baseline_created_at,post_created_at,exported_at,method".to_string()];
        for change in changes {
            lines.push(
                [
                    csv_field(post.subject_id.as_deref().unwrap_or("")),
                    session_cell(linked.session),
                    csv_field(&linked.run_id),
                    post.scale_id.clone(),
                    csv_field(post.emotion.as_deref().unwrap_or("")),
                    csv_field(post.condition.as_deref().unwrap_or("")),
                    post.duration_minutes
                        .map(|v| v.to_string())
                        .unwrap_or_default(),
                    post.regulation_skipped.to_string(),
                    change.dimension,
                    change.pre_induction.to_string(),
                    change.baseline.to_string(),
                    change.post.to_string(),
                    change.induction_change.to_string(),
                    change.condition_change.to_string(),
                    first.id.clone(),
                    baseline.id.clone(),
                    post.id.clone(),
                    first.created_at.clone(),
                    baseline.created_at.clone(),
                    post.created_at.clone(),
                    exported_at.clone(),
                    csv_field(linked.method.as_deref().unwrap_or_default()),
                ]
                .join(","),
            );
        }
        if linked.hardware_test {
            lines[0].push_str(",hardware_test");
            for line in &mut lines[1..] {
                line.push_str(",true");
            }
        }
        return Ok(format!("{CSV_BOM}{}", lines.join("\r\n")));
    }
    serde_json::to_string_pretty(&serde_json::json!({
        "scaleId":post.scale_id, "subjectId":post.subject_id, "emotion":post.emotion, "condition":post.condition,
        "durationMinutes":post.duration_minutes, "regulationSkipped":post.regulation_skipped,
        "hardwareTest":linked.hardware_test, "method":linked.method,
        "session":linked.session, "runId":linked.run_id,
        "preInductionRecordId":first.id, "baselineRecordId":baseline.id, "postRecordId":post.id,
        "preInductionCreatedAt":first.created_at,"baselineCreatedAt":baseline.created_at,"postCreatedAt":post.created_at,
        "preInductionRawAnswers":first.raw_answers.value()?,"baselineRawAnswers":baseline.raw_answers.value()?,
        "postRawAnswers":post.raw_answers.value()?,"emotionChanges":changes,"exportedAt":exported_at
    })).map_err(|e| e.to_string())
}
