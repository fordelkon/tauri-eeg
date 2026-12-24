//! A digest per archive attempt. Only the most recent decision for each run is
//! used; a retry or a changed BDF association must not duplicate old windows.
use super::{report, store, types::Run};
use crate::{bdf_destination, db::AppDb};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(super) struct SessionRun {
    pub run: Run,
    pub run_index: Option<u32>,
    pub path: Option<PathBuf>,
    pub audit: Value,
    pub analysis: Value,
    pub scores: Option<[f64; 3]>,
}

pub(super) fn init(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS experiment_archives(
            id INTEGER PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES experiment_runs(run_id) ON DELETE CASCADE,
            path TEXT NOT NULL UNIQUE,
            audit TEXT NOT NULL,
            analysis TEXT NOT NULL,
            bdf_files TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS experiment_archives_by_run ON experiment_archives(run_id,id);",
    )
    .map_err(|e| e.to_string())
}

pub(super) fn register(db: &AppDb, run_id: &str, result: &Value) -> Result<(), String> {
    let path = result["path"].as_str().ok_or("归档目录缺失。")?;
    db.with_conn(|conn| {
        let current = store::run(conn, run_id)?;
        if current.input.kind != "effect_evaluation" || current.input.session.is_none() {
            return Ok(());
        }
        if json!(current) != result["run"] {
            return Err(format!(
                "归档期间记录已变化，未加入 Session 汇总。请核对 {path}"
            ));
        }
        conn.execute(
            "INSERT INTO experiment_archives(run_id,path,audit,analysis,bdf_files)
          VALUES (?1,?2,?3,?4,?5)",
            params![
                run_id,
                path,
                store::json(&result["bdfAudit"])?,
                store::json(&result["analysis"])?,
                store::json(&current.bdf_files)?
            ],
        )
        .map_err(|_| format!("已写入 {path}，但未登记到 Session。请重新核验并归档。"))?;
        Ok(())
    })
}

fn scores(conn: &Connection, run: &Run) -> Option<[f64; 3]> {
    let target = match run.input.emotion.as_deref()? {
        "depression" => "sadness",
        "anxiety" => "anxiety",
        "fear" => "fear",
        _ => return None,
    };
    let ratings = report::scores(conn, run).ok()??;
    let change = ratings
        .emotion_changes
        .iter()
        .find(|v| v.dimension == target)?;
    Some([change.pre_induction, change.baseline, change.post])
}

fn read_json(raw: Option<String>) -> Result<Value, String> {
    match raw {
        Some(s) => serde_json::from_str(&s).map_err(|_| "归档索引数据异常，请重新归档。".into()),
        None => Ok(Value::Null),
    }
}

pub(super) fn snapshot(
    conn: &Connection,
    user: &str,
    subject: &str,
    session: u16,
) -> Result<Vec<SessionRun>, String> {
    if user.trim().is_empty() || subject.trim().is_empty() || !(1..=999).contains(&session) {
        return Err("请核对账号、被试和 Session（1–999）。".into());
    }
    let mut query=conn.prepare(
        "SELECT r.run_id,r.data,b.run_index,a.path,a.audit,a.analysis,a.bdf_files
         FROM experiment_runs r
         LEFT JOIN bdf_reservations b ON b.path=json_extract(r.data,'$.expectedRecordingName')
            AND b.user_id=?1 AND b.subject_id=?2 AND b.session=?3
         LEFT JOIN experiment_archives a ON a.id=(SELECT MAX(id) FROM experiment_archives WHERE run_id=r.run_id)
         WHERE r.user_id=?1 AND json_extract(r.data,'$.subjectId')=?2
            AND json_extract(r.data,'$.session')=?3
            AND json_extract(r.data,'$.kind')='effect_evaluation'
            AND json_extract(r.data,'$.mode')='formal'
         ORDER BY json_extract(r.data,'$.startedAt'),r.rowid"
    ).map_err(|e|e.to_string())?;
    let mut rows = query
        .query(params![user, subject, session])
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let get = |i: usize| row.get::<_, Option<String>>(i).map_err(|e| e.to_string());
        let run: Run =
            serde_json::from_value(read_json(get(1)?)?).map_err(|_| "实验记录无法解析。")?;
        if run.input.user_id != user
            || run.input.subject_id != subject
            || run.input.session != Some(session)
            || get(0)?.as_deref() != Some(&run.run_id)
        {
            return Err("实验记录归属异常，已停止汇总。".into());
        }
        if run.status == "running" {
            return Err("该 Session 仍在实验中，请在结束本轮后汇总。".into());
        }
        let mut path = get(3)?.map(PathBuf::from);
        let mut analysis = read_json(get(5)?)?;
        let audit = read_json(get(4)?)?;
        if path.is_some() && read_json(get(6)?)? != json!(run.bdf_files) {
            path = None;
            analysis = json!({"status":"stale","message":"BDF 关联已更改，请重新核验并归档。"});
        }
        items.push(SessionRun {
            scores: scores(conn, &run),
            run,
            run_index: row.get(2).map_err(|e| e.to_string())?,
            path,
            audit,
            analysis,
        });
    }
    if items.is_empty() {
        return Err("该被试在此 Session 尚无正式打标的效果评价记录。".into());
    }
    Ok(items)
}

pub(super) fn export(
    db: &AppDb,
    desktop: &Path,
    user: &str,
    subject: &str,
    session: u16,
) -> Result<Value, String> {
    let (rows, dest) = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let rows = snapshot(&tx, user, subject, session)?;
        tx.commit().map_err(|e| e.to_string())?;
        let dest =
            bdf_destination::create_summary_directory(conn, desktop, user, subject, session)?;
        Ok((rows, dest))
    })?;
    super::session_summary::write(&dest, &rows).map_err(|e| {
        format!(
            "Session 汇总未完成，请勿使用 {} 中的不完整文件。{e}",
            dest.display()
        )
    })
}
