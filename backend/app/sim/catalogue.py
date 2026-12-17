"""Scenario catalogue and world snapshots.

The six scenarios and the arena layout are fixed product data. ``resolve_world``
returns the base arena plus the scenario-specific features; feature visibility
at runtime is driven by frames, while the slip patch is part of the run world.
"""

from __future__ import annotations

from app.schemas import (
    Arena,
    BoxObstacle,
    Chassis,
    CylinderObstacle,
    Dock,
    LidarMount,
    LidarSpec,
    RobotSpec,
    ScenarioDifficulty,
    ScenarioInfo,
    SlipPatch,
    Waypoint,
    WaypointKind,
    WorldFeatures,
    WorldSnapshot,
)

SCENARIOS: tuple[ScenarioInfo, ...] = (
    ScenarioInfo(
        id="nominal-patrol",
        name="Nominal Patrol",
        subtitle="Healthy rover, clean dry floor",
        difficulty=ScenarioDifficulty.NOMINAL,
        tags=["baseline", "patrol"],
        description=(
            "Baseline run on a clean, dry floor with a healthy rover. The rover follows "
            "the full patrol route and returns to the dock."
        ),
        observe=[
            "Steady waypoint tracking on every leg",
            "Tiny expected-vs-observed error from normal motor lag",
            "No warnings or faults",
        ],
        estimatedDurationS=56,
    ),
    ScenarioInfo(
        id="wheel-slip",
        name="Wet Floor — Wheel Slip",
        subtitle="Low-traction spill across the north aisle",
        difficulty=ScenarioDifficulty.CHALLENGING,
        tags=["traction", "drift"],
        description=(
            "The rover crosses a low-traction spill in the north aisle. Wheels slip, "
            "odometry drifts and the expected twin pulls ahead until traction returns."
        ),
        observe=[
            "Wheel-slip warning at the spill entry",
            "Odometry drift and position error grow across the zone",
            "Error recovers after traction returns",
        ],
        estimatedDurationS=59,
    ),
    ScenarioInfo(
        id="blocked-route",
        name="Blocked Route — Obstacle Stop",
        subtitle="Fallen crate on the south aisle",
        difficulty=ScenarioDifficulty.MODERATE,
        tags=["obstacle", "safety"],
        description=(
            "A fallen crate blocks the south aisle. The rover stops at a safe clearance, "
            "waits, then resumes automatically once the path clears."
        ),
        observe=[
            "Obstacle appears and the guarded stop engages",
            "Rover holds position while blocked",
            "Automatic resume after the path clears",
        ],
        estimatedDurationS=68,
    ),
    ScenarioInfo(
        id="sensor-fault",
        name="Sensor Degradation",
        subtitle="Degraded LiDAR, drifting gyro, noisy encoders",
        difficulty=ScenarioDifficulty.MODERATE,
        tags=["sensors", "fault"],
        description=(
            "LiDAR scans drop, the gyro develops a growing bias and encoder readings get "
            "noisy. Pose tracking degrades gracefully without a crash."
        ),
        observe=[
            "Dropped LiDAR scans and invalid-scan frames",
            "Gyro bias rises past the warning threshold",
            "Pose error stays bounded through the fault",
        ],
        estimatedDurationS=56,
    ),
    ScenarioInfo(
        id="battery-thermal",
        name="Low Battery & Thermal Stress",
        subtitle="Worn pack, heavy load, cooling fault",
        difficulty=ScenarioDifficulty.SEVERE,
        tags=["power", "thermal"],
        description=(
            "A worn battery pack with a cooling fault heats up under extra load. "
            "The rover warns, derates and returns to dock early."
        ),
        observe=[
            "Temperature climbs past the warning and derate thresholds",
            "Low-battery warning triggers a return to dock",
            "Rover docks early under reduced power",
        ],
        estimatedDurationS=69,
    ),
    ScenarioInfo(
        id="aggressive-courier",
        name="Aggressive Courier",
        subtitle="Full-speed run with wide corners",
        difficulty=ScenarioDifficulty.CHALLENGING,
        tags=["speed", "handling"],
        description=(
            "A fast run with wide corners and a higher turn gain. Motion stays within "
            "limits while motor lag and yaw disturbance show up in the error metrics."
        ),
        observe=[
            "Higher cruise and turning speeds",
            "Larger expected-vs-observed error from yaw disturbance",
            "Temperature rises with the heavier current draw",
        ],
        estimatedDurationS=34,
    ),
)

DEFAULT_SEEDS: dict[str, int] = {
    "nominal-patrol": 1,
    "wheel-slip": 2,
    "blocked-route": 3,
    "sensor-fault": 4,
    "battery-thermal": 5,
    "aggressive-courier": 7,
}

LIDAR_SPEC = LidarSpec(
    rays=240,
    fovDeg=270,
    angleStartDeg=-135,
    angleEndDeg=135,
    maxRangeM=6.5,
    updateHz=10,
)

_BASE_WORLD = WorldSnapshot(
    schemaVersion="1.0",
    arena=Arena(
        widthM=14.0,
        depthM=9.0,
        innerWidthM=13.7,
        innerDepthM=8.7,
        wallThicknessM=0.3,
        wallHeightM=0.55,
    ),
    robot=RobotSpec(
        id="RIL-ROVER-01",
        name="Wayfarer Mk II",
        chassis=Chassis(lengthM=0.44, widthM=0.36, heightM=0.22),
        wheelRadiusM=0.085,
        trackWidthM=0.36,
        wheelWidthM=0.045,
        maxSpeedMps=0.62,
        lidarMount=LidarMount(forwardM=0.1, heightM=0.3),
    ),
    dock=Dock(x=-5.2, y=-3.1, theta=0.0, radiusM=0.42),
    waypoints=[
        Waypoint(index=0, name="Dock", x=-5.2, y=-3.1, kind=WaypointKind.DOCK),
        Waypoint(index=1, name="South Aisle", x=-1.2, y=-3.0, kind=WaypointKind.WAYPOINT),
        Waypoint(index=2, name="South-East Corner", x=3.2, y=-2.9, kind=WaypointKind.WAYPOINT),
        Waypoint(index=3, name="East Corner", x=5.2, y=-0.3, kind=WaypointKind.WAYPOINT),
        Waypoint(index=4, name="North-East", x=3.4, y=2.6, kind=WaypointKind.WAYPOINT),
        Waypoint(index=5, name="North Aisle", x=-0.9, y=2.2, kind=WaypointKind.WAYPOINT),
        Waypoint(index=6, name="North-West", x=-3.8, y=2.7, kind=WaypointKind.WAYPOINT),
        Waypoint(index=7, name="West Wall", x=-5.1, y=0.0, kind=WaypointKind.WAYPOINT),
        Waypoint(index=8, name="Dock Home", x=-5.2, y=-3.1, kind=WaypointKind.DOCK),
    ],
    routeOrder=[0, 1, 2, 3, 4, 5, 6, 7, 8],
    obstacles=[
        CylinderObstacle(
            id="support-pillar",
            kind="cylinder",
            x=0.6,
            y=-0.5,
            radiusM=0.4,
            heightM=0.95,
            mobile=False,
        ),
        BoxObstacle(
            id="crate-stack",
            kind="box",
            x=2.0,
            y=0.4,
            widthM=1.25,
            depthM=1.0,
            rotationDeg=18,
            heightM=0.85,
            mobile=False,
        ),
        CylinderObstacle(
            id="barrel-south",
            kind="cylinder",
            x=-3.2,
            y=-1.0,
            radiusM=0.34,
            heightM=0.8,
            mobile=False,
        ),
        BoxObstacle(
            id="pallet-north",
            kind="box",
            x=-3.0,
            y=0.95,
            widthM=0.9,
            depthM=0.75,
            rotationDeg=-12,
            heightM=0.14,
            mobile=False,
        ),
        BoxObstacle(
            id="crate-east",
            kind="box",
            x=5.8,
            y=2.8,
            widthM=0.7,
            depthM=0.7,
            rotationDeg=0,
            heightM=0.55,
            mobile=False,
        ),
        CylinderObstacle(
            id="barrel-north-west",
            kind="cylinder",
            x=-5.9,
            y=3.0,
            radiusM=0.3,
            heightM=0.8,
            mobile=False,
        ),
        BoxObstacle(
            id="crate-south",
            kind="box",
            x=1.4,
            y=-1.55,
            widthM=0.8,
            depthM=0.6,
            rotationDeg=-20,
            heightM=0.5,
            mobile=False,
        ),
    ],
    features=WorldFeatures(slipPatch=None, dynamicObstacles=[]),
    lidarSpec=LIDAR_SPEC,
)

_WHEEL_SLIP_FEATURES = WorldFeatures(
    slipPatch=SlipPatch(
        id="north-spill",
        xMin=0.0,
        xMax=2.5,
        yMin=1.45,
        yMax=2.95,
        traction=0.55,
        yawDisturbance=0.9,
    ),
    dynamicObstacles=[],
)

_BLOCKED_ROUTE_FEATURES = WorldFeatures(
    slipPatch=None,
    dynamicObstacles=[
        BoxObstacle(
            id="fallen-crate",
            kind="box",
            x=0.75,
            y=-2.98,
            widthM=0.55,
            depthM=0.55,
            rotationDeg=25,
            heightM=0.5,
            mobile=True,
        )
    ],
)


def list_scenarios() -> list[ScenarioInfo]:
    """Return the scenario catalogue in fixed display order."""
    return list(SCENARIOS)


def get_scenario(scenario_id: str) -> ScenarioInfo | None:
    for scenario in SCENARIOS:
        if scenario.id == scenario_id:
            return scenario
    return None


def base_world() -> WorldSnapshot:
    """Return the idle arena snapshot (no scenario features)."""
    return _BASE_WORLD.model_copy(deep=True)


def resolve_world(scenario_id: str) -> WorldSnapshot:
    """Return the run world for a scenario, including its feature overlay."""
    if get_scenario(scenario_id) is None:
        raise KeyError(scenario_id)
    if scenario_id == "wheel-slip":
        features = _WHEEL_SLIP_FEATURES
    elif scenario_id == "blocked-route":
        features = _BLOCKED_ROUTE_FEATURES
    else:
        features = _BASE_WORLD.features
    return _BASE_WORLD.model_copy(deep=True, update={"features": features})
