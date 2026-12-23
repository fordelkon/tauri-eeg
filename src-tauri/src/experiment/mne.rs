//! Offline MNE entry point for a newly written, verified export.

use serde::Deserialize;
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const SEGMENT: &[u8] = include_bytes!("../../../tools/eeg/segment.py");
const AUDIT: &[u8] = include_bytes!("../../../tools/eeg/audit.py");
const TIMEOUT: Duration = Duration::from_secs(15 * 60);
const INCOMPLETE: &str = "MNE 输出不完整，请检查可用磁盘空间和分窗报告。";
const MISSING: &str = "本机缺少可用的离线 MNE 环境。请先准备 Python 3.12、MNE 1.13.2 和 NumPy 2，或按文档准备 uv 缓存后重试。";

struct Scripts(PathBuf);

impl Scripts {
    fn create() -> io::Result<Self> {
        let dir = env::temp_dir().join(format!("tauri-eeg-mne-{}", uuid::Uuid::new_v4()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&dir)?;
        }
        #[cfg(not(unix))]
        fs::create_dir(&dir)?;
        let scripts = Self(dir);
        for (name, bytes) in [("segment.py", SEGMENT), ("audit.py", AUDIT)] {
            use std::io::Write;
            fs::File::create_new(scripts.0.join(name))?.write_all(bytes)?;
        }
        Ok(scripts)
    }
}

impl Drop for Scripts {
    fn drop(&mut self) {
        // Only clean our own scripts. Never recurse into the archive or BDF tree.
        for name in ["segment.py", "audit.py", "stderr"] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}

fn executable(name: &str) -> Option<PathBuf> {
    // Don't let CreateProcess search the application's current directory.
    let paths = env::var_os("PATH").unwrap_or_default();
    env::split_paths(&paths)
        .chain(dirs::home_dir().map(|home| home.join(".local/bin")))
        .filter(|dir| dir.is_absolute())
        .filter(|dir| !dir.ends_with("WindowsApps"))
        .map(|dir| dir.join(format!("{name}{}", env::consts::EXE_SUFFIX)))
        .find(|file| file.is_file())
}

fn command(program: &Path, uv: bool, scripts: &Path, export: &Path) -> Command {
    let mut cmd = Command::new(program);
    if uv {
        // Cache by requirements rather than by the random temporary script path.
        cmd.args([
            "run",
            "--offline",
            "--no-config",
            "--no-python-downloads",
            "--no-project",
            "--isolated",
            "--python",
            ">=3.12",
            "--with",
            "mne==1.13.2",
            "--with",
            "numpy>=2",
            "python",
        ]);
    }
    cmd.current_dir(scripts)
        .env("UV_OFFLINE", "1")
        .env("UV_PYTHON_DOWNLOADS", "never")
        .env_remove("PYTHONPATH")
        .env_remove("PYTHONHOME")
        .args(["-E", "-B", "-X", "utf8"])
        .arg(scripts.join("segment.py"))
        .arg(export)
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

fn terminate(child: &mut Child) {
    // uv wraps Python on Windows. Reap the entire tree before cleaning up.
    #[cfg(windows)]
    if let Some(root) = env::var_os("SystemRoot") {
        use std::os::windows::process::CommandExt;
        let _ = Command::new(Path::new(&root).join("System32/taskkill.exe"))
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(0x08000000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn wait(mut child: Child, timeout: Duration) -> Result<bool, String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.success()),
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(100)),
            Ok(None) => {
                terminate(&mut child);
                return Err("MNE 分窗超时。请检查数据量和可用内存后重试。".into());
            }
            Err(_) => {
                terminate(&mut child);
                return Err("无法确认本地 MNE 进程状态。".into());
            }
        }
    }
}

#[derive(Deserialize)]
struct Summary {
    epoch_count: usize,
    window_seconds: f64,
    files: Vec<Volume>,
}

#[derive(Deserialize)]
struct Volume {
    file_index: usize,
    epoch_count: usize,
}

fn validate(output: &Path) -> Result<usize, String> {
    let file = fs::File::open(output.join("summary.json")).map_err(|_| INCOMPLETE)?;
    let summary: Summary = serde_json::from_reader(file).map_err(|_| INCOMPLETE)?;
    let present = |name: &str| {
        fs::symlink_metadata(output.join(name)).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
    };
    let mut count = 0usize;
    for (index, part) in summary.files.iter().enumerate() {
        let prefix = format!("part-{:02}", index + 1);
        if part.file_index != index + 1
            || !present(&format!("{prefix}-annot.fif"))
            || (part.epoch_count > 0 && !present(&format!("{prefix}-epo.fif")))
        {
            return Err(INCOMPLETE.into());
        }
        count = count.checked_add(part.epoch_count).ok_or(INCOMPLETE)?;
    }
    if summary.files.is_empty()
        || summary.window_seconds != 2.0
        || count != summary.epoch_count
        || !present("epochs.tsv")
    {
        return Err(INCOMPLETE.into());
    }
    Ok(count)
}

pub(super) fn analyze(dest: &Path) -> Result<usize, String> {
    let output = dest.join("mne");
    if !dest.is_absolute() || !dest.is_dir() || fs::symlink_metadata(&output).is_ok() {
        return Err("归档目录无效或已有 MNE 输出，未覆盖已有文件。".into());
    }
    let scripts = Scripts::create().map_err(|_| "无法准备本地 MNE 脚本，请检查临时目录权限。")?;
    let log = scripts.0.join("stderr");
    for name in ["uv", "python", "python3"] {
        let Some(program) = executable(name) else {
            continue;
        };
        let stderr = fs::File::create(&log).map_err(|_| "无法准备 MNE 临时日志。")?;
        let Ok(child) = command(&program, name == "uv", &scripts.0, dest)
            .stderr(stderr)
            .spawn()
        else {
            continue;
        };
        if wait(child, TIMEOUT)? {
            return validate(&output);
        }
        // Don't expose local paths, raw exception text or participant data to the UI.
        let reason = fs::read_to_string(&log).unwrap_or_default();
        if reason.contains("segment.py: error:") || output.exists() {
            return Err("MNE 分窗失败，请复核 BDF 的采样率、事件及通道，并检查磁盘空间。".into());
        }
    }
    Err(MISSING.into())
}

#[cfg(test)]
#[path = "mne_tests.rs"]
mod tests;
