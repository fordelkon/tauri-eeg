use super::{Review, CONDITIONS, EMOTIONS};
use crate::scale_records::{csv_field, CSV_BOM};
use std::{fs::File, io::Write, path::Path};

const BASE: &str = "run_id,subject_id,session,emotion,condition,method,run_index";

// Sanitize after removing separators and controls. Preserve real signed numeric
// values (especially the change scores) so stats packages infer numeric columns.
fn text(s: &str) -> String {
    let mut value = s.replace(|c: char| c.is_control() || c == '\u{feff}', " ");
    if value
        .trim_start_matches(|c: char| c.is_whitespace() || c == '"')
        .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
        && !value.trim().parse::<f64>().is_ok_and(f64::is_finite)
    {
        value.insert(0, '\'');
    }
    value
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn csv_row(out: &mut String, fields: &[String]) {
    out.push_str(
        &fields
            .iter()
            .map(|v| csv_field(&text(v)))
            .collect::<Vec<_>>()
            .join(","),
    );
    out.push_str("\r\n");
}

pub(super) fn tsv_row(out: &mut String, fields: &[String]) {
    out.push_str(
        &fields
            .iter()
            .map(|s| text(s))
            .collect::<Vec<_>>()
            .join("\t"),
    );
    out.push('\n');
}

pub(super) fn report(
    dest: &Path,
    reviews: &[Review],
    counts: &[[usize; 3]; 3],
    included: usize,
    windows: usize,
) -> Result<(), String> {
    let mut all=format!("{CSV_BOM}{BASE},mode,hardware_test,status,started_at,ended_at,duration_minutes,archive_path,included,reason\r\n");
    let mut measures=format!("{CSV_BOM}{BASE},started_at,ended_at,duration_minutes,t0,t1,t2,t1_minus_t0,t2_minus_t1,window_count,archive_path\r\n");
    let mut qc=format!("{CSV_BOM}{BASE},included,reason,expected_markers,observed_markers,matched,skipped_cross_file_windows,analysis_status,window_count,audit_note,analysis_note\r\n");
    let mut table = String::new();
    for review in reviews {
        let row = review.row;
        let run = &row.run;
        let plan = &run.input;
        let path = row
            .path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        let times = [
            run.started_at.clone(),
            run.ended_at.clone().unwrap_or_default(),
            plan.duration_minutes
                .map(|n| n.to_string())
                .unwrap_or_default(),
        ];
        let mut fields = review.keys();
        fields.extend([
            plan.mode.clone(),
            plan.hardware_test.to_string(),
            run.status.clone(),
        ]);
        fields.extend(times.clone());
        fields.extend([
            path.clone(),
            review.included().to_string(),
            review.reason.clone(),
        ]);
        csv_row(&mut all, &fields);

        let mut fields = review.keys();
        fields.extend([review.included().to_string(), review.reason.clone()]);
        fields.extend(
            ["expected", "observed", "matched", "skippedCrossFileWindows"].map(|key| {
                let v = &row.audit[key];
                if v.is_number() || v.is_boolean() {
                    v.to_string()
                } else {
                    String::new()
                }
            }),
        );
        fields.extend([
            row.analysis["status"].as_str().unwrap_or_default().into(),
            review.windows.to_string(),
            row.audit["message"].as_str().unwrap_or_default().into(),
            row.analysis["message"].as_str().unwrap_or_default().into(),
        ]);
        csv_row(&mut qc, &fields);

        let mut ratings = String::from("—");
        if let Some([a, b, c]) = row.scores.filter(|_| review.included()) {
            let mut fields = review.keys();
            fields.extend(times);
            fields.extend([a, b, c, b - a, c - b].map(|v| v.to_string()));
            fields.extend([review.windows.to_string(), path]);
            csv_row(&mut measures, &fields);
            ratings = format!("{a} → {b} → {c}");
        }
        let (emotion, condition) = review
            .group
            .map(|(i, j)| (EMOTIONS[i].1, CONDITIONS[j].1))
            .unwrap_or(("—", "其他"));
        let (class, result) = if review.included() {
            ("ok", "纳入")
        } else {
            ("bad", review.reason.as_str())
        };
        table.push_str(&format!(
            "<tr><td>{emotion}</td><td>{condition}</td><td>{}</td><td><code>{}</code><br>{}</td><td>{ratings}</td><td>{}</td><td class='{class}'>{}</td></tr>",
            row.run_index.map(|i|format!("{i:02}")).unwrap_or_else(||"—".into()),escape(&run.run_id),escape(&run.started_at),review.windows,escape(result)
        ));
    }
    let mut groups = String::new();
    for (i, [baseline, video, music]) in counts.iter().copied().enumerate() {
        let missing = CONDITIONS
            .iter()
            .enumerate()
            .filter_map(|(j, (_, name))| (counts[i][j] == 0).then_some(*name))
            .collect::<Vec<_>>();
        let (class, description) = if missing.is_empty() {
            ("ok", "三条件齐全".into())
        } else {
            ("bad", format!("缺少{}", missing.join("、")))
        };
        groups.push_str(&format!("<tr><th>{}</th><td>{baseline}</td><td>{video}</td><td>{music}</td><td class='{class}'>{description}</td></tr>",EMOTIONS[i].1));
    }
    let plan = &reviews[0].row.run.input;
    let html = format!(
        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>脑电实验访视汇总</title><style>{}</style><main>
<header>EEG　/　效果评价　/　ses-{:02}</header><h1>{} 的访视汇总</h1>
<p>共 {} 轮　·　纳入 <strong>{included}</strong> 轮　·　排除 {} 轮　·　有效 EEG 窗 <strong>{windows}</strong> 个</p>
<h2>三条件完成情况</h2><p>各列为该情绪下符合分析条件的轮数。每次合格复测都保留，未完成整套的情绪仍保留已核验的单轮数据。</p>
<section><table><thead><tr><th>目标情绪</th><th>自然恢复</th><th>视频调控</th><th>音乐调控</th><th>完整性</th></tr></thead><tbody>{groups}</tbody></table></section>
<h2>逐轮核对</h2><p>评分顺序为诱发前、诱发后和条件结束后。时间使用原始记录时区。每窗 2 秒。标记与索引核验通过后，仍应人工复核信号质量、实际刺激时序和各条件时长。</p>
<section><table><thead><tr><th>情绪</th><th>条件</th><th>编号</th><th>运行 ID 和开始时间</th><th>评分</th><th>窗数</th><th>质控</th></tr></thead><tbody>{table}</tbody></table></section>
<h2>配套文件</h2><p><a href="all_runs.csv">全部运行</a>　<a href="quality_control.csv">质控详情</a>　<a href="repeated_measures.csv">重复测量长表</a>　<a href="eeg_windows_index.tsv">EEG 窗口索引</a></p>
<p>长表中的两次分差为 T1 − T0 和 T2 − T1。窗口索引的 source_row 为原表行号（表头为第 1 行），file_index 从 1 开始，epoch_index 和起始样本从 0 开始，结束样本不包含在内。请保留原 BDF 和各轮归档。</p></main></html>"#,
        include_str!("report.css"),
        plan.session.unwrap_or_default(),
        escape(&plan.subject_id),
        reviews.len(),
        reviews.len() - included
    );
    for (name, body) in [
        ("all_runs.csv", all),
        ("quality_control.csv", qc),
        ("repeated_measures.csv", measures),
        ("index.html", html),
    ] {
        File::create_new(dest.join(name))
            .and_then(|mut f| f.write_all(body.as_bytes()))
            .map_err(|e| format!("写入 {name} 失败。{e}"))?;
    }
    Ok(())
}
