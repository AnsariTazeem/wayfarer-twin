"""Focused tests for the deterministic simulation session."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest
from app.schemas import EventType, FrameStatus, RunStatus, SummaryStatus
from app.schemas.api import MAX_SEED
from app.sim.simulation import SimulationResult, SimulationSession, SimulationTick, run_headless

START = datetime(2000, 1, 1, tzinfo=UTC)


def _session(scenario_id: str = "nominal-patrol", seed: int = 1) -> SimulationSession:
    return SimulationSession(scenario_id, seed, f"{scenario_id}-{seed:06d}", START)


def test_frames_are_emitted_every_five_physics_ticks() -> None:
    session = _session()

    ticks = [session.step(START) for _ in range(26)]

    frames = [tick.frame for tick in ticks if tick.frame is not None]
    assert [tick.frame.seq for tick in ticks if tick.frame is not None] == [0, 1, 2, 3, 4, 5]
    assert [frame.t for frame in frames] == pytest.approx([0.0, 0.05, 0.10, 0.15, 0.20, 0.25])
    assert len(session.frames) == 6
    assert all(isinstance(tick, SimulationTick) for tick in ticks)


def test_sensor_models_run_at_their_planned_cadences(monkeypatch: pytest.MonkeyPatch) -> None:
    session = _session()
    scan_extra: list[tuple[object, ...]] = []
    imu_calls: list[float] = []
    current_calls = 0
    integrate_calls = 0

    original_scan = session.lidar.scan
    original_sample = session.imu.sample
    original_current = session.power.sample_current
    original_integrate = session.power.integrate

    def scan(pose: object, rng: object, **kwargs: object) -> object:
        scan_extra.append(tuple(kwargs.get("extra_boxes", ())))
        return original_scan(pose, rng, **kwargs)

    def sample(t: float, v: float, omega: float, accel: float, rng: object) -> object:
        imu_calls.append(t)
        return original_sample(t, v, omega, accel, rng)

    def sample_current(rng: object, v: float, omega: float, accel: float) -> object:
        nonlocal current_calls
        current_calls += 1
        return original_current(rng, v, omega, accel)

    def integrate(dt: float, current_a: float | None = None) -> None:
        nonlocal integrate_calls
        integrate_calls += 1
        original_integrate(dt, current_a)

    monkeypatch.setattr(session.lidar, "scan", scan)
    monkeypatch.setattr(session.imu, "sample", sample)
    monkeypatch.setattr(session.power, "sample_current", sample_current)
    monkeypatch.setattr(session.power, "integrate", integrate)

    for _ in range(20):
        session.step(START)

    assert scan_extra == [(), ()]
    assert imu_calls == pytest.approx([0.0, 0.05, 0.10, 0.15])
    assert current_calls == 4
    assert integrate_calls == 20


def test_true_pose_is_never_present_in_emitted_payloads() -> None:
    session = _session()

    for _ in range(5):
        session.step(START)

    frames = [frame.model_dump() for frame in session.frames]
    events = [event.model_dump() for event in session.events]
    payload = json.dumps({"frames": frames, "events": events})
    assert "truePose" not in payload
    assert "true_pose" not in payload
    assert all("truePose" not in frame for frame in frames)
    assert session.physics.state.true_pose is not None


def test_headless_result_uses_contract_objects_and_is_deterministic() -> None:
    first = run_headless("nominal-patrol", seed=1)
    second = run_headless("nominal-patrol", seed=1)
    different = run_headless("nominal-patrol", seed=2)

    assert isinstance(first, SimulationResult)
    assert first.meta.status is RunStatus.COMPLETED
    assert first.summary.status is SummaryStatus.COMPLETED
    assert first.frames[0].seq == 0
    assert first.frames[0].t == 0.0
    assert first.frames[-1].status is FrameStatus.DOCKED
    assert first.events[0].type is EventType.RUN_STARTED
    assert first.events[-1].type is EventType.RUN_COMPLETED

    def canonical(result: SimulationResult) -> str:
        return json.dumps(
            {
                "meta": result.meta.model_dump(mode="json"),
                "frames": [frame.model_dump(mode="json") for frame in result.frames],
                "events": [event.model_dump(mode="json") for event in result.events],
                "summary": result.summary.model_dump(mode="json"),
            },
            sort_keys=True,
        )

    assert canonical(first) == canonical(second)
    assert canonical(first) != canonical(different)


def test_headless_validates_scenario_seed_and_speed() -> None:
    with pytest.raises(KeyError):
        run_headless("missing-scenario")
    with pytest.raises(ValueError):
        run_headless("nominal-patrol", seed=MAX_SEED + 1)
    with pytest.raises(ValueError):
        run_headless("nominal-patrol", speed=0.1)


def test_abort_emits_event_without_another_frame() -> None:
    session = _session()
    for _ in range(7):
        session.step(START)
    frames_before = len(session.frames)

    events = session.abort("user_stop")

    assert len(session.frames) == frames_before
    assert [event.type for event in events] == [EventType.RUN_ABORTED]
    assert events[0].data == {"reason": "user_stop"}
    assert events[0].t == 0.06
    assert session.finished is True
    assert session.summary_status is SummaryStatus.ABORTED
    assert session.abort_reason == "user_stop"
    assert session.abort("user_stop") == ()
