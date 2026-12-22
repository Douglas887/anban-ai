"""API11 opt-in interoperability fixture. Never imported by production."""

from contextlib import asynccontextmanager
from types import SimpleNamespace

from anban_ai import main
from anban_ai.llm.schemas import StreamEvent


class FakeLLM:
    async def generate_structured(self, messages, schema, **kwargs):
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
