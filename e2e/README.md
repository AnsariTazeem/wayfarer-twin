# Browser QA and release evidence

The Playwright runner exercises the built application from the same FastAPI and WebSocket
entry point as the normal browser. It starts its **own loopback-only process**, owns a fresh
temporary SQLite database, and cleans up after itself. It does not read, write or stop a
user-facing preview or an existing archive.

## Run the acceptance smoke

From the repository root, install Python requirements into an active virtual environment.
Use Node.js 24 for the frontend.

```sh
python -m pip install -r backend/requirements.txt
cd frontend
npm ci
npx playwright install chromium
npm run build
npm run test:e2e
```

On Linux CI use `npx playwright install --with-deps chromium`. To select another Python
interpreter, set `WAYFARER_QA_PYTHON` to its executable path. Set `WAYFARER_QA_REVISION`
to the commit that produced `frontend/dist`; never use an old bundle as evidence for new code.

The smoke covers:

| Flow | Observable contract |
| --- | --- |
| Idle shell and keyboard | Empty archive, skip link, modal close and restored focus; no overflow at three desktop dimensions. |
| Nominal Patrol live | Scenario Library launch, WebSocket-driven HUD, recorded rover displacement, successful docking and persisted waypoint events. The WebGL mode also checks changing pixels. |
| Wheel-slip replay | Real default-seed completed run; autoplay, pause, rate, stepping, and an explicit chart seek share a saved frame with arena/instrument readouts. Hover only inspects and does not resize plots or seek. |
| Resilience | Concurrent tab sees current run, disconnect/reconnect restores live state, UI Stop produces an aborted recording, real JSON download includes ordered frames, delete requires confirmation, and abrupt stop of the QA-owned process exercises startup recovery. |

Waypoint milestones are verified against recorded events in Run Archive. There is no second live
event feed in the instrument rail. GitHub runs this suite with `--functional-only`: Chromium
has WebGL intentionally disabled and must show its honest fallback while telemetry, saved motion,
charts, replay and recovery continue to work. This CI run does not certify 3D rendering or GPU
performance. The default local path still requires a real WebGL canvas and visible pixel changes;
use `--browser chrome` or `--browser edge` for the installed browser evidence.

## Browser compatibility matrix

See [recorded local coverage](coverage.md) for measured rows and limits.

Install the Playwright-managed Firefox with `npx playwright install firefox` and have Chrome and Edge
available locally. The Chrome and Edge entries use the installed release channels; the Firefox entry uses Playwright's Firefox build, not a separate consumer Firefox install. The separate coverage run is intentionally opt-in because it starts and archives
real simulations. It has 144 cases per browser: six scenarios × live/replay × 0.5×/1×/2×/4× ×
1280×800/1440×900/1920×1080.

```sh
npm run test:e2e -- --matrix --browser chrome --report chrome-matrix.json
npm run test:e2e -- --matrix --browser edge --report edge-matrix.json
npm run test:e2e -- --matrix --browser firefox --report firefox-matrix.json
```

From these reports, record each combination as **pass**, **fail**, **unavailable**, or **not run**.
The default CI Chromium smoke never implies all 432 matrix cases passed. Record the branch head,
browser version, mode, viewport, speed and brief user-visible symptom for each failure, linked to
its fix and repeat test. Use P0 for data loss, security or boot failures; P1 for broken core flows;
P2 for degraded but usable interaction; P3 for visual/copy issues. Rapid repeated start/stop and
hardware/OS-specific behavior remain manual checks if not explicitly shown in the JSON report.

For a targeted rerun after a fix:

```sh
npm run test:e2e -- --browser chrome --resilience-only --report recovery.json
npm run test:e2e -- --browser chrome --matrix --matrix-scenario nominal-patrol --matrix-viewport 1280x800 --report chrome-nominal.json
```

A partial run is not a substitute for the full matrix. The report records individual cases as
they finish, so an interrupted run does not discard completed results.

### Installed release-browser campaign

Use the manual **Browser compatibility campaign** workflow on a public repository. Start with
the three-shard pilot; the full run has 54 disjoint browser × viewport × scenario shards,
eight cells per shard and at most six concurrent jobs. It uses the standard
[public-repository runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
with actual release browsers and their vendor WebDrivers: Chrome and Edge on the
[Windows Server 2025 image](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md),
and Mozilla Firefox on the
[Ubuntu 24.04 image](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md)
with an Xvfb X11 window and Mesa software GL. Reports keep the actual OS, browser version
and renderer for each shard. Windows Chromium browsers request a larger
[headless virtual screen](https://chromium.googlesource.com/chromium/src/+/main/components/headless/screen_info/README.md)
so the runner display does not cap the window. WebDriver still resizes the browser window,
and measured page dimensions must equal the declared CSS viewport before and during each cell.
The workflow skips repositories that are not public. The compiled
local bundle and JSON-only evidence expire after one day. There is no push/PR trigger for this
campaign and no contact with the hosted simulator.

The separate `firefox-linux` selection tests only the Ubuntu Firefox shard: eight Nominal
Patrol live/replay combinations at 1280x800. The first
[Ubuntu Firefox pilot](https://github.com/AnsariTazeem/wayfarer-twin/actions/runs/50348559871)
passed all eight with Firefox 161.0 and `llvmpipe, or similar`. The earlier
[Windows pilot](https://github.com/AnsariTazeem/wayfarer-twin/actions/runs/50346745815)
passed eight each on Chrome and Edge; Windows Firefox could not initialize WebGL2 on that
runner. These results distinguish the OS and renderer; neither qualifies physical GPU
performance or the remaining matrix cases.

For a local targeted shard, build `frontend/dist` from the selected revision, install the
backend requirements as above and set `WAYFARER_QA_REVISION` to that 40-character commit SHA.
From the repository root with Node.js 24:

~~~sh
node e2e/browser-matrix.cjs --browser firefox --viewport 1440x900 --scenario wheel-slip --report matrix-result.json
~~~

Supply the corresponding vendor driver on PATH or with `--driver`. The Windows image supplies
`CHROMEWEBDRIVER`, `EDGEWEBDRIVER` and `GECKOWEBDRIVER`; `--binary` can select a different
installation of the requested release. The report records the driver-reported browser version
and actual WebGL renderer. Each shard starts its own loopback backend and SQLite, records one
real completed mission at 4× for repeatable replay, then opens the built app for each cell.
Live cells verify the selected speed, WebSocket/HUD advance, WebGL, recorded movement and a UI
Stop preserving an abort. Replay cells exercise the archive, advance and pause at the selected
rate, and verify arena, instruments and all three chart readouts show the same saved frame.

A missing browser, driver, exact viewport or WebGL2 capability is **unavailable**. A broken
application flow is **fail**. Missing or interrupted reports leave cells **not run**. The summary
rejects mixed revisions and duplicate cells and fails the workflow unless every requested cell
passes. Virtual/software renderers are not hardware compatibility or FPS evidence; preserve the
separate native results. This matrix complements, rather than replaces, the full acceptance
and restart-recovery smoke above.

## Reproduce screenshots and metrics

```sh
npm run test:e2e -- --browser chrome --performance --memory --screenshots ./qa-screenshots --report ./qa-result.json
```

Screenshots are captured from a real default-seed, paused wheel-slip recording, dark and light, at
1440×900. Before publishing one, inspect that it contains only project-generated telemetry and no
private information. The optional native browser metrics report the WebGL renderer, 3-second
foreground animation-frame rates, 20 sequential warmed loopback requests per measured endpoint and
a three-minute 4× replay repeat with post-GC JavaScript heap and DOM node counts. This is a local
sample, not a published benchmark. Report the actual renderer and repeat with DevTools Performance
before using the FPS metric as a release gate. The memory sampler is Chromium-only; OS process and
GPU memory need separate DevTools review. Do not turn software-rendered results into claims of
native performance. See [the release checklist](../docs/release-readiness.md) for remaining gates.
