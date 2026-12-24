import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BackendSupervisor, parseManagedReadyLine } from '../src/main/backend.ts'
import { helperLaunchSpec } from '../src/main/helper.ts'

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

test('parseManagedReadyLine accepts only well-formed ready lines', () => {
  assert.deepEqual(parseManagedReadyLine('SKYDIVE_MANAGED_READY {"host":"127.0.0.1","port":43210}'), {
    host: '127.0.0.1',
    port: 43210,
  })
  assert.equal(parseManagedReadyLine('SKYDIVE_MANAGED_READY {"port":0}'), null)
  assert.equal(parseManagedReadyLine('SKYDIVE_MANAGED_READY not-json'), null)
  assert.equal(parseManagedReadyLine('another log line'), null)
})

const fakeBackend = `
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
if (process.env.FAKE_ARGV_FILE) writeFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify(process.argv.slice(2)))
const token = process.env.SKYDIVE_MANAGED_TOKEN || ''
const server = createServer((req, res) => {
  if (req.headers['x-skydive-token'] !== token) {
    res.writeHead(401)
    res.end('{"error":"unauthorized"}')
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end('{"ok":true}')
})
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port
  process.stdout.write('SKYDIVE_MANAGED_READY ' + JSON.stringify({ host: '127.0.0.1', port }) + '\\n')
})
`

test('BackendSupervisor managed mode uses --managed, env token, stdout port and token health', async () => {
  const dir = tempDir('ms-managed-backend-')
  const fakeScript = path.join(dir, 'fake-backend.mjs')
  writeFileSync(fakeScript, fakeBackend)
  const wrapper = path.join(dir, 'fake-python.sh')
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} "$@"\n`,
  )
  chmodSync(wrapper, 0o755)
  const argvFile = path.join(dir, 'argv.json')

  const supervisor = new BackendSupervisor()
  const token = 'test-managed-token-1234567890'
  try {
    await supervisor.start({
      plan: {
        source: 'repo',
        pythonExecutable: wrapper,
        workingDirectory: dir,
        configPath: path.join(dir, 'config.toml'),
        bootstrapScript: null,
      },
      host: '127.0.0.1',
      port: 8799, // ignored in managed mode (must use an OS-assigned port)
      env: { ...process.env, FAKE_ARGV_FILE: argvFile },
      logFilePath: path.join(dir, 'backend.log'),
      healthTimeoutMs: 8000,
      managedToken: token,
    })
    assert.ok(supervisor.port !== null && supervisor.port > 0)
    assert.notEqual(supervisor.port, 8799)
    const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
    assert.ok(argv.includes('--managed'))
    assert.ok(!argv.includes(token), 'token must never be passed in argv')
    assert.ok(argv.includes('0') || argv.includes('--port'))
    assert.equal(argv[argv.indexOf('--port') + 1], '0')

    const noAuth = await fetch(`http://127.0.0.1:${supervisor.port}/health`)
    assert.equal(noAuth.status, 401)
    const auth = await fetch(`http://127.0.0.1:${supervisor.port}/health`, {
      headers: { 'x-skydive-token': token },
    })
    assert.equal(auth.status, 200)

    const log = readFileSync(path.join(dir, 'backend.log'), 'utf8')
    assert.ok(log.includes('SKYDIVE_MANAGED_READY'))
    assert.ok(!log.includes(token), 'token must never be written to the log')
  } finally {
    supervisor.stopOwned()
  }
  assert.equal(supervisor.running, false)
  assert.equal(supervisor.ownedPid, null)
  assert.ok(existsSync(path.join(dir, 'backend.log')))
})


test('helperLaunchSpec uses python + helper.py on win32 and the swift binary elsewhere', () => {
  const win = helperLaunchSpec('win32', {
    darwinHelperPath: '/app/MiniSkydiveHelper',
    windowsHelperPath: 'C:\\app\\windows\\helper.py',
  })
  assert.equal(win.command, 'python')
  assert.deepEqual(win.args, ['C:\\app\\windows\\helper.py'])
  const mac = helperLaunchSpec('darwin', {
    darwinHelperPath: '/app/MiniSkydiveHelper',
    windowsHelperPath: '/app/helper.py',
  })
  assert.equal(mac.command, '/app/MiniSkydiveHelper')
  assert.deepEqual(mac.args, [])
})


test('helperLaunchSpec uses python3 + linux/helper.py on linux', () => {
  const linux = helperLaunchSpec('linux', {
    darwinHelperPath: '/app/MiniSkydiveHelper',
    windowsHelperPath: '/app/windows/helper.py',
    linuxHelperPath: '/app/linux/helper.py',
  })
  assert.equal(linux.command, 'python3')
  assert.deepEqual(linux.args, ['/app/linux/helper.py'])
})

test('failed Python spawn leaves supervisor ready to retry', async () => {
  const dir = tempDir('ms-missing-python-')
  const supervisor = new BackendSupervisor()
  supervisor.on('error', () => {})
  await assert.rejects(supervisor.start({
    plan: {
      source: 'repo', pythonExecutable: path.join(dir, 'missing'), workingDirectory: dir,
      configPath: path.join(dir, 'config.toml'), bootstrapScript: null,
    },
    env: {}, host: '127.0.0.1', port: 0, managedToken: 'test-local-only',
    logFilePath: path.join(dir, 'log'), healthTimeoutMs: 2000,
  }), /backend_exited_during_startup/)
  assert.equal(supervisor.running, false)
  assert.equal(supervisor.port, null)
})
