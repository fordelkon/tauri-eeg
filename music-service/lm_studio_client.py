from __future__ import annotations

import json
import os
from collections.abc import Callable, Iterable
from contextlib import AbstractContextManager
from typing import Generic, Protocol, TypeVar

from pydantic import BaseModel, ValidationError

T = TypeVar("T", bound=BaseModel)


class LmStudioSettings(BaseModel):
    base_url: str = "http://127.0.0.1:1234/v1"
    model: str = "google/gemma-4-e4b"
    timeout_seconds: float = 30.0


class LmStudioResult(BaseModel, Generic[T]):
    available: bool
    value: T | None = None
    error: str | None = None


class _PostResponse(Protocol):
    def raise_for_status(self) -> object: ...
    def json(self) -> object: ...


class _StreamResponse(Protocol):
    def raise_for_status(self) -> object: ...
    def iter_lines(self) -> Iterable[str | bytes]: ...


class _ChatContent(BaseModel):
    content: str | None = None
    reasoning_content: str | None = None


class _Choice(BaseModel):
    message: _ChatContent | None = None
    delta: _ChatContent | None = None


class _ChatResponse(BaseModel):
    choices: list[_Choice]


def _parse_reply(text: str, response_model: type[T]) -> T:
    try:
        return response_model.model_validate_json(text)
    except ValidationError as exc:
        # A reasoning prefix may precede the JSON. Do not reinterpret a valid
        # JSON value that failed schema validation, e.g. an array of objects.
        if exc.errors()[0]["type"] != "json_invalid":
            raise
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end == -1 or end <= start:
            raise
        return response_model.model_validate_json(text[start : end + 1])


def load_lm_studio_settings() -> LmStudioSettings:
    return LmStudioSettings(
        base_url=os.getenv("LM_STUDIO_BASE_URL", "http://127.0.0.1:1234/v1"),
        model=os.getenv("LM_STUDIO_MODEL", "google/gemma-4-e4b"),
        timeout_seconds=float(os.getenv("LM_STUDIO_TIMEOUT_SECONDS", "30")),
    )


def complete_json_with_lm_studio(
    messages: list[dict[str, str]],
    response_model: type[T],
    *,
    settings: LmStudioSettings | None = None,
    post: Callable[..., _PostResponse] | None = None,
    stream: Callable[..., AbstractContextManager[_StreamResponse]] | None = None,
    on_delta: Callable[[str], None] | None = None,
) -> LmStudioResult[T]:
    current_settings = settings or load_lm_studio_settings()
    if post is None and stream is None:
        try:
            import httpx
        except ModuleNotFoundError as exc:
            return LmStudioResult(available=False, error=str(exc))

        post_fn = httpx.post
        stream_fn = httpx.stream
        http_error = httpx.HTTPError
    else:
        post_fn = post
        stream_fn = stream
        http_error = None

    body: dict[str, object] = {
        "model": current_settings.model,
        "messages": messages,
        "temperature": 0.2,
        "response_format": {"type": "text"},
    }

    try:
        if stream_fn is not None:
            return _stream_json_with_lm_studio(
                stream_fn,
                current_settings,
                body,
                response_model,
                on_delta,
            )

        if post_fn is None:
            return LmStudioResult(available=False, error="No HTTP transport available")
        response = post_fn(
            f"{current_settings.base_url.rstrip('/')}/chat/completions",
            json=body,
            timeout=current_settings.timeout_seconds,
        )
        _ = response.raise_for_status()
        message = _ChatResponse.model_validate(response.json()).choices[0].message
        if message is None:
            return LmStudioResult(available=False, error="Missing assistant message")
        content = message.content or message.reasoning_content or ""
        return LmStudioResult(available=True, value=_parse_reply(content, response_model))
    except Exception as exc:
        # Injected transports do not share httpx's error hierarchy.
        if http_error is not None and not isinstance(
            exc, (http_error, KeyError, IndexError, TypeError, json.JSONDecodeError, ValidationError)
        ):
            raise
        return LmStudioResult(available=False, error=str(exc))


def _stream_json_with_lm_studio(
    stream_fn: Callable[..., AbstractContextManager[_StreamResponse]],
    settings: LmStudioSettings,
    body: dict[str, object],
    response_model: type[T],
    on_delta: Callable[[str], None] | None,
) -> LmStudioResult[T]:
    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    stream_body = {**body, "stream": True}

    with stream_fn(
        "POST",
        f"{settings.base_url.rstrip('/')}/chat/completions",
        json=stream_body,
        timeout=settings.timeout_seconds,
    ) as response:
        _ = response.raise_for_status()
        for raw_line in response.iter_lines():
            line = raw_line.decode("utf-8") if isinstance(raw_line, bytes) else raw_line
            line = line.strip()
            if not line or not line.startswith("data:"):
                continue

            data = line[len("data:"):].strip()
            if data == "[DONE]":
                break

            delta = _ChatResponse.model_validate_json(data).choices[0].delta
            if delta is None:
                continue
            reasoning_delta = delta.reasoning_content or ""
            content_delta = delta.content or ""
            if reasoning_delta:
                reasoning_parts.append(reasoning_delta)
                if on_delta is not None:
                    on_delta(reasoning_delta)
            if content_delta:
                content_parts.append(content_delta)

    content = "".join(content_parts) or "".join(reasoning_parts)
    return LmStudioResult(available=True, value=_parse_reply(content, response_model))
