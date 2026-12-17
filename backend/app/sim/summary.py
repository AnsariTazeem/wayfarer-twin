"""Run summary aggregation from emitted frames and events."""

from __future__ import annotations

import math
from collections.abc import Sequence
from itertools import pairwise

from app.schemas import (
    Event,
    EventCounts,
    EventSeverity,
    EventType,
    RunSummary,
    SummaryStatus,
    TelemetryFrame,
)


def summarize(
    frames: Sequence[TelemetryFrame],
    events: Sequence[Event],
    status: SummaryStatus,
) -> RunSummary:
    """Compute the contract RunSummary from the emitted frames and events."""
    counts = {severity: 0 for severity in EventSeverity}
    for event in events:
        counts[event.severity] += 1

    waypoints_reached = min(
        7, sum(1 for event in events if event.type is EventType.WAYPOINT_REACHED)
    )

    if frames:
        distance_m = 0.0
        expected_distance_m = 0.0
        for previous, current in pairwise(frames):
            distance_m += math.hypot(
                current.pose.x - previous.pose.x,
                current.pose.y - previous.pose.y,
            )
            expected_distance_m += math.hypot(
                current.expectedPose.x - previous.expectedPose.x,
                current.expectedPose.y - previous.expectedPose.y,
            )
        position_errors = [frame.error.positionM for frame in frames]
        mean_error = sum(position_errors) / len(position_errors)
        rmse_error = math.sqrt(
            sum(error * error for error in position_errors) / len(position_errors)
        )
        batteries = [frame.sensors.battery for frame in frames]
        duration_s = round(frames[-1].t, 2)
        return RunSummary(
            durationS=duration_s,
            status=status,
            distanceM=round(distance_m, 4),
            expectedDistanceM=round(expected_distance_m, 4),
            maxPositionErrorM=round(max(position_errors), 4),
            meanPositionErrorM=round(mean_error, 4),
            rmsePositionErrorM=round(rmse_error, 4),
            maxHeadingErrorDeg=round(
                math.degrees(max(frame.error.headingRad for frame in frames)), 2
            ),
            maxOdomDriftM=round(max(frame.error.odomDriftM for frame in frames), 4),
            finalBatteryPct=round(batteries[-1].socPct, 2),
            minBatteryPct=round(min(battery.socPct for battery in batteries), 2),
            maxTempC=round(max(battery.temperatureC for battery in batteries), 2),
            peakCurrentA=round(max(battery.currentA for battery in batteries), 2),
            lidarDrops=int(frames[-1].sensors.lidar.drops),
            maxImuBiasRadS=round(max(frame.sensors.imu.bias for frame in frames), 4),
            waypointsReached=waypoints_reached,
            eventCounts=EventCounts(
                info=counts[EventSeverity.INFO],
                warning=counts[EventSeverity.WARNING],
                critical=counts[EventSeverity.CRITICAL],
            ),
        )

    return RunSummary(
        durationS=0.0,
        status=status,
        distanceM=0.0,
        expectedDistanceM=0.0,
        maxPositionErrorM=0.0,
        meanPositionErrorM=0.0,
        rmsePositionErrorM=0.0,
        maxHeadingErrorDeg=0.0,
        maxOdomDriftM=0.0,
        finalBatteryPct=0.0,
        minBatteryPct=0.0,
        maxTempC=0.0,
        peakCurrentA=0.0,
        lidarDrops=0,
        maxImuBiasRadS=0.0,
        waypointsReached=waypoints_reached,
        eventCounts=EventCounts(
            info=counts[EventSeverity.INFO],
            warning=counts[EventSeverity.WARNING],
            critical=counts[EventSeverity.CRITICAL],
        ),
    )
