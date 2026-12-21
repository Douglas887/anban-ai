import asyncio
import json
from contextlib import aclosing

import httpx
import pytest

from anban_ai.llm.client import LLMClient
from anban_ai.llm.errors import ModelError

pytestmark = pytest.mark.anyio
MESSAGES = [{"role": "user", "content": "你好"}]
DONE = b"data: [DONE]\n\n"


def chunk(text=None, reason=None):
    delta = {} if text is None else {"content": text}
    data = {"choices": [{"delta": delta, "finish_reason": reason}]}
    return ("data: " + json.dumps(data, ensure_ascii=False) + "\r\n\r\n").encode()


class Feed(httpx.AsyncByteStream):
    def __init__(self, parts):
        self.parts = parts
        self.closed = False
        self.waiting = asyncio.Event()

    async def __aiter__(self):
        for part in self.parts:
            if part is None:
                self.waiting.set()
                await asyncio.Event().wait()
            elif isinstance(part, Exception):
                raise part
            else:
                yield part

    async def aclose(self):
        self.closed = True


def stream_response(feed):
    return httpx.Response(200, stream=feed, headers={"Content-Type": "text/event-stream"})


async def test_fragmented_sse_and_final_usage(provider):
    raw = b": ping\n\n" + chunk() + chunk("你") + chunk("好") + chunk(reason="stop")
    raw += b'data: {"choices":[], "usage":{"total_tokens":11}}\n\n' + DONE
    feed = Feed([raw[i : i + 1] for i in range(len(raw))])

    def handler(request):
        body = json.loads(request.content)
        assert body["stream"] and body["stream_options"] == {"include_usage": True}
        return stream_response(feed)

    profile = provider.model_copy(update={"stream_usage": True})
    async with LLMClient(profile, transport=httpx.MockTransport(handler)) as llm:
        events = [event async for event in llm.stream(MESSAGES)]
    assert [e.delta for e in events] == ["你", "好", ""]
    assert [e.metadata for e in events[:-1]] == [None, None]
    assert events[-1].metadata.finish_reason == "stop"
    assert events[-1].metadata.usage == {"total_tokens": 11} and feed.closed


@pytest.mark.parametrize(
    "end,kind",
    [
        (b"", "interrupted"),
        (httpx.ReadError("closed"), "interrupted"),
        (b"data: garbage\n\n", "protocol"),
        (chunk(reason="length"), "truncated"),
        (httpx.ReadTimeout("timeout"), "timeout"),
        (DONE, "interrupted"),
    ],
)
async def test_no_retry_after_delta(provider, end, kind):
    feeds = []

    def handler(request):
        feeds.append(Feed([chunk("部分"), end]))
        return stream_response(feeds[-1])

    async with LLMClient(provider, transport=httpx.MockTransport(handler)) as llm:
        events = llm.stream(MESSAGES)
        assert (await anext(events)).delta == "部分"
        with pytest.raises(ModelError) as error:
            await anext(events)
    assert error.value.kind == kind and len(feeds) == 1 and feeds[0].closed


async def test_cancel_or_close_releases_upstream(provider):
    feed = Feed([chunk("开始"), None])
    async with LLMClient(
        provider, transport=httpx.MockTransport(lambda r: stream_response(feed))
    ) as llm:
        async with aclosing(llm.stream(MESSAGES)) as events:
            assert (await anext(events)).delta == "开始"
            pending = asyncio.create_task(anext(events))
            await asyncio.wait_for(feed.waiting.wait(), 1)
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
            assert feed.closed
        feed = Feed([chunk("停止"), None])
        async with aclosing(llm.stream(MESSAGES)) as events:
            assert (await anext(events)).delta == "停止"
        assert feed.closed


async def test_retry_before_stream_and_skip_unrequested_options(provider):
    attempts = []

    def handler(request):
        attempts.append(request)
        assert "stream_options" not in json.loads(request.content)
        if len(attempts) == 1:
            return httpx.Response(502, headers={"Retry-After": "0"})
        return stream_response(Feed([chunk("ok"), chunk(reason="stop"), DONE]))

    async with LLMClient(provider, transport=httpx.MockTransport(handler)) as llm:
        result = [e async for e in llm.stream(MESSAGES)]
    assert len(attempts) == 2 and result[0].delta == "ok"
    assert result[1].metadata.usage is None


async def test_clean_eof_before_content_can_retry(provider):
    feeds = [Feed([]), Feed([chunk("ok"), chunk(reason="stop"), DONE])]
    transport = httpx.MockTransport(lambda r: stream_response(feeds.pop(0)))
    async with LLMClient(provider, transport=transport) as llm:
        events = [event async for event in llm.stream(MESSAGES)]
        assert events[0].delta == "ok"
    assert not feeds


async def test_terminal_event_arrives_after_connection_closed(provider):
    feed = Feed([chunk("ok"), chunk(reason="stop"), DONE])
    transport = httpx.MockTransport(lambda r: stream_response(feed))
    async with LLMClient(provider, transport=transport) as llm:
        async with aclosing(llm.stream(MESSAGES)) as events:
            assert (await anext(events)).delta == "ok"
            assert (await anext(events)).metadata.finish_reason == "stop"
            assert feed.closed


async def test_sse_only_splits_on_wire_newlines(provider):
    raw = chunk("甲\u2028乙\u0085丙") + chunk(reason="stop") + DONE
    feed = Feed([b"\xef\xbb\xbf", raw.replace(b"\r\n", b"\r")])
    async with LLMClient(
        provider, transport=httpx.MockTransport(lambda r: stream_response(feed))
    ) as llm:
        events = [event async for event in llm.stream(MESSAGES)]
    assert events[0].delta == "甲\u2028乙\u0085丙"


async def test_sse_rejects_invalid_utf8(provider):
    feed = Feed([chunk("sentinel").replace(b"sentinel", b"a\xffb"), chunk(reason="stop"), DONE])
    async with LLMClient(
        provider, transport=httpx.MockTransport(lambda r: stream_response(feed))
    ) as llm:
        with pytest.raises(ModelError) as error:
            await anext(llm.stream(MESSAGES))
    assert error.value.kind == "protocol"
