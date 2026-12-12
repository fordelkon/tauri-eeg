from __future__ import annotations

import asyncio
import json
import logging
import os
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from agent_planner import (
    AGENT_PLANNER_CAPABILITIES,
    AGENT_PLANNER_VERSION,
    AgentPlannerRequest,
    AgentPlannerResponse,
    plan_agent_action,
)

if TYPE_CHECKING:
    from stable_audio_3 import StableAudioModel

MODEL_VERSION = "stable-audio-3-small-music"
NEGATIVE_PROMPT = "vocals, singing, speech, lyrics"
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None, None]:
    # Planner endpoints stay available while the audio model is loading.
    task = asyncio.create_task(load_model_in_background())
    try:
        yield
    finally:
        _ = task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="Tauri EEG Music Generation Service", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
model: StableAudioModel | None = None
model_error: str | None = None
# The UI and the agent panel can both trigger /generate; serialize model access
# so concurrent requests queue up instead of contending for the GPU.
generate_lock = asyncio.Lock()


def resolve_device() -> str:
    requested_device = os.environ.get("MUSIC_SERVICE_DEVICE", "").strip().lower()
    if requested_device in {"cpu", "cuda"}:
        return requested_device

    return "cuda" if torch.cuda.is_available() else "cpu"


device = resolve_device()


class GenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=500)
    negative_prompt: str = Field(default=NEGATIVE_PROMPT, max_length=500)
    duration: int = Field(default=30, ge=5, le=120)
    job_id: str = Field(..., min_length=1, max_length=128)
    output_dir: str = Field(..., min_length=1)


class JobResponse(BaseModel):
    job_id: str
    status: str
    progress: int
    output_path: str | None = None
    error: str | None = None


def safe_output_path(output_dir: str, job_id: str) -> Path:
    base = Path(output_dir).expanduser().resolve()
    base.mkdir(parents=True, exist_ok=True)

    safe_job = "".join(character for character in job_id if character.isalnum() or character in "-_")
    if not safe_job:
        raise ValueError("Invalid job id")

    output_path = (base / f"gen_{safe_job[:12]}.wav").resolve()
    if base not in output_path.parents:
        raise ValueError("Invalid output path")

    return output_path


def load_model() -> StableAudioModel:
    try:
        from stable_audio_3 import StableAudioModel
    except ImportError as exc:
        raise RuntimeError(
            "Stable Audio 3 is not installed. Run `uv sync` in music-service after accepting "
            + "the stabilityai/stable-audio-3-small-music Hugging Face model terms."
        ) from exc

    try:
        return StableAudioModel.from_pretrained("small-music", device=device)
    except Exception as exc:
        raise RuntimeError(
            "Failed to load stabilityai/stable-audio-3-small-music. Confirm Hugging Face access "
            + "and local model cache/authentication."
        ) from exc


def save_wav(output_path: Path, audio: torch.Tensor, sample_rate: int) -> None:
    try:
        import torchaudio

        if not hasattr(audio, "detach"):
            audio = torch.as_tensor(np.asarray(audio), dtype=torch.float32)
        audio = audio.detach().cpu()

        if len(audio.shape) == 3 and audio.shape[0] == 1:
            audio = audio.squeeze(0)
        if len(audio.shape) == 1:
            audio = audio.unsqueeze(0)
        if audio.shape[0] > audio.shape[-1]:
            audio = audio.transpose(0, 1)

        torchaudio.save(str(output_path), audio, sample_rate, format="wav")
    except Exception as exc:
        raise RuntimeError(f"Failed to save generated WAV: {exc}") from exc


async def generate_wav(request: GenerateRequest, output_path: Path) -> None:
    active_model = model
    if active_model is None:
        raise RuntimeError(model_error or "Stable Audio 3 Small Music is not loaded.")

    def run_generation() -> None:
        with torch.inference_mode():
            result = active_model.generate(
                prompt=request.prompt,
                duration=request.duration,
            )

        sample_rate = int(getattr(active_model, "sample_rate", 44100))
        save_wav(output_path, result, sample_rate)

    async with generate_lock:
        await asyncio.to_thread(run_generation)


async def load_model_in_background() -> None:
    global model, model_error

    try:
        loaded_model = await asyncio.to_thread(load_model)
        model = loaded_model
        model_error = None
    except Exception as exc:
        model = None
        model_error = str(exc)
        logger.error("Music model startup failed: %s", model_error)
        logger.debug("Model startup traceback", exc_info=True)


@app.get("/health")
async def health_check() -> dict[str, object]:
    if model is None:
        raise HTTPException(status_code=503, detail=model_error or "Model is not loaded.")

    return {
        "status": "ready",
        "modelLoaded": True,
        "modelVersion": MODEL_VERSION,
        "gpuAvailable": torch.cuda.is_available(),
        "device": device,
        "error": model_error,
    }


@app.get("/agent/health")
async def agent_health_check() -> dict[str, object]:
    return {
        "status": "ready",
        "plannerVersion": AGENT_PLANNER_VERSION,
        "capabilities": AGENT_PLANNER_CAPABILITIES,
    }


@app.post("/generate", response_model=JobResponse)
async def generate_music(request: GenerateRequest) -> JobResponse:
    if model is None:
        raise HTTPException(status_code=503, detail=model_error or "Model is not loaded.")

    try:
        output_path = safe_output_path(request.output_dir, request.job_id)
        await generate_wav(request, output_path)

        return JobResponse(
            job_id=request.job_id,
            status="completed",
            progress=100,
            output_path=str(output_path),
        )
    except Exception as exc:
        logger.debug("Music generation failed", exc_info=True)
        return JobResponse(
            job_id=request.job_id,
            status="failed",
            progress=0,
            error=str(exc),
        )


@app.post("/agent/plan", response_model=AgentPlannerResponse)
async def plan_agent(request: AgentPlannerRequest) -> AgentPlannerResponse:
    # plan_agent_action performs blocking LM Studio calls; keep it off the event loop
    # so /health and /generate stay responsive while a plan is being computed.
    return await asyncio.to_thread(plan_agent_action, request)


def _format_sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@app.post("/agent/plan/stream")
async def stream_agent_plan(request: AgentPlannerRequest) -> StreamingResponse:
    async def events():
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, dict[str, object]] | None] = asyncio.Queue()

        def on_thinking_delta(delta: str) -> None:
            event: tuple[str, dict[str, object]] = ("thinking_delta", {"delta": delta})
            _ = loop.call_soon_threadsafe(queue.put_nowait, event)

        async def run_planner() -> None:
            try:
                response = await asyncio.to_thread(plan_agent_action, request, on_thinking_delta)
                await queue.put(("response", response.model_dump(by_alias=True)))
            except Exception as exc:
                logger.debug("Streaming planner failed", exc_info=True)
                await queue.put(("error", {"error": str(exc)}))
            finally:
                await queue.put(None)

        planner_task = asyncio.create_task(run_planner())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                event, data = item
                yield _format_sse(event, data)
        finally:
            await planner_task

    return StreamingResponse(events(), media_type="text/event-stream")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
