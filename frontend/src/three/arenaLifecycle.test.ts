import { afterEach, expect, it, vi } from 'vitest'
import type { WebGLRenderer } from 'three'

import { TwinStage } from './TwinStage'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('draws only at a visible nonzero size and cleans up each mount', () => {
  let width = 0,
    hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const raf = vi.fn(() => 31),
    cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', raf)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const host = document.createElement('div')
  Object.defineProperties(host, {
    clientWidth: { get: () => width },
    clientHeight: { get: () => 480 },
  })
  const renderer = {
    domElement: document.createElement('canvas'),
    shadowMap: {},
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  }
  const stage = new TwinStage(host, renderer as unknown as WebGLRenderer)
  expect(raf).not.toHaveBeenCalled()
  width = 800
  window.dispatchEvent(new Event('resize'))
  expect(renderer.setSize).toHaveBeenCalledWith(800, 480, false)
  expect(raf).toHaveBeenCalledTimes(1)
  hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  expect(cancel).toHaveBeenCalledWith(31)
  hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  expect(raf).toHaveBeenCalledTimes(2)
  width = 0
  window.dispatchEvent(new Event('resize'))
  expect(cancel).toHaveBeenCalledTimes(2)
  stage.dispose()
  stage.dispose()
  expect(renderer.dispose).toHaveBeenCalledOnce()
  expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
  expect(host.childElementCount).toBe(0)
  width = 800
  window.dispatchEvent(new Event('resize'))
  expect(raf).toHaveBeenCalledTimes(2)
})
