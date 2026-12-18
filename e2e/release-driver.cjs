"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");
const { setTimeout: sleep } = require("node:timers/promises");

const releases = {
  chrome: [
    "chrome",
    "chromedriver",
    "CHROMEWEBDRIVER",
    "goog:chromeOptions",
    "--headless",
  ],
  edge: [
    "MicrosoftEdge",
    "msedgedriver",
    "EDGEWEBDRIVER",
    "ms:edgeOptions",
    "--headless",
  ],
  firefox: [
    "firefox",
    "geckodriver",
    "GECKOWEBDRIVER",
    "moz:firefoxOptions",
    "-headless",
  ],
};

const launchArgs = (channel, { headed, platform = process.platform } = {}) => [
  ...(headed ? [] : [releases[channel][4]]),
  ...(channel === "firefox"
    ? []
    : [
        "--no-first-run",
        "--force-device-scale-factor=1",
        // Give the real headless desktop room to resize. Do not emulate JS
        // device metrics: WebDriver must still reach the exact CSS viewport.
        ...(platform === "win32" && !headed
          ? ["--screen-info={2560x1440}"]
          : []),
      ]),
];

async function launchRelease(channel, { driverPath, binary, headed } = {}) {
  const [brand, driver, env, optionsKey] = releases[channel];
  const executable =
    driverPath ||
    (process.env[env]
      ? path.join(
          process.env[env],
          driver + (process.platform === "win32" ? ".exe" : ""),
        )
      : driver);
  const child = spawn(
    executable,
    channel === "firefox"
      ? ["--host", "127.0.0.1", "--port", "0"]
      : ["--port=0"],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  const lines = readline.createInterface({ input: child.stdout });
  child.stderr.resume();
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null && child.pid)
      child.kill();
    lines.close();
    // Firefox can inherit the driver's pipes while starting a session. Do
    // not let an orphan in the disposable runner keep Node alive.
    child.stdout.destroy();
    child.stderr.destroy();
    await Promise.race([exited, sleep(1500, undefined, { ref: false })]);
    child.unref();
  };
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for " + driver)),
        10_000,
      );
      lines.on("line", (line) => {
        const match =
          /Listening on 127\.0\.0\.1:(\d+)|started successfully on port (\d+)/i.exec(
            line,
          );
        if (!match) return;
        clearTimeout(timer);
        resolve(Number(match[1] || match[2]));
      });
      exited.then((cause) => {
        clearTimeout(timer);
        reject(
          new Error(
            driver + " did not start; check the installed vendor driver",
          ),
        );
      });
    });
    const origin = "http://127.0.0.1:" + port;
    const request = async (method, route, body) => {
      const starting = method === "POST" && route === "/session";
      const timeout = starting && channel === "firefox" ? 60_000 : 12_000;
      const operation = starting ? "session startup" : "session command";
      let response, payload;
      try {
        response = await fetch(origin + route, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeout),
        });
        payload = await response.json();
      } catch (error) {
        if (error?.name === "AbortError" || error?.name === "TimeoutError")
          throw new Error(
            driver +
              " " +
              operation +
              " timed out after " +
              timeout / 1000 +
              " s",
            { cause: error },
          );
        throw error;
      }
      const { value } = payload;
      if (!response.ok)
        throw new Error(value?.error || "WebDriver HTTP " + response.status);
      return value;
    };
    const { sessionId, capabilities } = await request("POST", "/session", {
      capabilities: {
        alwaysMatch: {
          browserName: brand,
          acceptInsecureCerts: false,
          [optionsKey]: {
            args: launchArgs(channel, { headed }),
            ...(binary ? { binary } : {}),
          },
        },
      },
    });
    assert.equal(capabilities.browserName.toLowerCase(), brand.toLowerCase());
    assert.match(capabilities.browserVersion, /^\d+\./);
    const command = (method, route, body) =>
      request(method, "/session/" + sessionId + route, body);
    await command("POST", "/timeouts", {
      pageLoad: 10_000,
      script: 8000,
      implicit: 0,
    });
    const script = (source, ...args) =>
      command("POST", "/execute/sync", { script: source, args });
    const element = async (selector, name) => {
      const match = await script(
        "return Array.from(document.querySelectorAll(arguments[0])).find((el) => {" +
          'const label=el.getAttribute("aria-label") || Array.from((el.getAttribute("aria-labelledby")||"").split(" "), id=>document.getElementById(id)?.textContent||"").join(" ").trim() || Array.from(el.labels||[], n=>n.textContent).join(" ").trim() || el.textContent || "";' +
          "return el.getClientRects().length && !el.disabled && (arguments[1]===null || label.trim()===arguments[1]);}) || null;",
        selector,
        name ?? null,
      );
      return match?.["element-6066-11e4-a52e-4f735466cecf"] || null;
    };
    const navigate = (url) => command("POST", "/url", { url });
    const interact = (id, operation, body = {}) =>
      command("POST", "/element/" + id + "/" + operation, body);
    const viewport = async (width, height) => {
      let outer = { width, height };
      let measured;
      for (let attempts = 0; attempts < 4; attempts += 1) {
        await command("POST", "/window/rect", outer);
        measured = await script("return [innerWidth,innerHeight]");
        if (measured[0] === width && measured[1] === height) return;
        outer = {
          width: outer.width + width - measured[0],
          height: outer.height + height - measured[1],
        };
      }
      throw new Error(
        "Browser cannot set exact viewport; measured " + measured.join("x"),
      );
    };
    const close = async () => {
      try {
        await command("DELETE", "");
      } finally {
        await stop();
      }
    };
    return {
      version: capabilities.browserVersion,
      script,
      element,
      navigate,
      interact,
      elementText: (id) => command("GET", "/element/" + id + "/text"),
      viewport,
      close,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

module.exports = { launchArgs, launchRelease, releases };
