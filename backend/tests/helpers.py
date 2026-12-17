"""Shared builders for backend tests."""

from __future__ import annotations

from datetime import UTC, datetime

from app.schemas import (
    Event,
    EventSeverity,
    EventType,
    RunMeta,
    RunStatus,
    RunSummary,
    SummaryStatus,
    TelemetryFrame,
)
from app.sim.catalogue import DEFAULT_SEEDS, get_scenario, resolve_world


def make_run_meta(
    *,
    run_id: str = "nominal-patrol-abc123",
    scenario_id: str = "nominal-patrol",
    seed: int | None = None,
    speed: float = 1.0,
    started_at: datetime | None = None,
) -> RunMeta:
    scenario = get_scenario(scenario_id)
    assert scenario is not None
    world = resolve_world(scenario_id)
    return RunMeta(
        schemaVersion="1.0",
        id=run_id,
        scenarioId=scenario.id,
        scenarioName=scenario.name,
        robotId="RIL-ROVER-01",
        seed=DEFAULT_SEEDS[scenario_id] if seed is None else seed,
        startedAt=started_at or datetime(2026, 12, 17, 10, 0, 0, tzinfo=UTC),
        endedAt=None,
        durationS=None,
        status=RunStatus.RUNNING,
        speed=speed,
        scenario=scenario,
        lidarSpec=world.lidarSpec,
        world=world,
    )


def make_event(
    run_id: str,
    event_seq: int,
    event_type: EventType,
    *,
    t: float = 0.0,
    message: str = "Test event",
    data: dict[str, str | int | float | bool] | None = None,
) -> Event:
    severity_by_type = {
        EventType.RUN_STARTED: EventSeverity.INFO,
        EventType.RUN_COMPLETED: EventSeverity.INFO,
        EventType.RUN_ABORTED: EventSeverity.CRITICAL,
    }
    if data is None:
        if event_type is EventType.RUN_STARTED:
            data = {"scenarioId": "nominal-patrol", "seed": 1}
        elif event_type is EventType.RUN_COMPLETED:
            data = {"durationS": 1.0, "waypointsReached": 0}
        elif event_type is EventType.RUN_ABORTED:
            data = {"reason": "user_stop"}
        else:
            data = {}
    return Event(
        eventSeq=event_seq,
        runId=run_id,
        type=event_type,
        severity=severity_by_type[event_type],
        t=t,
        message=message,
        data=data,
    )


def make_frame(run_id: str, seq: int) -> TelemetryFrame:
    """A minimal valid moving frame used by storage and API tests."""
    x = round(-5.2 + 0.1 * seq, 4)
    t = round(seq * 0.05, 4)
    return TelemetryFrame.model_validate(
        {
            "schemaVersion": "1.0",
            "runId": run_id,
            "robotId": "RIL-ROVER-01",
            "seq": seq,
            "t": t,
            "wallTime": "2026-12-17T10:00:00.000Z",
            "status": "moving",
            "targetWaypoint": 1,
            "pose": {"x": x, "y": -3.1, "theta": 0.0},
            "expectedPose": {"x": x, "y": -3.1, "theta": 0.0},
            "odomPose": {"x": x, "y": -3.1, "theta": 0.0},
            "velocity": {"v": 0.4, "omega": 0.0},
            "commanded": {"v": 0.4, "omega": 0.0},
            "error": {"positionM": 0.0, "headingRad": 0.0, "odomDriftM": 0.0},
            "sensors": {
                "battery": {
                    "socPct": 98.5,
                    "voltageV": 25.2,
                    "currentA": 1.8,
                    "powerW": 45.36,
                    "temperatureC": 31.5,
                },
                "imu": {"yawRate": 0.0, "ax": 0.0, "ay": 0.0, "bias": 0.0},
                "wheels": {
                    "leftRadS": 4.7,
                    "rightRadS": 4.7,
                    "tractionL": 1.0,
                    "tractionR": 1.0,
                },
                "lidar": {
                    "valid": True,
                    "rangesM": [6.5] * 240,
                    "minRangeM": 6.5,
                    "frontRangeM": 6.5,
                    "drops": 0,
                },
            },
            "activeObstacles": [],
        }
    )


def make_summary(
    *,
    duration_s: float = 0.25,
    status: SummaryStatus = SummaryStatus.COMPLETED,
) -> RunSummary:
    return RunSummary(
        durationS=duration_s,
        status=status,
        distanceM=0.5,
        expectedDistanceM=0.5,
        maxPositionErrorM=0.02,
        meanPositionErrorM=0.01,
        rmsePositionErrorM=0.012,
        maxHeadingErrorDeg=1.5,
        maxOdomDriftM=0.03,
        finalBatteryPct=98.5,
        minBatteryPct=98.5,
        maxTempC=31.5,
        peakCurrentA=1.8,
        lidarDrops=0,
        maxImuBiasRadS=0.0,
        waypointsReached=0,
        eventCounts={"info": 2, "warning": 0, "critical": 0},
    )
