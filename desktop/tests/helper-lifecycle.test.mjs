import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { HelperSession, processAlive, waitUntilGone } from './support/helper-session.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const helperPath =
  process.env.MINISKYDIVE_HELPER_PATH ??
  path.join(repoRoot, 'app/.build/debug/MiniSkydiveHelper')

test('normal start/shutdown succeeds 20 times with no leftover helper', async () => {
  for (let round = 0; round < 20; round += 1) {
    const session = HelperSession.spawn(helperPath)
    const ready = await session.waitFor(
      (message) => message.kind === 'event' && message.name === 'ready',
      5000,
      `ready event (round ${round + 1})`,
    )
    const helperPid = ready.data.helperPid
    assert.equal(helperPid, session.child.pid)
    const { response, exit } = await session.shutdown(`shutdown-${round}`)
    assert.equal(response.ok, true)
    assert.equal(exit.code, 0)
    assert.equal(await waitUntilGone(helperPid, 2000), true, `helper ${helperPid} still alive`)
  }
})

test('SIGKILL of the Main parent makes the helper exit via stdin EOF', async () => {
  const fakeMainPath = path.join(here, 'fixtures/fake-main.mjs')
  const fakeMain = spawn(process.execPath, [fakeMainPath, helperPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  fakeMain.stderr.setEncoding('utf8')
  fakeMain.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const rl = readline.createInterface({ input: fakeMain.stdout })

  const announcement = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fake main did not report ready: ${stderr}`)), 5000)
    rl.once('line', (line) => {
      clearTimeout(timer)
      resolve(JSON.parse(line))
    })
  })
  assert.equal(announcement.ready, true)
  assert.equal(announcement.mainPid, fakeMain.pid)
  assert.ok(processAlive(announcement.helperPid))

  fakeMain.kill('SIGKILL')
  await new Promise((resolve) => fakeMain.once('exit', resolve))
  rl.close()

  const gone = await waitUntilGone(announcement.helperPid, 5000)
  if (!gone) {
    try {
      process.kill(announcement.helperPid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  assert.equal(gone, true, 'helper survived a SIGKILL of its parent Main process')
})
