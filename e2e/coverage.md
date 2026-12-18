# Recorded browser coverage

These are local, disposable-backend results, not a full release qualification. Chrome
159.0.8154.112 on Windows tested the arena WebGL build with Intel Direct3D11. The UI assets
(`index-2kyyX1Wy.js` and `index-B1Qc-Kwn.css`) were identical between the UI candidate
`eefb390`, merged product `b07315b`, and the subsequent release-evidence build `1889eea`.

## Native Windows browsers, December 18, 2026

- Chrome and Edge desktop idle layout and Run Archive keyboard focus: passed at 1280×800, 1440×900, and 1920×1080.
- At 1440×900, a real Nominal Patrol ran to completion at 4× from Scenario Library. The arena
  rendered changing frames, observed displacement exceeded 0.5 m, the HUD advanced, and a
  recorded waypoint appeared in Run Archive. Wheel Slip replay advanced, paused, changed rate,
  stepped, and sought by chart click with matching frame IDs in the HUD, instruments, and charts.
- In the focused recovery suite, a second tab received the active run, offline/reconnect restored a
  live connection, Stop produced an aborted entry, the browser downloaded a 1.0 export containing
  frames, and confirmed delete removed the selected entry. Abruptly stopping the isolated process
  and restarting on the same port preserved an earlier completed run and recorded the interrupted
  run as aborted with reason `server_restart`.
- Full 432-case matrix: **not yet qualified**. The table records only the rows actually verified.

| Viewport | Browser | Scenario | Mode | 0.5× | 1× | 2× | 4× |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800 | Chrome | Nominal Patrol | Live | Pass | Pass | Pass | Pass on retest |
| 1280×800 | Chrome | Nominal Patrol | Replay | Pass | Pass | Pass | Pass |

The initial 4× live matrix driver timed out while sending a synthetic mouse action on the loaded
host. The narrower retest used Playwright's real keyboard activation and observed the live frames
at 4×. This is a test-driver instability, not proof of a reproducible product defect. All other
scenario/browser/viewport matrix combinations are unrun here. Use the [browser guide](README.md)
for exact commands. Software-rendered CI, native compatibility, and performance are separate gates.

A Playwright-managed Firefox 162.0.1 run was attempted separately on Windows, but browser
startup reported an unmet mozglue.dll dependency before any case ran. This is an environment
blocker, not a result for the application or for the separately installed consumer Firefox.
