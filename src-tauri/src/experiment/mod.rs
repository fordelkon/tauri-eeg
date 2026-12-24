mod archive;
#[cfg(test)]
mod archive_tests;
mod bdf_audit;
#[cfg(test)]
mod bdf_tests;
mod bdf_verify;
mod effect_sequence;
mod mne;
mod ports;
pub(crate) mod records;
#[cfg(test)]
mod records_tests;
pub mod report;
mod session_index;
mod session_summary;
mod store;
#[cfg(test)]
mod tests;
mod types;
mod validation;
mod worker;
use serde_json::{json, Value};
use tauri::State;
pub(crate) use types::StartInput;
use types::*;

/// A unit of serialized worker work: takes the worker state and produces a
/// JSON reply delivered back to the awaiting command.
pub type WorkerJob = Box<dyn FnOnce(&mut worker::Worker) -> Result<Value, String> + Send>;

pub use worker::Service;
// tauri-build sets cfg(dev) when the CLI uses the development protocol.
fn is_development_rehearsal(mode: &str) -> bool {
    cfg!(dev) && mode == "rehearsal"
}

pub fn init(conn: &rusqlite::Connection) -> Result<(), String> {
    store::init(conn)
}

async fn call<T: serde::de::DeserializeOwned + Send + 'static>(
    service: State<'_, Service>,
    job: WorkerJob,
) -> Result<T, String> {
    // The worker serializes all commands; the caller yields the UI runtime while it waits.
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.call(job))
        .await
        .map_err(|e| e.to_string())?
}
pub use ports::Port;

#[tauri::command]
pub async fn trigger_list_ports() -> Result<Vec<Port>, String> {
    tauri::async_runtime::spawn_blocking(ports::list)
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn trigger_connect(
    service: State<'_, Service>,
    port_name: String,
) -> Result<Status, String> {
    call(
        service,
        Box::new(move |w| {
            ports::ensure_allowed(&port_name)?;
            w.connect(port_name)
        }),
    )
    .await
}
#[tauri::command]
pub async fn trigger_disconnect(service: State<'_, Service>) -> Result<Status, String> {
    call(service, Box::new(|w| w.disconnect())).await
}
#[tauri::command]
pub async fn trigger_status(service: State<'_, Service>) -> Result<Status, String> {
    call(service, Box::new(|w| worker::value(w.status.clone()))).await
}
#[tauri::command]
pub async fn trigger_test(service: State<'_, Service>) -> Result<Status, String> {
    call(service, Box::new(|w| w.test())).await
}
#[tauri::command]
pub async fn experiment_start(
    service: State<'_, Service>,
    state: State<'_, crate::db::AppDb>,
    input: StartInput,
    remote_recording: Option<bool>,
) -> Result<Run, String> {
    if input.mode == "formal" && input.external_recording_confirmed {
        let db = state.inner().clone();
        let plan = input.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let desktop = dirs::desktop_dir().ok_or("无法定位桌面。")?;
            crate::bdf_probe::require_recording(
                &db,
                &desktop,
                &plan,
                remote_recording.unwrap_or(false),
            )
        })
        .await
        .map_err(|_| "开始前未能检查 BDF，请返回实验设置核对。")??;
    }
    call(service, Box::new(move |w| w.start(input))).await
}
#[tauri::command]
pub async fn experiment_event(
    service: State<'_, Service>,
    input: EventInput,
) -> Result<Event, String> {
    if ["run_start", "run_end", "run_abort"].contains(&input.event.as_str()) {
        return Err("Lifecycle events are backend owned.".into());
    }
    call(service, Box::new(move |w| w.emit(input))).await
}
#[tauri::command]
pub async fn experiment_finish(service: State<'_, Service>, run_id: String) -> Result<Run, String> {
    call(service, Box::new(move |w| w.finish(run_id, None))).await
}
#[tauri::command]
pub async fn experiment_abort(
    service: State<'_, Service>,
    run_id: String,
    reason: String,
) -> Result<Run, String> {
    call(service, Box::new(move |w| w.finish(run_id, Some(reason)))).await
}
#[tauri::command]
pub async fn experiment_list(
    service: State<'_, Service>,
    user_id: Option<String>,
) -> Result<Vec<Run>, String> {
    call(service, Box::new(move |w| w.list_runs(user_id))).await
}
#[tauri::command]
pub async fn experiment_get(service: State<'_, Service>, run_id: String) -> Result<Value, String> {
    call(service, Box::new(move |w| w.record_detail(run_id))).await
}
#[tauri::command]
pub async fn experiment_delete(
    service: State<'_, Service>,
    run_id: String,
    user_id: Option<String>,
) -> Result<Run, String> {
    call(service, Box::new(move |w| w.delete_run(run_id, user_id))).await
}
#[tauri::command]
pub async fn experiment_associate_bdf(
    service: State<'_, Service>,
    run_id: String,
    user_id: String,
    bdf_files: Vec<String>,
) -> Result<Run, String> {
    call(
        service,
        Box::new(move |w| w.associate_bdf(run_id, user_id, bdf_files)),
    )
    .await
}
static ARCHIVE_BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[tauri::command]
pub async fn experiment_session_summary(
    db: State<'_, crate::db::AppDb>,
    user_id: String,
    subject_id: String,
    session: u16,
) -> Result<Value, String> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = ARCHIVE_BUSY
            .try_lock()
            .map_err(|_| "已有归档任务，请稍后重试。")?;
        let desktop = dirs::desktop_dir().ok_or("无法定位当前桌面。")?;
        session_index::export(&db, &desktop, &user_id, subject_id.trim(), session)
    })
    .await
    .map_err(|_| "本地 Session 汇总任务中断。")?
}

#[tauri::command]
pub async fn experiment_archive(
    db: State<'_, crate::db::AppDb>,
    run_id: String,
    user_id: String,
    bdf_files: Vec<String>,
) -> Result<Value, String> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Protect against simultaneous requests from multiple views. Do not queue
        // another full analysis or occupy the serial worker while Python runs.
        let _guard = ARCHIVE_BUSY
            .try_lock()
            .map_err(|_| "已有实验正在归档，请稍后重试。")?;
        let desktop = dirs::desktop_dir().ok_or("无法定位当前桌面。")?;
        archive::run(&db, &desktop, &run_id, &user_id, bdf_files, mne::analyze)
    })
    .await
    .map_err(|_| "本地归档任务中断，请核对输出目录。")?
}

#[tauri::command]
pub async fn experiment_save_trial(
    service: State<'_, Service>,
    run_id: String,
    trial: Value,
) -> Result<Value, String> {
    call(service, Box::new(move |w| w.save_trial(run_id, trial))).await
}
#[tauri::command]
pub async fn experiment_export(
    service: State<'_, Service>,
    run_id: String,
    path: String,
) -> Result<Value, String> {
    let parent = std::path::PathBuf::from(&path);
    let dest = parent.join(format!("experiment-{}-{}", run_id, uuid::Uuid::new_v4()));
    if !dest.is_absolute()
        || dest
            .components()
            .any(|p| p == std::path::Component::ParentDir)
    {
        return Err("Export directory must be absolute without parent traversal.".into());
    }
    let data: Value = call(service, Box::new(move |w| w.record_detail(run_id))).await?;

    // The export writes several files; keep the blocking IO off the async
    // runtime threads.
    tauri::async_runtime::spawn_blocking(move || write_export(&dest, data))
        .await
        .map_err(|e| e.to_string())?
}

fn write_export(dest: &std::path::Path, data: Value) -> Result<Value, String> {
    // A new directory avoids overwriting prior exports or raw BDF data.
    std::fs::create_dir(dest).map_err(|e| e.to_string())?;
    std::fs::write(
        dest.join("manifest.json"),
        serde_json::to_vec_pretty(&data).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let fields = [
        "sequence",
        "eventId",
        "runId",
        "trialId",
        "phaseInstanceId",
        "event",
        "code",
        "mediaId",
        "softwareTimeMs",
        "source",
        "receivedAt",
        "backendElapsedMs",
        "writeStartedAt",
        "writeFinishedAt",
        "queueWaitMs",
        "result",
        "error",
    ];
    let mut tsv = format!("{}\n", fields.join("\t"));
    for row in data["events"].as_array().ok_or("Invalid event data")? {
        tsv.push_str(
            &fields
                .iter()
                .map(|key| match &row[*key] {
                    Value::Null => String::new(),
                    Value::String(v) => v.replace(['\t', '\n', '\r'], " "),
                    v => v.to_string(),
                })
                .collect::<Vec<_>>()
                .join("\t"),
        );
        tsv.push('\n');
    }
    std::fs::write(dest.join("events.tsv"), tsv).map_err(|e| e.to_string())?;
    std::fs::write(
        dest.join("trials.json"),
        serde_json::to_vec_pretty(&data["trials"]).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let mut result = json!({"path":dest.to_string_lossy()});
    if let Some(audit) = bdf_audit::export(dest, &data).map_err(|e| {
        format!(
            "实验日志已写入 {}，但 BDF 核对附件写入失败。请勿使用不完整的切段表。{e}",
            dest.display()
        )
    })? {
        result["bdfAudit"] = audit;
    }
    Ok(result)
}
