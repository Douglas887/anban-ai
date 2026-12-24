"""Loopback worker owned by the local Node backend."""

import os
import socket
import sys
from threading import Thread

import uvicorn

from .main import create_app


def serve(port: int) -> None:
    server = uvicorn.Server(
        uvicorn.Config(create_app(), access_log=False, log_level="warning", proxy_headers=False)
    )

    def watch_parent() -> None:
        # Node owns the write side. EOF also covers an abrupt parent exit on Windows.
        try:
            os.read(0, 1)
        finally:
            server.should_exit = True

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", port))
        listener.listen()
        Thread(target=watch_parent, daemon=True).start()
        print("bound", flush=True)
        server.run(sockets=[listener])


if __name__ == "__main__":
    serve(int(sys.argv[1]))
