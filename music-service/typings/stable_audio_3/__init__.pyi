"""Single-prompt interface from the locked stable_audio_3/model.py."""

from torch import Tensor

class StableAudioModel:
    @staticmethod
    def from_pretrained(
        model_name: str, device: str | None = ..., model_half: bool = ...
    ) -> StableAudioModel: ...
    def generate(self, *, prompt: str, duration: float) -> Tensor: ...
