"""API11 opt-in interoperability fixture. Never imported by production."""

import os
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
from anban_ai import main
from anban_ai.llm.schemas import StreamEvent


class FakeLLM:
    async def generate_structured(self, messages, schema, **kwargs):
        properties = schema.get("properties", {})
        if "opening" in properties:
            return SimpleNamespace(data={key: value["enum"][0] for key, value in properties.items()})
        if "summary" in properties:
            return SimpleNamespace(data={"summary": "仅本轮摘要"})
        if os.getenv("ANBAN_TEST_TOOL_PORT"):
            return SimpleNamespace(data={"intents": ["recommend"], "items": []})
        return SimpleNamespace(data={"intents": ["chat"]})

    async def stream(self, messages, **kwargs):
        yield StreamEvent(delta="你好，跨语言测试。")
        yield StreamEvent(metadata=object())


def create_fixture():
    # Keep actual routes, Settings, schema validation and stream_chat.
    # Explicit test replacements only: discovery availability and model lifespan.
    main.load_provider = lambda: object()
    app = main.create_app()

    @asynccontextmanager
    async def lifespan(app):
        app.state.llm = FakeLLM()
        port = os.getenv("ANBAN_TEST_TOOL_PORT")
        if not port:
            yield
            return

        # Test-only HTTP on loopback. Production ToolsClient still requires HTTPS.
        async with httpx.AsyncClient(trust_env=False) as local:

            async def forward(request):
                assert request.url.host == "backend.test"
                request.url = request.url.copy_with(
                    scheme="http", host="127.0.0.1", port=int(port)
                )
                return await local.send(request)

            async with httpx.AsyncClient(
                base_url="https://backend.test", transport=httpx.MockTransport(forward)
            ) as tools:
                app.state.tools_http = tools
                yield

    app.router.lifespan_context = lifespan
    return app


if __name__ == "__main__":
    import socket

    import uvicorn

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        app = create_fixture()
        print(f"INTEROP_PORT={sock.getsockname()[1]}", flush=True)
        uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False)).run(
            sockets=[sock]
        )
