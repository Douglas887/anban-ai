import asyncio
import base64
import logging
from collections.abc import AsyncIterator, Iterator
from contextlib import aclosing, contextmanager
from dataclasses import dataclass, field
from time import monotonic
from typing import Any, Self
from uuid import uuid4

import httpx

from . import openai_compat
from .config import Provider
from .errors import ModelError
from .schemas import Generation, GenerationOptions, Messages, Metadata, StreamEvent, Usage
from .structured import InvalidOutput, StructuredOutput

logger = logging.getLogger(__name__)


@dataclass
class _Call:
    provider: Provider
    request_id: str = field(default_factory=lambda: uuid4().hex)
    started: float = field(default_factory=monotonic)
    usage: Usage | None = None
    completions: int = 0
    retries: int = 0

    def remaining(self) -> float:
        duration = self.provider.timeout_seconds - (monotonic() - self.started)
        if duration <= 0:
            raise ModelError("timeout")
        return duration

    def record(self, usage: Usage | None):
        # A missing count in either completion means its combined total is unknown.
        if self.completions == 0:
            self.usage = usage
        elif self.usage and usage:
            self.usage = {
                k: self.usage[k] + usage[k] for k in self.usage.keys() & usage.keys()
            } or None
        else:
            self.usage = None
        self.completions += 1

    def metadata(self, reason: str) -> Metadata:
        return Metadata(
            self.request_id,
            self.provider.name,
            self.provider.model,
            reason,
            round((monotonic() - self.started) * 1000),
            self.usage,
        )


@contextmanager
def _trace(provider: Provider) -> Iterator[_Call]:
    call = _Call(provider)
    outcome = "ok"
    try:
        yield call
    except ModelError as exc:
        outcome = exc.kind
        raise
    except (asyncio.CancelledError, GeneratorExit):
        outcome = "cancelled"
        raise
    except Exception:
        outcome = "internal"
        raise
    finally:
        logger.log(
            logging.INFO if outcome in ("ok", "cancelled") else logging.WARNING,
            "llm request_id=%s provider=%s model=%s elapsed_ms=%d retries=%d usage=%s outcome=%s",
            call.request_id,
            provider.name,
            provider.model,
            call.metadata(outcome).elapsed_ms,
            call.retries,
            call.usage,
            outcome,
        )


def _attach_images(body: dict, images: list[bytes] | None) -> None:
    if images:
        # The service supplies decoded and sanitized PNGs, never external access URLs.
        last = body["messages"][-1]
        if last["role"] != "user":
            raise ValueError("图片仅支持用户消息")
        parts = [{"type": "text", "text": last["content"]}]
        for image in images:
            encoded = base64.b64encode(image).decode("ascii")
            parts.append(
                {"type": "image_url", "image_url": {"url": "data:image/png;base64," + encoded}}
            )
        last["content"] = parts


class LLMClient:
    """One connection pool for the selected model. Use as an async context manager."""

    def __init__(self, provider: Provider, *, transport: httpx.AsyncBaseTransport | None = None):
        self.provider = provider
        self._http = httpx.AsyncClient(
            base_url=str(provider.base_url).rstrip("/") + "/",
            headers={"Authorization": "Bearer " + provider.api_key.get_secret_value()},
            timeout=provider.timeout_seconds,
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )

    @property
    def is_closed(self) -> bool:
        return self._http.is_closed

    async def __aenter__(self) -> Self:
        await self._http.__aenter__()
        return self

    async def __aexit__(self, *exc):
        await self._http.__aexit__(*exc)

    async def _pieces(self, call: _Call, body: dict) -> AsyncIterator[openai_compat.Piece]:
        emitted = False
        while True:
            try:
                async with aclosing(openai_compat.request(self._http, body)) as pieces:
                    while True:
                        # Do not keep a timeout context active while the consumer processes a delta.
                        async with asyncio.timeout(call.remaining()):
                            piece = await anext(pieces, None)
                        if piece is None:
                            return
                        emitted = True
                        if piece.finish_reason:
                            call.record(piece.usage)
                        yield piece
                        if piece.finish_reason:
                            return
            except httpx.ConnectTimeout:
                if emitted:
                    raise ModelError("timeout") from None
                failure = ModelError("timeout", retryable=True)
            except (TimeoutError, httpx.TimeoutException):
                raise ModelError("timeout") from None
            except httpx.RequestError:
                if emitted:
                    raise ModelError("interrupted") from None
                failure = ModelError("network", retryable=True)
            except ModelError as exc:
                if emitted or not exc.retryable:
                    raise
                failure = exc
            if call.retries >= self.provider.max_retries:
                raise failure
            delay = failure.retry_after
            if delay is None:
                delay = 0.25 * 2**call.retries
            if delay >= call.remaining():
                raise ModelError("timeout")
            call.retries += 1
            await asyncio.sleep(delay)

    async def _complete(self, call: _Call, body: dict) -> openai_compat.Piece:
        async with aclosing(self._pieces(call, body)) as pieces:
            return await anext(pieces)

    async def generate(self, messages: Messages, **options) -> Generation[str]:
        body = openai_compat.payload_for(self.provider, messages, GenerationOptions(**options))
        with _trace(self.provider) as call:
            result = await self._complete(call, body)
            return Generation(result.text, call.metadata(result.finish_reason))

    async def stream(
        self, messages: Messages, *, images: list[bytes] | None = None, **options
    ) -> AsyncIterator[StreamEvent]:
        body = openai_compat.payload_for(
            self.provider, messages, GenerationOptions(**options), stream=True
        )
        _attach_images(body, images)
        with _trace(self.provider) as call:
            async with aclosing(self._pieces(call, body)) as pieces:
                async for piece in pieces:
                    if piece.finish_reason:
                        metadata = call.metadata(piece.finish_reason)
                        break
                    yield StreamEvent(delta=piece.text)
                else:
                    raise ModelError("interrupted")
        yield StreamEvent(metadata=metadata)

    async def generate_structured(
        self, messages: Messages, schema: dict, *, images: list[bytes] | None = None, **options
    ) -> Generation[Any]:
        spec = StructuredOutput(schema, self.provider.structured_mode)
        body = openai_compat.payload_for(self.provider, messages, GenerationOptions(**options))
        _attach_images(body, images)
        body["messages"].insert(0, {"role": "system", "content": spec.instruction})
        if spec.response_format:
            body["response_format"] = spec.response_format
        with _trace(self.provider) as call:
            for attempt in range(2):
                result = await self._complete(call, body)
                try:
                    value = spec.parse(result.text)
                except InvalidOutput:
                    if attempt:
                        raise ModelError("invalid_output") from None
                    body["messages"].extend(
                        [
                            {"role": "assistant", "content": result.text},
                            {
                                "role": "user",
                                "content": "请修正上一条的格式和字段，返回完整 JSON。",
                            },
                        ]
                    )
                else:
                    return Generation(value, call.metadata(result.finish_reason))
