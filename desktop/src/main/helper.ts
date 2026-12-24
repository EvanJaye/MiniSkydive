import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'

export interface HelperEventMessage {
  v: 1
  kind: 'event'
  seq: number
  session?: string
  name: string
  data: Record<string, unknown>
  /** Main-side process generation (not on the wire). */
  generation?: number
}

export interface HelperResponseMessage {
  v: 1
  kind: 'response'
  id: string
  ok: boolean
  data?: Record<string, unknown>
  error?: { code: string; message: string; retryable: boolean }
}

export class HelperRequestError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(code: string, message: string, retryable: boolean) {
    super(message)
    this.name = 'HelperRequestError'
    this.code = code
    this.retryable = retryable
  }
}

interface PendingRequest {
  name: string
  generation: number
  resolve: (data: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const MAX_LINE_BYTES = 256 * 1024
const MAX_REJECTED_IDS = 1024
export const DEFAULT_REQUEST_TIMEOUT_MS = 5000
export const SESSION_OPEN_TIMEOUT_MS = 15000

/**
 * Main-side control-v1 client for the Swift helper.
 *
 * Lifecycle rules:
 * - every `start()` bumps a process generation; responses/events from older
 *   generations are ignored;
 * - `seq` must be strictly monotonic per process (duplicates and late events
 *   are dropped, gaps are reported);
 * - the default request timeout is 5 s, `session.open` gets 15 s;
 * - when the pipe exits every pending request is rejected, and nothing is
 *   replayed automatically (callers must explicitly re-open a session).
 */
export class HelperBridge extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null
  private readonly pending = new Map<string, PendingRequest>()
  private readonly rejectedIds = new Set<string>()
  private requestSeq = 0
  private stdoutBuffer = ''
  private generation = 0
  private lastSeq = 0

  get running(): boolean {
    return this.child !== null
  }

  get pid(): number | null {
    return this.child?.pid ?? null
  }

  get currentGeneration(): number {
    return this.generation
  }

  start(helperPath: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env): void {
    if (this.child) throw new Error('helper already running')
    this.generation += 1
    this.lastSeq = 0
    this.stdoutBuffer = ''
    this.rejectedIds.clear()
    const child = spawn(helperPath, args, { stdio: ['pipe', 'pipe', 'pipe'], env })
    this.child = child

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.handleStdout(chunk, this.generation))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => this.emit('log', chunk))
    child.stdin.on('error', (error: Error) => {
      this.emit('log', `helper stdin error: ${error.message}\n`)
    })

    child.on('error', (error: Error) => {
      if (this.child === child) {
        this.child = null
        this.rejectAll(
          new HelperRequestError('not_ready', `helper spawn failed: ${error.message}`, true),
        )
      }
      this.emit('helper-error', error)
    })
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.child === child) this.child = null
      this.rejectedIds.clear()
      this.rejectAll(
        new HelperRequestError(
          'not_ready',
          `helper exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
          true,
        ),
      )
      this.emit('exit', { code, signal, generation: this.generation })
    })
  }

  private handleStdout(chunk: string, chunkGeneration: number): void {
    if (chunkGeneration !== this.generation) return
    this.stdoutBuffer += chunk
    for (;;) {
      const newline = this.stdoutBuffer.indexOf('\n')
      if (newline < 0) break
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, '')
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      this.handleLine(line, chunkGeneration)
    }
    if (Buffer.byteLength(this.stdoutBuffer, 'utf8') > MAX_LINE_BYTES) {
      this.emit('protocol-error', 'line_too_long')
      this.stdoutBuffer = ''
    }
  }

  private handleLine(line: string, lineGeneration: number): void {
    if (line.trim() === '') return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      this.emit('protocol-error', 'invalid_json')
      return
    }
    if (typeof message !== 'object' || message === null) {
      this.emit('protocol-error', 'invalid_envelope')
      return
    }
    const record = message as Record<string, unknown>
    if (record.v !== 1) {
      this.emit('protocol-error', 'unsupported_version')
      return
    }
    if (record.kind === 'response') {
      const id = record.id
      if (typeof id !== 'string') return
      if (this.rejectedIds.has(id)) return // response to a timed-out/rejected request
      const pending = this.pending.get(id)
      if (!pending || pending.generation !== lineGeneration) return
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (record.ok === true) {
        pending.resolve((record.data as Record<string, unknown> | undefined) ?? {})
      } else {
        const error = record.error as
          | { code?: unknown; message?: unknown; retryable?: unknown }
          | undefined
        pending.reject(
          new HelperRequestError(
            typeof error?.code === 'string' ? error.code : 'protocol_error',
            typeof error?.message === 'string' ? error.message : 'helper request failed',
            error?.retryable === true,
          ),
        )
      }
    } else if (record.kind === 'event') {
      if (typeof record.name !== 'string' || typeof record.seq !== 'number') return
      const seq = record.seq
      if (!Number.isInteger(seq) || seq <= 0) {
        this.emit('protocol-error', 'invalid_seq')
        return
      }
      if (seq <= this.lastSeq) {
        this.emit('protocol-error', 'stale_or_duplicate_seq')
        return
      }
      if (seq !== this.lastSeq + 1) {
        this.emit('sequence-gap', { expected: this.lastSeq + 1, got: seq })
      }
      this.lastSeq = seq
      this.emit('event', { ...(record as unknown as HelperEventMessage), generation: lineGeneration })
    }
  }

  request(
    name: string,
    data: Record<string, unknown> = {},
    timeoutMs = name === 'session.open' ? SESSION_OPEN_TIMEOUT_MS : DEFAULT_REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const child = this.child
    if (!child || child.stdin.destroyed) {
      return Promise.reject(new HelperRequestError('not_ready', 'helper not running', true))
    }
    const id = `m-${++this.requestSeq}`
    const generation = this.generation
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        if (this.rejectedIds.size >= MAX_REJECTED_IDS) {
          const oldest = this.rejectedIds.values().next().value
          if (oldest !== undefined) this.rejectedIds.delete(oldest)
        }
        this.rejectedIds.add(id) // late response is discarded, never replayed
        reject(new HelperRequestError('timeout', `helper request timeout: ${name}`, true))
      }, timeoutMs)
      this.pending.set(id, { name, generation, resolve, reject, timer })
      const message = { v: 1, kind: 'request', id, name, data }
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`)
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(
          new HelperRequestError(
            'not_ready',
            `helper stdin write failed: ${error instanceof Error ? error.message : String(error)}`,
            true,
          ),
        )
      }
    })
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  /** Graceful shutdown; falls back to SIGKILL after the timeout. */
  async shutdown(timeoutMs = 2000): Promise<void> {
    const child = this.child
    if (!child) return
    try {
      await this.request('shutdown', {}, timeoutMs)
    } catch {
      // Fall through to wait/kill.
    }
    if (this.child === child) {
      await this.waitForExit(timeoutMs)
      if (this.child === child) {
        try {
          child.kill('SIGKILL')
        } catch {
          // already gone
        }
        await this.waitForExit(1000)
      }
    }
  }

  private waitForExit(timeoutMs: number): Promise<void> {
    if (!this.child) return Promise.resolve()
    return new Promise((resolve) => {
      const onExit = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.off('exit', onExit)
        resolve()
      }, timeoutMs)
      this.once('exit', onExit)
    })
  }
}

export interface HelperLaunchSpec {
  command: string
  args: string[]
}

/**
 * T10: Windows reuses the same control-v1 client with a Python helper instead
 * of the signed Swift executable. Darwin keeps spawning the bundled binary.
 */
export function helperLaunchSpec(
  platform: NodeJS.Platform,
  options: {
    darwinHelperPath: string
    windowsHelperPath: string
    linuxHelperPath?: string
    pythonPath?: string
  },
): HelperLaunchSpec {
  if (platform === 'win32') {
    return {
      command: options.pythonPath ?? 'python',
      args: [options.windowsHelperPath],
    }
  }
  if (platform === 'linux') {
    return {
      command: options.pythonPath ?? 'python3',
      args: [options.linuxHelperPath ?? 'linux/helper.py'],
    }
  }
  return { command: options.darwinHelperPath, args: [] }
}
