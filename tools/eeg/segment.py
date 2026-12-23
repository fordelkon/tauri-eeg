# /// script
# requires-python = ">=3.12"
# dependencies = ["mne==1.13.2", "numpy>=2"]
# ///
"""Create MNE annotations and fixed-length EEG epochs from an audited desktop export."""

import argparse
import csv
import json
import math
import re
import tempfile
from itertools import pairwise
from pathlib import Path

import mne
import numpy as np
from audit import Part, Row, check_recording, load_export

# Stable analysis labels, independent of which conditions occur in a particular file.
LABELS = {
    "induction": 1,
    "music_regulation": 2,
    "video_regulation": 3,
    "natural_recovery": 4,
    "baseline_rest": 5,
    "post_rest": 6,
}
META = (
    "run_id",
    "file_index",
    "trial_type",
    "media_id",
    "trial_id",
    "series_id",
    "round",
    "segment_index",
    "target_emotion",
    "quality",
    "source",
    "held_ms",
    "start_event_id",
    "stop_event_id",
)
COLUMNS = ("epoch_index", "start_sample", "stop_sample_exclusive", "status_hz", *META)
AUX = re.compile(
    r"(?:GSR|Erg|Resp|Plet|Temp|EXG|EOG|ECG|EMG|AUX|Misc)\s*\d*", re.IGNORECASE
)


def _epochs(
    raw: mne.io.BaseRaw, prefix: Path, windows: list[Row], size: int, eeg: list[str]
) -> tuple[list[dict], list[dict]]:
    fs = raw.info["sfreq"]
    annotations = raw.annotations.copy()
    rows, segments = [], []
    for window in windows:
        start = int(window["start_status_sample"])
        stop = int(window["stop_status_sample_exclusive"])
        label = window["trial_type"]
        annotations.append(start / fs, (stop - start) / fs, label)
        if label not in LABELS:
            continue
        count, tail = divmod(stop - start, size)
        meta = {key: window.get(key, "n/a") for key in META}
        segments.append(
            dict(
                **meta,
                start_sample=start,
                stop_sample_exclusive=stop,
                seconds=(stop - start) / fs,
                complete_windows=count,
                tail_samples=tail,
            )
        )
        for sample in range(start, stop - size + 1, size):
            rows.append(
                dict(
                    **meta,
                    start_sample=sample,
                    stop_sample_exclusive=sample + size,
                    status_hz=fs,
                )
            )
    annotations.save(prefix.with_name(prefix.name + "-annot.fif"), verbose=False)
    if not rows:
        return [], segments
    ids = {r["trial_type"]: LABELS[r["trial_type"]] for r in rows}
    events = np.array(
        [[r["start_sample"] + raw.first_samp, 0, ids[r["trial_type"]]] for r in rows],
        dtype=int,
    )
    epochs = mne.Epochs(
        raw,
        events,
        event_id=ids,
        picks=eeg,
        tmin=0,
        tmax=(size - 1) / fs,
        baseline=None,
        proj=False,
        preload=False,
        reject_by_annotation=True,
        verbose=False,
    )
    epochs.drop_bad(verbose=False)
    kept = [dict(rows[i], epoch_index=j) for j, i in enumerate(epochs.selection)]
    if kept:
        epochs.save(prefix.with_name(prefix.name + "-epo.fif"), verbose=False)
    return kept, segments


def _process(part: Part, dest: Path, seconds: float) -> tuple[list[dict], dict]:
    names = [ch["label"] for ch in part.scan["channels"]]
    (status,) = [name for name in names if name.casefold() == "status"]
    misc = [name for name in names if AUX.fullmatch(name)]
    with mne.io.read_raw_bdf(
        part.path, stim_channel=status, misc=misc, verbose=False
    ) as raw:
        check_recording(part, raw, status)
        fs = raw.info["sfreq"]
        size = round(seconds * fs)
        if size < 1 or not math.isclose(size, seconds * fs, rel_tol=0, abs_tol=1e-7):
            raise ValueError(f"窗长必须对应整数个采样点，当前采样率 {fs:g} Hz。")
        eeg = [
            raw.ch_names[i] for i in mne.pick_types(raw.info, eeg=True, exclude="bads")
        ]
        if not eeg:
            raise ValueError("没有可切分的 EEG 通道。")
        prefix = dest / f"part-{part.index:02d}"
        rows, segments = _epochs(raw, prefix, part.windows, size, eeg)
        pulses = part.scan["pulses"]
        gaps = [
            b["sample"] - a["sample"] - a["widthSamples"] for a, b in pairwise(pulses)
        ]
        widths = [p["widthSamples"] * 1000 / fs for p in pulses]
        report = {
            "file_index": part.index,
            "sfreq": fs,
            "samples_per_epoch": size,
            "eeg_channels": eeg,
            "excluded_channels": [n for n in names if n not in eeg],
            "pulse_count": len(pulses),
            "min_low_gap_samples": min(gaps, default=None),
            "min_width_ms": min(widths),
            "max_width_ms": max(widths),
            "epoch_count": len(rows),
            "segments": segments,
            "dropped_epochs": sum(x["complete_windows"] for x in segments) - len(rows),
        }
        return rows, report


def segment(export: Path, output: Path, seconds: float = 2.0) -> None:
    """Validate all volumes and publish a new result directory only on success."""
    if output.exists() or output.is_symlink():
        raise FileExistsError(f"输出已存在，请另选目录：{output}")
    if not math.isfinite(seconds) or seconds <= 0:
        raise ValueError("窗长须为有限正数。")
    try:
        parts = load_export(export)
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
            dest = Path(tmp) / "result"
            dest.mkdir()
            files = []
            with (dest / "epochs.tsv").open(
                "w", encoding="utf-8", newline=""
            ) as stream:
                writer = csv.DictWriter(stream, fieldnames=COLUMNS, delimiter="\t")
                writer.writeheader()
                for part in parts:
                    rows, report = _process(part, dest, seconds)
                    writer.writerows(rows)
                    files.append(report)
            summary = {
                "mne_version": mne.__version__,
                "window_seconds": seconds,
                "epoch_count": sum(f["epoch_count"] for f in files),
                "files": files,
            }
            (dest / "summary.json").write_text(
                json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False),
                encoding="utf-8",
            )
            dest.rename(output)
    except (KeyError, TypeError, IndexError) as error:
        raise ValueError(f"请检查核对报告和导出表的字段：{error}") from error


def main() -> None:
    parser = argparse.ArgumentParser(
        description="从已核对的 BioSemi 导出生成 MNE 注释和 EEG 分窗。"
    )
    parser.add_argument(
        "export", type=Path, help="含 bdf_audit.json 和两张 BDF 表的导出目录"
    )
    parser.add_argument(
        "--seconds", type=float, default=2.0, help="不重叠窗的秒数，默认 2"
    )
    parser.add_argument("--output", type=Path, help="新目录，默认导出目录下的 mne")
    args = parser.parse_args()
    output = args.output or args.export / "mne"
    try:
        segment(args.export, output, args.seconds)
    except (ValueError, OSError, RuntimeError, OverflowError) as error:
        parser.error(str(error))
    report = json.loads((output / "summary.json").read_text(encoding="utf-8"))
    print(f"已导出 {report['epoch_count']} 个完整 EEG 窗口至 {output}")
    for part in report["files"]:
        print(
            f"第 {part['file_index']} 卷，{part['pulse_count']} 个脉冲，"
            f"{len(part['eeg_channels'])} 个 EEG 通道，{part['epoch_count']} 个窗口。"
        )
        if part["dropped_epochs"]:
            print(f"请复核被 MNE 排除的 {part['dropped_epochs']} 个窗口。")
        for s in part["segments"]:
            if s["held_ms"] != "n/a" and float(s["held_ms"]) > 0:
                print(
                    f"注意：{s['trial_type']} {s['media_id']} 末尾等待 {s['held_ms']} ms，已保留。"
                )


if __name__ == "__main__":
    main()
