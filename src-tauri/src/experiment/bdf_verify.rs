use serde::Serialize;
use std::{
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::Path,
};

fn number(field: &[u8]) -> Result<u64, String> {
    std::str::from_utf8(field)
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .ok_or_else(|| "BDF 文件头尚未完成或格式有误。请先在 ActiView 停止保存。".into())
}

/// Finalized BioSemi BDFs declare their record count; each sample is 24 bits.
pub fn verify(path: &Path) -> Result<(), String> {
    open(path).map(|_| ())
}

struct Recording {
    file: File,
    base: [u8; 256],
    signals: Vec<u8>,
    samples: Vec<u64>,
    records: u64,
    header: u64,
    record_bytes: u64,
}

fn open(path: &Path) -> Result<Recording, String> {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("bdf"))
    {
        return Err("请选择完整路径的 BDF 文件。".into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ: reject an existing writable handle.
    }
    let mut file = options
        .open(path)
        .map_err(|_| "无法读取 BDF。请先在 ActiView 停止保存，并核对文件位置。")?;
    let mut base = [0u8; 256];
    file.read_exact(&mut base)
        .map_err(|_| "BDF 文件头不完整。")?;
    if &base[..8] != b"\xffBIOSEMI" {
        return Err("所选文件不是 BioSemi BDF。".into());
    }
    let channels = number(&base[252..256])? as usize;
    let header = number(&base[184..192])?;
    let records = number(&base[236..244])?;
    if channels == 0 || channels > 4096 || header != ((channels + 1) * 256) as u64 || records == 0 {
        return Err("BDF 尚未完成或文件头有误。".into());
    }
    let mut signals = vec![0u8; channels * 256];
    file.read_exact(&mut signals)
        .map_err(|_| "BDF 通道信息不完整。")?;
    let samples: Vec<u64> = signals[216 * channels..224 * channels]
        .chunks_exact(8)
        .map(|field| {
            let n = number(field)?;
            if n == 0 {
                return Err("BDF 通道采样数无效。".to_string());
            }
            Ok(n)
        })
        .collect::<Result<_, _>>()?;
    // Each count has at most 8 digits, across at most 4096 signals.
    let record_bytes = samples.iter().sum::<u64>() * 3;
    let expected = record_bytes
        .checked_mul(records)
        .and_then(|v| v.checked_add(header));
    if expected
        != Some(
            file.metadata()
                .map_err(|_| "无法读取 BDF 文件长度。")?
                .len(),
        )
    {
        return Err("BDF 实际长度与文件头不一致，请确认已正常结束保存。".into());
    }
    Ok(Recording {
        file,
        base,
        signals,
        samples,
        records,
        header,
        record_bytes,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pulse {
    pub code: u8,
    pub sample: u64,
    pub width_samples: u64,
    pub width_ms: f64,
    high_byte: u8,
    system_byte: u8,
}

#[derive(Serialize, PartialEq)]
pub struct Channel {
    label: String,
    unit: String,
    hz: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusScan {
    pub channels: Vec<Channel>,
    pub status_hz: f64,
    pub pulses: Vec<Pulse>,
    pub nonzero_transitions: u64,
    pub boundary_high: bool,
    bit20_low_samples: u64,
    bit22_high_samples: u64,
    duration_seconds: f64,
    start_date: String,
    start_time: String,
}

impl StatusScan {
    pub fn starts_at(&self) -> Result<chrono::NaiveDateTime, String> {
        chrono::NaiveDateTime::parse_from_str(
            &format!("{} {}", self.start_date, self.start_time),
            "%d.%m.%y %H.%M.%S",
        )
        .map_err(|_| "无法读取分卷开始时间，请核对原始 BDF。".into())
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .trim_matches([' ', '\0'])
        .to_string()
}

/// Read just the Status signal from each data record. The event line is
/// inputs 1-8. Inputs 9-16 and system bits must not create spurious edges.
pub fn scan(path: &Path) -> Result<StatusScan, String> {
    let Recording {
        mut file,
        base,
        signals,
        samples,
        records,
        header,
        record_bytes,
    } = open(path)?;
    let seconds = text(&base[244..252])
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or("BDF 数据记录时长无效。")?;
    if text(&base[192..236]).starts_with("BDF+D") {
        return Err("不连续 BDF 需要单独检查时间轴。".into());
    }
    let channels: Vec<_> = samples
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let unit = 96 * samples.len() + 8 * i;
            Channel {
                label: text(&signals[16 * i..16 * (i + 1)]),
                unit: text(&signals[unit..unit + 8]),
                hz: *n as f64 / seconds,
            }
        })
        .collect();
    let mut indexes = channels
        .iter()
        .enumerate()
        .filter(|(_, ch)| ch.label.eq_ignore_ascii_case("status"));
    let (index, status) = indexes.next().ok_or("BDF 缺少 Status 通道。")?;
    if indexes.next().is_some() || channels.len() < 2 {
        return Err("需要一个 Status 通道和信号通道。".into());
    }
    let status_hz = status.hz;
    if !status_hz.is_finite() || !(records as f64 * seconds).is_finite() {
        return Err("BDF 采样率或时长无效。".into());
    }
    let offset = samples[..index].iter().sum::<u64>() * 3;
    let mut buffer = [0u8; 3 * 8192];
    let mut pulses: Vec<Pulse> = Vec::new();
    let mut nonzero_transitions = 0;
    let mut previous = 0;
    let mut sample = 0;
    let mut bit20_low_samples = 0;
    let mut bit22_high_samples = 0;
    for record in 0..records {
        file.seek(SeekFrom::Start(header + record * record_bytes + offset))
            .map_err(|_| "无法定位 BDF Status。")?;
        let mut remaining = samples[index] * 3;
        while remaining > 0 {
            let len = remaining.min(buffer.len() as u64) as usize;
            file.read_exact(&mut buffer[..len])
                .map_err(|_| "BDF Status 读取不完整。")?;
            remaining -= len as u64;
            for bytes in buffer[..len].chunks_exact(3) {
                let code = bytes[0];
                // ActiveTwo status bits, kept separate from both trigger bytes.
                bit20_low_samples += u64::from(bytes[2] & 0x10 == 0);
                bit22_high_samples += u64::from(bytes[2] & 0x40 != 0);
                if code != previous {
                    if previous != 0 && code != 0 {
                        nonzero_transitions += 1;
                    }
                    if code != 0 {
                        // Bound memory on a corrupt/noisy Status signal.
                        if pulses.len() >= 100_000 {
                            return Err("Status 脉冲过多，请检查触发通道。".into());
                        }
                        pulses.push(Pulse {
                            code,
                            sample,
                            width_samples: 0,
                            width_ms: 0.,
                            high_byte: bytes[1],
                            system_byte: bytes[2],
                        });
                    }
                    previous = code;
                }
                if code != 0 {
                    if let Some(p) = pulses.last_mut() {
                        p.width_samples += 1;
                    }
                }
                sample += 1;
            }
        }
    }
    for p in &mut pulses {
        p.width_ms = p.width_samples as f64 / status_hz * 1000.;
    }
    Ok(StatusScan {
        boundary_high: previous != 0 || pulses.first().is_some_and(|p| p.sample == 0),
        bit20_low_samples,
        bit22_high_samples,
        channels,
        status_hz,
        pulses,
        nonzero_transitions,
        duration_seconds: records as f64 * seconds,
        start_date: text(&base[168..176]),
        start_time: text(&base[176..184]),
    })
}
