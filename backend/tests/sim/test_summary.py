"""Run summary aggregation tests."""

from __future__ import annotations

import pytest
from app.schemas import EventType, SummaryStatus
from app.sim.summary import summarize

from tests.helpers import make_event, make_frame

RUN_ID = "nominal-patrol-abc123"


def test_summary_without_frames_is_zeroed_but_counts_events() -> None:
    started = make_event(RUN_ID, 0, EventType.RUN_STARTED)
    aborted = make_event(RUN_ID, 1, EventType.RUN_ABORTED)

    summary = summarize([], [started, aborted], SummaryStatus.ABORTED)

    assert summary.durationS == 0.0
    assert summary.status is SummaryStatus.ABORTED
    assert summary.distanceM == 0.0
    assert summary.expectedDistanceM == 0.0
    assert summary.maxPositionErrorM == 0.0
    assert summary.finalBatteryPct == 0.0
    assert summary.lidarDrops == 0
    assert summary.waypointsReached == 0
    assert summary.eventCounts.model_dump() == {"info": 1, "warning": 0, "critical": 1}


def test_summary_aggregates_frames_and_caps_waypoints() -> None:
    frames = [make_frame(RUN_ID, seq) for seq in range(3)]
    events = [make_event(RUN_ID, 0, EventType.RUN_STARTED)]
    events += [
        make_event(RUN_ID, index + 1, EventType.WAYPOINT_REACHED, data={"waypoint": index + 1})
        for index in range(8)
    ]
    events.append(
        make_event(
            RUN_ID,
            9,
            EventType.RUN_COMPLETED,
            data={"durationS": 0.1, "waypointsReached": 7},
        )
    )

    summary = summarize(frames, events, SummaryStatus.COMPLETED)

    assert summary.durationS == pytest.approx(0.1)
    assert summary.status is SummaryStatus.COMPLETED
    assert summary.distanceM == pytest.approx(0.2)
    assert summary.expectedDistanceM == pytest.approx(0.2)
    assert summary.maxPositionErrorM == 0.0
    assert summary.meanPositionErrorM == 0.0
    assert summary.rmsePositionErrorM == 0.0
    assert summary.maxHeadingErrorDeg == 0.0
    assert summary.maxOdomDriftM == 0.0
    assert summary.finalBatteryPct == 98.5
    assert summary.minBatteryPct == 98.5
    assert summary.maxTempC == 31.5
    assert summary.peakCurrentA == 1.8
    assert summary.lidarDrops == 0
    assert summary.maxImuBiasRadS == 0.0
    assert summary.waypointsReached == 7
    assert summary.eventCounts.model_dump() == {"info": 10, "warning": 0, "critical": 0}
