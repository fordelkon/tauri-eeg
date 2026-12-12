from __future__ import annotations

import ast
import asyncio
import importlib.util
import os
import sys
import tomllib
import types
import unittest
from pathlib import Path
from typing import TYPE_CHECKING, cast
from unittest.mock import patch

if TYPE_CHECKING:
    from torch import Tensor

SERVICE_ROOT = Path(__file__).resolve().parents[1]
SERVER_PATH = SERVICE_ROOT / "server.py"


class _FakeNoGrad:
    def __enter__(self) -> None:
        return None

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        return None


class _FakeTorch(types.ModuleType):
    float32: str = "float32"
    int16: str = "int16"
    cuda_available: bool = False

    class cuda:
        @staticmethod
        def is_available() -> bool:
            return _FakeTorch.cuda_available

    @staticmethod
    def inference_mode() -> _FakeNoGrad:
        return _FakeNoGrad()


class _FakeAudio:
    shape: tuple[int, ...] = (3,)

    def detach(self) -> _FakeAudio:
        return self

    def cpu(self) -> _FakeAudio:
        return self

    def numpy(self):
        return [0.0, 0.0, 0.0]


class _FakeTensorAudio:
    def __init__(self, shape: tuple[int, ...]) -> None:
        self.shape: tuple[int, ...] = shape

    def detach(self) -> _FakeTensorAudio:
        return self

    def cpu(self) -> _FakeTensorAudio:
        return self

    def unsqueeze(self, dim: int) -> _FakeTensorAudio:
        shape = list(self.shape)
        shape.insert(dim, 1)
        return _FakeTensorAudio(tuple(shape))

    def squeeze(self, dim: int) -> _FakeTensorAudio:
        shape = list(self.shape)
        if shape[dim] == 1:
            _ = shape.pop(dim)
        return _FakeTensorAudio(tuple(shape))

    def transpose(self, dim0: int, dim1: int) -> _FakeTensorAudio:
        shape = list(self.shape)
        shape[dim0], shape[dim1] = shape[dim1], shape[dim0]
        return _FakeTensorAudio(tuple(shape))


class _FakeModel:
    sample_rate: int = 44100

    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []

    def generate(self, **kwargs: object) -> _FakeAudio:
        self.calls.append(kwargs)
        return _FakeAudio()


class _FakeStableAudioModel:
    loaded_model: _FakeModel = _FakeModel()

    @staticmethod
    def from_pretrained(model_name: str, *, device: str) -> _FakeModel:
        if model_name != "small-music":
            raise ValueError(model_name)
        if device != "cpu":
            raise ValueError("Device override was not applied when loading the model")
        return _FakeStableAudioModel.loaded_model


def _load_server_module(device_override: str | None = None, cuda_available: bool = False):
    original_torch = sys.modules.get("torch")
    original_device_override = os.environ.get("MUSIC_SERVICE_DEVICE")
    original_cuda_available = _FakeTorch.cuda_available
    _FakeTorch.cuda_available = cuda_available
    sys.modules["torch"] = _FakeTorch("torch")
    if device_override is None:
        _ = os.environ.pop("MUSIC_SERVICE_DEVICE", None)
    else:
        os.environ["MUSIC_SERVICE_DEVICE"] = device_override
    try:
        spec = importlib.util.spec_from_file_location("music_service_server_test", SERVER_PATH)
        if spec is None or spec.loader is None:
            raise RuntimeError("Failed to load server.py")
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        if TYPE_CHECKING:
            # The isolated module above executes the very same server.py,
            # with a fake Torch module in place for this test only.
            import server as loaded
        else:
            loaded = module
        return loaded
    finally:
        if original_torch is None:
            _ = sys.modules.pop("torch", None)
        else:
            sys.modules["torch"] = original_torch
        if original_device_override is None:
            _ = os.environ.pop("MUSIC_SERVICE_DEVICE", None)
        else:
            os.environ["MUSIC_SERVICE_DEVICE"] = original_device_override
        _FakeTorch.cuda_available = original_cuda_available


class StableAudio3IntegrationTests(unittest.IsolatedAsyncioTestCase):
    def test_pyproject_installs_official_stable_audio3_library(self) -> None:
        pyproject = tomllib.loads((SERVICE_ROOT / "pyproject.toml").read_text(encoding="utf-8"))

        dependencies = cast(list[str], pyproject["project"]["dependencies"])

        self.assertIn(
            "stable-audio-3 @ git+https://github.com/Stability-AI/stable-audio-3.git",
            dependencies,
        )

    def test_pyproject_uses_cuda_pytorch_wheels_on_windows_and_linux(self) -> None:
        pyproject = tomllib.loads((SERVICE_ROOT / "pyproject.toml").read_text(encoding="utf-8"))

        optional_dependencies = cast(dict[str, list[str]], pyproject["project"]["optional-dependencies"])
        indexes = cast(list[dict[str, str | bool]], pyproject["tool"]["uv"]["index"])
        index_names = {index["name"]: index for index in indexes}
        sources = cast(dict[str, list[dict[str, str]]], pyproject["tool"]["uv"]["sources"])

        self.assertIn("torch==2.7.1", optional_dependencies["cu128"])
        self.assertIn("torchaudio==2.7.1", optional_dependencies["cu128"])
        self.assertEqual(index_names["pytorch-cu128"]["url"], "https://download.pytorch.org/whl/cu128")
        self.assertTrue(index_names["pytorch-cu128"]["explicit"])
        self.assertEqual(
            {(source["index"], source["extra"]) for source in sources["torch"]},
            {("pytorch-cu128", "cu128")},
        )
        self.assertEqual(
            {(source["index"], source["extra"]) for source in sources["torchaudio"]},
            {("pytorch-cu128", "cu128")},
        )

    def test_generate_uses_official_duration_parameter(self) -> None:
        tree = ast.parse(SERVER_PATH.read_text(encoding="utf-8"))
        generate_calls = [
            node
            for node in ast.walk(tree)
            if isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "generate"
        ]

        self.assertTrue(generate_calls)
        keyword_names = {keyword.arg for call in generate_calls for keyword in call.keywords}
        self.assertIn("duration", keyword_names)
        self.assertNotIn("seconds_total", keyword_names)

    async def test_generate_wav_passes_prompt_and_duration_to_model(self) -> None:
        server = _load_server_module()
        fake_model = _FakeModel()
        request = server.GenerateRequest(
            prompt="calm piano instrumental",
            duration=30,
            job_id="job-1",
            output_dir=str(SERVICE_ROOT),
        )

        with patch.object(server, "model", fake_model), patch.object(server, "save_wav") as save:
            await server.generate_wav(request, SERVICE_ROOT / "ignored.wav")
            save.assert_called_once()

        self.assertEqual(
            fake_model.calls,
            [{"prompt": "calm piano instrumental", "duration": 30}],
        )

    def test_device_can_be_forced_to_cpu_with_environment_variable(self) -> None:
        server = _load_server_module(device_override="cpu", cuda_available=True)

        self.assertEqual(server.device, "cpu")

    async def test_lifespan_loads_without_blocking_startup_and_cleans_up(self) -> None:
        server = _load_server_module()
        started = asyncio.Event()
        stopped = asyncio.Event()

        async def load() -> None:
            started.set()
            try:
                _ = await asyncio.Event().wait()
            finally:
                stopped.set()

        with patch.object(server, "load_model_in_background", load):
            async with asyncio.timeout(2):
                async with server.app.router.lifespan_context(server.app):
                    _ = await started.wait()
                    self.assertFalse(stopped.is_set())
                self.assertTrue(stopped.is_set())

    def test_load_model_accepts_stable_audio3_model_without_to_method(self) -> None:
        server = _load_server_module(device_override="cpu", cuda_available=True)
        stable_audio_3 = types.ModuleType("stable_audio_3")
        with (
            patch.object(stable_audio_3, "StableAudioModel", _FakeStableAudioModel, create=True),
            patch.dict(sys.modules, {"stable_audio_3": stable_audio_3}),
        ):
            loaded_model = server.load_model()

        self.assertIs(loaded_model, _FakeStableAudioModel.loaded_model)

    def test_save_wav_squeezes_single_batch_dimension_before_torchaudio_save(self) -> None:
        server = _load_server_module()
        saved_shapes: list[tuple[int, ...]] = []
        fake_torchaudio = types.ModuleType("torchaudio")

        def save(output_path: str, audio: _FakeTensorAudio, sample_rate: int, format: str) -> None:
            self.assertEqual(output_path, str(SERVICE_ROOT / "ignored.wav"))
            self.assertEqual(sample_rate, 44100)
            self.assertEqual(format, "wav")
            saved_shapes.append(audio.shape)
            if len(audio.shape) != 2:
                raise ValueError(f"Expected 2D Tensor, got {len(audio.shape)}D.")

        with (
            patch.object(fake_torchaudio, "save", save, create=True),
            patch.dict(sys.modules, {"torchaudio": fake_torchaudio}),
        ):
            # The isolated torch stub deliberately implements the shape operations only.
            audio = cast("Tensor", cast(object, _FakeTensorAudio((1, 2, 44100))))
            server.save_wav(SERVICE_ROOT / "ignored.wav", audio, 44100)

        self.assertEqual(saved_shapes, [(2, 44100)])


if __name__ == "__main__":
    _ = unittest.main()
