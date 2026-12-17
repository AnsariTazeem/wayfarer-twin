"""End-to-end ASGI + WebSocket integration tests for live scenario runs."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from app.config import Settings
from app.main import create_app
from app.schemas import (
    EventMessage,
    FrameMessage,
    HelloMessage,
    RunFinishedMessage,
    RunStartedMessage,
    TelemetryFrame,
)
from app.sim.simulation import SimulationSession, run_headless
from fastapi.testclient import TestClient

FRAME_COUNT = 1109  # Nominal Patrol completes at t=55.4 s, seq 0..1108


def test_live_run_streams_frames_persists_and_replays(tmp_path: Path) -> None:
    database_path = tmp_path / "live.db"
    application = create_app(Settings(database_path=database_path))

    with TestClient(application) as client:
        with client.websocket_connect("/ws/live") as websocket:
            raw_hello = websocket.receive_json()
            hello = HelloMessage.model_validate(raw_hello)
            assert hello.type == "hello"
            assert hello.activeRun is None
            assert hello.snapshotFrame is None
            assert hello.events == []
            assert hello.simSpeed == 1.0
            assert hello.simStatus.running is False

            started = client.post(
                "/api/sim/start",
                json={"scenarioId": "nominal-patrol", "seed": 1, "speed": 4.0},
            )
            assert started.status_code == 200
            expected_run = started.json()["run"]
            run_id = expected_run["id"]

            # Inbound client messages are ignored without breaking the stream.
            websocket.send_text("client chatter is ignored")

            messages: list[dict[str, object]] = []
            while True:
                message = websocket.receive_json()
                messages.append(message)
                if message["type"] == "run_finished":
                    break

            frames = [message for message in messages if message["type"] == "frame"]
            events = [message for message in messages if message["type"] == "event"]
            assert frames, "expected at least one frame"

            # Ordering: run_started first, RUN_STARTED event next, run_finished last.
            assert messages[0]["type"] == "run_started"
            run_started = RunStartedMessage.model_validate(messages[0])
            assert run_started.run.id == run_id
            assert run_started.run.status.value == "running"

            assert messages[1]["type"] == "event"
            started_event = EventMessage.model_validate(messages[1])
            assert started_event.event.type.value == "RUN_STARTED"
            assert started_event.event.data == {"scenarioId": "nominal-patrol", "seed": 1}

            assert messages[-2]["type"] == "event"
            completed_event = EventMessage.model_validate(messages[-2])
            assert completed_event.event.type.value == "RUN_COMPLETED"
            assert completed_event.event.data == {"durationS": 55.4, "waypointsReached": 7}
            assert messages[-1]["type"] == "run_finished"

            finished = RunFinishedMessage.model_validate(messages[-1])
            assert finished.run.id == run_id
            assert finished.run.status.value == "completed"
            assert finished.run.durationS == 55.4
            assert finished.run.endedAt is not None
            assert finished.summary.status.value == "completed"
            assert finished.summary.durationS == 55.4
            assert finished.summary.eventCounts.model_dump() == {
                "info": 9,
                "warning": 0,
                "critical": 0,
            }
            assert finished.summary.distanceM > 0
            # Only wall-clock stamps and the live run ID differ from an unpaced run.
            reference = run_headless("nominal-patrol", seed=1)
            assert finished.summary == reference.summary
            assert [
                EventMessage.model_validate(message).event.model_dump(exclude={"runId"})
                for message in events
            ] == [event.model_dump(exclude={"runId"}) for event in reference.events]

            asserted_frames: list[TelemetryFrame] = []
            for index, raw_frame in enumerate(frames):
                assert raw_frame["type"] == "frame"
                assert raw_frame["runId"] == run_id
                frame_message = FrameMessage.model_validate(raw_frame)
                assert frame_message.frame.seq == index
                assert frame_message.frame.t == pytest.approx(index * 0.05)
                assert frame_message.frame.model_dump(exclude={"runId", "wallTime"}) == (
                    reference.frames[index].model_dump(exclude={"runId", "wallTime"})
                )
                asserted_frames.append(frame_message.frame)
            assert [frame.seq for frame in asserted_frames] == list(range(FRAME_COUNT))
            assert asserted_frames[0].pose.x != asserted_frames[-1].pose.x or (
                asserted_frames[0].pose.y != asserted_frames[-1].pose.y
            )
            assert len(events) == 9

        # Once finished, the run appears in the archive and replays from SQLite.
        listed = client.get("/api/runs")
        assert listed.status_code == 200
        assert [item["id"] for item in listed.json()] == [run_id]
        assert listed.json()[0]["status"] == "completed"
        assert listed.json()[0]["summary"] == finished.summary.model_dump(mode="json")

        detail = client.get(f"/api/runs/{run_id}")
        assert detail.status_code == 200
        detail_body = detail.json()
        assert detail_body["id"] == run_id
        assert detail_body["status"] == "completed"
        assert detail_body["summary"] == finished.summary.model_dump(mode="json")
        assert detail_body["events"] == [
            EventMessage.model_validate(message).event.model_dump(mode="json") for message in events
        ]
        assert detail_body["world"] == expected_run["world"]

        replay = client.get(f"/api/runs/{run_id}/frames")
        assert replay.status_code == 200
        replay_frames = replay.json()["frames"]
        assert replay_frames == [frame.model_dump(mode="json") for frame in asserted_frames]

    # After shutdown the SQLite file is checkpointed and still holds the run.
    with sqlite3.connect(database_path) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 1
        assert conn.execute("SELECT status FROM runs WHERE id = ?", (run_id,)).fetchone()[0] == (
            "completed"
        )
        count = conn.execute("SELECT COUNT(*) FROM frames WHERE run_id = ?", (run_id,)).fetchone()[
            0
        ]
        assert count == FRAME_COUNT
    wal_path = database_path.with_name(database_path.name + "-wal")
    assert not wal_path.exists() or wal_path.stat().st_size == 0


def test_late_join_receives_consistent_hello_snapshot(tmp_path: Path) -> None:
    application = create_app(Settings(database_path=tmp_path / "late.db"))

    with TestClient(application) as client, client.websocket_connect("/ws/live") as early:
        assert early.receive_json()["type"] == "hello"
        started = client.post(
            "/api/sim/start",
            json={"scenarioId": "wheel-slip", "speed": 4.0},
        )
        assert started.status_code == 200
        run_id = started.json()["run"]["id"]

        assert early.receive_json()["type"] == "run_started"
        first_event = early.receive_json()
        assert first_event["type"] == "event"
        first_frame = early.receive_json()
        assert first_frame["type"] == "frame"
        assert first_frame["frame"]["seq"] == 0

        with client.websocket_connect("/ws/live") as late:
            raw_hello = late.receive_json()
            hello = HelloMessage.model_validate(raw_hello)
            assert hello.activeRun is not None
            assert hello.activeRun.id == run_id
            assert hello.snapshotFrame is not None
            assert hello.snapshotFrame.seq >= 0
            assert [event.type.value for event in hello.events] == ["RUN_STARTED"]
            assert hello.simStatus.running is True
            assert hello.simStatus.runId == run_id
            assert hello.simStatus.scenarioId == "wheel-slip"
            assert hello.simSpeed == 4.0

            following = late.receive_json()
            assert following["type"] in {"frame", "event"}
            if following["type"] == "frame":
                frame = FrameMessage.model_validate(following).frame
                assert frame.runId == run_id
                assert frame.seq > hello.snapshotFrame.seq

        stopped = client.post("/api/sim/stop")
        assert stopped.status_code == 200
        assert stopped.json() == {"ok": True, "runId": run_id}


def test_stop_broadcasts_abort_event_then_run_finished(tmp_path: Path) -> None:
    application = create_app(Settings(database_path=tmp_path / "stop.db"))

    with TestClient(application) as client, client.websocket_connect("/ws/live") as websocket:
        assert websocket.receive_json()["type"] == "hello"
        started = client.post(
            "/api/sim/start",
            json={"scenarioId": "blocked-route", "speed": 4.0},
        )
        assert started.status_code == 200
        run_id = started.json()["run"]["id"]

        while True:
            message = websocket.receive_json()
            if message["type"] == "frame":
                break

        stopped = client.post("/api/sim/stop")
        assert stopped.json() == {"ok": True, "runId": run_id}

        tail: list[dict[str, object]] = []
        while True:
            message = websocket.receive_json()
            tail.append(message)
            if message["type"] == "run_finished":
                break

        assert tail[-2]["type"] == "event"
        aborted_event = EventMessage.model_validate(tail[-2])
        assert aborted_event.event.type.value == "RUN_ABORTED"
        assert aborted_event.event.severity.value == "critical"
        assert aborted_event.event.data == {"reason": "user_stop"}

        finished = RunFinishedMessage.model_validate(tail[-1])
        assert finished.run.id == run_id
        assert finished.run.status.value == "aborted"
        assert finished.summary.status.value == "aborted"
        assert finished.summary.eventCounts.model_dump() == {
            "info": 1,
            "warning": 0,
            "critical": 1,
        }

        # No frames or events for the run may arrive after run_finished.
        stopped_frames = [
            message for message in tail if message["type"] == "frame" and message["runId"] == run_id
        ]
        assert all(
            FrameMessage.model_validate(message).frame.seq >= 1 for message in stopped_frames
        )


def test_shutdown_aborts_active_run_and_flushes(tmp_path: Path) -> None:
    database_path = tmp_path / "shutdown.db"
    application = create_app(Settings(database_path=database_path))

    with TestClient(application) as client:
        started = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"})
        assert started.status_code == 200
        run_id = started.json()["run"]["id"]
        assert client.get("/api/health").json()["runId"] == run_id

    with sqlite3.connect(database_path) as conn:
        row = conn.execute(
            "SELECT status, summary_json, events_json FROM runs WHERE id = ?", (run_id,)
        ).fetchone()
    assert row is not None
    assert row[0] == "aborted"
    assert '"status":"aborted"' in row[1]
    assert '"reason":"server_restart"' in row[2]


def test_simulation_failure_aborts_only_the_failed_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_step(self: SimulationSession) -> None:
        raise RuntimeError("simulation step failed")

    application = create_app(Settings(database_path=tmp_path / "failed-run.db"))
    with TestClient(application) as client, client.websocket_connect("/ws/live") as websocket:
        assert websocket.receive_json()["type"] == "hello"
        with monkeypatch.context() as patch:
            patch.setattr(SimulationSession, "advance_to_frame", fail_step)
            first = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"})
            first.raise_for_status()
            failed_id = first.json()["run"]["id"]
            assert websocket.receive_json()["type"] == "run_started"
            assert websocket.receive_json()["event"]["type"] == "RUN_STARTED"
            aborted = EventMessage.model_validate(websocket.receive_json()).event
            assert aborted.type.value == "RUN_ABORTED"
            assert aborted.data == {"reason": "internal_error"}
            terminal = RunFinishedMessage.model_validate(websocket.receive_json())
            assert terminal.run.id == failed_id
            assert terminal.summary.status.value == "aborted"

        archived = client.get(f"/api/runs/{failed_id}")
        assert archived.json()["events"][-1] == aborted.model_dump(mode="json")
        second = client.post("/api/sim/start", json={"scenarioId": "wheel-slip"})
        second.raise_for_status()
        assert websocket.receive_json()["run"]["id"] == second.json()["run"]["id"]
        assert websocket.receive_json()["event"]["type"] == "RUN_STARTED"
        assert websocket.receive_json()["frame"]["seq"] == 0


def test_live_slip_event_precedes_the_next_telemetry_frame(tmp_path: Path) -> None:
    application = create_app(Settings(database_path=tmp_path / "wheel-slip.db"))
    with TestClient(application) as client, client.websocket_connect("/ws/live") as websocket:
        assert websocket.receive_json()["type"] == "hello"
        client.post(
            "/api/sim/start", json={"scenarioId": "wheel-slip", "speed": 4}
        ).raise_for_status()

        last_t = -1.0
        slip_t = None
        while True:
            message = websocket.receive_json()
            if message["type"] == "event":
                current_t = message["event"]["t"]
                if message["event"]["type"] == "WHEEL_SLIP":
                    slip_t = current_t
            elif message["type"] == "frame":
                current_t = message["frame"]["t"]
                if slip_t is not None:
                    assert last_t <= current_t
                    assert 0 < current_t - slip_t < 0.05
                    break
            else:
                assert message["type"] == "run_started", "mission ended without a slip event"
                continue
            assert current_t >= last_t
            last_t = current_t
