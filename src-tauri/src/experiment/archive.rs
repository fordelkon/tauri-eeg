//! One formal run per local archive. Keep BDF reads and MNE off the serial worker.
use super::{records, store, write_export};
use crate::{bdf_destination, db::AppDb};
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn run(
    db: &AppDb,
    desktop: &Path,
    run_id: &str,
    user_id: &str,
    files: Vec<String>,
    analyze: impl FnOnce(&Path) -> Result<usize, String>,
) -> Result<Value, String> {
    let (dest, data, previous) = db.with_conn(|conn| {
        let candidate = records::validate_association(conn, run_id, user_id, files.clone())?;
        if candidate.status != "completed" {
            return Err("仅已完成的正式实验可自动归档。中止记录请单独导出实验日志。".into());
        }
        let mut data = records::detail(conn, run_id)?;
        let previous = data["run"].take();
        data["run"] = json!(candidate);
        let dest = bdf_destination::archive_destination(conn, desktop, &data["run"])?;
        Ok((dest, data, previous))
    })?;

    // write_export creates the final directory exclusively. Never merge into an
    // old result, even when the prior attempt only produced a mismatch report.
    let mut result = write_export(&dest, data)?;
    let audit = &result["bdfAudit"];
    if audit["matched"] != true {
        result["run"] = previous;
        result["analysis"] = json!({
            "status":"skipped",
            "message":"标记未通过核对。已保存本次日志和核对报告，原有 BDF 关联保持不变。"
        });
        super::session_index::register(db, run_id, &result)?;
        return Ok(result);
    }
    let saved = db
        .with_conn(|conn| {
            // The operator may have changed the link or deleted the run in another
            // window during the scan. Recheck ownership and avoid stale writes.
            let current = store::run(conn, run_id)?;
            if json!(current) != previous {
                return Err("核对期间实验记录有变化，请刷新后重试。".into());
            }
            records::associate_bdf(conn, run_id, user_id, files)
        })
        .map_err(|e| format!("已导出至 {}，保存关联失败。{e}", dest.display()))?;

    let analysis = if audit["skippedCrossFileWindows"] != 0 {
        json!({"status":"skipped","message":"存在跨卷区间。已保留同卷区间表，请人工复核分卷边界。"})
    } else {
        match analyze(&dest) {
            Ok(count) => json!({
                "status":"completed","epochCount":count,
                "message": if count == 0 {
                    "已生成注释，没有可保留的完整 2 秒窗。请检查区间和坏段。"
                } else {
                    "每窗 2 秒，结果已保存到归档目录下的 mne 文件夹。"
                }
            }),
            Err(message) => json!({"status":"failed","message":message}),
        }
    };
    result["run"] = json!(saved);
    result["analysis"] = analysis;
    super::session_index::register(db, run_id, &result)?;
    Ok(result)
}
