"""Simulation event ordering and payload contract tests."""

from __future__ import annotations

from dataclasses import replace

from app.schemas import EventType, FrameStatus, SummaryStatus
from app.sim.physics import PoseState
from app.sim.simulation import EventDraft, SimulationSession


def test_same_tick_events_use_contract_priority_and_sequential_sequences() -> None:
    session = SimulationSession("nominal-patrol", 1, "nominal-patrol-000001")
    emitted = session._append_events(
        [
            EventDraft(EventType.PATH_CLEAR, 1.0, "path clear", {"blockedForS": 0.6}),
            EventDraft(EventType.LIDAR_DROPPED, 1.0, "scan dropped", {"drops": 1}),
            EventDraft(
                EventType.RUN_COMPLETED, 1.0, "completed", {"durationS": 1.0, "waypointsReached": 0}
            ),
            EventDraft(EventType.RUN_ABORTED, 1.0, "aborted", {"reason": "user_stop"}),
        ]
    )

    assert [event.type for event in emitted] == [
        EventType.RUN_ABORTED,
        EventType.RUN_COMPLETED,
        EventType.LIDAR_DROPPED,
        EventType.PATH_CLEAR,
    ]
    assert [event.eventSeq for event in emitted] == [1, 2, 3, 4]
    assert [event.t for event in emitted] == [1.0] * 4


def test_maximum_duration_emits_abort_and_stops_the_session() -> None:
    session = SimulationSession("nominal-patrol", 1, "nominal-patrol-000001")
    session.params = replace(session.params, max_duration_s=0.1)

    while not session.finished:
        session.step()

    assert session.summary_status is SummaryStatus.ABORTED
    assert session.abort_reason == "max_duration"
    assert session.frames[-1].t == 0.1
    assert session.events[-1].type is EventType.RUN_ABORTED
    assert session.events[-1].data == {"reason": "max_duration"}
    assert session.events[-1].message == "Run aborted (max_duration)"
    assert all(frame.status is not FrameStatus.ABORTED for frame in session.frames)
    assert all(event.type is not EventType.RUN_COMPLETED for event in session.events)


def test_status_precedence_covers_blocked_returning_docking_turning_and_moving() -> None:
    session = SimulationSession("nominal-patrol", 1, "nominal-patrol-000001")
    session.returning = True
    session.blocked = True
    assert session._derive_status() is FrameStatus.BLOCKED

    session.blocked = False
    session.target_waypoint = 8
    session.physics.state.observed_pose = PoseState(-4.3, -3.1, 3.14)
    assert session._derive_status() is FrameStatus.RETURNING

    session.physics.state.observed_pose = PoseState(-4.7, -3.1, 3.14)
    assert session._derive_status() is FrameStatus.DOCKING

    session.returning = False
    session.target_waypoint = 1
    session.physics.state.observed_pose = PoseState(-5.2, -3.1, 3.14)
    assert session._derive_status() is FrameStatus.TURNING

    session.physics.state.observed_pose = PoseState(-5.2, -3.1, 0.0)
    assert session._derive_status() is FrameStatus.MOVING
