"""World snapshot contract: arena, robot, route, obstacles and scenario features."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from app.schemas.base import ContractModel

ANGLE_LIMIT_RAD = 3.1416


class LidarSpec(ContractModel):
    rays: int = Field(ge=1)
    fovDeg: float = Field(gt=0, le=360)
    angleStartDeg: float
    angleEndDeg: float
    maxRangeM: float = Field(gt=0)
    updateHz: float = Field(gt=0)


class Arena(ContractModel):
    widthM: float = Field(gt=0)
    depthM: float = Field(gt=0)
    innerWidthM: float = Field(gt=0)
    innerDepthM: float = Field(gt=0)
    wallThicknessM: float = Field(gt=0)
    wallHeightM: float = Field(gt=0)


class Chassis(ContractModel):
    lengthM: float = Field(gt=0)
    widthM: float = Field(gt=0)
    heightM: float = Field(gt=0)


class LidarMount(ContractModel):
    forwardM: float
    heightM: float = Field(ge=0)


class RobotSpec(ContractModel):
    id: Literal["RIL-ROVER-01"]
    name: str = Field(min_length=1)
    chassis: Chassis
    wheelRadiusM: float = Field(gt=0)
    trackWidthM: float = Field(gt=0)
    wheelWidthM: float = Field(gt=0)
    maxSpeedMps: float = Field(gt=0)
    lidarMount: LidarMount


class Dock(ContractModel):
    x: float
    y: float
    theta: float = Field(ge=-ANGLE_LIMIT_RAD, le=ANGLE_LIMIT_RAD)
    radiusM: float = Field(gt=0)


class WaypointKind(StrEnum):
    DOCK = "dock"
    WAYPOINT = "waypoint"


class Waypoint(ContractModel):
    index: int = Field(ge=0, le=8)
    name: str = Field(min_length=1)
    x: float
    y: float
    kind: WaypointKind


class ObstacleBase(ContractModel):
    id: str = Field(min_length=1)
    x: float
    y: float
    heightM: float = Field(gt=0)
    mobile: bool


class BoxObstacle(ObstacleBase):
    kind: Literal["box"]
    widthM: float = Field(gt=0)
    depthM: float = Field(gt=0)
    rotationDeg: float


class CylinderObstacle(ObstacleBase):
    kind: Literal["cylinder"]
    radiusM: float = Field(gt=0)


Obstacle = Annotated[BoxObstacle | CylinderObstacle, Field(discriminator="kind")]


class SlipPatch(ContractModel):
    id: str = Field(min_length=1)
    xMin: float
    xMax: float
    yMin: float
    yMax: float
    traction: float = Field(ge=0, le=1)
    yawDisturbance: float = Field(ge=0)

    @model_validator(mode="after")
    def _check_bounds(self) -> Self:
        if self.xMax <= self.xMin:
            raise ValueError("slip patch requires xMax > xMin")
        if self.yMax <= self.yMin:
            raise ValueError("slip patch requires yMax > yMin")
        return self


class WorldFeatures(ContractModel):
    slipPatch: SlipPatch | None
    dynamicObstacles: list[BoxObstacle]


class WorldSnapshot(ContractModel):
    schemaVersion: Literal["1.0"]
    arena: Arena
    robot: RobotSpec
    dock: Dock
    waypoints: list[Waypoint]
    routeOrder: list[int]
    obstacles: list[Obstacle]
    features: WorldFeatures
    lidarSpec: LidarSpec

    @model_validator(mode="after")
    def _check_route_and_ids(self) -> Self:
        waypoint_indices = [waypoint.index for waypoint in self.waypoints]
        if sorted(waypoint_indices) != list(range(9)):
            raise ValueError("waypoints must cover indices 0-8 exactly once")
        if sorted(self.routeOrder) != list(range(9)):
            raise ValueError("routeOrder must be a permutation of 0-8")
        obstacle_ids = [obstacle.id for obstacle in self.obstacles]
        obstacle_ids += [obstacle.id for obstacle in self.features.dynamicObstacles]
        if len(obstacle_ids) != len(set(obstacle_ids)):
            raise ValueError("obstacle ids must be unique")
        return self
