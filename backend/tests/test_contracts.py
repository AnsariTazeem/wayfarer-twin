"""Contract tests: fixtures, Pydantic models and generated JSON Schema agree."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from app.schemas import (
    EVENT_CATALOGUE,
    ErrorCode,
    ErrorEnvelope,
    Event,
    EventMessage,
    EventSeverity,
    EventType,
    ExportBundle,
    FrameMessage,
    HealthResponse,
    HelloMessage,
    RunDetail,
    RunFinishedMessage,
    RunListItem,
    RunStartedMessage,
    ScenarioInfo,
    StartRunRequest,
    TelemetryFrame,
    WorldSnapshot,
    WsMessage,
)
from jsonschema import Draft202012Validator
from pydantic import TypeAdapter, ValidationError

FIXTURES = Path(__file__).parent / "fixtures"
SCHEMA_DIR = Path(__file__).resolve().parents[1] / "app" / "schema"
TELEMETRY_SCHEMA = json.loads(
    (SCHEMA_DIR / "telemetry-schema-v1.0.json").read_text(encoding="utf-8")
)
CONTRACTS_SCHEMA = json.loads((SCHEMA_DIR / "contracts-v1.0.json").read_text(encoding="utf-8"))

TELEMETRY_VALIDATOR = Draft202012Validator(TELEMETRY_SCHEMA)
CONTRACTS_VALIDATOR = Draft202012Validator(CONTRACTS_SCHEMA)

# Rules that JSON Schema 2020-12 cannot express directly and Pydantic enforces:
# the frame clock rule `t == seq * 0.05` is a cross-field numeric constraint.
SCHEMA_EXEMPT_INVALID_FRAMES = {"t-off-20hz-clock.json"}

EXPECTED_SCENARIO_IDS = [
    "nominal-patrol",
    "wheel-slip",
    "blocked-route",
    "sensor-fault",
    "battery-thermal",
    "aggressive-courier",
]


def load_fixture(relative_path: str) -> object:
    return json.loads((FIXTURES / relative_path).read_text(encoding="utf-8"))


def schema_errors(validator: Draft202012Validator, payload: object) -> list:
    return list(validator.iter_errors(payload))


def test_generated_schemas_are_valid_draft_2020_12() -> None:
    Draft202012Validator.check_schema(TELEMETRY_SCHEMA)
    Draft202012Validator.check_schema(CONTRACTS_SCHEMA)
    assert TELEMETRY_SCHEMA["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert CONTRACTS_SCHEMA["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert TELEMETRY_SCHEMA["properties"]["schemaVersion"]["const"] == "1.0"


def test_telemetry_schema_covers_every_frame_field() -> None:
    expected = {
        "schemaVersion",
        "runId",
        "robotId",
        "seq",
        "t",
        "wallTime",
        "status",
        "targetWaypoint",
        "pose",
        "expectedPose",
        "odomPose",
        "velocity",
        "commanded",
        "error",
        "sensors",
        "activeObstacles",
    }
    assert set(TELEMETRY_SCHEMA["properties"]) == expected
    assert set(TELEMETRY_SCHEMA["required"]) == expected


def test_valid_frame_fixtures_pass_pydantic_and_json_schema() -> None:
    valid_paths = sorted((FIXTURES / "frames" / "valid").glob("*.json"))
    assert len(valid_paths) >= 7
    statuses = set()
    for path in valid_paths:
        payload = json.loads(path.read_text(encoding="utf-8"))
        frame = TelemetryFrame.model_validate(payload)
        assert frame.schemaVersion == "1.0"
        assert schema_errors(TELEMETRY_VALIDATOR, payload) == [], path.name
        statuses.add(frame.status.value)
    assert {"moving", "turning", "blocked", "returning", "docking", "docked", "aborted"} <= (
        statuses
    )


def test_invalid_frame_fixtures_are_rejected() -> None:
    invalid_paths = sorted((FIXTURES / "frames" / "invalid").glob("*.json"))
    assert len(invalid_paths) >= 10
    for path in invalid_paths:
        payload = json.loads(path.read_text(encoding="utf-8"))
        with pytest.raises(ValidationError):
            TelemetryFrame.model_validate(payload)
        if path.name in SCHEMA_EXEMPT_INVALID_FRAMES:
            assert schema_errors(TELEMETRY_VALIDATOR, payload) == [], path.name
        else:
            assert schema_errors(TELEMETRY_VALIDATOR, payload) != [], path.name


def test_invalid_lidar_scan_rules_hold_in_both_layers() -> None:
    valid_frame = load_fixture("frames/valid/frame-000-moving.json")
    assert isinstance(valid_frame, dict)
    broken = json.loads(json.dumps(valid_frame))
    broken["sensors"]["lidar"]["valid"] = False
    broken["sensors"]["lidar"]["drops"] = 0
    with pytest.raises(ValidationError):
        TelemetryFrame.model_validate(broken)
    assert schema_errors(TELEMETRY_VALIDATOR, broken) != []


def test_non_finite_numbers_are_rejected() -> None:
    valid_frame = load_fixture("frames/valid/frame-000-moving.json")
    assert isinstance(valid_frame, dict)
    for bad in (float("nan"), float("inf"), float("-inf")):
        candidate = json.loads(json.dumps(valid_frame))
        candidate["velocity"]["v"] = bad
        with pytest.raises(ValidationError):
            TelemetryFrame.model_validate(candidate)


def test_unknown_keys_are_rejected() -> None:
    valid_frame = load_fixture("frames/valid/frame-000-moving.json")
    assert isinstance(valid_frame, dict)
    candidate = dict(valid_frame)
    candidate["surprise"] = True
    with pytest.raises(ValidationError):
        TelemetryFrame.model_validate(candidate)


def test_event_fixture_covers_every_catalogue_type() -> None:
    events = load_fixture("events/all-event-types.json")
    assert isinstance(events, list)
    parsed = [Event.model_validate(item) for item in events]
    assert {event.type for event in parsed} == set(EventType)
    assert len(parsed) == len(EventType) == len(EVENT_CATALOGUE)
    assert [event.eventSeq for event in parsed] == list(range(len(parsed)))
    for item in events:
        assert schema_errors(CONTRACTS_VALIDATOR, item) == []


@pytest.mark.parametrize("event_type", list(EventType))
def test_event_rules_per_type(event_type: EventType) -> None:
    catalogue = load_fixture("events/all-event-types.json")
    assert isinstance(catalogue, list)
    template = next(item for item in catalogue if item["type"] == event_type.value)
    severity, required_keys, optional_keys = EVENT_CATALOGUE[event_type]

    # Missing required data key fails.
    if required_keys:
        missing = json.loads(json.dumps(template))
        missing["data"].pop(sorted(required_keys)[0])
        with pytest.raises(ValidationError):
            Event.model_validate(missing)

    # Unexpected data key fails.
    surprise = json.loads(json.dumps(template))
    surprise["data"]["unexpectedKey"] = 1
    with pytest.raises(ValidationError):
        Event.model_validate(surprise)

    # Wrong severity fails.
    wrong = json.loads(json.dumps(template))
    wrong["severity"] = (
        EventSeverity.CRITICAL.value
        if severity is not EventSeverity.CRITICAL
        else EventSeverity.INFO.value
    )
    with pytest.raises(ValidationError):
        Event.model_validate(wrong)

    # An event with only required keys is valid.
    minimal = json.loads(json.dumps(template))
    minimal["data"] = {
        key: value for key, value in template["data"].items() if key in required_keys
    }
    assert Event.model_validate(minimal).data == minimal["data"]
    assert optional_keys is not None


def test_run_aborted_rejects_unknown_reason() -> None:
    events = load_fixture("events/all-event-types.json")
    assert isinstance(events, list)
    aborted = next(item for item in events if item["type"] == "RUN_ABORTED")
    for reason in ("user_stop", "user_restart", "max_duration", "server_restart", "internal_error"):
        candidate = json.loads(json.dumps(aborted))
        candidate["data"]["reason"] = reason
        assert Event.model_validate(candidate).data["reason"] == reason
    bad = json.loads(json.dumps(aborted))
    bad["data"]["reason"] = "bored"
    with pytest.raises(ValidationError):
        Event.model_validate(bad)


def test_scenario_fixtures_match_the_catalogue() -> None:
    scenarios = load_fixture("scenarios.json")
    assert isinstance(scenarios, list)
    parsed = [ScenarioInfo.model_validate(item) for item in scenarios]
    assert [scenario.id for scenario in parsed] == EXPECTED_SCENARIO_IDS
    assert len({scenario.name for scenario in parsed}) == len(parsed)


def test_world_snapshot_fixtures_validate() -> None:
    world_paths = sorted((FIXTURES / "world").glob("*.json"))
    assert {"base.json", "wheel-slip.json", "blocked-route.json"} <= {
        path.name for path in world_paths
    }
    for path in world_paths:
        payload = json.loads(path.read_text(encoding="utf-8"))
        world = WorldSnapshot.model_validate(payload)
        assert sorted(waypoint.index for waypoint in world.waypoints) == list(range(9))
        assert sorted(world.routeOrder) == list(range(9))
        assert schema_errors(CONTRACTS_VALIDATOR, payload) == [], path.name


def test_world_snapshot_rejects_broken_route() -> None:
    world = load_fixture("world/base.json")
    assert isinstance(world, dict)
    broken_route = json.loads(json.dumps(world))
    broken_route["routeOrder"] = [0, 1, 2, 3, 4, 5, 6, 7, 7]
    with pytest.raises(ValidationError):
        WorldSnapshot.model_validate(broken_route)

    broken_obstacles = json.loads(json.dumps(world))
    broken_obstacles["features"]["dynamicObstacles"] = [
        {
            "id": "support-pillar",
            "kind": "box",
            "x": 1.0,
            "y": 1.0,
            "widthM": 0.4,
            "depthM": 0.4,
            "rotationDeg": 0,
            "heightM": 0.5,
            "mobile": True,
        }
    ]
    with pytest.raises(ValidationError):
        WorldSnapshot.model_validate(broken_obstacles)

    broken_patch = json.loads(json.dumps(world))
    broken_patch["features"]["slipPatch"] = {
        "id": "bad",
        "xMin": 2.0,
        "xMax": 1.0,
        "yMin": 0.0,
        "yMax": 1.0,
        "traction": 0.5,
        "yawDisturbance": 0.2,
    }
    with pytest.raises(ValidationError):
        WorldSnapshot.model_validate(broken_patch)


def test_export_bundle_fixture_validates_and_round_trips() -> None:
    bundle = load_fixture("export-bundle-v1.0.json")
    parsed = ExportBundle.model_validate(bundle)
    assert parsed.formatVersion == "1.0"
    assert parsed.run.id == "blocked-route-4b1e2a"
    assert parsed.run.status.value == "completed"
    assert len(parsed.frames) == 3
    assert schema_errors(CONTRACTS_VALIDATOR, bundle) == []

    dumped = parsed.model_dump(mode="json")
    assert dumped["frames"] == bundle["frames"]  # type: ignore[index]
    assert dumped["run"]["startedAt"] == "2026-12-16T10:32:11.250Z"
    assert dumped["exportedAt"] == "2026-12-16T11:00:00.000Z"
    assert ExportBundle.model_validate(dumped) == parsed
    RunDetail.model_validate(bundle["run"])  # type: ignore[index]


def test_error_health_and_request_models() -> None:
    error = {"error": {"code": "scenario_not_found", "message": "Unknown scenario 'foo'"}}
    parsed_error = ErrorEnvelope.model_validate(error)
    assert parsed_error.error.code is ErrorCode.SCENARIO_NOT_FOUND
    assert schema_errors(CONTRACTS_VALIDATOR, error) == []
    with pytest.raises(ValidationError):
        ErrorEnvelope.model_validate({"error": {"code": "nope", "message": "x"}})
    with pytest.raises(ValidationError):
        ErrorEnvelope.model_validate({"error": {"code": "invalid_request", "message": ""}})

    health = {"status": "ok", "engineRunning": False, "runId": None}
    assert HealthResponse.model_validate(health).status == "ok"
    assert schema_errors(CONTRACTS_VALIDATOR, health) == []
    with pytest.raises(ValidationError):
        HealthResponse.model_validate({"status": "degraded", "engineRunning": False, "runId": None})

    request = StartRunRequest.model_validate({"scenarioId": "wheel-slip"})
    assert request.seed is None and request.speed is None
    assert StartRunRequest.model_validate(
        {"scenarioId": "wheel-slip", "seed": 7, "speed": 2.5}
    ).model_dump() == {"scenarioId": "wheel-slip", "seed": 7, "speed": 2.5}
    for bad in (
        {"scenarioId": "wheel-slip", "speed": 0.4},
        {"scenarioId": "wheel-slip", "speed": 4.1},
        {"scenarioId": "wheel-slip", "seed": -1},
        {"scenarioId": ""},
    ):
        with pytest.raises(ValidationError):
            StartRunRequest.model_validate(bad)


def test_run_list_item_matches_run_detail() -> None:
    detail = load_fixture("export-bundle-v1.0.json")["run"]  # type: ignore[index]
    item = {
        key: detail[key]
        for key in (
            "id",
            "scenarioId",
            "scenarioName",
            "robotId",
            "seed",
            "startedAt",
            "endedAt",
            "durationS",
            "status",
            "summary",
        )
    }
    parsed = RunListItem.model_validate(item)
    assert parsed.id == detail["id"]
    assert parsed.summary is not None
    assert schema_errors(CONTRACTS_VALIDATOR, item) == []


def test_rest_response_models_validate_against_contracts_schema() -> None:
    run_meta = load_fixture("export-bundle-v1.0.json")["run"]  # type: ignore[index]
    frame = load_fixture("frames/valid/frame-000-moving.json")
    event = load_fixture("events/all-event-types.json")[0]  # type: ignore[index]
    summary = run_meta["summary"]
    finished_run = dict(run_meta)
    finished_run.pop("events")
    finished_run.pop("summary")

    hello = {
        "type": "hello",
        "activeRun": finished_run,
        "snapshotFrame": frame,
        "events": [event],
        "simSpeed": 1.0,
        "simStatus": {
            "running": True,
            "runId": "blocked-route-4b1e2a",
            "scenarioId": "blocked-route",
            "simTimeS": 0.0,
            "speed": 1.0,
        },
    }
    run_started = {"type": "run_started", "run": finished_run}
    frame_msg = {"type": "frame", "runId": "blocked-route-4b1e2a", "frame": frame}
    event_msg = {"type": "event", "runId": "blocked-route-4b1e2a", "event": event}
    finished = {"type": "run_finished", "run": finished_run, "summary": summary}

    assert isinstance(HelloMessage.model_validate(hello), HelloMessage)
    assert isinstance(RunStartedMessage.model_validate(run_started), RunStartedMessage)
    assert isinstance(FrameMessage.model_validate(frame_msg), FrameMessage)
    assert isinstance(EventMessage.model_validate(event_msg), EventMessage)
    assert isinstance(RunFinishedMessage.model_validate(finished), RunFinishedMessage)

    adapter = TypeAdapter(WsMessage)
    for message in (hello, run_started, frame_msg, event_msg, finished):
        parsed = adapter.validate_python(message)
        assert parsed.type == message["type"]
        assert schema_errors(CONTRACTS_VALIDATOR, message) == [], message["type"]

    with pytest.raises(ValidationError):
        adapter.validate_python({"type": "frame", "runId": "blocked-route-4b1e2a"})
