//! One report per session. Only independently verified formal evaluations
//! enter either analysis table. Never reduce retests to a single latest run.
use super::{session_index::SessionRun, types::Run};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{BufWriter, Write},
    path::Path,
};

mod evidence;
mod output;
#[cfg(test)]
mod tests;

const EMOTIONS: [(&str, &str); 3] = [
    ("anxiety", "焦虑"),
    ("depression", "悲伤（抑郁素材）"),
    ("fear", "恐惧"),
];
const CONDITIONS: [(&str, &str); 3] = [
    ("natural_recovery", "自然恢复"),
    ("video_regulation", "视频调控"),
    ("music_regulation", "音乐调控"),
];

fn group(run: &Run) -> Option<(usize, usize)> {
    let i = EMOTIONS
        .iter()
        .position(|(key, _)| Some(*key) == run.input.emotion.as_deref())?;
    let j = match (run.input.condition.as_deref(), run.input.method.as_deref()) {
        (Some("natural_recovery"), None) => 0,
        (Some("regulation"), Some("video")) => 1,
        (Some("regulation"), Some("music")) => 2,
        _ => return None,
    };
    Some((i, j))
}

struct Review<'a> {
    row: &'a SessionRun,
    group: Option<(usize, usize)>,
    reason: String,
    windows: usize,
}

impl Review<'_> {
    fn included(&self) -> bool {
        self.reason.is_empty()
    }

    fn keys(&self) -> Vec<String> {
        let run = &self.row.run;
        let plan = &run.input;
        vec![
            run.run_id.clone(),
            plan.subject_id.clone(),
            format!("ses-{:02}", plan.session.unwrap_or_default()),
            plan.emotion.clone().unwrap_or_default(),
            plan.condition.clone().unwrap_or_default(),
            plan.method.clone().unwrap_or_default(),
            self.row
                .run_index
                .map(|n| n.to_string())
                .unwrap_or_default(),
        ]
    }
}

fn check(row: &SessionRun) -> Vec<&'static str> {
    let run = &row.run;
    let mut problems = Vec::new();
    if run.input.hardware_test {
        problems.push("空载联调");
    }
    if run.input.mode != "formal" {
        problems.push("非正式采集");
    }
    if run.input.kind != "effect_evaluation" || group(run).is_none() {
        problems.push("不属于三条件效果评价");
    }
    if run.status != "completed" {
        problems.push(match run.status.as_str() {
            "aborted" => "实验中止",
            "running" | "active" => "尚在运行",
            _ => "实验未完成",
        });
    }
    if row.analysis["status"] == "stale" {
        problems.push("已更换 BDF，请重新核验并归档");
    } else if row.path.is_none() {
        problems.push("未归档或归档写入失败");
    } else if row.audit["matched"] != true
        || row.audit["expected"].as_u64().unwrap_or(0) == 0
        || row.audit["expected"] != row.audit["observed"]
        || row.audit["skippedCrossFileWindows"] != 0
    {
        problems.push("标记核对未通过或存在跨卷区间");
    } else if row.analysis["status"] != "completed"
        || row.analysis["epochCount"].as_u64().unwrap_or(0) == 0
    {
        problems.push("MNE 分窗失败、跳过或无完整窗口");
    }
    if row.scores.is_none() {
        problems.push("缺少完整且一致的三次评分");
    }
    if !run.input.external_recording_confirmed
        || run
            .input
            .duration_minutes
            .is_none_or(|n| !n.is_finite() || n <= 0.0)
        || run.ended_at.is_none()
    {
        problems.push("运行信息不完整");
    }
    if row.run_index.unwrap_or_default() == 0 {
        problems.push("缺少预留序号");
    }
    problems
}

pub(super) fn write(dest: &Path, rows: &[SessionRun]) -> Result<Value, String> {
    let first = &rows
        .first()
        .ok_or("此访视尚无可汇总的实验记录。")?
        .run
        .input;
    let mut ids = HashSet::new();
    if !(1..=999).contains(&first.session.unwrap_or_default())
        || first.user_id.is_empty()
        || first.subject_id.is_empty()
        || rows.iter().any(|r| {
            r.run.input.user_id != first.user_id
                || r.run.input.subject_id != first.subject_id
                || r.run.input.session != first.session
                || r.run.run_id.is_empty()
                || !ids.insert(&r.run.run_id)
        })
    {
        return Err("访视范围或运行编号不一致，请刷新后重试。".into());
    }
    let parent = dest.parent().ok_or("无效的汇总目录。")?;
    if !dest.is_absolute()
        || !evidence::directory(parent)
        || !evidence::directory(dest)
        || fs::read_dir(dest)
            .map_err(|_| "无法查看汇总目录。")?
            .next()
            .is_some()
    {
        return Err("汇总目录必须是本次新建的空目录，不能使用链接。".into());
    }

    // Buffer only one run of epochs at a time. A malformed final row must not
    // leave the first rows of that run in the combined index.
    let mut index = BufWriter::new(
        File::create_new(dest.join("eeg_windows_index.tsv")).map_err(|e| e.to_string())?,
    );
    writeln!(index, "{}", evidence::HEADER).map_err(|e| e.to_string())?;
    let mut counts = [[0usize; 3]; 3];
    let mut reviewed = Vec::with_capacity(rows.len());
    let mut windows = 0;
    for row in rows {
        let mut problems = check(row);
        let mut review = Review {
            row,
            group: group(&row.run),
            windows: 0,
            reason: String::new(),
        };
        if let Some((emotion, condition)) = review.group.filter(|_| problems.is_empty()) {
            match evidence::validate(
                parent,
                &review,
                EMOTIONS[emotion].0,
                CONDITIONS[condition].0,
            ) {
                Ok((count, lines)) => {
                    index
                        .write_all(lines.as_bytes())
                        .map_err(|e| e.to_string())?;
                    review.windows = count;
                    windows += count;
                    counts[emotion][condition] += 1;
                }
                Err(reason) => problems.push(reason),
            }
        }
        review.reason = problems.join("、");
        reviewed.push(review);
    }
    index.flush().map_err(|e| e.to_string())?;
    let included = reviewed.iter().filter(|r| r.included()).count();
    let complete = counts.iter().filter(|row| !row.contains(&0)).count();
    output::report(dest, &reviewed, &counts, included, windows)?;
    Ok(
        json!({"path":dest,"total":rows.len(),"included":included,"windows":windows,"completeEmotions":complete}),
    )
}
