import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildProcessTree,
  classifyRole,
  parseFootprintBytes,
  parsePsOutput,
  summarize,
} from '../scripts/bench-spike-c.mjs'

test('summarize returns mean/median/p95 for samples', () => {
  const s = summarize([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.equal(s.n, 10)
  assert.equal(s.mean, 5.5)
  assert.equal(s.median, 5.5)
  assert.equal(s.p95, 10)
  assert.equal(summarize([]).mean, null)
})

test('parsePsOutput handles comm paths with spaces', () => {
  const rows = parsePsOutput(
    '  100     1  20480   1.5 /Applications/MiniSkydive Spike A.app/Contents/MacOS/MiniSkydiveSpike\n' +
      '  101   100   8192   0.2 /Applications/MiniSkydive Spike A.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)\n',
  )
  assert.equal(rows.length, 2)
  assert.equal(rows[1].pid, 101)
  assert.equal(rows[1].ppid, 100)
  assert.equal(rows[1].rssKb, 8192)
  assert.match(rows[1].comm, /\(Renderer\)/)
})

test('buildProcessTree follows children and classifyRole labels Electron helpers', () => {
  const rows = [
    { pid: 100, ppid: 1, rssKb: 20000, cpuPercent: 1, comm: '/x/MiniSkydiveSpike' },
    { pid: 101, ppid: 100, rssKb: 9000, cpuPercent: 0, comm: '/x/Electron Helper (Renderer)' },
    { pid: 102, ppid: 100, rssKb: 8000, cpuPercent: 0, comm: '/x/Electron Helper (GPU)' },
    { pid: 103, ppid: 100, rssKb: 7000, cpuPercent: 0, comm: '/x/Electron Helper (Plugin)' },
    { pid: 104, ppid: 100, rssKb: 5000, cpuPercent: 0, comm: '/x/Helpers/MiniSkydiveHelper' },
    { pid: 105, ppid: 100, rssKb: 30000, cpuPercent: 0, comm: '/x/.venv/bin/python' },
    { pid: 999, ppid: 1, rssKb: 1000, cpuPercent: 0, comm: '/unrelated' },
  ]
  const tree = buildProcessTree(rows, 100)
  assert.deepEqual(
    tree.map((row) => row.pid).sort((a, b) => a - b),
    [100, 101, 102, 103, 104, 105],
  )
  assert.equal(classifyRole(rows[0], 100), 'Main')
  assert.equal(classifyRole(rows[1], 100), 'Renderer')
  assert.equal(classifyRole(rows[2], 100), 'GPU')
  assert.equal(classifyRole(rows[3], 100), 'Utility')
  assert.equal(classifyRole(rows[4], 100), 'Helper')
  assert.equal(classifyRole(rows[5], 100), 'Python')
})

test('parseFootprintBytes converts footprint units', () => {
  assert.equal(
    parseFootprintBytes('bash [123]: 64-bit    Footprint: 1376 KB (16384 bytes per page)'),
    1376 * 1024,
  )
  assert.equal(parseFootprintBytes('x: 64-bit Footprint: 12.5 MB (x)'), 12.5 * 1024 * 1024)
  assert.equal(parseFootprintBytes('no footprint here'), null)
})
