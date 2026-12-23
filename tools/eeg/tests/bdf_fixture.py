"""A short synthetic BioSemi recording with the desktop export's TSV schema."""

import csv
import json
from pathlib import Path

HZ = 256
WIDTH = 2
NAMES = {
    60: "run_start",
    61: "run_end",
    2: "anxiety_video_start",
    10: "induction_video_end",
    70: "pre_scale_start",
    71: "pre_scale_submit",
    72: "post_scale_start",
    73: "post_scale_submit",
    31: "music_regulation_start",
    32: "music_regulation_end",
    41: "video_regulation_start",
    42: "video_regulation_end",
    51: "natural_recovery_start",
    52: "natural_recovery_end",
    93: "trial_start",
    20: "baseline_rest_start",
    23: "baseline_rest_end",
    21: "hint_start",
    3: "calm_video_start",
    22: "post_rest_start",
    94: "trial_end",
    74: "sam_start",
    75: "sam_submit",
}
WINDOWS = {
    2: "induction",
    70: "pre_scale",
    72: "post_scale",
    31: "music_regulation",
    41: "video_regulation",
    51: "natural_recovery",
    20: "baseline_rest",
    21: "hint_to_video",
    3: "induction",
    22: "post_rest",
    74: "sam",
}


def read_table(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as fp:
        return list(csv.DictReader(fp, delimiter="\t"))


def write_table(path: Path, rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8", newline="") as fp:
        writer = csv.DictWriter(
            fp, fieldnames=rows[0], delimiter="\t", lineterminator="\n"
        )
        writer.writeheader()
        writer.writerows(rows)


def write_bdf(path: Path, status: bytearray, origin: int, eeg_hz: int) -> None:
    records = len(status) // HZ
    stamp = f"00.00.{origin:02}"
    header = b"\xffBIOSEMI" + b"X".ljust(80) * 2 + b"01.01.26" + stamp.encode()
    header += (
        b"1024".ljust(8) + b"24BIT".ljust(44) + f"{records:<8}1       3   ".encode()
    )
    for width, eeg, stim in (
        (16, "Cz", "Status"),
        (80, "", ""),
        (8, "uV", ""),
        (8, -262144, -8388608),
        (8, 262143, 8388607),
        (8, -8388608, -8388608),
        (8, 8388607, 8388607),
        (80, "", ""),
        (8, eeg_hz, HZ),
        (32, "", ""),
    ):
        auxiliary = "EXG1" if width == 16 else eeg
        header += f"{eeg:<{width}}{auxiliary:<{width}}{stim:<{width}}".encode("ascii")
    with path.open("wb") as fp:
        fp.write(header)
        for sec in range(records):
            # A ramp distinguishes the first and last sample of each epoch.
            for i in range(sec * eeg_hz, (sec + 1) * eeg_hz):
                fp.write(i.to_bytes(3, "little"))
            fp.write(bytes(3 * eeg_hz))  # EXG1 must stay outside EEG epochs.
            # Independent upper trigger + system bit changes must not affect event counts.
            for i in range(sec * HZ, (sec + 1) * HZ):
                fp.write(bytes([status[i], i % 2, 136 + i % 3]))


def calibration_timeline() -> list[tuple[float, int, str]]:
    # Five compressed trials with the same video intentionally reused.
    trial = [
        (0.25, 93),
        (0.5, 20),
        (3, 23),
        (3.25, 21),
        (5.25, 3),
        (8, 10),
        (8.25, 22),
        (11, 94),
        (11.25, 74),
        (14, 75),
    ]
    return [
        (0.125, 60, "n/a"),
        *((15 * i + t, code, "repeat") for i in range(5) for t, code in trial),
        (74.5, 61, "n/a"),
    ]


def make_export(
    folder: Path,
    code: int = 31,
    *,
    multi: bool = False,
    split: bool = False,
    eeg_hz: int = HZ,
    bridge: bool = False,
    wrong_code: bool = False,
    calibration: bool = False,
) -> Path:
    """The first clip has a 250 ms tail. The second starts after a 375 ms gap."""
    folder.mkdir()
    clip = "n/a" if code == 51 else "clip-A"
    timeline = [
        (0.125, 60, "n/a"),
        (0.5, 2, "intro"),
        (2.75, 10, "intro" if multi else "n/a"),
        (2.875, 70, "n/a"),
        (5.25, 71, "n/a"),
        (6.5, code, clip),
        (10.75, code + 1, clip if multi else "n/a"),
    ]
    if multi:
        timeline.extend([(11.125, code, "clip-B"), (15.375, code + 1, "clip-B")])
    timeline.extend([(16, 72, "n/a"), (18.375, 73, "n/a"), (18.5, 61, "n/a")])
    volumes = [(0, 6), (6, 19)] if split else [(0, 19)]
    if calibration:
        timeline = calibration_timeline()
        volumes = [(0, 75)]
    points, windows, files, paths = [], [], [], []
    for part, (begin, end) in enumerate(volumes, start=1):
        status = bytearray(HZ * (end - begin))
        pulses = []
        for i, (t, value, media) in enumerate(timeline):
            if not begin <= t < end:
                continue
            sample = int((t - begin) * HZ)
            status[sample : sample + WIDTH] = (
                bytes([99 if wrong_code and i == 5 else value]) * WIDTH
            )
            if bridge and value == 10:
                # Simulate a pulse that never went low before code 70.
                status[sample : sample + 32] = bytes([10]) * 32
            source = {
                2: "html_video_frame",
                31: "html_audio_playing",
                41: "html_video_frame",
            }.get(value, "phase_transition")
            common = {
                "onset": t - begin,
                "file_index": part,
                "status_hz": HZ,
                "run_id": "run",
                "trial_id": "n/a",
                "media_id": media,
                "source": source,
            }
            if multi:
                index = "n/a" if media == "n/a" else int(media == "clip-B")
                common.update(series_id="series", round=2, segment_index=index)
            if calibration and media != "n/a":
                common["trial_id"] = f"run:trial:{int(t // 15)}"
            point = dict(
                **common,
                duration=0,
                trial_type=NAMES[value],
                value=value,
                status_sample=sample,
                width_samples=WIDTH,
                width_ms=WIDTH * 1000 / HZ,
                sequence=i + 1 if i == 0 or calibration else i + 3,
                event_id=f"event-{i}",
                frame_wait_ms="n/a",
                queue_wait_ms=1,
                gap_difference_ms=0 if pulses else "n/a",
            )
            if multi:
                point["low_gap_samples"] = (
                    sample - pulses[-1]["sample"] - WIDTH if pulses else "n/a"
                )
            points.append(point)
            pulses.append(
                {
                    "code": value,
                    "sample": sample,
                    "widthSamples": WIDTH,
                    "widthMs": WIDTH * 1000 / HZ,
                }
            )
            if value in WINDOWS:
                stop = timeline[i + 1][0]
                window = dict(
                    **common,
                    duration=stop - t,
                    trial_type=WINDOWS[value],
                    start_status_sample=sample,
                    stop_status_sample_exclusive=int((stop - begin) * HZ),
                    start_event_id=f"event-{i}",
                    stop_event_id=f"event-{i + 1}",
                    target_emotion="calm" if calibration else "anxiety",
                    quality="uncertain" if calibration else "n/a",
                    sam_valence="n/a",
                    sam_arousal="n/a",
                    sam_dominance="n/a",
                )
                if multi:
                    window["held_ms"] = 100 if media == "clip-A" else "n/a"
                windows.append(window)
        path = folder / f"part-{part}.bdf"
        write_bdf(path, status, begin, eeg_hz)
        paths.append(str(path.resolve()))
        channels = [
            {"label": "Cz", "unit": "uV", "hz": eeg_hz},
            {"label": "EXG1", "unit": "uV", "hz": eeg_hz},
            {"label": "Status", "unit": "", "hz": HZ},
        ]
        files.append(
            {
                "statusHz": HZ,
                "channels": channels,
                "pulses": pulses,
                "durationSeconds": end - begin,
                "nonzeroTransitions": 0,
                "boundaryHigh": False,
            }
        )
    audit = {
        "summary": {"matched": True, "expected": len(points), "observed": len(points)},
        "readComplete": True,
        "runId": "run",
        "mask": 255,
        "sampleBase": 0,
        "fileIndexBase": 1,
        "expectedCodes": [value for _, value, _ in timeline],
        "skippedCrossFileWindows": 0,
        "filePaths": paths,
        "files": files,
    }
    (folder / "bdf_audit.json").write_text(json.dumps(audit), encoding="utf-8")
    write_table(folder / "bdf_events.tsv", points)
    write_table(folder / "bdf_windows.tsv", windows)
    return folder
