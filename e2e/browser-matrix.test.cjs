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
const { key, matrixCells, plan } = require("./browser-matrix.cjs");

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
