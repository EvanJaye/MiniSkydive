import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { HelperSession } from './support/helper-session.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const helperPath =
  process.env.MINISKYDIVE_HELPER_PATH ??
  path.join(repoRoot, 'app/.build/debug/MiniSkydiveHelper')

test('helper speaks control-v1 ready / permissions.get / shutdown', async () => {
  const session = HelperSession.spawn(helperPath)
  const ready = await session.waitFor(
    (message) => message.kind === 'event' && message.name === 'ready',
    5000,
    'ready event',
  )
  assert.equal(ready.v, 1)
  assert.equal(ready.seq, 1)
  assert.equal(ready.data.platform, 'macos')
  assert.equal(ready.data.helperPid, session.child.pid)
  assert.ok(Array.isArray(ready.data.capabilities))
  assert.equal(ready.data.companionHost, 'none')

  session.request('m-1', 'permissions.get', {})
  const response = await session.waitFor(
    (message) => message.kind === 'response' && message.id === 'm-1',
    5000,
    'permissions.get response',
  )
  assert.equal(response.ok, true)
  for (const kind of ['screen', 'mic', 'accessibility']) {
    assert.ok(
      ['granted', 'denied', 'restricted', 'not_determined', 'unknown'].includes(
        response.data.permissions[kind],
      ),
      `unexpected ${kind} status: ${response.data.permissions[kind]}`,
    )
  }

  session.request('m-2', 'permissions.get', { kind: 'mic' })
  const single = await session.waitFor(
    (message) => message.kind === 'response' && message.id === 'm-2',
    5000,
    'permissions.get(kind) response',
  )
  assert.equal(single.ok, true)
  assert.equal(single.data.kind, 'mic')
  assert.equal(single.data.status, response.data.permissions.mic)

  const { response: shutdownResponse, exit } = await session.shutdown('m-3')
  assert.equal(shutdownResponse.ok, true)
  assert.equal(exit.code, 0)
  assert.deepEqual(session.protocolErrors, [])
  assert.match(session.stderr, /MiniSkydiveHelper/)
})

test('helper rejects invalid requests without touching OS permission prompts', async () => {
  const session = HelperSession.spawn(helperPath)
  await session.waitFor((message) => message.kind === 'event' && message.name === 'ready')

  session.request('m-1', 'permissions.request', { kind: 'camera' })
  const invalidKind = await session.waitFor(
    (message) => message.kind === 'response' && message.id === 'm-1',
  )
  assert.equal(invalidKind.ok, false)
  assert.equal(invalidKind.error.code, 'invalid_params')

  session.request('m-2', 'text.submit', { text: 'nope' })
  const unsupported = await session.waitFor(
    (message) => message.kind === 'response' && message.id === 'm-2',
  )
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.error.code, 'session_not_open')

  session.request('m-3', 'permissions.get', { kind: 'bogus' })
  const badGet = await session.waitFor(
    (message) => message.kind === 'response' && message.id === 'm-3',
  )
  assert.equal(badGet.ok, false)
  assert.equal(badGet.error.code, 'invalid_params')

  const { exit } = await session.shutdown('m-4')
  assert.equal(exit.code, 0)
})
