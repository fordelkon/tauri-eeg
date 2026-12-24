//! Effect-report export pipeline: input validation, kind/format resolution,
//! and the per-kind compute/render flows that used to live inline in the
//! `export_effect_report` command in lib.rs.

use crate::scale_records;
use crate::{db::AppDb, experiment};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Component, PathBuf};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEffectReportInput {
    kind: String,
    /// `json` or `csv`; single defaults to json, batch is always csv.
    format: Option<String>,
    /// Absolute destination chosen by the user through the save dialog.
    pub(crate) path: String,
    baseline_record_id: Option<String>,
    post_record_id: Option<String>,
    user_id: Option<String>,
    run_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEffectReportResult {
    pub path: String,
    pub bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exported_rounds: Option<usize>,
}

pub(crate) fn export_report(
    db: &AppDb,
    input: ExportEffectReportInput,
) -> Result<ExportEffectReportResult, String> {
    let path = resolve_export_path(&input.path)?;
    let series = input.kind.trim() == "series";
    let (content, exported_rounds) = if series {
        if !matches!(input.format.as_deref(), None | Some("csv"))
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
            || path.components().any(
                |part| matches!(part,Component::Normal(s) if s.to_string_lossy().contains(':')),
            )
        {
            return Err("系列汇总请使用新的 .csv 文件名。".into());
        }
        let user = required_id("User", input.user_id.as_ref())?;
        let run = required_id("Run", input.run_id.as_ref())?;
        let (csv, count) =
            db.with_conn(|conn| experiment::report::series_csv(conn, &user, &run))?;
        (csv, Some(count))
    } else {
        (
            db.with_conn(|conn| build_report_content(conn, input))?,
            None,
        )
    };
    // Filesystem I/O stays outside the shared database lock. A new series file must
    // not truncate an existing destination, even if it is an alias of a raw BDF.
    if series {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    "文件已存在，请选择新文件名。"
                } else {
                    "无法创建汇总文件，请检查目录。"
                }
            })?;
        file.write_all(content.as_bytes())
            .map_err(|_| "写入系列汇总失败，请检查目录。")?;
    } else {
        std::fs::write(&path, &content).map_err(|_| "Failed to write the report file.")?;
    }
    Ok(ExportEffectReportResult {
        path: path.to_string_lossy().to_string(),
        bytes: content.len() as u64,
        exported_rounds,
    })
}

/// Validates the destination chosen through the save dialog: absolute, no
/// parent traversal, and an existing parent directory — the same contract as
/// `experiment_export`, so both export commands behave identically.
pub fn resolve_export_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Export path is required.".to_string());
    }

    let path = PathBuf::from(trimmed);
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return Err("Export path must be absolute without parent traversal.".to_string());
    }

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            return Err("Export directory does not exist.".to_string());
        }
    }

    Ok(path)
}

/// Builds the report document for the requested kind/format. Pure compute
/// over the connection: the caller owns locking, path validation, and the
/// file write.
pub fn build_report_content(
    conn: &Connection,
    input: ExportEffectReportInput,
) -> Result<String, String> {
    match input.kind.trim() {
        "single" => {
            let user = required_id("User", input.user_id.as_ref())?;
            let csv = match input.format.as_deref().map(str::trim) {
                None | Some("json" | "") => false,
                Some("csv") => true,
                _ => return Err("Unsupported single report format.".into()),
            };
            let baseline_id = required_id("Baseline", input.baseline_record_id.as_ref())?;
            let post_id = required_id("Post", input.post_record_id.as_ref())?;

            let baseline = scale_records::get_scale_record(conn, &baseline_id)?;
            let post = scale_records::get_scale_record(conn, &post_id)?;
            if baseline.user_id != user || post.user_id != user {
                return Err("只能导出当前账号的评价记录。".into());
            }
            let first = experiment::report::evaluation_for_pair(conn, &baseline, &post)?;
            scale_records::export_evaluation(&first, &baseline, &post, csv)
        }
        "batch" => {
            let user = required_id("User", input.user_id.as_ref())?;
            let records = scale_records::completed_effect_records(conn, &user)?;
            let history = scale_records::build_effect_history(&records);

            Ok(scale_records::build_batch_effect_report_csv(&history))
        }
        other => Err(format!("Unknown report kind '{other}'.")),
    }
}

fn required_id(label: &str, value: Option<&String>) -> Result<String, String> {
    value
        .map(String::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("{label} record id is required."))
}
