# Changelog

## Unreleased: v1.0.0 candidate

This entry describes the release candidate; no version, tag, or availability is implied. See the
[release checks](docs/release-readiness.md) before publishing.

### Added

- Six deterministic rover missions with a scenario library, seeded launches, and mission-specific
  signals such as wheel slip, obstacles, sensor dropout, and battery and motor temperature.
- A live 3D arena, three comparable rover paths, a compass with separate heading and waypoint
  markers, LiDAR, and synchronized motion, tracking, power, and thermal readings.
- A saved run archive with status filtering, pagination, JSON export, and explicit deletion.
- Replay with frame stepping, a scrubber, timed mission events, and an optional 3D inspection of the
  recorded pose nearest an event.
- Light and dark themes, reduced-motion support, accessible controls, and mouse/keyboard/touch
  option browsing.

### Reliability

- Live and replay telemetry use separate sources; archived observations retain the recorded timing.
- The local run store preserves completed and interrupted runs across restarts.
- The browser build includes an index of the third-party notices shipped with it.
