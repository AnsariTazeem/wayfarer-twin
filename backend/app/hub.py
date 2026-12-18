"""Bounded WebSocket fan-out for live telemetry.

Each client owns a bounded queue and a writer task. Broadcasts only enqueue
(the engine never awaits network I/O); a client whose queue overflows is
pruned and closed so it cannot stall the simulation loop or other clients.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket

from app.logging_setup import EventLogger, LogEvent
from app.metrics import Metrics

MAX_CLIENT_QUEUE = 300
SLOW_CLIENT_CLOSE_CODE = 1011


@dataclass
class Client:
    websocket: WebSocket
    queue: asyncio.Queue[str]
    writer: asyncio.Task[None] | None = None


class ConnectionManager:
    def __init__(
        self,
        max_queue_size: int = MAX_CLIENT_QUEUE,
        *,
        metrics: Metrics | None = None,
        event_log: EventLogger | None = None,
    ) -> None:
        self._metrics = metrics
        self._event_log = event_log or EventLogger()
        self._max_queue_size = max_queue_size
        self._clients: dict[WebSocket, Client] = {}
        self._drop_tasks: set[asyncio.Task[None]] = set()

    @property
    def client_count(self) -> int:
        return len(self._clients)

    def _client_event(self, event: LogEvent) -> None:
        if self._metrics is not None:
            self._metrics.set_ws_clients(self.client_count)
        self._event_log.emit(__name__, event)

    @staticmethod
    def encode(message: dict[str, Any]) -> str:
        return json.dumps(message, separators=(",", ":"), allow_nan=False)

    async def connect(
        self,
        websocket: WebSocket,
        hello_factory: Callable[[], dict[str, Any]],
        *,
        subprotocol: str | None = None,
    ) -> None:
        if subprotocol is None:
            await websocket.accept()
        else:
            await websocket.accept(subprotocol=subprotocol)
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=self._max_queue_size)
        # Build the hello and register the client without yielding: hello is
        # always the first message and captures every frame emitted before
        # registration, so a late join never misses or reorders anything.
        queue.put_nowait(self.encode(hello_factory()))
        client = Client(websocket=websocket, queue=queue)
        self._clients[websocket] = client
        self._client_event(LogEvent.WS_CONNECT)
        client.writer = asyncio.create_task(self._writer(client))

    async def _writer(self, client: Client) -> None:
        try:
            while True:
                payload = await client.queue.get()
                await client.websocket.send_text(payload)
        except asyncio.CancelledError:
            raise
        except Exception:
            if self._clients.pop(client.websocket, None) is not None:
                self._client_event(LogEvent.WS_DISCONNECT)

    def broadcast(self, message: dict[str, Any]) -> None:
        """Enqueue a message for every client; never awaits or blocks."""
        if not self._clients:
            return
        payload = self.encode(message)
        overflow: list[Client] = []
        for client in list(self._clients.values()):
            try:
                client.queue.put_nowait(payload)
            except asyncio.QueueFull:
                overflow.append(client)
        for client in overflow:
            self._schedule_drop(client)

    def _schedule_drop(self, client: Client) -> None:
        if self._clients.pop(client.websocket, None) is None:
            return
        if self._metrics is not None:
            self._metrics.set_ws_clients(self.client_count)
        task = asyncio.create_task(self._close_pruned(client), name="wayfarer-ws-drop")
        self._drop_tasks.add(task)
        task.add_done_callback(self._drop_tasks.discard)

    async def _close_pruned(self, client: Client) -> None:
        self._event_log.emit(__name__, LogEvent.WS_PRUNED)
        await self._close_client(client, code=SLOW_CLIENT_CLOSE_CODE)

    async def _close_client(self, client: Client, *, code: int) -> None:
        if client.writer is not None and not client.writer.done():
            client.writer.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await client.writer
        with contextlib.suppress(Exception):
            await client.websocket.close(code=code)

    async def disconnect(self, websocket: WebSocket) -> None:
        client = self._clients.pop(websocket, None)
        if client is None:
            return
        self._client_event(LogEvent.WS_DISCONNECT)
        if client.writer is not None and not client.writer.done():
            client.writer.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await client.writer

    async def close_all(self) -> None:
        clients = list(self._clients.values())
        self._clients.clear()
        for client in clients:
            self._client_event(LogEvent.WS_DISCONNECT)
            if client.writer is not None and not client.writer.done():
                client.writer.cancel()
        for client in clients:
            with contextlib.suppress(Exception):
                await client.websocket.close(code=1001)
        for client in clients:
            if client.writer is not None:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await client.writer
        if self._drop_tasks:
            await asyncio.gather(*self._drop_tasks, return_exceptions=True)
