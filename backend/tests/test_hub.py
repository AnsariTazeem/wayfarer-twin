"""Bounded WebSocket fan-out tests (no real sockets needed)."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import pytest
from app.hub import SLOW_CLIENT_CLOSE_CODE, ConnectionManager


class FakeWebSocket:
    def __init__(self, *, block_send: bool = False) -> None:
        self.block_send = block_send
        self.accepted = False
        self.closed_code: int | None = None
        self.sent: list[dict[str, Any]] = []
        self.send_started = asyncio.Event()
        self.release = asyncio.Event()

    async def accept(self) -> None:
        self.accepted = True

    async def send_text(self, data: str) -> None:
        self.send_started.set()
        if self.block_send:
            await self.release.wait()
        self.sent.append(json.loads(data))

    async def close(self, code: int = 1000) -> None:
        self.closed_code = code


async def wait_for(predicate, timeout: float = 1.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition was not met before the timeout")
        await asyncio.sleep(0.005)


async def test_connect_sends_hello_first_and_disconnect_removes_client() -> None:
    hub = ConnectionManager(max_queue_size=8)
    websocket = FakeWebSocket()

    await hub.connect(websocket, lambda: {"type": "hello", "n": 0})
    hub.broadcast({"type": "frame", "seq": 0})
    hub.broadcast({"type": "frame", "seq": 1})

    await wait_for(lambda: len(websocket.sent) == 3)
    assert websocket.accepted is True
    assert websocket.sent == [
        {"type": "hello", "n": 0},
        {"type": "frame", "seq": 0},
        {"type": "frame", "seq": 1},
    ]
    assert hub.client_count == 1

    await hub.disconnect(websocket)
    assert hub.client_count == 0
    hub.broadcast({"type": "frame", "seq": 2})
    await asyncio.sleep(0.01)
    assert len(websocket.sent) == 3


async def test_slow_client_is_pruned_and_never_blocks_the_broadcaster(
    capsys: pytest.CaptureFixture[str],
) -> None:
    hub = ConnectionManager(max_queue_size=2)
    slow = FakeWebSocket(block_send=True)
    fast = FakeWebSocket()

    await hub.connect(slow, lambda: {"type": "hello"})
    await hub.connect(fast, lambda: {"type": "hello"})
    await asyncio.wait_for(slow.send_started.wait(), 1.0)
    await wait_for(lambda: len(fast.sent) == 1)

    started = time.perf_counter()
    for seq in range(10):
        hub.broadcast({"type": "frame", "seq": seq})
        # Let ready writer tasks drain; the slow client's writer stays blocked.
        await asyncio.sleep(0)
    elapsed = time.perf_counter() - started
    assert elapsed < 0.1

    assert hub.client_count == 1
    await wait_for(lambda: len(fast.sent) == 11)
    assert [message["seq"] for message in fast.sent[1:]] == list(range(10))

    await wait_for(lambda: slow.closed_code is not None)
    assert slow.closed_code == SLOW_CLIENT_CLOSE_CODE
    slow.release.set()
    await asyncio.sleep(0.01)
    assert slow.sent == []
    events = [json.loads(line)["event"] for line in capsys.readouterr().out.splitlines()]
    assert events.count("ws_pruned") == 1


async def test_close_all_closes_remaining_clients() -> None:
    hub = ConnectionManager(max_queue_size=4)
    first = FakeWebSocket()
    second = FakeWebSocket()
    await hub.connect(first, lambda: {"type": "hello"})
    await hub.connect(second, lambda: {"type": "hello"})
    await wait_for(lambda: len(first.sent) == 1 and len(second.sent) == 1)

    await hub.close_all()

    assert hub.client_count == 0
    assert first.closed_code == 1001
    assert second.closed_code == 1001
