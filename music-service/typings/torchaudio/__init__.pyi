"""Subset of torchaudio._backend.utils.save used by the WAV writer."""

from torch import Tensor

def save(uri: str, src: Tensor, sample_rate: int, *, format: str | None = ...) -> None: ...
