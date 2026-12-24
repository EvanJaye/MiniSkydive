import { spawn } from 'node:child_process'
import readline from 'node:readline'

/** Minimal control-v1 client used by the Spike A tests. */
export class HelperSession {
  constructor(child) {
    this.child = child
    this.messages = []
    this.waiters = []
    this.protocolErrors = []
    this.stderr = ''
    this.exit = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    const rl = readline.createInterface({ input: child.stdout })
    rl.on('line', (line) => this.onLine(line))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      this.stderr += chunk
    })
  }

  static spawn(helperPath) {
    const child = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    return new HelperSession(child)
  }

  onLine(line) {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      this.protocolErrors.push(line)
      return
    }
    this.messages.push(message)
    for (const waiter of [...this.waiters]) {
      if (waiter.predicate(message)) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        clearTimeout(waiter.timer)
        waiter.resolve(message)
      }
    }
  }

  waitFor(predicate, timeoutMs = 5000, label = 'helper message') {
    const existing = this.messages.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1)
          reject(
            new Error(
              `timed out waiting for ${label}; got ${JSON.stringify(this.messages).slice(0, 800)}`,
            ),
          )
        }, timeoutMs),
      }
      this.waiters.push(waiter)
    })
  }

  send(message) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  request(id, name, data = {}) {
    this.send({ v: 1, kind: 'request', id, name, data })
  }

  waitForExit(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('helper did not exit in time'))
      }, timeoutMs)
      this.exit.then((value) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
  }

  async shutdown(id = 'shutdown-1') {
    this.request(id, 'shutdown', {})
    const response = await this.waitFor(
      (message) => message.kind === 'response' && message.id === id,
      5000,
      'shutdown response',
    )
    const exit = await this.waitForExit(5000)
    return { response, exit }
  }
}

export function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error && error.code === 'ESRCH') return false
    throw error
  }
}

export async function waitUntilGone(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !processAlive(pid)
}
