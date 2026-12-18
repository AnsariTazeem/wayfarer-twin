"use strict";

const assert = require("node:assert/strict");
const {
  mkdtemp,
  readdir,
  rmdir,
  unlink,
  writeFile,
  mkdir,
  readFile,
} = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { launchRelease, releases } = require("./release-driver.cjs");

const scenarios = [
  "nominal-patrol",
  "wheel-slip",
  "blocked-route",
  "sensor-fault",
  "battery-thermal",
  "aggressive-courier",
];
const viewports = ["1280x800", "1440x900", "1920x1080"];
const speeds = [0.5, 1, 2, 4];
const modes = ["live", "replay"];
const statuses = ["pass", "fail", "unavailable", "not run"];
const select = (v) => '[data-testid="' + v + '"]';
const key = (cell) =>
  [cell.browser, cell.viewport, cell.scenario, cell.mode, cell.speed].join("/");
const plan = (smoke = false) =>
  Object.keys(releases).flatMap((browser) =>
    (smoke ? viewports.slice(0, 1) : viewports).flatMap((viewport) =>
      (smoke ? scenarios.slice(0, 1) : scenarios).map((scenario) => ({
        browser,
        viewport,
        scenario,
      })),
    ),
  );
const planForScope = (scope) =>
  scope === "firefox-linux"
    ? plan(true).filter(({ browser }) => browser === "firefox")
    : plan(scope === "smoke");
const matrixCells = (shard) =>
  speeds.flatMap((speed) =>
    modes.map((mode) => ({ ...shard, speed, mode, status: "not run" })),
  );
const diag = (error) =>
  String(error.message ?? error)
    .split(String.fromCharCode(10))[0]
    .slice(0, 240);

async function runShard(values) {
  const {
    api,
    finish,
    startServer,
    stopServer,
    waitForValue,
  } = require("./verify.cjs");
  const { browser, scenario, viewport } = values;
  assert(
    !values.headed ||
      (browser === "firefox" &&
        os.platform() === "linux" &&
        process.env.DISPLAY),
    "--headed requires stock Firefox and a Linux X11 display",
  );
  assert(
    Object.hasOwn(releases, browser) &&
      scenarios.includes(scenario) &&
      viewports.includes(viewport),
    "Choose one known release browser, scenario and exact desktop viewport",
  );
  const revision = process.env.WAYFARER_QA_REVISION;
  assert.match(
    revision || "",
    /^[a-f0-9]{40}$/,
    "Set WAYFARER_QA_REVISION to the exact tested 40-char SHA",
  );
  assert(values.report, "--report is required for incremental evidence");
  const cells = matrixCells({ browser, scenario, viewport });
  const report = {
    revision,
    browser,
    scenario,
    viewport,
    browserVersion: null,
    renderer: null,
    platform: os.platform(),
    displayMode: values.headed ? "x11" : "headless",
    runnerImage: process.env.ImageOS ?? null,
    runnerImageVersion: process.env.ImageVersion ?? null,
    cells,
  };
  const save = () =>
    writeFile(
      values.report,
      JSON.stringify(report, null, 2) + String.fromCharCode(10),
    );
  await mkdir(path.dirname(values.report), { recursive: true });
  await save();
  const scratch = await mkdtemp(path.join(os.tmpdir(), "wayfarer-e2e-"));
  let driver;
  let server;
  let ready = false;
  try {
    driver = await launchRelease(browser, {
      driverPath: values.driver,
      binary: values.binary,
      headed: values.headed,
    });
    report.browserVersion = driver.version;
    await driver.viewport(...viewport.split("x").map(Number));
    report.renderer = await driver.script(
      'const gl=document.createElement("canvas").getContext("webgl2"); if(!gl) return null;' +
        'const debug=gl.getExtension("WEBGL_debug_renderer_info");' +
        "const renderer=gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL || gl.RENDERER);" +
        'gl.getExtension("WEBGL_lose_context")?.loseContext();return renderer;',
    );
    if (!report.renderer)
      throw new Error("Stock browser cannot initialize WebGL2 on this host");
    ready = true;
    server = await startServer(scratch);
    const origin = server.origin;
    const { run } = await api(origin, "/api/sim/start", {
      body: { scenarioId: scenario, speed: 4 },
    });
    const recorded = await finish(origin, run.id);
    const recordedFrames = (
      await api(origin, "/api/runs/" + recorded.id + "/frames")
    ).frames;
    assert(
      recordedFrames.length > 20,
      "Fixture must be an actual complete simulation recording",
    );

    const text = (selector) =>
      driver.script(
        'return document.querySelector(arguments[0])?.textContent?.trim() || ""',
        selector,
      );
    const arenaClock = async () =>
      Number.parseFloat(await text(select("arena-time")));
    const click = async (selector, label) => {
      const id = await waitForValue(
        () => driver.element(selector, label),
        "Missing control: " + (label ?? selector),
      );
      return driver.interact(id, "click");
    };
    const setRate = async (label, speed) => {
      await click("[role=combobox]", label);
      const prefix = String(speed);
      const option = await waitForValue(
        async () =>
          (await driver.element("[role=option]", prefix + "×")) ||
          (await driver.element("[role=option]", prefix + "x")),
        "Missing rate " + prefix,
      );
      await driver.interact(option, "click");
      const picker = await driver.element("[role=combobox]", label);
      const chosen = (await driver.elementText(picker)).trim();
      assert(
        [prefix + "×", prefix + "x"].includes(chosen),
        "Rate was not reflected in the picker",
      );
    };
    const stage = () =>
      driver.script(
        'const canvas=document.querySelector(\'[data-testid="twin-stage"] canvas\');const gl=canvas?.getContext("webgl2");return !!(gl && !gl.isContextLost() && canvas.width>10 && canvas.height>10);',
      );
    for (const cell of cells) {
      const began = performance.now();
      try {
        await driver.navigate(origin);
        await waitForValue(
          async () =>
            (await text('[aria-label="Simulation connection"]')) === "Live",
          "Live connection missing",
        );
        await waitForValue(stage, "App did not render a usable WebGL2 arena");
        const dims = await driver.script(
          "return [innerWidth,innerHeight,document.documentElement.scrollWidth,document.documentElement.scrollHeight," +
            'Array.from(document.querySelectorAll(".studio-mission,.studio-signals"),n=>n.scrollHeight-n.clientHeight)]',
        );
        assert.equal(dims[0] + "x" + dims[1], viewport);
        assert(
          dims[2] <= dims[0] && dims[3] <= dims[1] + 1,
          "Desktop workspace overflow",
        );
        assert(
          dims[4].length === 2 && dims[4].every((n) => n <= 1),
          "Instrument rail overflow",
        );

        if (cell.mode === "live") {
          await setRate("Next run speed", cell.speed);
          await click("button", "Scenario library");
          await click(select("scenario-card-" + scenario) + " button");
          await click(select("btn-launch-" + scenario));
          const active = await waitForValue(async () => {
            const data = await api(origin, "/api/sim/status");
            return data.running && data.runId && data;
          }, "Library did not launch a real mission");
          assert.equal(active.scenarioId, scenario);
          assert.equal(active.speed, cell.speed);
          await waitForValue(
            async () => (await arenaClock()) >= 1.2,
            "Live WebSocket did not advance the HUD",
          );
          assert.equal(await text(select("status-pill")), "Running");
          assert(await stage(), "Arena lost WebGL during live motion");
          await click(select("btn-stop"));
          const stopped = await finish(origin, active.runId, "aborted");
          assert(
            stopped.events.some((e) => e.type === "RUN_ABORTED"),
            "Stop must persist an abort",
          );
          const { frames } = await api(
            origin,
            "/api/runs/" + active.runId + "/frames",
          );
          const first = frames[0]?.pose;
          assert(
            first &&
              frames.some(
                ({ pose }) =>
                  Math.hypot(pose.x - first.x, pose.y - first.y) > 0.003 ||
                  Math.abs(pose.theta - first.theta) > 0.01,
              ),
            "Run did not record motion",
          );
          cell.evidence = {
            elapsedSimulationS: frames.at(-1).t,
            recordedFrames: frames.length,
          };
        } else {
          await click("button", "Run Archive");
          const search = await waitForValue(
            () => driver.element("dialog[open] input[type=search]"),
            "Archive search unavailable",
          );
          await driver.interact(search, "value", { text: recorded.id });
          const row = await waitForValue(async () => {
            const element = await driver.script(
              'return Array.from(document.querySelectorAll("dialog[open] .run-archive__row")).find(el=>el.textContent.includes(arguments[0])) || null;',
              recorded.id,
            );
            return element?.["element-6066-11e4-a52e-4f735466cecf"];
          }, "Saved fixture missing in Run Archive");
          await driver.interact(row, "click");
          await click("dialog[open] button", "Open replay");
          await waitForValue(
            async () => (await arenaClock()) > 0.05,
            "Saved replay did not autoplay",
          );
          await click(select("btn-play"), "Pause");
          await setRate("Playback speed", cell.speed);
          const slider = await waitForValue(
            () =>
              driver.element(
                "input[type=range],[role=slider]",
                "Replay timeline",
              ),
            "Replay timeline unavailable",
          );
          await driver.interact(slider, "value", {
            text: String.fromCodePoint(0xe011),
          });
          await waitForValue(
            async () => (await arenaClock()) === 0,
            "Home did not reset replay",
          );
          await click(select("btn-play"), "Play");
          await waitForValue(
            async () => (await arenaClock()) >= 1.2,
            "Replay did not advance",
          );
          await click(select("btn-play"), "Pause");
          const frames = await driver.script(
            'return Array.from(document.querySelectorAll(\'[aria-label="Arena readings"],[aria-label="Rover telemetry"],[aria-label="Values at current time"]\'), el=>el.dataset.frameSeq || null);',
          );
          assert.equal(
            frames.length,
            5,
            "Arena, rail and all three chart readouts must exist",
          );
          assert(
            frames[0] && frames.every((n) => n === frames[0]),
            "Replay readouts did not agree on the saved frame",
          );
          assert(
            recordedFrames.some((f) => String(f.seq) === frames[0]),
            "Replay frame was not saved",
          );
          assert(await stage(), "Arena lost WebGL during playback");
          cell.evidence = {
            replayTimeS: await arenaClock(),
            frameSequence: Number(frames[0]),
          };
        }
        cell.status = "pass";
      } catch (error) {
        cell.status = "fail";
        cell.error = diag(error);
        const active = await api(origin, "/api/sim/status").catch(() => null);
        if (active?.running) {
          await api(origin, "/api/sim/stop", { body: {} });
          await finish(origin, active.runId, "aborted");
        }
      } finally {
        cell.durationMs = Math.round(performance.now() - began);
        await save();
        console.log(
          key(cell) + " " + cell.status + (cell.error ? ": " + cell.error : ""),
        );
      }
    }
  } catch (error) {
    report.error = diag(error);
    if (!ready)
      cells.forEach((cell) => {
        cell.status = "unavailable";
        cell.error = report.error;
      });
  } finally {
    await Promise.allSettled([
      driver?.close(),
      server ? stopServer(server) : undefined,
    ]).then((outcomes) => {
      const failed = outcomes.find((item) => item.status === "rejected");
      if (failed) report.cleanupError = diag(failed.reason);
    });
    await save();
    for (const file of await readdir(scratch)) {
      assert(
        /^qa\.sqlite(?:-shm|-wal)?$/.test(file),
        "Unexpected file in owned matrix scratch directory",
      );
      await unlink(path.join(scratch, file));
    }
    await rmdir(scratch);
  }
  if (report.error) console.error(report.error);
  if (
    report.error ||
    report.cleanupError ||
    cells.some((cell) => cell.status !== "pass")
  )
    process.exitCode = 1;
}

async function aggregate(input, reportPath, scope) {
  const expected = new Map(
    planForScope(scope)
      .flatMap(matrixCells)
      .map((cell) => [key(cell), cell]),
  );
  const source = await readdir(input, { recursive: true });
  const seen = new Set();
  const shards = [];
  const revision = process.env.WAYFARER_QA_REVISION;
  assert.match(revision || "", /^[a-f0-9]{40}$/);
  for (const entry of source.filter((name) =>
    name.endsWith("matrix-result.json"),
  )) {
    const report = JSON.parse(await readFile(path.join(input, entry), "utf8"));
    assert.equal(
      report.revision,
      revision,
      "Cross-revision evidence is invalid",
    );
    assert.equal(report.cells.length, 8);
    if (report.cells.some((cell) => cell.status === "pass")) {
      assert(report.browserVersion && report.renderer && report.platform);
    }
    if (scope === "firefox-linux")
      assert(
        report.platform === "linux" && report.displayMode === "x11",
        "Ubuntu Firefox pilot requires Linux X11 evidence",
      );
    shards.push({
      browser: report.browser,
      viewport: report.viewport,
      scenario: report.scenario,
      browserVersion: report.browserVersion,
      renderer: report.renderer,
      platform: report.platform,
      displayMode: report.displayMode,
      runnerImage: report.runnerImage,
      runnerImageVersion: report.runnerImageVersion,
      error: report.error,
      cleanupError: report.cleanupError,
    });
    for (const cell of report.cells) {
      const id = key(cell);
      assert.equal(
        cell.browser + "/" + cell.viewport + "/" + cell.scenario,
        report.browser + "/" + report.viewport + "/" + report.scenario,
        "Mismatched shard",
      );
      assert(
        expected.has(id) && !seen.has(id) && statuses.includes(cell.status),
        "Duplicate or unexpected cell: " + id,
      );
      seen.add(id);
      expected.set(id, cell);
    }
  }
  const cells = [...expected.values()];
  const totals = Object.fromEntries(
    statuses.map((status) => [
      status,
      cells.filter((cell) => cell.status === status).length,
    ]),
  );
  await writeFile(
    reportPath,
    JSON.stringify({ revision, scope, totals, shards, cells }, null, 2) +
      String.fromCharCode(10),
  );
  console.log(JSON.stringify(totals));
  if (
    totals.pass !== cells.length ||
    shards.some((shard) => shard.error || shard.cleanupError)
  )
    process.exitCode = 1;
}

async function main() {
  const { values } = parseArgs({
    options: {
      plan: { type: "boolean" },
      aggregate: { type: "string" },
      scope: { type: "string", default: "full" },
      report: { type: "string" },
      browser: { type: "string" },
      viewport: { type: "string" },
      scenario: { type: "string" },
      driver: { type: "string" },
      binary: { type: "string" },
      headed: { type: "boolean" },
    },
  });
  assert(
    ["smoke", "firefox-linux", "full"].includes(values.scope),
    "Choose smoke, firefox-linux, or full",
  );
  if (values.plan)
    console.log(JSON.stringify({ include: planForScope(values.scope) }));
  else if (values.aggregate)
    await aggregate(values.aggregate, values.report, values.scope);
  else await runShard(values);
}

if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { key, matrixCells, plan, planForScope };
