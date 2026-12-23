"""Replay synthetic FastAPI recommendation frames through the built Node bridge."""

import asyncio
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


class Replay:
    def __init__(self):
        self.results = []

    def pytest_runtest_call(self, item):
        if item.originalname != "test_cards_and_tool_progress":
            return
        api = item.funcargs["api"]
        original = api.post

        async def capture(body, text):
            frames = await original(body, text)
            payload = {"frames": frames, "context": body["context"], "text": text}
            # Independent fixture catalog, never derived from the returned cards.
            payload["templates"] = api.tools["get_activity_templates"]["items"]
            run = await asyncio.to_thread(
                subprocess.run,
                ["node", "backend/scripts/replay-break-cards.cjs"],
                cwd=ROOT,
                input=json.dumps(payload),
                stdout=subprocess.PIPE,
                text=True,
                check=True,
            )
            self.results.append(json.loads(run.stdout))
            return frames

        api.post = capture


if __name__ == "__main__":
    replay = Replay()
    status = pytest.main(
        [
            str(ROOT / "ai/tests/test_recommendations.py")
            + "::test_cards_and_tool_progress",
            "-q",
        ],
        plugins=[replay],
    )
    if status or not replay.results:
        sys.exit(status or 1)
    print(json.dumps(replay.results, indent=2))
    if any(r["cards"] != r["actionable"] or not r["cards"] for r in replay.results):
        print("BLOCKED: activity cards lack backend recommendation IDs after replay.")
        sys.exit(2)
