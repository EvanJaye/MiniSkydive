import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { backendEnvironment, parsePort, resolvePreviewPaths } from '../src/main/config.ts'
import { CredentialStore } from '../src/main/credentials.ts'
import { BackendSupervisor, resolveBackendPlan } from '../src/main/backend.ts'
import {
  isTrustedSenderFrame,
  validateCredentialPatch,
  validateSettingsPatch,
  validateSubmitText,
  requireTrustedSender,
} from '../src/main/ipc.ts'
import { HelperBridge, HelperRequestError } from '../src/main/helper.ts'

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

test('config: preview paths are isolated and explicit', () => {
  const paths = resolvePreviewPaths({ SKYDIVE_DESKTOP_PORT: '9911' }, '/home/test')
  assert.ok(paths.supportDir.includes('MiniSkydive Preview'))
  assert.ok(!paths.supportDir.includes('Skydive-Agent'))
  assert.equal(paths.port, 9911)
  assert.equal(parsePort('0'), 8791)
  assert.equal(parsePort('abc'), 8791)
  assert.equal(parsePort('70000'), 8791)
  const env = backendEnvironment(paths, { FOO: 'bar' })
  assert.equal(env.SKYDIVE_SUPPORT_DIR, paths.supportDir)
  assert.equal(env.SKYDIVE_LOG_DIR, paths.logDir)
  assert.equal(env.FOO, 'bar')
})

test('credentials: atomic write, private permissions, masked summary, legacy import read-only', () => {
  const dir = tempDir('ms-cred-')
  const store = new CredentialStore(path.join(dir, 'support', 'credentials.json'))
  store.write({ llmToken: 'sk-test-llm', asrToken: 'sk-test-asr' })
  assert.equal(statSync(store.filePath).mode & 0o777, 0o600)
  assert.equal(statSync(path.dirname(store.filePath)).mode & 0o777, 0o700)
  assert.deepEqual(store.summary(), { hasLLMToken: true, hasASRToken: true })
  assert.doesNotMatch(JSON.stringify(store.summary()), /sk-test/)
  assert.equal(store.read().llmToken, 'sk-test-llm')
  assert.equal(store.verifyPermissions().ok, true)

  store.update({ asrToken: '' })
  assert.deepEqual(store.summary(), { hasLLMToken: true, hasASRToken: false })

  // Legacy import reads the old map, does not change it, and is opt-in.
  const legacy = path.join(dir, 'legacy-credentials.json')
  writeFileSync(legacy, JSON.stringify({ vision_llm_api_key: 'legacy-llm', remote_asr_api_key: 'legacy-asr' }))
  const legacyBefore = readFileSync(legacy, 'utf8')
  const imported = store.importLegacy(legacy)
  assert.equal(imported.imported, true)
  assert.equal(readFileSync(legacy, 'utf8'), legacyBefore)
  assert.equal(store.read().llmToken, 'legacy-llm')
  assert.equal(store.read().asrToken, 'legacy-asr')

  store.clear()
  assert.deepEqual(store.summary(), { hasLLMToken: false, hasASRToken: false })
})

test('backend plan resolution follows embedded > install record > repo walk-up', () => {
  const existsSet = (paths: string[]) => (p: string) => paths.includes(p)
  const embedded = resolveBackendPlan({
    bundlePath: '/app/MiniSkydive.app',
    supportDir: '/support',
    fileExists: existsSet([
      '/app/MiniSkydive.app/Contents/Resources/backend/config.toml',
      '/app/MiniSkydive.app/Contents/Resources/backend/python/bin/python3',
    ]),
  })
  assert.equal(embedded?.source, 'embedded')
  assert.equal(embedded?.pythonExecutable, '/app/MiniSkydive.app/Contents/Resources/backend/python/bin/python3')

  const record = resolveBackendPlan({
    bundlePath: '/nowhere/MiniSkydive.app',
    supportDir: '/support',
    installRecord: { python: '/repo/.venv/bin/python', root: '/repo' },
    fileExists: existsSet(['/repo/.venv/bin/python', '/repo/config.toml']),
  })
  assert.equal(record?.source, 'install-record')
  assert.equal(record?.workingDirectory, '/repo')

  const repo = resolveBackendPlan({
    bundlePath: '/repo/app/build/MiniSkydive.app',
    supportDir: '/support',
    fileExists: existsSet(['/repo/.venv/bin/python', '/repo/config.toml']),
  })
  assert.equal(repo?.source, 'repo')
  assert.equal(repo?.configPath, '/repo/config.toml')

  const none = resolveBackendPlan({ bundlePath: '/tmp/x.app', supportDir: '/s', fileExists: () => false })
  assert.equal(none, null)
})

test('backend supervisor refuses to adopt a foreign listener on the port', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  try {
    const supervisor = new BackendSupervisor()
    await assert.rejects(
      () =>
        supervisor.start({
          plan: {
            source: 'repo',
            pythonExecutable: '/nonexistent/python',
            workingDirectory: '/tmp',
            configPath: '/tmp/none.toml',
            bootstrapScript: null,
          },
          host: '127.0.0.1',
          port,
          env: process.env,
          logFilePath: path.join(tempDir('ms-backend-'), 'backend.log'),
          healthTimeoutMs: 500,
        }),
      /backend_port_in_use/,
    )
    assert.equal(supervisor.ownedPid, null)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('ipc: sender frame, role and whitelist validation', () => {
  const root = tempDir('ms-renderer-')
  const inside = path.join(root, 'index.html')
  writeFileSync(inside, '<html></html>')
  assert.equal(isTrustedSenderFrame(pathToFileURL(inside).toString(), root), true)
  assert.equal(isTrustedSenderFrame(pathToFileURL('/etc/passwd').toString(), root), false)
  assert.equal(isTrustedSenderFrame('https://example.com/index.html', root), false)
  assert.equal(isTrustedSenderFrame(undefined, root), false)
  assert.doesNotThrow(() => requireTrustedSender(pathToFileURL(inside).toString(), root, 'settings', ['settings']))
  assert.throws(
    () => requireTrustedSender(pathToFileURL(inside).toString(), root, 'workbench', ['settings']),
    /role_not_allowed/,
  )

  assert.deepEqual(validateSettingsPatch({ language: 'zh-Hans', driveMode: false }), {
    language: 'zh-Hans',
    driveMode: false,
  })
  assert.throws(() => validateSettingsPatch({ language: 'zh-Hans', evil: true }), /unknown_field/)
  assert.throws(() => validateSettingsPatch({ driveMode: 'yes' }), /invalid_field/)
  assert.deepEqual(validateCredentialPatch({ llmToken: 'x' }), { llmToken: 'x' })
  assert.throws(() => validateCredentialPatch({ llmToken: 'x', other: 'y' }), /unknown_field/)
  assert.equal(validateSubmitText('  hello  '), 'hello')
  assert.throws(() => validateSubmitText('   '), /empty_text/)
  assert.throws(() => validateSubmitText(123), /invalid_params/)
})

const fakeHelperScript = `
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
    if (msg.name === 'echo') {
      write({ v: 1, kind: 'response', id: msg.id, ok: true, data: { echo: msg.data.value } })
    } else if (msg.name === 'seq-test') {
      write({ v: 1, kind: 'event', seq: 2, name: 'phase.changed', data: { n: 2 } })
      write({ v: 1, kind: 'event', seq: 2, name: 'phase.changed', data: { n: 'duplicate' } })
      write({ v: 1, kind: 'event', seq: 4, name: 'phase.changed', data: { n: 4 } })
      write({ v: 1, kind: 'response', id: msg.id, ok: true, data: {} })
    } else if (msg.name === 'die') {
      process.exit(3)
    }
    // 'silent' provokes a timeout
  }
})
process.stdout.write(JSON.stringify({ v: 1, kind: 'event', seq: 1, name: 'ready', data: {} }) + '\\n')
`

test('helper bridge: timeouts, seq filtering, exit rejection and new generation', async () => {
  const dir = tempDir('ms-helper-')
  const script = path.join(dir, 'fake-helper.mjs')
  writeFileSync(script, fakeHelperScript)

  const bridge = new HelperBridge()
  const events: any[] = []
  const protocolErrors: string[] = []
  const gaps: any[] = []
  bridge.on('event', (message) => events.push(message))
  bridge.on('protocol-error', (reason) => protocolErrors.push(reason))
  bridge.on('sequence-gap', (gap) => gaps.push(gap))
  bridge.start(process.execPath, [script])
  try {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no ready event')), 2000)
    bridge.on('event', (message) => {
      if (message.name === 'ready') {
        clearTimeout(timer)
        resolve()
      }
    })
  })

  assert.equal(await bridge.request('echo', { value: 7 }).then((d) => d.echo), 7)

  const timedOut = await bridge.request('silent', {}, 50).catch((error) => error)
  assert.ok(timedOut instanceof HelperRequestError)
  assert.equal(timedOut.code, 'timeout')
  assert.equal(timedOut.retryable, true)

  await bridge.request('seq-test', {})
  assert.ok(protocolErrors.includes('stale_or_duplicate_seq'))
  assert.equal(gaps.length, 1)
  assert.deepEqual(gaps[0], { expected: 3, got: 4 })

  bridge.start.bind // keep reference for clarity
  const exitPromise = new Promise<void>((resolve) => bridge.once('exit', () => resolve()))
  await assert.rejects(
    () => bridge.request('die', {}, 1000),
    (error: unknown) => error instanceof HelperRequestError && error.code === 'not_ready',
  )
  await exitPromise

  // New generation resets seq tracking: ready seq=1 is accepted again.
  bridge.start(process.execPath, [script])
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no second ready')), 2000)
    bridge.on('event', (message) => {
      if (message.name === 'ready') {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  assert.equal((await bridge.request('echo', { value: 'again' })).echo, 'again')
  await bridge.shutdown(1000)
  assert.equal(bridge.running, false)
  } finally {
    if (bridge.running) await bridge.shutdown(1000).catch(() => {})
  }
})

test('dev IPC trusts only the configured loopback page and its hash routes', () => {
  const dev = new URL('http://localhost:5173/')
  assert.equal(isTrustedSenderFrame(dev.href + '#companion', dev), true)
  for (const url of ['http://localhost:5174/', 'http://localhost:5173/other', 'https://example.org/']) {
    assert.equal(isTrustedSenderFrame(url, dev), false)
  }
  assert.equal(isTrustedSenderFrame(dev.href, '/app/renderer'), false)
  assert.equal(isTrustedSenderFrame('https://example.org/', new URL('https://example.org/')), false)
})

test('workspace preview uses bundled Python with the checkout configuration', () => {
  const bundlePath = '/repo/desktop/dist-ui/MiniSkydive Preview.app'
  const files = new Set([
    bundlePath + '/Contents/Resources/backend/config.toml',
    bundlePath + '/Contents/Resources/backend/python/bin/python3',
    '/repo/config.toml', '/repo/desktop/src/main/index.ts', '/repo/src/skydive_agent/cli.py',
  ])
  const plan = resolveBackendPlan({ bundlePath, supportDir: '/preview', fileExists: p => files.has(p) })
  assert.equal(plan?.source, 'embedded')
  assert.equal(plan?.configPath, '/repo/config.toml')
  assert.equal(plan?.workingDirectory, '/preview')
})
