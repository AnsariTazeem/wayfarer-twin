# Wayfarer Twin

Run a rover mission in 3D, see where it slips or stops, and replay the moment it happened.
Wayfarer Twin runs on your computer. No physical rover required.

![Dark-mode Wheel Slip replay showing the 3D rover, its path and the timeline](docs/media/wayfarer-replay-dark.png)

## Get started

[Run from source](docs/local-setup.md#run-locally) or [start with Docker](deploy/README.md#build-from-a-committed-snapshot).

1. Pick **Nominal Patrol** above **Rover Arena** and select **Start run**.
2. Try a different [scenario](docs/scenarios.md) to see wheel slip, blocked routes or sensor faults.
3. When the run ends, select **Replay** to watch the latest saved run. Use **Run Archive** to
   open an older run or export its data. During a live run, **Replay** starts that scenario over instead.

[Three-minute walkthrough](docs/demo.md) · [How it works](docs/architecture.md) · [API reference](docs/api.md) · [MIT license](LICENSE)

The [container guide](deploy/README.md) also covers optional HTTPS.
