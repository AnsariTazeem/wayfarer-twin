'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtemp, readdir, rmdir, unlink, mkdir, writeFile, readFile } = require('node:fs/promises')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')
const { setTimeout: sleep } = require('node:timers/promises')
const { parseArgs } = require('node:util')

const root = path.dirname(__dirname)
const requireFrontend = createRequire(path.join(root, 'frontend/package.json'))
const playwright = requireFrontend('playwright')
const python = process.env.WAYFARER_QA_PYTHON || 'python'
const viewports = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
]
const speeds = [0.5, 1, 2, 4]
const size = (v) => v.width + 'x' + v.height
const browserName = {
  chromium: 'Chromium',
  chrome: 'Chrome',
  edge: 'Edge',
  firefox: 'Firefox',
}
const cssState = { state: 'hidden' }
const matching = (page, selector, pattern) => page.locator(selector).filter({ hasText: pattern })
const failures = []

async function waitForValue(fn, message, timeout = 12_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await fn()
    if (result) return result
    await sleep(75)
  }
  throw new Error(message)
}

async function startServer(scratch, port) {
  const child = spawn(
    python,
    ['-u', path.join(__dirname, 'serve.py'), '--scratch', scratch, '--port', String(port || 0)],
    {
      cwd: root,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  const finished = new Promise((resolve) => {
    child.once('exit', resolve)
    child.once('error', resolve)
  })
  let output = ''
  child.stderr.on('data', (chunk) => {
    output = (output + chunk).slice(-3500)
  })
  const reader = readline.createInterface({ input: child.stdout })
  try {
    const { port: bound, pid } = await new Promise((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error('Server startup timeout: ' + output)),
        20_000,
      )
      reader.on('line', (line) => {
        const match = /^WAYFARER_QA_READY (\d+) (\d+)$/.exec(line)
        if (!match) return
        clearTimeout(deadline)
        resolve({ port: Number(match[1]), pid: Number(match[2]) })
      })
      finished.then(() => {
        clearTimeout(deadline)
        reject(new Error('QA backend exited before readiness: ' + output))
      })
    })
    return {
      child,
      finished,
      port: bound,
      pid,
      origin: 'http://127.0.0.1:' + bound,
    }
  } catch (error) {
    child.kill('SIGKILL')
    await finished
    throw error
  }
}

function killOwnedQaBackend(server) {
  // A Windows venv may spawn a Python worker behind its launcher. The server itself
  // reports its PID on this child's private stdout after binding the owned socket.
  assert(Number.isSafeInteger(server.pid) && server.pid > 1 && server.pid !== process.pid)
  try {
    process.kill(server.pid, 'SIGKILL')
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}

async function stopServer(server, signal = 'SIGTERM') {
  if (server.child.exitCode !== null || server.child.signalCode !== null) return
  if (signal === 'SIGKILL') killOwnedQaBackend(server)
  else server.child.stdin.end('stop\n')
  const stopped = await Promise.race([
    server.finished.then(() => true),
    sleep(10_000, false, { ref: false }),
  ])
  if (!stopped) {
    killOwnedQaBackend(server)
    await server.finished
    throw new Error('Owned QA process did not shut down cleanly')
  }
}

async function api(origin, route, { body, status = 200 } = {}) {
  const response = await fetch(origin + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  assert.equal(response.status, status, route)
  return response.json()
}

async function pageFor(browser, origin, viewport, observeDraws = false) {
  const context = await browser.newContext({
    viewport,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  if (observeDraws) {
    // Count real WebGL draws without requesting a software readback
    // or replacing the renderer. Native-browser QA still compares arena pixels.
    await context.addInitScript(() => {
      const draws = new WeakMap()
      const methods = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']
      const proto = window.WebGL2RenderingContext?.prototype
      for (const name of methods) {
        const original = proto?.[name]
        if (typeof original !== 'function') continue
        proto[name] = function (...args) {
          const result = original.apply(this, args)
          const canvas = this.canvas
          draws.set(canvas, (draws.get(canvas) ?? 0) + 1)
          return result
        }
      }
      window.wayfarerQaDrawCount = (canvas) => draws.get(canvas) ?? 0
    })
  }
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const errors = []
  const foreign = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (['https:', 'http:'].includes(url.protocol) && url.origin !== origin)
      foreign.push(url.origin)
  })
  try {
    await page.goto(origin)
    await matching(page, '[aria-label="Simulation connection"]', /^Live$/).waitFor()
    const stage = page.getByTestId('twin-stage')
    const canvas = stage.locator('canvas')
    await canvas.waitFor()
    await page.evaluate(() => document.fonts.ready)
    return { context, page, stage, canvas, errors, foreign }
  } catch (error) {
    await context.close()
    throw error
  }
}

const viewportCheck = async (page, viewport) => {
  const dims = await page.evaluate(() => {
    const rails = Array.from(
      document.querySelectorAll('.studio-mission,.studio-signals'),
      (node) => ({
        scroll: node.scrollHeight,
        client: node.clientHeight,
      }),
    )
    return [document.documentElement.scrollWidth, document.documentElement.scrollHeight, rails]
  })
  assert(
    dims[0] <= viewport.width && dims[1] <= viewport.height + 1,
    'Workspace overflows the desktop',
  )
  assert(
    dims[2].every(({ scroll, client }) => scroll <= client + 1),
    'Instrument rail overflows',
  )
}

const archive = (page) => page.getByRole('dialog', { name: 'Saved runs', exact: true })
const row = (dialog, id) => dialog.locator('.run-archive__row').filter({ hasText: id })
const time = (page) => page.getByTestId('arena-time')
const seconds = async (page) => Number.parseFloat(await time(page).textContent())
const playhead = (page) => page.getByRole('slider', { name: 'Replay timeline' })
const status = (page) => page.getByTestId('status-pill')
const pause = (page) => page.getByRole('button', { name: 'Pause', exact: true })
const back = (page) => page.getByRole('button', { name: 'Back to arena', exact: true })

async function showArchive(page) {
  const trigger = page.getByRole('button', {
    name: 'Run Archive',
    exact: true,
  })
  await trigger.press('Enter')
  const dialog = archive(page)
  await dialog.waitFor()
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
  return dialog
}
async function closeArchive(page) {
  await page.keyboard.press('Escape')
  await archive(page).waitFor(cssState)
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  await nav.locator('a[aria-current="location"]').filter({ hasText: 'Mission Control' }).waitFor()
  await nav.locator('button[aria-expanded="false"]').filter({ hasText: 'Run Archive' }).waitFor()
}
async function selectArchive(page, id) {
  const dialog = await showArchive(page)
  await dialog.getByRole('searchbox', { name: 'Search runs' }).fill(id)
  await row(dialog, id).click()
  await dialog
    .getByRole('region', { name: 'Selected run' })
    .getByRole('list', { name: 'Recorded events' })
    .waitFor()
  return dialog
}
async function chooseRate(page, label, rate) {
  const picker = page.getByRole('combobox', { name: label, exact: true })
  const name = new RegExp('^' + String(rate).replace('.', '\\.') + '[x×]$')
  await picker.press('Enter')
  const list = page.getByRole('listbox', { name: label })
  await list.getByRole('option', { name }).click()
  assert.match((await picker.textContent()).trim(), name)
}
async function launchLibrary(page, id) {
  await page.getByRole('button', { name: 'Scenario library', exact: true }).press('Enter')
  const card = page.getByTestId('scenario-card-' + id)
  await card.waitFor()
  const choice = card.locator('button[aria-controls]')
  if (await choice.count()) await choice.click()
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/sim/start') && response.request().method() === 'POST',
    ),
    page.getByTestId('btn-launch-' + id).click(),
  ])
  assert(response.ok(), 'Scenario must launch from the real library')
  return (await response.json()).run
}
async function finish(origin, id, expected = 'completed', timeout = 55_000) {
  return waitForValue(
    async () => {
      const detail = await api(origin, '/api/runs/' + id)
      if (detail.status === 'running') return null
      assert.equal(detail.status, expected, id)
      return detail
    },
    'Run did not finish: ' + id,
    timeout,
  )
}
async function openReplay(page, id) {
  const dialog = await selectArchive(page, id)
  await dialog.getByRole('button', { name: 'Open replay', exact: true }).click()
  await playhead(page).waitFor()
  await dialog.waitFor(cssState)
  await pause(page).waitFor()
}
async function alignedFrame(page, origin, id) {
  const overlay = page.getByLabel('Arena readings')
  const rail = page.getByLabel('Rover telemetry')
  const charts = page.getByLabel('Values at current time')
  const chosen = await overlay.getAttribute('data-frame-seq')
  assert(chosen !== null, 'A saved frame must be displayed')
  assert.equal(await rail.getAttribute('data-frame-seq'), chosen)
  assert.equal(await charts.count(), 3)
  for (const chart of await charts.all()) {
    assert.equal(await chart.getAttribute('data-run-id'), id)
    assert.equal(await chart.getAttribute('data-frame-seq'), chosen)
  }
  const response = await api(origin, '/api/runs/' + id + '/frames')
  const frame = response.frames.find((candidate) => String(candidate.seq) === chosen)
  assert(frame, 'Displayed sequence must come from server recording')
  const hudTime = await seconds(page)
  assert(Math.abs(frame.t - hudTime) <= 0.061, 'HUD did not show the selected frame/time')
  return frame
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return (
    Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] * 10) / 10
  )
}
async function measureApi(origin, id) {
  const results = {}
  for (const endpoint of [
    '/api/health',
    '/api/world',
    '/api/runs',
    '/api/runs/' + id + '/frames',
  ]) {
    await api(origin, endpoint)
    const times = []
    for (let i = 0; i < 20; i++) {
      const start = performance.now()
      await api(origin, endpoint)
      times.push(performance.now() - start)
    }
    results[endpoint.endsWith('/frames') ? '/api/runs/{id}/frames' : endpoint] = stats(times)
  }
  return { samplesPerEndpoint: 20, p95Ms: results }
}
function processMemory(session) {
  return session.send('Performance.getMetrics').then(({ metrics }) => {
    const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]))
    return { jsHeapBytes: values.JSHeapUsedSize, nodes: values.Nodes }
  })
}
async function framesPerSecond(page, sampleMs = 3000) {
  return page.evaluate(
    (duration) =>
      new Promise((resolve) => {
        let frames = 0
        const start = performance.now()
        const tick = (time) => {
          frames += 1
          if (time - start < duration) requestAnimationFrame(tick)
          else resolve(Math.round((frames / (time - start)) * 10000) / 10)
        }
        requestAnimationFrame(tick)
      }),
    sampleMs,
  )
}

async function baseline(browser, server, settings) {
  const report = (settings.report.desktopShell = {})
  for (const viewport of viewports) {
    const b = await pageFor(browser, server.origin, viewport)
    try {
      await viewportCheck(b.page, viewport)
      await b.page.keyboard.press('Tab')
      assert.equal(await b.page.locator(':focus').getAttribute('href'), '#mission-control')
      const dialog = await showArchive(b.page)
      await dialog.getByText(/No recorded runs yet/).waitFor()
      await closeArchive(b.page)
      assert.equal(await b.page.locator(':focus').getAttribute('aria-controls'), 'saved-runs')
      assert.deepEqual(b.errors, [])
      assert.deepEqual(b.foreign, [])
      report[size(viewport)] = 'pass'
    } finally {
      await b.context.close()
    }
  }
  console.log('Desktop geometry and archive keyboard/focus passed')
}

async function visibleStage({ canvas, stage }) {
  if (!(await canvas.isVisible())) {
    throw new Error('3D stage disappeared: ' + (await stage.innerText()))
  }
  const box = await canvas.boundingBox()
  assert(box && box.width > 0 && box.height > 0, '3D stage must have a visible canvas')
  return box
}

async function flow(browser, server, settings) {
  const { origin } = server
  const evidence = (settings.report.mainFlows = [])
  const software = settings.browser === 'chromium'
  const b = await pageFor(browser, origin, software ? viewports[0] : viewports[1], software)
  const { page } = b
  try {
    const rate = software ? 2 : 4
    await chooseRate(page, 'Next run speed', rate)
    const nominal = await launchLibrary(page, 'nominal-patrol')
    assert.equal(nominal.seed, 1)
    assert.equal(nominal.speed, rate)
    await matching(page, '[data-testid="status-pill"]', /^Running$/).waitFor()
    await waitForValue(async () => (await seconds(page)) >= 0.25, 'Live HUD did not advance')
    const canvasNode = await b.canvas.elementHandle()
    const countDraws = () =>
      canvasNode.evaluate((canvas) => {
        if (!canvas.isConnected || canvas.getContext('webgl2')?.isContextLost() !== false) {
          return -1
        }
        return window.wayfarerQaDrawCount(canvas)
      })
    const drawsBefore = software ? await countDraws() : null
    const stageBefore = software ? null : await page.screenshot({ clip: await visibleStage(b) })
    if (software) assert(drawsBefore > 0, 'Software browser did not paint with WebGL')
    if (settings.performance) {
      settings.report.renderer = await b.canvas.evaluate((canvas) => {
        const gl = canvas.getContext('webgl2')
        const info = gl?.getExtension('WEBGL_debug_renderer_info')
        return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unreported'
      })
      settings.report.liveRafFps = await framesPerSecond(page)
    }
    await waitForValue(async () => (await seconds(page)) >= 4, 'Live actual run was not streamed')
    if (software) {
      await waitForValue(async () => {
        const drawsAfter = await countDraws()
        assert(drawsAfter >= 0, 'Software WebGL context was lost or replaced during the run')
        return drawsAfter > drawsBefore
      }, 'Real WebGL draws stopped while telemetry advanced')
    } else {
      const afterRect = await visibleStage(b)
      assert(
        await canvasNode.evaluate((canvas) => canvas.isConnected),
        '3D canvas remounted during a run',
      )
      const stageAfter = await page.screenshot({ clip: afterRect })
      assert.notDeepEqual(
        stageBefore,
        stageAfter,
        'Visible WebGL stage did not update while rover moved',
      )
    }
    const nominalDetail = await finish(origin, nominal.id)
    const milestone = nominalDetail.events.find((event) => event.type === 'WAYPOINT_REACHED')
    assert(milestone, 'Nominal Patrol must record at least one waypoint')
    const { frames } = await api(origin, '/api/runs/' + nominal.id + '/frames')
    const startPose = frames[0].pose
    assert(frames.some(({ pose }) => Math.hypot(pose.x - startPose.x, pose.y - startPose.y) > 0.5))
    const nominalArchive = await selectArchive(page, nominal.id)
    await nominalArchive
      .getByRole('list', { name: 'Recorded events' })
      .getByText(milestone.message, { exact: true })
      .first()
      .waitFor()
    await closeArchive(page)
    evidence.push('nominal-live')
    console.log('Nominal run completed with verified rover motion and archived waypoints')

    const slip = await launchLibrary(page, 'wheel-slip')
    assert.equal(slip.seed, 2)
    const slipDetail = await finish(origin, slip.id)
    const slipEvent = slipDetail.events.find((event) => event.type === 'WHEEL_SLIP')
    assert(slipEvent, 'Default wheel slip marker was not present')
    await openReplay(page, slip.id)
    await waitForValue(async () => (await seconds(page)) > 0.1, 'Replay did not auto-advance')
    if (settings.performance) settings.report.replayRafFps = await framesPerSecond(page)
    await pause(page).click()
    await chooseRate(page, 'Playback speed', 2)
    await playhead(page).press('End')
    await playhead(page).press('Home')
    assert.equal(await seconds(page), 0)
    await page.getByRole('button', { name: 'Next frame' }).click()
    assert.equal(await seconds(page), 0.05)
    await page.getByRole('button', { name: 'Previous frame' }).click()
    assert.equal(await seconds(page), 0)
    const plot = page.getByRole('group', { name: /Velocity plot, arrow keys/ })
    const bounds = await plot.evaluate((element) => element.getBoundingClientRect().toJSON())
    assert(bounds && bounds.width > 120 && bounds.height > 25)
    const click = {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    }
    await page.mouse.move(click.x, click.y)
    const beforeInspect = await page
      .locator('.signal-chart')
      .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().height))
    await page.mouse.move(click.x + 14, click.y)
    assert.deepEqual(
      await page
        .locator('.signal-chart')
        .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().height)),
      beforeInspect,
      'Chart cards moved with the inspection value',
    )
    assert.equal(await seconds(page), 0, 'Hover must not seek')
    await page.mouse.click(click.x, click.y)
    await waitForValue(async () => (await seconds(page)) > 0, 'The plot click did not seek')
    const exact = await alignedFrame(page, origin, slip.id)
    assert(exact.error.positionM >= 0)
    if (settings.screenshots) {
      await page.screenshot({
        path: path.join(settings.screenshots, 'wheel-slip-replay.png'),
      })
      await page.getByRole('button', { name: 'Switch to light theme' }).click()
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
      const switched = await alignedFrame(page, origin, slip.id)
      assert.equal(switched.seq, exact.seq, 'Appearance must not seek')
      await page.screenshot({
        path: path.join(settings.screenshots, 'wheel-slip-replay-light.png'),
      })
    }

    evidence.push('wheel-slip-replay')
    console.log('Wheel-slip replay passed playback, card geometry and same-frame checks')
    if (settings.performance) settings.report.api = await measureApi(origin, slip.id)
    if (settings.memory && settings.browser !== 'firefox') {
      const cdp = await b.context.newCDPSession(page)
      await cdp.send('Performance.enable')
      await cdp.send('HeapProfiler.collectGarbage')
      const memoryStart = await processMemory(cdp)
      await chooseRate(page, 'Playback speed', 4)
      const play = page.getByRole('button', { name: 'Play', exact: true })
      const start = Date.now()
      let loops = 0
      while (Date.now() - start < 180_000) {
        if (await play.isVisible()) {
          await play.click()
          loops += 1
        }
        await sleep(750)
      }
      if (await pause(page).isVisible()) await pause(page).click()
      await cdp.send('HeapProfiler.collectGarbage')
      settings.report.replay3MinMemory = {
        loops,
        before: memoryStart,
        after: await processMemory(cdp),
      }
      await cdp.detach()
    }
    await back(page).click()

    await verifyResilience(b, server, settings, [nominal.id, slip.id])
  } finally {
    await b.context.close()
  }
}

async function verifyResilience(b, server, settings, retained) {
  const { page } = b
  const { origin } = server
  const evidence = (settings.report.mainFlows ??= [])
  // Keep the run active while exercising a disconnected client on slower hosts.
  await chooseRate(page, 'Next run speed', 0.5)
  const interrupted = await launchLibrary(page, 'nominal-patrol')
  const secondTab = await b.context.newPage()
  await secondTab.goto(origin)
  await matching(secondTab, '[data-testid="status-pill"]', /^Running$/).waitFor()
  await waitForValue(
    async () => (await seconds(secondTab)) > 0,
    'Second tab did not get live frames',
  )
  await b.context.setOffline(true)
  await matching(page, '[aria-label="Simulation connection"]', /Offline|Reconnecting/).waitFor()
  await b.context.setOffline(false)
  await matching(page, '[aria-label="Simulation connection"]', /^Live$/).waitFor()
  await page.getByLabel('Displayed run').getByText(interrupted.id, { exact: true }).waitFor()
  await page.getByTestId('btn-stop').click()
  const aborted = await finish(origin, interrupted.id, 'aborted')
  assert(aborted.events.length > 0)
  await secondTab.close()
  evidence.push('offline-reconnect', 'concurrent-tabs')
  const dialog = await selectArchive(page, interrupted.id)
  assert.match(await row(dialog, interrupted.id).innerText(), /aborted/i)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('link', { name: 'Export JSON' }).click(),
  ])
  assert(download.suggestedFilename().endsWith('.json'))
  const bundle = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(bundle.formatVersion, '1.0')
  assert.equal(bundle.run.id, interrupted.id)
  assert(bundle.frames.length > 0, 'Export must contain committed telemetry')
  await dialog.getByRole('button', { name: 'Delete run' }).click()
  assert.equal(
    (await api(origin, '/api/runs/' + interrupted.id)).id,
    interrupted.id,
    'Opening the confirmation must not delete',
  )
  await dialog.getByRole('button', { name: 'Delete recording' }).click()
  await row(dialog, interrupted.id).waitFor(cssState)
  assert.equal(
    (await api(origin, '/api/runs/' + interrupted.id, { status: 404 })).error.code,
    'run_not_found',
  )
  await closeArchive(page)

  evidence.push('abort-export-delete')
  // Drop only the child process over its disposable DB. Never target a preexisting server.
  await chooseRate(page, 'Next run speed', 1)
  const recovery = await launchLibrary(page, 'nominal-patrol')
  await matching(page, '[data-testid="status-pill"]', /^Running$/).waitFor()
  await waitForValue(async () => (await seconds(page)) >= 2, 'Recovery run did not publish frames')
  await stopServer(server, 'SIGKILL')
  await matching(page, '[aria-label="Simulation connection"]', /Offline|Reconnecting/).waitFor()
  const restarted = await settings.restart(server.port)
  assert.equal(restarted.origin, origin)
  await matching(page, '[aria-label="Simulation connection"]', /^Live$/).waitFor()
  await matching(page, '[data-testid="status-pill"]', /^Ready$/).waitFor()
  const recovered = await finish(origin, recovery.id, 'aborted')
  assert(
    recovered.events.some(
      (event) => event.type === 'RUN_ABORTED' && event.data.reason === 'server_restart',
    ),
    'Missing restart reason',
  )
  for (const id of retained) assert.equal((await finish(origin, id)).id, id)
  await selectArchive(page, recovery.id)
  assert.match(await row(archive(page), recovery.id).innerText(), /aborted/i)
  await closeArchive(page)
  assert.deepEqual(b.errors, [])
  assert.deepEqual(b.foreign, [])
  evidence.push('restart-recovery')
}

async function resilienceOnly(browser, server, settings) {
  const { origin } = server
  const { run } = await api(origin, '/api/sim/start', {
    body: { scenarioId: 'nominal-patrol', speed: 4 },
  })
  await finish(origin, run.id)
  const b = await pageFor(browser, origin, viewports[1])
  try {
    await verifyResilience(b, server, settings, [run.id])
  } finally {
    await b.context.close()
  }
}

async function matrix(browser, server, settings) {
  const origin = server.origin
  const catalog = await api(origin, '/api/scenarios')
  assert.equal(catalog.length, 6)
  const selected = catalog.filter(
    ({ id }) => !settings['matrix-scenario'] || id === settings['matrix-scenario'],
  )
  const dimensions = viewports.filter(
    (viewport) => !settings['matrix-viewport'] || size(viewport) === settings['matrix-viewport'],
  )
  assert(selected.length && dimensions.length, 'Choose a real scenario and a matrix viewport')
  const recorded = new Map()
  // Seed actual completed recordings once and then run the public UI for every case.
  for (const scenario of selected) {
    const { run } = await api(origin, '/api/sim/start', {
      body: { scenarioId: scenario.id, speed: 4 },
    })
    recorded.set(scenario.id, await finish(origin, run.id))
  }
  for (const viewport of dimensions) {
    const b = await pageFor(browser, origin, viewport)
    try {
      for (const scenario of selected) {
        for (const rate of speeds) {
          for (const mode of ['live', 'replay']) {
            const trial = [browserName[settings.browser], size(viewport), scenario.id, mode, rate]
            try {
              const { page } = b
              await viewportCheck(page, viewport)
              if (mode === 'live') {
                await chooseRate(page, 'Next run speed', rate)
                const run = await launchLibrary(page, scenario.id)
                assert.equal(run.speed, rate)
                await matching(page, '[data-testid="status-pill"]', /^Running$/).waitFor()
                await waitForValue(async () => (await seconds(page)) >= 0.1, 'Live did not start')
                await page.getByTestId('btn-stop').click()
                await finish(origin, run.id, 'aborted')
              } else {
                await openReplay(page, recorded.get(scenario.id).id)
                await pause(page).click()
                await chooseRate(page, 'Playback speed', rate)
                await playhead(page).press('Home')
                await page.getByRole('button', { name: 'Play', exact: true }).click()
                await waitForValue(async () => (await seconds(page)) >= 0.1, 'Replay did not start')
                await back(page).click()
              }
              settings.report.matrix.push([...trial, 'pass'])
            } catch (error) {
              settings.report.matrix.push([...trial, 'fail', error.message.split('\n')[0]])
              failures.push(trial.join(' / ') + ' failed')
              // Do not contaminate subsequent cases with an active run or an open modal.
              if ((await api(origin, '/api/health')).engineRunning)
                await api(origin, '/api/sim/stop', { body: {} })
              await b.page.reload()
            }
            const result = settings.report.matrix.at(-1)
            console.log(result.slice(0, 6).join(' / '))
            if (settings.reportPath)
              await writeFile(settings.reportPath, JSON.stringify(settings.report, null, 2) + '\n')
          }
        }
      }
      assert.deepEqual(b.errors, [])
      assert.deepEqual(b.foreign, [])
    } finally {
      await b.context.close()
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      browser: { type: 'string', default: 'chromium' },
      executable: { type: 'string' },
      matrix: { type: 'boolean' },
      'matrix-scenario': { type: 'string' },
      'matrix-viewport': { type: 'string' },
      'resilience-only': { type: 'boolean' },
      performance: { type: 'boolean' },
      memory: { type: 'boolean' },
      screenshots: { type: 'string' },
      report: { type: 'string' },
    },
  })
  assert(browserName[values.browser], 'Choose chromium, chrome, edge, or firefox')
  assert(
    !(values.matrix && (values.performance || values.memory || values.screenshots)),
    'Run smoke/performance separately from the matrix',
  )
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'wayfarer-e2e-'))
  const report = {
    revision: process.env.WAYFARER_QA_REVISION || 'unlabelled local build',
    browser: browserName[values.browser],
    platform: os.platform(),
    date: new Date().toISOString(),
    matrix: [],
  }
  let browser
  let server
  const restart = async (port) => (server = await startServer(scratch, port))
  try {
    await restart()
    const type = values.browser === 'firefox' ? 'firefox' : 'chromium'
    const launch = () =>
      playwright[type].launch({
        headless: true,
        executablePath: values.executable,
        channel: values.executable
          ? undefined
          : { chromium: 'chromium', chrome: 'chrome', edge: 'msedge' }[values.browser],
        args:
          type !== 'chromium'
            ? []
            : values.browser === 'chromium'
              ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
              : ['--enable-webgl', '--ignore-gpu-blocklist'],
      })
    browser = await launch()
    report.browserVersion = browser.version()
    if (values.screenshots) await mkdir(values.screenshots, { recursive: true })
    const settings = { ...values, reportPath: values.report, report, restart }
    assert(!(values.matrix && values['resilience-only']), 'Choose the matrix or focused recovery')
    await baseline(browser, server, settings)
    // Isolate software WebGL from the geometry contexts before exercising a real run.
    if (values.browser === 'chromium') {
      await browser.close()
      browser = await launch()
    }
    if (values.matrix) await matrix(browser, server, settings)
    else if (values['resilience-only']) await resilienceOnly(browser, server, settings)
    else await flow(browser, server, settings)
    assert.deepEqual(failures, [])
    report.result = 'pass'
  } catch (error) {
    report.result = 'fail'
    report.error = error.message
    throw error
  } finally {
    try {
      if (browser) await browser.close()
      if (server) await stopServer(server)
    } finally {
      const rendered = JSON.stringify(report, null, 2) + '\n'
      process.stdout.write(rendered)
      if (values.report) await writeFile(values.report, rendered)
      for (const name of await readdir(scratch)) {
        assert(
          /^qa\.sqlite(?:-shm|-wal)?$/.test(name),
          'Unrecognized QA-owned scratch entry: ' + name,
        )
        await unlink(path.join(scratch, name))
      }
      await rmdir(scratch)
    }
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
