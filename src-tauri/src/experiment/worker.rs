use super::{
    effect_sequence::{self, Sequence},
    records, store,
    types::*,
};
use rusqlite::Connection;
use serde_json::Value;
use std::{
    io::Write,
    sync::{
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

type Db = Arc<Mutex<Connection>>;
type Job = Box<dyn FnOnce(&mut Worker) -> Result<Value, String> + Send>;
pub fn write_code<W: Write + ?Sized>(writer: &mut W, code: u8) -> std::io::Result<()> {
    // Windows FlushFileBuffers ignores serial write timeouts. A completed write
    // means the driver accepted the byte; receipt must still be checked in BDF.
    writer.write_all(&[code])
}
fn connection_error(name: &str, error: serialport::Error) -> String {
    if error.kind == serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied) {
        format!("无法打开 {name}：访问被拒绝。请关闭其他 tauri-eeg 窗口和串口测试程序，仅保留一个应用后重试。若仍失败，请重新插拔触发盒并刷新端口。")
    } else {
        format!("连接 {name} 失败：{error}")
    }
}
#[derive(Clone)]
pub struct Service {
    tx: SyncSender<(Job, mpsc::Sender<Result<Value, String>>)>,
}
impl Service {
    pub fn new(db: Db) -> Self {
        let (tx, rx) = mpsc::sync_channel::<(Job, mpsc::Sender<Result<Value, String>>)>(64);
        std::thread::spawn(move || {
            let mut worker = Worker {
                db,
                port: None,
                status: Status::default(),
                active: None,
                last_write: None,
                received: None,
            };
            while let Ok((job, reply)) = rx.recv() {
                // A panicking job must not unwind the worker thread: the
                // serial port would stay open and every later command would
                // fail until app restart. Catch, reply with an error, and
                // keep serving.
                let result =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(&mut worker)))
                        .unwrap_or_else(|_| {
                            Err(
                                "Trigger command failed unexpectedly; the worker has recovered."
                                    .to_string(),
                            )
                        });
                let _ = reply.send(result);
            }
        });
        Self { tx }
    }
    pub fn call<T: serde::de::DeserializeOwned>(&self, job: Job) -> Result<T, String> {
        let (tx, rx) = mpsc::channel();
        let received = (Instant::now(), now());
        let wrapped: Job = Box::new(move |worker| {
            worker.received = Some(received);
            job(worker)
        });
        self.tx
            .try_send((wrapped, tx))
            .map_err(|_| "Trigger command queue is full or unavailable.".to_string())?;
        let value = rx
            .recv()
            .map_err(|_| "Trigger worker stopped.".to_string())??;
        serde_json::from_value(value).map_err(|e| e.to_string())
    }
}
struct ActiveRun {
    run: Run,
    origin: Instant,
    sequence: Option<Sequence>,
}

pub struct Worker {
    db: Db,
    port: Option<Box<dyn Write + Send>>,
    pub status: Status,
    active: Option<ActiveRun>,
    last_write: Option<Instant>,
    received: Option<(Instant, String)>,
}
pub fn value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}
impl Worker {
    pub fn list_runs(&self, user_id: Option<String>) -> Result<Value, String> {
        let conn = self.db.lock().map_err(|_| "Database unavailable")?;
        value(records::list(&conn, user_id.as_deref())?)
    }
    pub fn record_detail(&self, run_id: String) -> Result<Value, String> {
        records::detail(
            &*self.db.lock().map_err(|_| "Database unavailable")?,
            &run_id,
        )
    }
    pub fn delete_run(&self, run_id: String, user_id: Option<String>) -> Result<Value, String> {
        let conn = self.db.lock().map_err(|_| "Database unavailable")?;
        value(records::delete(&conn, &run_id, user_id.as_deref())?)
    }
    pub fn associate_bdf(
        &self,
        run_id: String,
        user_id: String,
        bdf_files: Vec<String>,
    ) -> Result<Value, String> {
        let conn = self.db.lock().map_err(|_| "Database unavailable")?;
        value(records::associate_bdf(&conn, &run_id, &user_id, bdf_files)?)
    }
    pub fn save_trial(&self, run_id: String, trial: Value) -> Result<Value, String> {
        records::save_trial(
            &*self.db.lock().map_err(|_| "Database unavailable")?,
            &run_id,
            trial,
        )
    }
    #[cfg(test)]
    pub fn start_formal_for_test(&mut self, mut input: StartInput) -> Result<Value, String> {
        self.port = Some(Box::new(std::io::sink()));
        self.set_trigger_state_for_test(true, true);
        input.mode = "formal".into();
        input.external_recording_confirmed = true;
        self.start(input)
    }
    #[cfg(test)]
    pub fn lose_port_for_test(&mut self) {
        self.port = None;
    }
    #[cfg(test)]
    pub fn set_trigger_state_for_test(&mut self, connected: bool, tested: bool) {
        self.status.connected = connected;
        self.status.tested = tested;
    }
    pub fn connect(&mut self, name: String) -> Result<Value, String> {
        self.idle()?;
        if name.trim().is_empty() {
            return Err("COM port is required.".into());
        }
        if self.port.is_some() && self.status.port_name.as_deref() == Some(name.as_str()) {
            return value(self.status.clone());
        }
        let port = serialport::new(&name, 115200)
            .data_bits(serialport::DataBits::Eight)
            .parity(serialport::Parity::None)
            .stop_bits(serialport::StopBits::One)
            .flow_control(serialport::FlowControl::None)
            .timeout(Duration::from_millis(500))
            .open()
            .map_err(|error| connection_error(&name, error))?;
        self.port = Some(port);
        self.status = Status {
            connected: true,
            port_name: Some(name),
            ..Status::default()
        };
        value(self.status.clone())
    }
    pub fn idle(&self) -> Result<(), String> {
        if self.active.is_some() {
            Err("Cannot change or test trigger during an experiment.".into())
        } else {
            Ok(())
        }
    }
    pub fn disconnect(&mut self) -> Result<Value, String> {
        self.idle()?;
        self.port = None;
        self.status = Status::default();
        value(self.status.clone())
    }
    pub fn pulse(&mut self, code: u8) -> Result<(), String> {
        if let Some(last) = self.last_write {
            let elapsed = last.elapsed();
            if elapsed < Duration::from_millis(12) {
                std::thread::sleep(Duration::from_millis(12) - elapsed);
            }
        }
        let port = self
            .port
            .as_mut()
            .ok_or("Trigger interface is disconnected.")?;
        let result = write_code(port.as_mut(), code);
        self.last_write = Some(Instant::now());
        if let Err(err) = result {
            self.port = None;
            self.status.connected = false;
            self.status.last_error = Some(err.to_string());
            return Err(err.to_string());
        }
        Ok(())
    }
    pub fn test(&mut self) -> Result<Value, String> {
        self.idle()?;
        self.pulse(254)?;
        // A successful test pulse is the only proof that the opened port can
        // actually carry trigger bytes; formal start depends on it.
        self.status.tested = true;
        value(self.status.clone())
    }
    pub fn start(&mut self, mut input: StartInput) -> Result<Value, String> {
        self.idle()?;
        if input.hardware_test && input.mode != "formal" {
            return Err("硬件联调需要真实触发和 BDF 保存。".into());
        }
        if input.kind == "effect_evaluation"
            && input.condition.as_deref() == Some("natural_recovery")
        {
            input.method = None;
        }
        if input.user_id.trim().is_empty() || input.subject_id.trim().is_empty() {
            return Err("User and subject are required.".into());
        }
        if ![
            "effect_evaluation",
            "personal_calibration",
            "held_out_generation",
        ]
        .contains(&input.kind.as_str())
        {
            return Err("Unsupported experiment kind.".into());
        }
        if input.mode != "formal" && !super::is_development_rehearsal(&input.mode) {
            return Err("当前构建不支持此实验模式。".into());
        }
        if input.mode == "formal" && (!self.status.connected || !input.external_recording_confirmed)
        {
            return Err(
                "Connect the trigger interface and confirm external BDF recording first.".into(),
            );
        }
        // A port can open and still reject writes. Require a test after every connection.
        if input.mode == "formal" && !self.status.tested {
            return Err("Trigger test has not passed since the last connection.".into());
        }
        super::validation::validate_duration(&input)?;
        if input.kind == "effect_evaluation"
            && (![Some("anxiety"), Some("depression"), Some("fear")]
                .contains(&input.emotion.as_deref())
                || ![Some("natural_recovery"), Some("regulation")]
                    .contains(&input.condition.as_deref())
                || (input.condition.as_deref() == Some("regulation")
                    && ![Some("music"), Some("video")].contains(&input.method.as_deref())))
        {
            return Err("Invalid effect evaluation parameters.".into());
        }
        let run_id = uuid::Uuid::new_v4().to_string();
        let sequence = Sequence::prepare(
            &*self.db.lock().map_err(|_| "Database unavailable")?,
            &run_id,
            &input,
        )?;
        let run = Run {
            run_id,
            external_recording_confirmed_at: if input.external_recording_confirmed {
                Some(now())
            } else {
                None
            },
            input,
            status: "running".into(),
            started_at: now(),
            ended_at: None,
            protocol_version: if sequence.is_some() {
                effect_sequence::VERSION
            } else {
                "external_bdf_v1"
            }
            .into(),
            event_mapping_version: "biosemi_events_v1".into(),
            bdf_files: vec![],
        };
        store::insert_run(
            &mut *self.db.lock().map_err(|_| "Database unavailable")?,
            &run,
        )?;
        self.status.active_run_id = Some(run.run_id.clone());
        self.active = Some(ActiveRun {
            run: run.clone(),
            origin: Instant::now(),
            sequence,
        });
        self.emit(self.internal(&run.run_id, "run_start"))?;
        value(run)
    }
    fn internal(&self, run_id: &str, event: &str) -> EventInput {
        EventInput {
            event_id: format!("{run_id}:{event}"),
            run_id: run_id.into(),
            event: event.into(),
            phase_instance_id: format!("{run_id}:lifecycle"),
            trial_id: None,
            media_id: None,
            software_time_ms: None,
            source: Some("backend".into()),
            details: None,
        }
    }
    pub fn emit(&mut self, input: EventInput) -> Result<Value, String> {
        let (received, received_at) = self
            .received
            .clone()
            .unwrap_or_else(|| (Instant::now(), now()));
        let existing = store::event(
            &*self.db.lock().map_err(|_| "Database unavailable")?,
            &input.event_id,
        )?;
        if let Some(existing) = existing {
            if store::json(&existing.input)? != store::json(&input)? {
                return Err("Event ID reused with different contents.".into());
            }
            if ["failed", "unknown", "pending"].contains(&existing.result.as_str()) {
                return Err("Previous send failed or is unknown; it will not be resent.".into());
            }
            return value(existing);
        }
        let ActiveRun {
            run,
            origin,
            sequence,
        } = self.active.as_ref().ok_or("No active experiment.")?;
        if run.run_id != input.run_id || run.status != "running" {
            return Err("Experiment is inactive or interrupted.".into());
        }
        if input.event_id.trim().is_empty() || input.phase_instance_id.trim().is_empty() {
            return Err("Event and phase IDs are required.".into());
        }
        if input
            .software_time_ms
            .is_some_and(|t| !t.is_finite() || t < 0.0)
        {
            return Err("Invalid software timestamp.".into());
        }
        let mapped = if SOFTWARE_EVENTS.contains(&input.event.as_str()) {
            None
        } else {
            Some(code(&input.event)?)
        };
        let rehearsal = super::is_development_rehearsal(&run.input.mode);
        {
            let conn = self.db.lock().map_err(|_| "Database unavailable")?;
            if let Some(plan) = sequence {
                plan.check(&input, rehearsal)?;
                super::validation::require_measurement(&conn, run, &input.event)?;
            } else {
                super::validation::validate(&conn, run, &input)?;
            }
        }
        let count: u64 = self
            .db
            .lock()
            .map_err(|_| "Database unavailable")?
            .query_row(
                "SELECT COALESCE(MAX(sequence),0) FROM experiment_events WHERE run_id=?1",
                [&input.run_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut event = Event {
            input,
            sequence: count + 1,
            code: mapped,
            received_at,
            backend_elapsed_ms: origin.elapsed().as_secs_f64() * 1000.0,
            write_started_at: None,
            write_finished_at: None,
            queue_wait_ms: None,
            result: if mapped.is_none() {
                "logged"
            } else if rehearsal {
                "rehearsal"
            } else {
                "pending"
            }
            .into(),
            error: None,
        };
        // Persist the unique intention before any hardware side effect.
        store::save_event(
            &*self.db.lock().map_err(|_| "Database unavailable")?,
            &event,
        )?;
        if let Some(pulse_code) = mapped.filter(|_| !rehearsal) {
            if let Some(last) = self.last_write {
                let elapsed = last.elapsed();
                if elapsed < Duration::from_millis(12) {
                    std::thread::sleep(Duration::from_millis(12) - elapsed);
                }
            }
            event.write_started_at = Some(now());
            event.queue_wait_ms = Some(received.elapsed().as_secs_f64() * 1000.0);
            match self.pulse(pulse_code) {
                Ok(()) => event.result = "written".into(),
                Err(error) => {
                    event.result = "failed".into();
                    event.error = Some(error);
                }
            }
            event.write_finished_at = Some(now());
            let persisted = {
                let conn = self.db.lock().map_err(|_| "Database unavailable")?;
                store::save_event(&conn, &event)
            };
            if let Err(error) = persisted {
                self.interrupt()?;
                return Err(format!(
                    "触发盒标记发送结果未知（{error}），本次实验已中断。请重启应用后重试；若持续失败请反馈开发者。"
                ));
            }
            if event.result == "failed" {
                self.interrupt()?;
                // Operator-facing copy: the raw driver error stays in the event
                // record for data provenance, while the error that reaches the
                // UI must say which hardware action to take — an English string
                // would otherwise be flattened to a generic "稍后重试" line by
                // describeFriendlyError and read as a media failure.
                return Err(format!(
                    "触发盒标记发送失败（{}）。本次实验已自动中断；请检查触发盒供电与 USB 连接（需要时可重新插拔），在设备页重新连接并测试通过后，重置流程重新开始。",
                    event.error.as_deref().unwrap_or("未知错误")
                ));
            }
        }
        if let Some(plan) = self
            .active
            .as_mut()
            .and_then(|active| active.sequence.as_mut())
        {
            plan.recorded(&event.input.event);
        }
        value(event)
    }
    fn interrupt(&mut self) -> Result<(), String> {
        if let Some(ActiveRun { mut run, .. }) = self.active.take() {
            run.status = "interrupted".into();
            run.ended_at = Some(now());
            store::save_run(&*self.db.lock().map_err(|_| "Database unavailable")?, &run)?;
        }
        self.status.active_run_id = None;
        Ok(())
    }
    pub fn finish(&mut self, id: String, reason: Option<String>) -> Result<Value, String> {
        let saved = store::run(&*self.db.lock().map_err(|_| "Database unavailable")?, &id)?;
        if saved.status != "running" {
            return value(saved);
        }
        let ActiveRun { run, .. } = self.active.as_ref().ok_or("No active experiment.")?;
        if run.run_id != id {
            return Err("Run mismatch.".into());
        }
        let aborted = reason.is_some();
        let mut event = self.internal(&id, if aborted { "run_abort" } else { "run_end" });
        event.details = reason.map(|r| serde_json::json!({"reason":r}));
        self.emit(event)?;
        let ActiveRun { mut run, .. } = self.active.take().ok_or("Experiment interrupted.")?;
        run.status = if aborted { "aborted" } else { "completed" }.into();
        run.ended_at = Some(now());
        store::save_run(&*self.db.lock().map_err(|_| "Database unavailable")?, &run)?;
        self.status.active_run_id = None;
        value(run)
    }
}

#[cfg(test)]
mod queue_tests {
    use super::*;
    #[test]
    fn denied_port_explains_how_to_release_exclusive_access() {
        let error = connection_error(
            "COM5",
            serialport::Error::new(
                serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied),
                "Access is denied.",
            ),
        );
        assert_eq!(error, "无法打开 COM5：访问被拒绝。请关闭其他 tauri-eeg 窗口和串口测试程序，仅保留一个应用后重试。若仍失败，请重新插拔触发盒并刷新端口。");
    }
    #[test]
    fn saturated_queue_returns_error_without_waiting_or_dropping_silently() {
        let (tx, _receiver) = mpsc::sync_channel(1);
        let (reply, _reply_rx) = mpsc::channel();
        tx.send((Box::new(|_: &mut Worker| Ok(Value::Null)) as Job, reply))
            .unwrap();
        let service = Service { tx };
        let result = service.call::<Value>(Box::new(|_| Ok(Value::Null)));
        assert_eq!(
            result.unwrap_err(),
            "Trigger command queue is full or unavailable."
        );
    }
}
