# Release readiness

Use this checklist before publishing the first release. A passing local simulation is not evidence
that a deployed instance is ready. Record the exact commit, environment, test date, and result of
each gate. Keep this candidate unreleased until all required checks are verified.

## Local validation

The [loopback container](../deploy/README.md) runs one shared simulator and archive for use on a
trusted local machine. It does not require browser sign-in. Keep its controls, telemetry, archive
and metrics off the public internet. Use a persistent SQLite volume for local history and follow
the [local backup and recovery guide](operations.md#backup-export-and-restart).

- Run the repository's backend, frontend, and contract checks against the proposed release commit.
  In addition to the happy paths, verify unknown scenarios, invalid rates and seeds, reviewable
  REST errors, rejection of active-run deletion, and a saved run export that validates as an
  `ExportBundle`. Use a disposable archive for mutation and restart tests.
- Run the [local container smoke](../deploy/README.md#verify-a-local-container) with a disposable
  SQLite volume. Verify that an interrupted run retains its committed frames and that completed
  runs still open and export after a graceful service restart. Exercise the 4× pace with real
  telemetry before claiming stability.
- Check the tracked tree with `git ls-files`. Release commits must not include credentials,
  local databases, generated bundles, dependency caches, private notes, or scratch output.
- Run `npm audit --json` and `npm audit --omit=dev --json` from `frontend/`. Scan the resolved
  Python production environment with [pip-audit](https://github.com/pypa/pip-audit). Audit the
  actual release container again if the distribution environment differs. Record unresolved
  advisories or skipped packages; an unavailable scan does not count as a pass.
- Keep the root [MIT license](../LICENSE) and the packaged third-party notices. Verify
  `frontend/dist/licenses/index.txt` enumerates the locked browser runtime packages and the
  referenced text files are present in the built distribution. [JetBrains Mono](https://www.jetbrains.com/lp/mono/)
  is OFL 1.1; [Lucide](https://lucide.dev/license) includes ISC and Feather notices. The
  [Octicons](https://github.com/primer/octicons/blob/main/LICENSE) mark keeps its license in
  `github-mark.svg` and identifies the external GitHub link, not a sponsorship.

## Accessibility and performance evidence

- Check light and dark contrast, meaningful focus indicators, landmark names, status labels and
  indicators, reduced motion, and forced colors. Navigate the archive, replay, and dialogs without a
  mouse. Test scrollable disclosures, Escape dismissal, and focus return. Use the
  [browser QA guide](../e2e/README.md) to distinguish automated flows from native browser evidence.
- Capture Lighthouse accessibility results for Mission Control, the archive, and a loaded replay;
  the target is at least 95 on each view. Keep the artifacts tied to the measured commit.
- On the same GPU-backed browser at 1440×900, record real live and replay traces to verify at least
  50 FPS (60 target). For a three-minute replay loop, record memory at the same points in each cycle
  and check for sustained growth. Record the browser, GPU, scene, resolution, sample window, and
  observed values. Do not substitute a headless WebGL fallback or another display size without
  labeling the limitation.
- Measure local API p95 against the 200 ms budget. Report endpoint mix, sample count, active
  simulation rate, and whether each measurement was cold or warm; don't conflate local and network
  latency.

## Staging, production, and publishing

- Follow the [hosted guest checklist](../deploy/hosted-vercel-aws.md#verify-and-operate-the-demo)
  for the approved destination. Record the frontend build and backend image, verify trusted
  HTTPS/WSS and the exact frontend origin, and check health, the restart policy, and certificate
  renewal. Do not expose the backend's app port, API docs, metrics or local archive.
- The hosted simulator allocates a temporary workspace without asking a visitor to sign in.
  Workspace credentials, not CORS, authorize commands, saved runs and live telemetry. Verify from
  two independent browser profiles that each can run, replay and export its own recording and
  cannot access or change the other workspace. Test missing or expired credentials and enforce
  the approved resource limits. Use generated recordings, never a personal archive.
- Rehearse rollback and a controlled restart in an approved disposable environment. Verify that
  health recovers and a fresh workspace can run a mission and receive WSS updates. Reloading
  opens a new workspace; expiry or backend restart ends access to old recordings. Export JSON
  before leaving to keep a copy. The durable archive persistence gate belongs to the loopback
  smoke above. A deployed URL or a local pass alone does not establish hosted release readiness.
- Verify documentation, screenshots, and demo video reflect the exact deployed candidate. Once
  gates pass and publication is approved, date the changelog, align the version metadata, then
  create the v1.0.0 tag and release for that exact commit.

## Evidence recorded

The checks below are scoped to their recorded environment. They do not establish that the current
candidate passes the browser, dependency, or hosted release gates. Attach fresh results to the
release candidate before tagging.

- **2026-12-18, local Windows baseline `4d0eefd`.** npm audit returned no advisories in either
  the complete frontend lockfile scan or the production-only scan. An
  [OSV](https://google.github.io/osv.dev/api/) batch had no matches for the 39 exact PyPI
  package versions available to the local test runtime. This is a point-in-time check, not an audit
  of a future container, base image, or deployed dependency set.
- **2026-12-18, notice packaging change.** The production build generated a notice index and
  text files for all eight locked browser runtime packages. The local application served the index
  and every referenced file as static assets. The main asset still loads the locally packaged font.
  The Octicons path and MIT attribution were checked against the upstream asset.
- **2026-12-18, tracked baseline tree.** No generated distributions, dependency directories,
  databases, or local scratch/notes were present among the tracked paths. A tracked-text search
  found no matches for the sampled common credential formats; this is not a comprehensive scan of
  full repository history or hosting settings.
- **2026-12-18, disposable Windows restart candidate.** On Windows 11 with a Core 3 100U and 8 GB
  of RAM, one keep-alive client took 50 sequential warm localhost samples per GET endpoint during
  a live 4× run, after five warm-ups per endpoint. Nearest-rank p95 was 8.06 ms for health, 9.38 ms
  for world, 8.04 ms for status, 29.08 ms for archive list, 28.76 ms for run detail, and 185.25 ms
  for saved frames (566,735-byte response). A separate 4× timing check advanced 12.000 simulated
  seconds in 3.007 wall-clock seconds. The replacement recording completed with 1,112 contiguous
  frames, and both recordings survived stopping and starting the test server. This is local
  candidate evidence, not a network, load, or production guarantee. Repeat on the exact release
  build.

- A separate Windows Chrome qualification sample included browser fetch, reading the entire body and
  parsing JSON. Over 20 warmed samples per endpoint, the full saved-frame request measured 592.1 ms
  at p95 (nominal patrol, seed 1); health, world and archive list measured 5.5, 7.7 and 16.1 ms
  at p95. The two methods differ, and the full-browser replay-fetch budget remains unverified.

- Lighthouse 13.9.0 reported 100/100 on six accessibility snapshots: Mission Control, the populated
  Run Archive and a loaded replay, each in light and dark themes. The test used Windows Chrome
  159.0.8154.112 at 1440×900 with Intel ANGLE Direct3D11 and a disposable local archive. Automated
  snapshots supplement, but do not replace, manual keyboard and assistive-technology review.

- **Native replay memory, application source `7e06afc`.** A disposable Nominal Patrol recording
  (seed 23) completed 12 browser replay loops at 4× over 180.121 seconds in the same Chrome and GPU
  configuration. The DevTools Protocol recorded JS heap, backing storage, DOM nodes, and listeners
  after explicit garbage collection at the start, about every 30 seconds, and after the final pause.
  JS heap rose from 10.79 MB before play to 11.86–12.00 MB across the active checkpoints and ended
  at 11.77 MB paused. Active samples held 887 DOM nodes and 196 listeners; the final sample was
  886 and 195. Backing storage stayed near 1.55 MB. The samples show no sustained JS heap or DOM
  growth after the initial warm-up; they do not measure total process or GPU memory.

- An unshipped response-cache experiment preserved the exact 2,089,854-byte recording payload.
  Including HTTP body read and client JSON parsing, p95 was 830.59 ms for a forced cold read and
  232.53 ms for a cached read. This is an isolated experiment, not a product change or a pass against
  the 200 ms release budget. First-open performance still needs work.
