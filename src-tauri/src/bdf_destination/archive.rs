use super::{
    account_name, check_directory, ensure_directory, ensure_subject, subject_label,
    ReservationInput,
};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
};
use uuid::Uuid;

/// Compute the name from the stored reservation, never from BDF path components.
/// The caller creates the final directory atomically and must not reuse it on collision.
pub(crate) fn archive_destination(
    conn: &Connection,
    desktop: &Path,
    run: &Value,
) -> Result<PathBuf, String> {
    if !desktop.is_absolute() || desktop.components().any(|c| c == Component::ParentDir) {
        return Err("归档需要完整的桌面路径。".into());
    }
    check_directory(&fs::symlink_metadata(desktop).map_err(|_| "无法读取桌面目录。")?)?;
    let input = ReservationInput::deserialize(run).map_err(|_| "实验缺少归档所需的信息。")?;
    let task = input.task()?;
    let key = input.reservation_key()?;
    let subject = input.subject_id.trim();
    let label = subject_label(subject)?;
    let owner = Uuid::parse_str(&input.user_id).map_err(|_| "请重新登录后归档。")?;
    let account = account_name(conn, &input.user_id, owner)?;
    let expected = run["expectedRecordingName"].as_str();
    let reservation = conn
        .query_row(
            "SELECT user_id, subject_id, session, task, run_index FROM bdf_reservations
             WHERE path=?1 COLLATE NOCASE",
            [expected],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, u16>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, u32>(4)?,
                ))
            },
        )
        .optional()
        .map_err(|_| "无法读取 BDF 预留记录。")?;
    let (session, stem) = match reservation {
        Some((user_id, subject_id, session, reserved_task, index)) => {
            // Existing effect runs already contain an emotion even though
            // their original reservation only stored the unqualified task.
            let legacy = reserved_task == task && !input.hardware_test;
            if user_id != input.user_id
                || subject_id != subject
                || (!legacy && reserved_task != key)
                || session == 0
                || index == 0
            {
                return Err(
                    "BDF 预留与本次实验的账号、被试、任务、情绪、联调标识或编号不符。".into(),
                );
            }
            (
                format!("ses-{session:02}"),
                format!("task-{reserved_task}_run-{index:02}"),
            )
        }
        None => {
            // Earlier runs did not reliably record their session or run number.
            let id = run["runId"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or("历史实验编号无效，无法自动归档。")?;
            let fallback = if input.hardware_test {
                key.as_str()
            } else {
                task
            };
            (
                "ses-unknown".to_owned(),
                format!("task-{fallback}_run-{id}"),
            )
        }
    };
    let dataset = ensure_directory(desktop, "EEG数据集")?;
    let derivatives = ensure_directory(&dataset, "derivatives")?;
    let subject_dir = ensure_subject(&derivatives, &account, &label)?;
    let parent = ensure_directory(&subject_dir, &session)?;
    let mut path = parent.join(&stem);
    for revision in 2..=u32::MAX {
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(path),
            Err(_) => return Err("无法检查已有归档。".into()),
            Ok(meta) => check_directory(&meta)?,
        }
        path = parent.join(format!("{stem}-rev-{revision:02}"));
    }
    Err("归档版本号已超过上限。".into())
}
