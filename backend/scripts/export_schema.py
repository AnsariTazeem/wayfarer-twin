"""Export JSON Schema files from the Pydantic contract models.

Usage (from `backend/`):

    python scripts/export_schema.py

Writes:
- `app/schema/telemetry-schema-v1.0.json` — the TelemetryFrame schema
- `app/schema/contracts-v1.0.json` — every contract model in one `$defs` bundle,
  consumed by the TypeScript type generator in `frontend/scripts/gen-types.mjs`
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.schemas import CONTRACT_MODELS, TelemetryFrame  # noqa: E402
from pydantic.json_schema import models_json_schema  # noqa: E402

SCHEMA_DIR = BACKEND_DIR / "app" / "schema"
DIALECT = "https://json-schema.org/draft/2020-12/schema"
TELEMETRY_SCHEMA_PATH = SCHEMA_DIR / "telemetry-schema-v1.0.json"
CONTRACTS_SCHEMA_PATH = SCHEMA_DIR / "contracts-v1.0.json"


def strip_titles(node: Any) -> Any:
    """Drop Pydantic's auto-generated `title` noise from nested schema nodes.

    Definition names come from the `$defs` keys, so per-field titles would only
    make the TypeScript generator invent aliases such as `Activeobstacles`.
    """
    if isinstance(node, dict):
        node.pop("title", None)
        for value in node.values():
            strip_titles(value)
    elif isinstance(node, list):
        for item in node:
            strip_titles(item)
    return node


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")


def build_telemetry_schema() -> dict[str, object]:
    schema = strip_titles(TelemetryFrame.model_json_schema(ref_template="#/$defs/{model}"))
    return {
        "$schema": DIALECT,
        "$id": "urn:wayfarer-twin:schema:telemetry-frame:1.0",
        "title": "TelemetryFrame",
        **schema,
    }


def build_contracts_schema() -> dict[str, object]:
    pairs = [(model, "validation") for model in CONTRACT_MODELS]
    _, definitions = models_json_schema(pairs, ref_template="#/$defs/{model}")
    return {
        "$schema": DIALECT,
        "$id": "urn:wayfarer-twin:schema:contracts:1.0",
        "title": "WayfarerContracts",
        "anyOf": [{"$ref": f"#/$defs/{model.__name__}"} for model in CONTRACT_MODELS],
        "$defs": strip_titles(definitions["$defs"]),
    }


def main() -> None:
    write_json(TELEMETRY_SCHEMA_PATH, build_telemetry_schema())
    write_json(CONTRACTS_SCHEMA_PATH, build_contracts_schema())
    print(f"Wrote {TELEMETRY_SCHEMA_PATH.relative_to(BACKEND_DIR)}")
    print(f"Wrote {CONTRACTS_SCHEMA_PATH.relative_to(BACKEND_DIR)}")


if __name__ == "__main__":
    main()
