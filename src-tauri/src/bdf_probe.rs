//! Advisory read-only check of the current reservation. ActiView may buffer
//! writes or lock the file, and no on-disk snapshot proves ongoing recording.
use crate::{bdf_destination::ReservationInput, db::AppDb, experiment::StartInput};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    fs::{self, File, Metadata},
    io::{ErrorKind, Read},
    path::{Component, Path},
};
use tauri::State;

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Probe {
    Unreserved,
    Missing,
    Pending,
    Unavailable,
    Invalid,
    Finalized,
    Data { bytes: u64 },
}

fn authorize(
    conn: &Connection,
    user: &str,
    subject: &str,
    path: &str,
    plan: Option<(&str, u16)>,
) -> Result<bool, String> {
    let (task, session) = plan.unzip();
    let found: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM bdf_reservations
         WHERE user_id=?1 AND subject_id=?2 AND path=?3
           AND (?4 IS NULL OR (task=?4 AND session=?5)))",
            params![user, subject, path, task, session],
            |row| row.get(0),
        )
        .map_err(|_| "无法查询本次 BDF 预留记录。")?;
    Ok(found)
}

/// An aborted recording owns its original path too. The worker repeats this
/// check in the same write transaction that persists the new run.
pub(crate) fn require_unused_path(conn: &Connection, path: &str) -> Result<(), String> {
    let used: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM experiment_runs
             WHERE json_extract(data,'$.mode')='formal'
               AND (replace(json_extract(data,'$.expectedRecordingName'),char(92),'/')=?1 COLLATE NOCASE
                    OR EXISTS(SELECT 1 FROM json_each(data,'$.bdfFiles')
                              WHERE replace(value,char(92),'/')=?1 COLLATE NOCASE)))",
            [path.replace('\\', "/")],
            |row| row.get(0),
        )
        .map_err(|_| "无法核对 BDF 路径使用记录。")?;
    if used {
        return Err("该 BDF 路径已用于其他实验，请为本轮重新预留路径。".into());
    }
    Ok(())
}

// This guard only runs on new formal starts, not when opening older records.
pub(crate) fn require_recording(
    db: &AppDb,
    desktop: &Path,
    plan: &StartInput,
    remote: bool,
) -> Result<(), String> {
    let input = ReservationInput::from(plan);
    let task = input.reservation_key()?;
    let session = input.session_number()?;
    let path = plan.expected_recording_name.as_deref().unwrap_or_default();
    db.with_conn(|conn| {
        if !authorize(
            conn,
            &plan.user_id,
            &plan.subject_id,
            path,
            Some((&task, session)),
        )? {
            return Err("BDF 预留与本轮被试、访视或实验设置不符，请重新预留。".into());
        }
        require_unused_path(conn, path)
    })?;
    match inspect(desktop, Path::new(path)) {
        Probe::Missing if remote => Ok(()),
        Probe::Missing => {
            Err("在本机找不到本轮 BDF。请返回实验设置，检查保存路径和绿色 Saving。".into())
        }
        Probe::Finalized => {
            Err("本轮 BDF 已有结束记录。请返回实验设置重新预留，勿覆盖原文件。".into())
        }
        Probe::Invalid | Probe::Unreserved => {
            Err("BDF 路径或文件头异常。请返回实验设置重新预留。".into())
        }
        Probe::Unavailable | Probe::Pending | Probe::Data { .. } => Ok(()),
    }
}

fn redirected(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

fn field(bytes: &[u8]) -> Option<i64> {
    std::str::from_utf8(bytes).ok()?.trim().parse().ok()
}

fn inspect_header(header: &[u8; 256], length: u64) -> Probe {
    let Some(channels @ 1..=4096) = field(&header[252..256]) else {
        return Probe::Invalid;
    };
    let header_len = 256 * (channels + 1);
    if &header[..8] != b"\xffBIOSEMI" || field(&header[184..192]) != Some(header_len) {
        return Probe::Invalid;
    }
    if length <= header_len as u64 {
        return Probe::Pending;
    }
    // Some writers store -1 or leave the count blank until Stop. Do not
    // infer "recording" or "paused" from an unchanged size.
    if field(&header[236..244]).is_some_and(|records| records > 0) {
        Probe::Finalized
    } else {
        Probe::Data { bytes: length }
    }
}

fn inspect(desktop: &Path, path: &Path) -> Probe {
    let Ok(relative) = path.strip_prefix(desktop) else {
        return Probe::Invalid;
    };
    if !desktop.is_absolute()
        || !relative.starts_with("EEG数据集")
        || path.extension().and_then(|e| e.to_str()) != Some("bdf")
    {
        return Probe::Invalid;
    }
    let mut current = desktop.to_path_buf();
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Probe::Invalid;
        };
        current.push(name);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if redirected(&metadata) => return Probe::Invalid,
            Ok(metadata) if current == path && !metadata.is_file() => return Probe::Invalid,
            Ok(metadata) if current != path && !metadata.is_dir() => return Probe::Invalid,
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => return Probe::Missing,
            Err(_) => return Probe::Unavailable,
        }
    }
    // Use the default, permissive file sharing mode; the post-run verifier
    // intentionally uses a stricter sharing mode and cannot be used here.
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Probe::Missing,
        Err(_) => return Probe::Unavailable,
    };
    let Ok(metadata) = file.metadata() else {
        return Probe::Unavailable;
    };
    let mut header = [0; 256];
    match file.read_exact(&mut header) {
        Ok(_) => inspect_header(&header, metadata.len()),
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => Probe::Pending,
        Err(_) => Probe::Unavailable,
    }
}

#[tauri::command]
pub async fn inspect_reserved_bdf(
    state: State<'_, AppDb>,
    user_id: String,
    subject_id: String,
    path: String,
) -> Result<Probe, String> {
    let db = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !db.with_conn(|conn| authorize(conn, &user_id, &subject_id, &path, None))? {
            return Ok(Probe::Unreserved);
        }
        let desktop = dirs::desktop_dir().ok_or("无法定位桌面。")?;
        Ok(inspect(&desktop, Path::new(&path)))
    })
    .await
    .map_err(|_| "BDF 检查任务未完成。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_exact_reservation_before_probing() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE bdf_reservations(user_id, subject_id, path, task, session);
            INSERT INTO bdf_reservations VALUES ('u','sub-01','x.bdf','effectvideo_acq-anxiety',2)",
        )
        .unwrap();
        assert!(authorize(&db, "u", "sub-01", "x.bdf", None).unwrap());
        assert!(!authorize(&db, "other", "sub-01", "x.bdf", None).unwrap());
        assert!(!authorize(&db, "u", "sub-001", "x.bdf", None).unwrap());
        assert!(!authorize(&db, "u", "sub-01", "other.bdf", None).unwrap());
        let matches =
            |task, session| authorize(&db, "u", "sub-01", "x.bdf", Some((task, session))).unwrap();
        assert!(matches("effectvideo_acq-anxiety", 2));
        assert!(!matches("effectvideo_acq-fear", 2));
        assert!(!matches("effectvideo_acq-anxiety", 1));
    }

    #[test]
    fn aborted_and_manually_linked_formal_files_cannot_be_reused() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE experiment_runs(data TEXT)")
            .unwrap();
        for (mode, path) in [("formal", "C:/run.bdf"), ("rehearsal", "C:/practice.bdf")] {
            let data = serde_json::json!({
                "status":"aborted", "mode":mode, "expectedRecordingName":path,
                "bdfFiles":["C:/moved.bdf"]
            });
            db.execute(
                "INSERT INTO experiment_runs VALUES (?1)",
                [data.to_string()],
            )
            .unwrap();
        }
        assert!(require_unused_path(&db, r"C:\RUN.BDF").is_err());
        assert!(require_unused_path(&db, "C:/moved.bdf").is_err());
        assert!(require_unused_path(&db, "C:/new.bdf").is_ok());
        assert!(require_unused_path(&db, "C:/practice.bdf").is_ok());
    }

    #[test]
    fn checks_only_local_bdf_files_within_dataset() {
        let desktop = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dir = desktop.join("EEG数据集");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.bdf");
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bdf_reservations(user_id, subject_id, path, task, session);
                           CREATE TABLE experiment_runs(data TEXT)",
        )
        .unwrap();
        let name = path.to_str().unwrap();
        conn.execute(
            "INSERT INTO bdf_reservations VALUES ('u','sub-01',?1,'effectvideo_acq-anxiety',2)",
            [name],
        )
        .unwrap();
        let db = AppDb {
            conn: std::sync::Arc::new(std::sync::Mutex::new(conn)),
        };
        let plan: StartInput = serde_json::from_value(serde_json::json!({
            "userId":"u", "subjectId":"sub-01", "session":2, "kind":"effect_evaluation",
            "emotion":"anxiety", "condition":"regulation", "method":"video", "mode":"formal",
            "externalRecordingConfirmed":true, "expectedRecordingName":name
        }))
        .unwrap();
        let check = |remote| require_recording(&db, &desktop, &plan, remote);
        assert!(check(false).is_err());
        assert!(check(true).is_ok());
        for session in [None, Some(0), Some(1), Some(1000)] {
            let mut wrong = plan.clone();
            wrong.session = session;
            assert!(require_recording(&db, &desktop, &wrong, true).is_err());
        }
        let mut wrong = plan.clone();
        wrong.hardware_test = true;
        assert!(require_recording(&db, &desktop, &wrong, true).is_err());
        assert_eq!(inspect(&desktop, &desktop.join("test.bdf")), Probe::Invalid);
        assert_eq!(inspect(&desktop, &dir.join("../test.bdf")), Probe::Invalid);
        assert_eq!(inspect(&desktop, &dir.join("test.txt")), Probe::Invalid);
        assert_eq!(inspect(&desktop, &path), Probe::Missing);
        fs::write(&path, []).unwrap();
        assert_eq!(inspect(&desktop, &path), Probe::Pending);
        assert!(check(false).is_ok());
        fs::write(&path, [0; 256]).unwrap();
        assert_eq!(inspect(&desktop, &path), Probe::Invalid);
        assert!(check(true).is_err());
        let mut bytes = [b' '; 515];
        bytes[..8].copy_from_slice(b"\xffBIOSEMI");
        bytes[184..187].copy_from_slice(b"512");
        bytes[236..238].copy_from_slice(b"-1");
        bytes[252] = b'1';
        fs::write(&path, &bytes[..512]).unwrap();
        assert_eq!(inspect(&desktop, &path), Probe::Pending);
        fs::write(&path, bytes).unwrap();
        assert_eq!(inspect(&desktop, &path), Probe::Data { bytes: 515 });
        assert!(check(false).is_ok());
        bytes[236..238].copy_from_slice(b"1 ");
        fs::write(&path, bytes).unwrap();
        assert_eq!(inspect(&desktop, &path), Probe::Finalized);
        assert!(check(false).is_err());
        assert!(check(true).is_err());
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let _exclusive = File::options()
                .read(true)
                .share_mode(0)
                .open(&path)
                .unwrap();
            assert_eq!(inspect(&desktop, &path), Probe::Unavailable);
            assert!(check(false).is_ok());
        }
        #[cfg(unix)]
        {
            let link = dir.join("link.bdf");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert_eq!(inspect(&desktop, &link), Probe::Invalid);
            fs::remove_file(link).unwrap();
        }
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(desktop).unwrap();
    }
}
