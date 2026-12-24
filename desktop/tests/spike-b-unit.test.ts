import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSpikeArgs } from '../src/main/spikeArgs.ts'
import {
  clampCompanionBounds,
  clampCompanionOrigin,
  defaultCompanionOrigin,
  hostingVisibleFrame,
  type Rect,
} from '../src/main/spikeGeometry.ts'

test('desktop preview uses Electron unless a host is explicitly selected', () => {
  assert.equal(parseSpikeArgs([], 'electron').companion, 'electron')
  assert.equal(parseSpikeArgs(['--companion=none'], 'electron').companion, 'none')
  assert.equal(parseSpikeArgs(['--companion=swift'], 'electron').companion, 'swift')
})

test('parseSpikeArgs defaults to no companion and parses --companion', () => {
  assert.deepEqual(parseSpikeArgs(['electron', 'out/main/index.js']), {
    companion: 'none',
    destroyWorkbenchAfterMs: null,
  })
  assert.deepEqual(parseSpikeArgs(['--companion=swift']), {
    companion: 'swift',
    destroyWorkbenchAfterMs: null,
  })
  assert.deepEqual(parseSpikeArgs(['x', '--companion=electron']), {
    companion: 'electron',
    destroyWorkbenchAfterMs: null,
  })
  assert.throws(() => parseSpikeArgs(['--companion=bogus']), /Invalid --companion/)
})

test('parseSpikeArgs parses the D-group workbench destroy delay', () => {
  assert.deepEqual(parseSpikeArgs(['--companion=swift', '--destroy-workbench-after-ms=1500']), {
    companion: 'swift',
    destroyWorkbenchAfterMs: 1500,
  })
  assert.throws(
    () => parseSpikeArgs(['--destroy-workbench-after-ms=soon']),
    /Invalid --destroy-workbench-after-ms/,
  )
})

test('default companion origin is bottom-centred', () => {
  const visible = { x: 0, y: 0, width: 1440, height: 900 }
  const size = { width: 560, height: 76 }
  assert.deepEqual(defaultCompanionOrigin(size, visible), { x: 440, y: 806 })
})

test('clampCompanionOrigin keeps a window inside the visible frame', () => {
  const visible = { x: 0, y: 0, width: 1440, height: 900 }
  const size = { width: 560, height: 76 }
  assert.deepEqual(clampCompanionOrigin({ x: -100, y: 5000 }, size, visible), {
    x: 0,
    y: 824,
  })
  assert.deepEqual(clampCompanionOrigin({ x: 500, y: 200 }, size, visible), { x: 500, y: 200 })
})

test('hostingVisibleFrame picks the biggest overlap, then the nearest screen', () => {
  const left: Rect = { x: -1920, y: 0, width: 1920, height: 1080 }
  const main: Rect = { x: 0, y: 0, width: 1440, height: 900 }
  const frames = [main, left]
  assert.equal(hostingVisibleFrame({ x: 100, y: 100, width: 560, height: 76 }, frames), main)
  assert.equal(hostingVisibleFrame({ x: -800, y: 100, width: 560, height: 76 }, frames), left)
  // fully off-screen to the left: nearest is the left display
  assert.equal(hostingVisibleFrame({ x: -3000, y: 100, width: 560, height: 76 }, frames), left)
  // partially across the seam: bigger overlap wins
  assert.equal(hostingVisibleFrame({ x: -100, y: 100, width: 560, height: 76 }, frames), main)
  assert.equal(hostingVisibleFrame({ x: 0, y: 0, width: 1, height: 1 }, []), null)
})

test('cross-screen drag stays put inside a display and clamps when outside', () => {
  const left: Rect = { x: -1920, y: 0, width: 1920, height: 1080 }
  const main: Rect = { x: 0, y: 0, width: 1440, height: 900 }
  const displays = [main, left]
  // fully on the second screen: no correction needed
  assert.equal(clampCompanionBounds({ x: -1000, y: 300, width: 560, height: 76 }, displays), null)
  // hanging off the left edge of the second screen: clamp to its origin
  assert.deepEqual(
    clampCompanionBounds({ x: -1950, y: 300, width: 560, height: 76 }, displays),
    { x: -1920, y: 300 },
  )
  // far off-screen: clamp to the nearest display
  assert.deepEqual(
    clampCompanionBounds({ x: -3000, y: 100, width: 560, height: 76 }, displays),
    { x: -1920, y: 100 },
  )
})
