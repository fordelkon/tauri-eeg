"""Check the desktop audit, its two tables and the current recording together."""

import csv
import json
import math
from dataclasses import dataclass
from pathlib import Path

import mne

Row = dict[str, str]
VIDEO = (1, 2, 3, 5)
# The hint ends at the induction onset. That shared edge must remain in both pairs.
PAIRS = {
    **{code: ("induction", (10,)) for code in VIDEO},
    20: ("baseline_rest", (23,)),
    21: ("hint_to_video", VIDEO),
    22: ("post_rest", (94,)),
    31: ("music_regulation", (32,)),
    41: ("video_regulation", (42,)),
    51: ("natural_recovery", (52,)),
    70: ("pre_scale", (71,)),
    72: ("post_scale", (73,)),
    74: ("sam", (75,)),
}


@dataclass(frozen=True)
class Part:
    index: int
    path: Path
    scan: dict
    events: list[Row]
    windows: list[Row]


def _table(path: Path) -> list[Row]:
    with path.open(encoding="utf-8-sig", newline="") as stream:
        # Rust emits literal text (including quotes) with tabs/newlines sanitized.
        return list(csv.DictReader(stream, delimiter="\t", quoting=csv.QUOTE_NONE))


def load_export(folder: Path) -> list[Part]:
    audit = json.loads((folder / "bdf_audit.json").read_text(encoding="utf-8-sig"))
    if not (
        audit["readComplete"] is True
        and audit["summary"]["matched"] is True
        and audit["skippedCrossFileWindows"] == 0
    ):
        raise ValueError("BDF 未完整核对或存在跨卷区间，请先复核原始导出。")
    if (audit["mask"], audit["sampleBase"], audit["fileIndexBase"]) != (255, 0, 1):
        raise ValueError("不支持此触发掩码或采样点编号。")
    paths, scans = audit["filePaths"], audit["files"]
    if not paths or len(paths) != len(scans) or len(set(paths)) != len(paths):
        raise ValueError("核对报告的 BDF 分卷与路径不符。")
    events = _table(folder / "bdf_events.tsv")
    windows = _table(folder / "bdf_windows.tsv")
    if not events or [int(e["value"]) for e in events] != audit["expectedCodes"]:
        raise ValueError("事件表与核对报告的码序列不同。")
    if len({e["event_id"] for e in events}) != len(events):
        raise ValueError("事件编号重复。")
    for table in (events, windows):
        previous = 1
        for row in table:
            i = int(row["file_index"])
            if (
                not previous <= i <= len(scans)
                or row["run_id"] != audit["runId"]
                or float(row["status_hz"]) != scans[i - 1]["statusHz"]
            ):
                raise ValueError("表中的运行、卷号、顺序或采样率与报告不符。")
            previous = i
    parts = []
    for i, (path, scan) in enumerate(zip(paths, scans, strict=True), 1):
        part = Part(
            i,
            Path(path),
            scan,
            [e for e in events if int(e["file_index"]) == i],
            [w for w in windows if int(w["file_index"]) == i],
        )
        if (
            not part.events
            or not part.path.is_absolute()
            or part.path.suffix.lower() != ".bdf"
        ):
            raise ValueError(f"第 {i} 卷缺少事件或有效的 BDF 绝对路径。")
        _check_pairs(part)
        parts.append(part)
    return parts


def _check_pairs(part: Part) -> None:
    remaining = iter(part.windows)
    for j, event in enumerate(part.events):
        pair = PAIRS.get(int(event["value"]))
        if pair is None:
            continue
        label, stops = pair
        row = next(remaining, None)
        if row is None or j + 1 == len(part.events):
            raise ValueError(f"第 {part.index} 卷缺少完整的 {label} 区间。")
        if row.get("held_ms", "n/a") != "n/a":
            held = float(row["held_ms"])
            if not math.isfinite(held) or held < 0:
                raise ValueError("片尾等待时间必须为非负有限数或 n/a。")
        end = part.events[j + 1]
        if (
            int(end["value"]) not in stops
            or row["trial_type"] != label
            or row["start_event_id"] != event["event_id"]
            or row["stop_event_id"] != end["event_id"]
            or row["start_status_sample"] != event["status_sample"]
            or row["stop_status_sample_exclusive"] != end["status_sample"]
            or any(
                row.get(key) != event.get(key)
                for key in (
                    "trial_id",
                    "media_id",
                    "series_id",
                    "round",
                    "segment_index",
                )
            )
        ):
            raise ValueError(f"第 {part.index} 卷 {label} 与相邻硬件事件不一致。")
    if next(remaining, None) is not None:
        raise ValueError(f"第 {part.index} 卷区间表含额外记录。")


def check_recording(part: Part, raw: mne.io.BaseRaw, status: str) -> None:
    """Check both edges, so a nonzero-to-nonzero transition cannot pass as a pulse."""
    fs = raw.info["sfreq"]
    scan = part.scan
    if (
        fs != scan["statusHz"]
        or any(ch["hz"] != fs for ch in scan["channels"])
        or raw.ch_names != [ch["label"] for ch in scan["channels"]]
        or not math.isclose(raw.n_times / fs, scan["durationSeconds"], abs_tol=1e-7)
    ):
        raise ValueError("BDF 通道、时长或采样率不符。混合采样率需另行对齐。")
    steps = mne.find_events(
        raw,
        stim_channel=status,
        mask=255,
        mask_type="and",
        consecutive=True,
        output="step",
        initial_event=True,
        shortest_event=1,
        verbose=False,
    )
    expected = []
    last_stop = 0
    for event, pulse in zip(part.events, scan["pulses"], strict=True):
        start, code = int(event["status_sample"]), int(event["value"])
        width = int(event["width_samples"])
        stop = start + width
        if (
            start <= last_stop
            or width <= 0
            or stop >= raw.n_times
            or (start, code, width)
            != (pulse["sample"], pulse["code"], pulse["widthSamples"])
        ):
            raise ValueError("脉冲越界、未回零或与核对报告不符。")
        expected.extend(((start, 0, code), (stop, code, 0)))
        last_stop = stop
    actual = [(sample - raw.first_samp, old, new) for sample, old, new in steps]
    if actual != expected:
        raise ValueError(
            f"第 {part.index} 卷 MNE 读取的脉冲位置、宽度或码值与导出表不同。"
        )
