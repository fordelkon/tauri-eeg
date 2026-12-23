"""Exercise the offline pipeline on disk, including the FIF files consumed by MNE."""

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import mne
from bdf_fixture import HZ, make_export, read_table, write_table

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from segment import main, segment


class SegmentationTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.out = self.base / "analysis"

    def rejected(self, export: Path, seconds: float = 2.0) -> None:
        with self.assertRaises(ValueError):
            segment(export, self.out, seconds)
        self.assertFalse(
            self.out.exists(), "A failed analysis left an output directory"
        )

    def test_single_clip_preserves_samples_and_excludes_questionnaires(self) -> None:
        for code, label in (
            (31, "music_regulation"),
            (41, "video_regulation"),
            (51, "natural_recovery"),
        ):
            with self.subTest(label=label):
                export = make_export(self.base / f"run-{code}", code)
                before = {p.name: p.read_bytes() for p in export.iterdir()}
                output = self.base / f"result-{code}"
                segment(export, output)
                self.assertEqual(
                    before, {p.name: p.read_bytes() for p in export.iterdir()}
                )
                report = json.loads(
                    (output / "summary.json").read_text(encoding="utf-8")
                )
                self.assertEqual(report["epoch_count"], 3)
                part = report["files"][0]
                self.assertEqual(part["pulse_count"], 10)
                self.assertEqual(part["excluded_channels"], ["EXG1", "Status"])
                self.assertEqual(part["min_low_gap_samples"], 30)
                self.assertEqual(part["samples_per_epoch"], 512)
                self.assertEqual(
                    [s["tail_samples"] for s in part["segments"]], [64, 64]
                )
                annotations = mne.read_annotations(output / "part-01-annot.fif")
                self.assertEqual(
                    list(annotations.description),
                    ["induction", "pre_scale", label, "post_scale"],
                )
                self.assertEqual(list(annotations.onset), [0.5, 2.875, 6.5, 16])
                self.assertEqual(list(annotations.duration), [2.25, 2.375, 4.25, 2.375])

                rows = read_table(output / "epochs.tsv")
                self.assertEqual(
                    [r["trial_type"] for r in rows], ["induction", label, label]
                )
                self.assertEqual({r["run_id"] for r in rows}, {"run"})
                self.assertEqual(
                    [int(r["start_sample"]) for r in rows], [128, 1664, 2176]
                )
                self.assertEqual(
                    [int(r["stop_sample_exclusive"]) for r in rows], [640, 2176, 2688]
                )
                epochs = mne.read_epochs(output / "part-01-epo.fif", verbose=False)
                self.assertEqual(epochs.ch_names, ["Cz"])
                self.assertEqual(list(epochs.events[:, 0]), [128, 1664, 2176])
                data = epochs.get_data()
                self.assertEqual(data.shape, (3, 1, 2 * HZ))
                with mne.io.read_raw_bdf(export / "part-1.bdf", verbose=False) as raw:
                    expected = raw.get_data(picks=["Cz"], start=1664, stop=2176)[0]
                self.assertAlmostEqual(data[1, 0, 0], expected[0], places=10)
                self.assertAlmostEqual(data[1, 0, -1], expected[-1], places=10)

    def test_multiple_clips_start_independent_windows_and_keep_identifiers(
        self,
    ) -> None:
        for code in (31, 41):
            with self.subTest(code=code):
                export = make_export(self.base / f"run-{code}", code, multi=True)
                output = self.base / f"result-{code}"
                segment(export, output, seconds=1.5)
                rows = read_table(output / "epochs.tsv")
                self.assertEqual(
                    [r["media_id"] for r in rows],
                    ["intro", "clip-A", "clip-A", "clip-B", "clip-B"],
                )
                starts = [128, 1664, 2048, 2848, 3232]
                self.assertEqual([int(r["start_sample"]) for r in rows], starts)
                self.assertEqual(
                    [int(r["stop_sample_exclusive"]) for r in rows],
                    [s + 384 for s in starts],
                )
                annotations = mne.read_annotations(output / "part-01-annot.fif")
                self.assertEqual(list(annotations.duration[2:4]), [4.25, 4.25])

    def test_calibration_uses_shared_hint_edge_and_keeps_trial_ids(self) -> None:
        export = make_export(self.base / "calibration", calibration=True)
        segment(export, self.out)
        annotations = mne.read_annotations(self.out / "part-01-annot.fif")
        phases = ["baseline_rest", "hint_to_video", "induction", "post_rest", "sam"]
        self.assertEqual(list(annotations.description), phases * 5)
        self.assertEqual(
            annotations.onset[1] + annotations.duration[1], annotations.onset[2]
        )
        rows = read_table(self.out / "epochs.tsv")
        labels = ["baseline_rest", "induction", "post_rest"]
        self.assertEqual([r["trial_type"] for r in rows], labels * 5)
        self.assertEqual(
            [r["trial_id"] for r in rows], [f"run:trial:{i // 3}" for i in range(15)]
        )
        self.assertEqual({r["media_id"] for r in rows}, {"repeat"})
        self.assertEqual({r["target_emotion"] for r in rows}, {"calm"})
        self.assertEqual({r["quality"] for r in rows}, {"uncertain"})

    def test_cli_default_directory_and_held_tail_notice(self) -> None:
        export = make_export(self.base / "export", multi=True)
        console = io.StringIO()
        args = ["segment.py", str(export), "--seconds", "1.5"]
        with patch.object(sys, "argv", args), redirect_stdout(console):
            main()
        rows = read_table(export / "mne" / "epochs.tsv")
        self.assertEqual(
            [r["held_ms"] for r in rows], ["n/a", "100", "100", "n/a", "n/a"]
        )
        self.assertIn("clip-A", console.getvalue())
        self.assertIn("100", console.getvalue())

    def test_split_files_keep_local_sample_numbers(self) -> None:
        export = make_export(self.base / "export", 41, split=True)
        segment(export, self.out)
        rows = read_table(self.out / "epochs.tsv")
        self.assertEqual(
            [(int(r["file_index"]), int(r["start_sample"])) for r in rows],
            [(1, 128), (2, 128), (2, 640)],
        )
        epochs = mne.read_epochs(self.out / "part-02-epo.fif", verbose=False)
        self.assertEqual(list(epochs.events[:, 0]), [128, 640])
        annotations = mne.read_annotations(self.out / "part-02-annot.fif")
        self.assertEqual(list(annotations.onset), [0.5, 10])

    def test_no_complete_windows_still_exports_annotations(self) -> None:
        export = make_export(self.base / "export")
        segment(export, self.out, seconds=5.0)
        self.assertEqual(read_table(self.out / "epochs.tsv"), [])
        self.assertFalse((self.out / "part-01-epo.fif").exists())
        self.assertEqual(len(mne.read_annotations(self.out / "part-01-annot.fif")), 4)

    def test_rejects_bad_audit_even_if_tables_are_present(self) -> None:
        for key, value in (
            ("readComplete", False),
            ("matched", False),
            ("skippedCrossFileWindows", 1),
            ("mask", 65535),
            ("sampleBase", 1),
            ("fileIndexBase", 0),
            ("runId", "another"),
            ("expectedCodes", [31, 32]),
            ("filePaths", ["relative.bdf"]),
            ("files", []),
        ):
            with self.subTest(key=key):
                export = make_export(self.base / key)
                path = export / "bdf_audit.json"
                audit = json.loads(path.read_text(encoding="utf-8"))
                target = audit["summary"] if key == "matched" else audit
                target[key] = value
                path.write_text(json.dumps(audit), encoding="utf-8")
                self.rejected(export)

    def test_rechecks_actual_bdf_even_when_audit_looks_valid(self) -> None:
        self.rejected(make_export(self.base / "bridge", bridge=True))
        self.rejected(make_export(self.base / "changed", wrong_code=True, split=True))
        self.rejected(make_export(self.base / "mixed", eeg_hz=HZ // 2))

    def test_invalid_hold_does_not_publish_a_result(self) -> None:
        export = make_export(self.base / "hold", multi=True)
        path = export / "bdf_windows.tsv"
        rows = read_table(path)
        for value in ("-5", "nan", "inf", "oops"):
            rows[2]["held_ms"] = value
            write_table(path, rows)
            self.rejected(export)

    def test_rejects_modified_tables(self) -> None:
        for table, col, value in (
            ("events", "status_sample", "127"),
            ("events", "value", "5"),
            ("events", "status_hz", "512"),
            ("events", "width_samples", "3"),
            ("events", "event_id", "event-0"),
            ("windows", "start_event_id", "event-2"),
            ("windows", "stop_status_sample_exclusive", "2753"),
            ("windows", "trial_type", "video_regulation"),
            ("windows", "file_index", "2"),
            ("windows", "run_id", "another"),
            ("windows", "media_id", "unrelated"),
            ("windows", None, None),
            ("windows", None, "duplicate"),
        ):
            with self.subTest(table=table, col=col):
                export = make_export(self.base / f"{table}-{col}-{value}")
                path = export / f"bdf_{table}.tsv"
                rows = read_table(path)
                if value == "duplicate":
                    rows.append(rows[-1])
                elif col is None:
                    rows.pop()
                else:
                    rows[1 if table == "events" else 2][col] = value
                write_table(path, rows)
                self.rejected(export)

    def test_rejects_invalid_duration(self) -> None:
        export = make_export(self.base / "export")
        for seconds in (0, -1.0, float("nan"), float("inf"), 0.001):
            with self.subTest(seconds=seconds):
                self.rejected(export, seconds)

    def test_no_overwrite(self) -> None:
        export = make_export(self.base / "export")
        self.out.mkdir()
        path = self.out / "epochs.tsv"
        path.write_bytes(b"previous result")
        with self.assertRaises(FileExistsError):
            segment(export, self.out)
        self.assertEqual(path.read_bytes(), b"previous result")
