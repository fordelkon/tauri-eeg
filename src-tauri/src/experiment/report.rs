use super::{
    effect_sequence::{series_round, VERSION},
    records, store,
    types::Run,
};
use crate::scale_records::{self, ScaleRecord, PHASE_BASELINE, PHASE_POST, PHASE_PRE_INDUCTION};
use rusqlite::{params, Connection};
use std::collections::BTreeMap;

/// Resolve T0 from the same experiment as both supplied T1/T2 records.
pub fn pre_induction_for_pair(
    conn: &Connection,
    baseline: &ScaleRecord,
    post: &ScaleRecord,
) -> Result<ScaleRecord, String> {
    evaluation_for_pair(conn, baseline, post).map(|first| first.record)
}

/// Read the purpose from the stored run, never from the export request.
pub(crate) fn evaluation_for_pair(
    conn: &Connection,
    baseline: &ScaleRecord,
    post: &ScaleRecord,
) -> Result<scale_records::LinkedMeasurement, String> {
    let (first_id, hardware_test, method, run_id, session) = conn.query_row(
        "SELECT first.record_id, COALESCE(json_extract(r.data,'$.hardwareTest'),0), json_extract(r.data,'$.method'),
                r.run_id, json_extract(r.data,'$.session')
         FROM experiment_scales first
         JOIN experiment_runs r ON r.run_id = first.run_id
         JOIN experiment_scales baseline ON baseline.run_id = first.run_id
         JOIN experiment_scales post ON post.run_id = first.run_id
         WHERE first.measurement_time=?1 AND baseline.record_id=?2 AND baseline.measurement_time='baseline'
           AND post.record_id=?3 AND post.measurement_time='post'
           AND r.user_id=?4 AND json_extract(r.data,'$.userId')=?4",
        params![PHASE_PRE_INDUCTION, baseline.id, post.id, baseline.user_id],
        |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    ).map_err(|_| "需要同一次实验内的诱发前、诱发后和条件后三份评分。".to_owned())?;
    Ok(scale_records::LinkedMeasurement::new(
        scale_records::get_scale_record(conn, &first_id)?,
        run_id,
        session,
        method,
        hardware_test,
    ))
}

fn eligible(run: &Run, user: &str) -> bool {
    run.protocol_version == VERSION
        && run.input.kind == "effect_evaluation"
        && run.input.user_id == user
        && run.status == "completed"
        && run.input.mode == "formal"
}

pub(super) fn scores(
    conn: &Connection,
    run: &Run,
) -> Result<Option<scale_records::EffectScores>, String> {
    let mut ratings = Vec::with_capacity(3);
    for phase in [PHASE_PRE_INDUCTION, PHASE_BASELINE, PHASE_POST] {
        let Some(id) = records::phase_record_id(conn, &run.run_id, phase)? else {
            return Ok(None);
        };
        let r = scale_records::get_scale_record(conn, &id)?;
        if r.user_id != run.input.user_id
            || r.subject_id.as_deref() != Some(&run.input.subject_id)
            || r.emotion != run.input.emotion
            || r.condition != run.input.condition
            || r.regulation_skipped
            || r.duration_minutes != run.input.duration_minutes
        {
            return Ok(None);
        }
        ratings.push(r);
    }
    scale_records::effect_scores(&ratings[0], &ratings[1], &ratings[2]).map(Some)
}

fn text_cell(text: &str) -> String {
    // IDs can be typed by an operator and must stay text in spreadsheets.
    if text.trim_start().starts_with(['=', '+', '-', '@']) {
        scale_records::csv_field(&format!("'{text}"))
    } else {
        scale_records::csv_field(text)
    }
}

/// A series is scoped to the account, subject, session and purpose of its source run.
pub(crate) fn series_csv(
    conn: &Connection,
    user: &str,
    run_id: &str,
) -> Result<(String, usize), String> {
    const INVALID: &str = "请从当前账号已完成的正式多素材实验导出系列汇总。";
    let source = store::run(conn, run_id).map_err(|_| INVALID)?;
    if source.run_id != run_id || !eligible(&source, user) {
        return Err(INVALID.into());
    }
    let (series, _) = series_round(&source)?;
    let mut stmt = conn
        .prepare(
            "SELECT run_id,data FROM experiment_runs
         WHERE user_id=?1 AND status='completed' AND json_extract(data,'$.protocolVersion')=?2
         AND json_extract(data,'$.mode')='formal' AND json_extract(data,'$.materials.seriesId')=?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![user, VERSION, series.id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut rounds = BTreeMap::new();
    let mut contains_source = false;
    for row in rows {
        let (id, data) = row.map_err(|e| e.to_string())?;
        let run: Run = serde_json::from_str(&data).map_err(|_| "无法读取系列实验记录。")?;
        let info = &run.input;
        if run.run_id != id
            || !eligible(&run, user)
            || info.hardware_test != source.input.hardware_test
            || info.subject_id != source.input.subject_id
            || info.emotion != source.input.emotion
            || info.session != source.input.session
            || info.condition != source.input.condition
            || (info.condition.as_deref() == Some("regulation")
                && info.method != source.input.method)
            || info.duration_minutes != source.input.duration_minutes
        {
            continue;
        }
        let (plan, round) = series_round(&run)?;
        if plan != series {
            continue;
        }
        let Some(scores) = scores(conn, &run)? else {
            continue;
        };
        let method = if info.condition.as_deref() == Some("regulation") {
            info.method.as_deref().unwrap_or_default()
        } else {
            ""
        };
        let mut fields = vec![
            text_cell(&series.id),
            round.to_string(),
            series.rounds.to_string(),
            text_cell(&run.run_id),
            text_cell(&info.subject_id),
            scale_records::session_cell(info.session),
            text_cell(info.emotion.as_deref().unwrap_or_default()),
            text_cell(info.condition.as_deref().unwrap_or_default()),
            text_cell(method),
            info.duration_minutes
                .map(|n| n.to_string())
                .unwrap_or_default(),
            series.induction_count.to_string(),
            series.regulation_count.to_string(),
            scores.scale_id,
        ];
        for change in scale_records::emotion_columns(&scores.emotion_changes) {
            fields.extend(
                change
                    .map(|c| {
                        [
                            c.pre_induction,
                            c.baseline,
                            c.post,
                            c.induction_change,
                            c.condition_change,
                        ]
                        .map(|s| s.to_string())
                    })
                    .unwrap_or_default(),
            );
        }
        if rounds.insert(round, fields.join(",")).is_some() {
            return Err("系列内存在重复的完整轮次，请先核对记录。".into());
        }
        contains_source |= id == run_id;
    }
    if !contains_source {
        return Err(INVALID.into());
    }
    let mut csv=format!("{}series_id,round,rounds,run_id,subject_id,session,emotion,condition,method,duration_minutes,induction_count,regulation_count,scale_id",scale_records::CSV_BOM);
    for (d, _) in scale_records::DEQ_ITEMS {
        csv.push_str(&format!(
            ",{d}_t0,{d}_t1,{d}_t2,{d}_induction_change,{d}_condition_change"
        ));
    }
    // Append a marker to test-only exports and keep participant CSVs compatible.
    if source.input.hardware_test {
        csv.push_str(",hardware_test");
    }
    for row in rounds.values() {
        csv.push_str("\r\n");
        csv.push_str(row);
        if source.input.hardware_test {
            csv.push_str(",true");
        }
    }
    Ok((csv, rounds.len()))
}
