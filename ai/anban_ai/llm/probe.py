"""Run a synthetic end-to-end call through the same client used by the service."""

import argparse
import asyncio
import json
import sys
from dataclasses import asdict

import httpx

from .client import LLMClient
from .config import Provider, load_provider
from .errors import ModelError

MODES = ("text", "stream", "structured")


def _mock(request: httpx.Request) -> httpx.Response:
    body = json.loads(request.content)
    if body["stream"]:
        chunks = [
            {"choices": [{"delta": {"content": text}, "finish_reason": None}]}
            for text in ("安", "伴")
        ]
        chunks.append({"choices": [{"delta": {}, "finish_reason": "stop"}]})
        data = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
        return httpx.Response(
            200, text=data + "data: [DONE]\n\n", headers={"Content-Type": "text/event-stream"}
        )
    content = '{"send":false,"reason_code":"muted"}' if "response_format" in body else "安伴"
    return httpx.Response(
        200, json={"choices": [{"message": {"content": content}, "finish_reason": "stop"}]}
    )


async def _run(live: bool, modes: tuple[str, ...]):
    if live:
        provider = load_provider()
        if provider is None:
            raise ValueError("请先设置 AI_LLM_ENABLED=true")
        transport = None
    else:
        provider = Provider(
            name="mock",
            model="demo",
            base_url="https://mock.invalid/v1",
            api_key="mock",
            structured_mode="json_schema",
        )
        transport = httpx.MockTransport(_mock)

    async with LLMClient(provider, transport=transport) as llm:
        for mode in modes:
            messages = [{"role": "user", "content": "请只回复安伴两个字。"}]
            if mode == "structured":
                result = await llm.generate_structured(
                    [
                        {
                            "role": "user",
                            "content": "请返回 JSON，send 为 false，reason_code 为 muted。",
                        }
                    ],
                    {"$ref": "#/components/schemas/CareDecision"},
                )
                metadata = result.metadata
                if result.data != {"send": False, "reason_code": "muted"}:
                    raise ModelError("unexpected_result")
            elif mode == "stream":
                metadata = None
                has_text = False
                async for event in llm.stream(messages):
                    has_text |= bool(event.delta.strip())
                    metadata = event.metadata
                if not has_text or metadata is None:
                    raise ModelError("unexpected_result")
            else:
                result = await llm.generate(messages)
                metadata = result.metadata
                if not result.data.strip():
                    raise ModelError("unexpected_result")

            print(json.dumps({"mode": mode, **asdict(metadata)}, ensure_ascii=False))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="安伴模型适配层自测")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--mock", action="store_true", help="本机模拟三种调用")
    source.add_argument("--live", action="store_true", help="调用已配置的真实服务")
    parser.add_argument("--mode", choices=MODES, help="仅运行指定模式，默认运行全部")
    args = parser.parse_args(argv)
    try:
        asyncio.run(_run(args.live, (args.mode,) if args.mode else MODES))
    except ModelError as exc:
        print(f"模型调用失败 {exc.kind} ({exc.code})", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"配置或请求无效 {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
