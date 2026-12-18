"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  existsSync,
  statSync,
  writeFileSync,
} = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  key,
  matrixCells,
  plan,
  planForScope,
} = require("./browser-matrix.cjs");
const { launchArgs } = require("./release-driver.cjs");

const revision = "abcde".repeat(8);
const script = path.join(__dirname, "browser-matrix.cjs");
const run = (...args) =>
  spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, WAYFARER_QA_REVISION: revision },
    encoding: "utf8",
  });

test("full plan has 54 disjoint shards and precisely 432 cells", () => {
  const shards = plan();
  const cells = shards.flatMap(matrixCells);
  assert.equal(shards.length, 54);
  assert.equal(cells.length, 432);
  assert.equal(new Set(cells.map(key)).size, cells.length);
  assert.equal(plan(true).flatMap(matrixCells).length, 24);
});

test("Ubuntu pilot runs only stock Firefox, with eight fixed cells", () => {
  const shards = planForScope("firefox-linux");
  assert.deepEqual(shards, [
    { browser: "firefox", viewport: "1280x800", scenario: "nominal-patrol" },
  ]);
  assert.equal(new Set(shards.flatMap(matrixCells).map(key)).size, 8);
});

test("a larger headless desktop is requested only for Windows Chromium release browsers", () => {
  const screen = "--screen-info={2560x1440}";
  for (const browser of ["chrome", "edge"]) {
    assert(launchArgs(browser, { platform: "win32" }).includes(screen));
    assert(!launchArgs(browser, { platform: "linux" }).includes(screen));
    assert(
      !launchArgs(browser, { platform: "win32", headed: true }).includes(
        screen,
      ),
    );
  }
  assert.deepEqual(launchArgs("firefox", { platform: "win32" }), ["-headless"]);
  assert.deepEqual(
    launchArgs("firefox", { platform: "linux", headed: true }),
    [],
  );
});

test("Ubuntu pilot summary preserves 8 unavailable cells and rejects a Windows report", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "wayfarer-firefox-pilot-"));
  const reports = path.join(folder, "reports");
  const summary = path.join(folder, "summary.json");
  const [shard] = planForScope("firefox-linux");
  try {
    mkdirSync(reports);
    const write = (platform, displayMode) =>
      writeFileSync(
        path.join(reports, "matrix-result.json"),
        JSON.stringify({
          revision,
          ...shard,
          platform,
          displayMode,
          cells: matrixCells(shard).map((cell) => ({
            ...cell,
            status: "unavailable",
          })),
        }),
      );
    const summarize = () =>
      run(
        "--aggregate",
        reports,
        "--scope",
        "firefox-linux",
        "--report",
        summary,
      );
    write("linux", "x11");
    assert.equal(summarize().status, 1);
    assert.deepEqual(JSON.parse(readFileSync(summary, "utf8")).totals, {
      pass: 0,
      fail: 0,
      unavailable: 8,
      "not run": 0,
    });
    write("win32", "headless");
    assert.match(summarize().stderr, /requires Linux X11 evidence/);
  } finally {
    for (const file of [summary, path.join(reports, "matrix-result.json")])
      if (existsSync(file)) unlinkSync(file);
    if (existsSync(reports)) rmdirSync(reports);
    rmdirSync(folder);
  }
});

test("missing results remain not run, unavailable stays separate and mixed revisions are rejected", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "wayfarer-matrix-shape-"));
  try {
    const reports = path.join(folder, "reports");
    const shardDir = path.join(reports, "shard");
    mkdirSync(shardDir, { recursive: true });
    const shard = plan(true)[0];
    const report = path.join(shardDir, "matrix-result.json");
    const summary = path.join(folder, "summary.json");
    const write = (sha) =>
      writeFileSync(
        report,
        JSON.stringify({
          revision: sha,
          ...shard,
          cells: matrixCells(shard).map((cell) => ({
            ...cell,
            status: "unavailable",
          })),
        }),
      );
    write(revision);
    const partial = run(
      "--aggregate",
      reports,
      "--scope",
      "smoke",
      "--report",
      summary,
    );
    assert.equal(partial.status, 1);
    const { totals } = JSON.parse(readFileSync(summary, "utf8"));
    assert.deepEqual(totals, {
      pass: 0,
      fail: 0,
      unavailable: 8,
      "not run": 16,
    });

    write("fedcb".repeat(8));
    const wrong = run(
      "--aggregate",
      reports,
      "--scope",
      "smoke",
      "--report",
      summary,
    );
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /Cross-revision evidence is invalid/);

    write(revision);
    writeFileSync(
      path.join(reports, "copy-matrix-result.json"),
      readFileSync(report),
    );
    const duplicate = run(
      "--aggregate",
      reports,
      "--scope",
      "smoke",
      "--report",
      summary,
    );
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.stderr, /Duplicate or unexpected cell/);
  } finally {
    for (const name of [
      path.join(folder, "summary.json"),
      path.join(folder, "reports", "copy-matrix-result.json"),
      path.join(folder, "reports", "shard", "matrix-result.json"),
      path.join(folder, "reports", "shard"),
      path.join(folder, "reports"),
      folder,
    ])
      if (existsSync(name))
        statSync(name).isDirectory() ? rmdirSync(name) : unlinkSync(name);
  }
});
