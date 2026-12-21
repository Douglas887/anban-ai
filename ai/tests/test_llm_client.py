import asyncio
import json
import logging

import httpx
import pytest

from anban_ai.llm.client import LLMClient
from anban_ai.llm.errors import ModelError

pytestmark = pytest.mark.anyio
MESSAGES = [
    {"role": "system", "content": "用中文"},
    {"role": "assistant", "content": "你好"},
    {"role": "user", "content": "敏感输入 123"},
]


def reply(text="可以休息一下", reason="stop", **extra):
    return httpx.Response(
        200, json={"choices": [{"message": {"content": text}, "finish_reason": reason}], **extra}
    )


async def test_request_and_metadata(provider, caplog):
    caplog.set_level(logging.INFO, logger="anban_ai.llm")

    def handle(request):
        assert str(request.url) == "https://model.test/compatible/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer secret-key"
        assert json.loads(request.content) == {
            "model": "demo",
            "messages": MESSAGES,
            "stream": False,
            "max_tokens": 128,
        }
        return reply(usage={"prompt_tokens": 12, "completion_tokens": 6, "total_tokens": 18})

    profile = provider.model_copy(
        update={"token_parameter": "max_tokens", "supports_temperature": False}
    )
    async with LLMClient(profile, transport=httpx.MockTransport(handle)) as llm:
        result = await llm.generate(MESSAGES, max_tokens=128, temperature=0.4)
    assert result.data == "可以休息一下"
    meta = result.metadata
    assert meta.finish_reason == "stop" and meta.elapsed_ms >= 0
    assert meta.model == "demo" and meta.provider == "first" and meta.usage["total_tokens"] == 18
    assert meta.request_id in caplog.text and "18" in caplog.text
    assert "secret-key" not in caplog.text and "敏感输入" not in caplog.text


async def test_backoff_then_success(provider, monkeypatch):
    history = []
    delays = []

    async def sleep(delay):
        delays.append(delay)

    monkeypatch.setattr(asyncio, "sleep", sleep)

    def handler(request):
        history.append(str(request.url))
        body = json.loads(request.content)
        assert body["temperature"] == 0 and body["max_completion_tokens"] == 42
        if len(history) == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        if len(history) == 2:
            raise httpx.ConnectError("temporary")
        return reply()

    async with LLMClient(provider, transport=httpx.MockTransport(handler)) as llm:
        result = await llm.generate(MESSAGES, temperature=0, max_tokens=42)
    assert result.metadata.usage is None
    assert len(history) == 3 and len(set(history)) == 1 and delays[0] == 2 and delays[1] > 0


@pytest.mark.parametrize(
    "status,kind,count",
    [
        (400, "request", 1),
        (401, "authentication", 1),
        (403, "authentication", 1),
        (307, "request", 1),
        (503, "unavailable", 3),
        (429, "rate_limit", 3),
    ],
)
async def test_failure_is_sanitized(provider, status, kind, count, caplog):
    attempts = []

    def handler(request):
        attempts.append(1)
        return httpx.Response(status, headers={"Retry-After": "0"}, text="secret-key 敏感输入")

    async with LLMClient(provider, transport=httpx.MockTransport(handler)) as llm:
        with pytest.raises(ModelError) as error:
            await llm.generate(MESSAGES)
    assert error.value.kind == kind and error.value.code == 20001 and len(attempts) == count
    log = str(error.value) + caplog.text
    assert "secret-key" not in log and "敏感输入" not in log and kind in caplog.text


@pytest.mark.parametrize("mode", ["upstream", "budget", "delay"])
async def test_total_timeout(provider, mode):
    async def handler(request):
        if mode == "upstream":
            raise httpx.ReadTimeout("sensitive")
        if mode == "delay":
            return httpx.Response(429, headers={"Retry-After": "90"})
        await asyncio.sleep(1)
        return reply()

    profile = provider.model_copy(update={"timeout_seconds": 0.05})
    async with LLMClient(profile, transport=httpx.MockTransport(handler)) as llm:
        with pytest.raises(ModelError) as error:
            await llm.generate(MESSAGES)
    assert (error.value.status, error.value.code) == (504, 20004)


SCHEMA = {
    "type": "object",
    "properties": {"answer": {"type": "integer", "enum": [1, 2]}},
    "required": ["answer"],
    "additionalProperties": False,
}


@pytest.mark.parametrize("mode", ["json_schema", "json_object", "prompt"])
@pytest.mark.parametrize("invalid", ["{", "{}", '{"answer":"1"}', '{"answer":3}'])
async def test_one_structured_correction(provider, mode, invalid):
    seen = []

    def handler(request):
        body = json.loads(request.content)
        seen.append(body)
        assert "JSON" in str(body["messages"])
        if mode == "prompt":
            assert "response_format" not in body
        else:
            assert body["response_format"]["type"] == mode
        return reply(invalid if len(seen) == 1 else '{"answer":1}')

    async with LLMClient(
        provider.model_copy(update={"structured_mode": mode}),
        transport=httpx.MockTransport(handler),
    ) as llm:
        result = await llm.generate_structured(MESSAGES, SCHEMA)
    assert result.data == {"answer": 1} and len(seen) == 2
    assert len(seen[1]["messages"]) > len(seen[0]["messages"])
    assert len(MESSAGES) == 3


@pytest.mark.parametrize(
    "case,kind,count",
    [
        ("refusal", "refusal", 1),
        ("length", "truncated", 1),
        ("invalid", "invalid_output", 2),
        ("malformed", "protocol", 1),
    ],
)
async def test_structured_error_boundaries(provider, case, kind, count):
    attempts = []

    def handler(request):
        attempts.append(1)
        if case == "refusal":
            return httpx.Response(
                200, json={"choices": [{"message": {"refusal": "no"}, "finish_reason": "stop"}]}
            )
        if case == "malformed":
            return httpx.Response(200, content=b"oops")
        return reply("bad", "length" if case == "length" else "stop")

    async with LLMClient(provider, transport=httpx.MockTransport(handler)) as llm:
        with pytest.raises(ModelError) as error:
            await llm.generate_structured(MESSAGES, SCHEMA)
    assert error.value.kind == kind and len(attempts) == count


async def test_invalid_message_does_not_leak_prompt(provider):
    async with LLMClient(provider, transport=httpx.MockTransport(lambda r: reply())) as llm:
        with pytest.raises(ValueError) as error:
            await llm.generate([{"content": "private-prompt"}])
    assert "private-prompt" not in str(error.value)


async def test_bad_unicode_never_reaches_repair(provider):
    data = {"choices": [{"message": {"content": "\ud800"}, "finish_reason": "stop"}]}
    transport = httpx.MockTransport(lambda r: httpx.Response(200, content=json.dumps(data)))
    async with LLMClient(provider, transport=transport) as llm:
        with pytest.raises(ModelError) as error:
            await llm.generate_structured(MESSAGES, SCHEMA)
    assert error.value.kind == "protocol"


async def test_retry_connection_timeout(provider):
    attempts = []

    def handle(request):
        attempts.append(request)
        if len(attempts) == 1:
            raise httpx.ConnectTimeout("connection")
        return reply()

    async with LLMClient(provider, transport=httpx.MockTransport(handle)) as llm:
        assert (await llm.generate(MESSAGES)).data == "可以休息一下"
    assert len(attempts) == 2
