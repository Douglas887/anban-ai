"""Chat Completions wire protocol. Only expose text, finish state and numeric usage."""

import codecs
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx

from .config import Provider
from .errors import ModelError
from .schemas import MESSAGE_LIST, GenerationOptions, Messages, Usage


@dataclass(frozen=True)
class Piece:
    text: str
    finish_reason: str | None = None
    usage: Usage | None = None


def payload_for(
    provider: Provider,
    messages: Messages,
    options: GenerationOptions,
    *,
    stream: bool = False,
) -> dict:
    if not messages:
        raise ValueError("模型消息不能为空")
    turns = MESSAGE_LIST.validate_python(messages)
    body = {
        "model": provider.model,
        "messages": [turn.model_dump() for turn in turns],
        "stream": stream,
    }
    if options.max_tokens is not None:
        body[provider.token_parameter] = options.max_tokens
    if options.temperature is not None and provider.supports_temperature:
        body["temperature"] = options.temperature
    if stream and provider.stream_usage:
        body["stream_options"] = {"include_usage": True}
    return body


def _retry_after(value: str | None) -> float | None:
    if not value:
        return None
    if value.isascii() and value.isdigit():
        return float(value)
    try:
        return max(0, (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return None


def _check_status(response: httpx.Response) -> None:
    status = response.status_code
    if status == 200:
        return
    if status in (401, 403):
        raise ModelError("authentication")
    if status in (429, 500, 502, 503, 504):
        raise ModelError(
            "rate_limit" if status == 429 else "unavailable",
            retryable=True,
            retry_after=_retry_after(response.headers.get("retry-after")),
        )
    raise ModelError("unavailable" if status >= 500 else "request")


def _object(data: str | bytes) -> dict:
    try:
        value = json.loads(data)
    except (ValueError, RecursionError):
        raise ModelError("protocol") from None
    if not isinstance(value, dict) or value.get("error"):
        raise ModelError("protocol")
    return value


def _usage(body: dict) -> Usage | None:
    value = body.get("usage")
    if not isinstance(value, dict):
        return None
    keys = ("prompt_tokens", "completion_tokens", "total_tokens")
    return {k: value[k] for k in keys if type(value.get(k)) is int and value[k] >= 0} or None


def _choice(body: dict, *, stream: bool) -> Piece:
    choices = body.get("choices")
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        raise ModelError("protocol")
    choice = choices[0]
    message = choice.get("delta" if stream else "message")
    reason = choice.get("finish_reason")
    if reason == "length":
        raise ModelError("truncated")
    if reason == "content_filter" or (isinstance(message, dict) and message.get("refusal")):
        raise ModelError("refusal")
    if not isinstance(message, dict) or reason not in (None, "stop"):
        raise ModelError("protocol")
    text = message.get("content")
    if stream and text is None:
        text = ""
    if not isinstance(text, str) or (not stream and reason != "stop"):
        raise ModelError("protocol")
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        raise ModelError("protocol") from None
    return Piece(text, reason, _usage(body))


async def _sse_lines(response: httpx.Response) -> AsyncIterator[str]:
    # SSE permits CR, LF and CRLF. Unicode line separators inside JSON are payload.
    decoder = codecs.getincrementaldecoder("utf-8-sig")()
    partial = ""
    previous_cr = False
    try:
        async for chunk in response.aiter_bytes():
            text = decoder.decode(chunk)
            if not text:
                continue
            if previous_cr:
                text = text.removeprefix("\n")
            previous_cr = text.endswith("\r")
            parts = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
            parts[0] = partial + parts[0]
            partial = parts.pop()
            for line in parts:
                yield line
        partial += decoder.decode(b"", final=True)
        if partial:
            yield partial
    except UnicodeDecodeError:
        raise ModelError("protocol") from None


async def _sse_data(response: httpx.Response) -> AsyncIterator[str]:
    lines = []
    async for line in _sse_lines(response):
        if not line and lines:
            yield "\n".join(lines)
            lines.clear()
        elif line.startswith("data:"):
            lines.append(line[5:].removeprefix(" "))
    if lines:
        yield "\n".join(lines)


async def request(http: httpx.AsyncClient, body: dict) -> AsyncIterator[Piece]:
    async with http.stream("POST", "chat/completions", json=body) as response:
        _check_status(response)
        if not body["stream"]:
            yield _choice(_object(await response.aread()), stream=False)
            return

        finished = False
        usage = None
        async for data in _sse_data(response):
            if data.strip() == "[DONE]":
                if not finished:
                    break
                yield Piece("", "stop", usage)
                return
            chunk = _object(data)
            usage = _usage(chunk) or usage
            if chunk.get("choices") == []:
                continue
            if finished:
                raise ModelError("protocol")
            piece = _choice(chunk, stream=True)
            finished = piece.finish_reason == "stop"
            if piece.text:
                yield Piece(piece.text)
        raise ModelError("interrupted", retryable=True)
