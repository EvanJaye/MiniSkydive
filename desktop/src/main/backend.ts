import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, openSync, closeSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { PreviewPaths } from './config'

/**
 * Main-side analogue of Swift's BrainLauncher (three-level discovery):
 *   1. Embedded backend inside `<bundle>/Contents/Resources/backend`
 *   2. Registered install record (`brain.json`) pointing at a repo / venv
 *   3. Walking up from the app bundle (dev checkout: `.venv/bin/python` + config.toml)
 *
 * Pure resolution is injectable so tests never touch the real filesystem.
 */
export interface InstallRecord {
  python: string
  root: string
}

export interface BackendPlan {
  source: 'embedded' | 'install-record' | 'repo'
  pythonExecutable: string
  workingDirectory: string
  configPath: string
  bootstrapScript: string | null
}

export interface ResolveBackendOptions {
  bundlePath: string
  supportDir: string
  installRecord?: InstallRecord | null
  fileExists?: (path: string) => boolean
}

export function resolveBackendPlan(options: ResolveBackendOptions): BackendPlan | null {
  const fileExists = options.fileExists ?? ((p: string) => existsSync(p))
  const joinPath = (...parts: string[]): string => join(...parts)

  // 1. Embedded standalone backend.
  const embedded = joinPath(options.bundlePath, 'Contents', 'Resources', 'backend')
  const embeddedConfig = joinPath(embedded, 'config.toml')
  if (fileExists(embeddedConfig)) {
    const embeddedPython = joinPath(embedded, 'python', 'bin', 'python3')
    const setup = joinPath(embedded, 'setup_runtime.sh')
    if (fileExists(embeddedPython)) {
      // A preview built inside desktop/dist-* can use the checkout's .env.local
      // without distributing credentials in the signed app.
      const root = join(options.bundlePath, '../../..')
      const workspaceConfig = join(root, 'config.toml')
      const inCheckout = fileExists(join(root, 'desktop/src/main/index.ts')) &&
        fileExists(join(root, 'src/skydive_agent/cli.py')) && fileExists(workspaceConfig)
      return {
        source: 'embedded',
        pythonExecutable: embeddedPython,
        workingDirectory: options.supportDir,
        configPath: inCheckout ? workspaceConfig : embeddedConfig,
        bootstrapScript: null,
      }
    }
    const venvPython = joinPath(options.supportDir, 'venv', 'bin', 'python')
    return {
      source: 'embedded',
      pythonExecutable: venvPython,
      workingDirectory: options.supportDir,
      configPath: embeddedConfig,
      bootstrapScript: fileExists(setup) ? setup : null,
    }
  }

  // 2. Registered repo install.
  const record = options.installRecord
  if (record && fileExists(record.python)) {
    const config = joinPath(record.root, 'config.toml')
    if (fileExists(config)) {
      return {
        source: 'install-record',
        pythonExecutable: record.python,
        workingDirectory: record.root,
        configPath: config,
        bootstrapScript: null,
      }
    }
  }

  // 3. Walk up from the bundle path looking for `.venv/bin/python`.
  let cursor = options.bundlePath
  for (let depth = 0; depth < 6; depth += 1) {
    cursor = join(cursor, '..')
    if (cursor === '' || cursor === '/') break
    const python = joinPath(cursor, '.venv', 'bin', 'python')
    const config = joinPath(cursor, 'config.toml')
    if (fileExists(python) && fileExists(config)) {
      return {
        source: 'repo',
        pythonExecutable: python,
        workingDirectory: cursor,
        configPath: config,
        bootstrapScript: null,
      }
    }
  }
  return null
}

export function healthURL(host: string, port: number): string {
  return `http://${host === '::1' ? '[::1]' : host}:${port}/health`
}

export interface BackendStartOptions {
  plan: BackendPlan
  host: string
  port: number
  env: NodeJS.ProcessEnv
  logFilePath: string
  healthTimeoutMs?: number
  /** T7: when set, launch with --managed + env token and learn the OS port. */
  managedToken?: string
}

export const MANAGED_READY_PREFIX = 'SKYDIVE_MANAGED_READY '

export function parseManagedReadyLine(line: string): { host: string; port: number } | null {
  if (!line.startsWith(MANAGED_READY_PREFIX)) return null
  try {
    const parsed = JSON.parse(line.slice(MANAGED_READY_PREFIX.length)) as {
      host?: unknown
      port?: unknown
    }
    if (
      typeof parsed.port !== 'number' ||
      !Number.isInteger(parsed.port) ||
      parsed.port <= 0 ||
      parsed.port > 65535
    ) {
      return null
    }
    return { host: typeof parsed.host === 'string' ? parsed.host : '127.0.0.1', port: parsed.port }
  } catch {
    return null
  }
}

/**
 * Owns only the Python child it spawned. An already-listening port is a
 * conflict: it is never adopted as "our" backend and we never kill it.
 */
export class BackendSupervisor extends EventEmitter {
  private child: ChildProcess | null = null
  private startPromise: Promise<void> | null = null

  get ownedPid(): number | null {
    return this.child?.pid ?? null
  }

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed
  }

  private servingPort: number | null = null

  /** Actual bound port (managed mode learns it from SKYDIVE_MANAGED_READY). */
  get port(): number | null {
    return this.servingPort
  }

  private async probeHealth(
    host: string,
    port: number,
    timeoutMs = 1200,
    token?: string,
  ): Promise<boolean> {
    try {
      const headers: Record<string, string> = token ? { 'x-skydive-token': token } : {}
      const response = await fetch(healthURL(host, port), {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
      return response.ok
    } catch {
      return false
    }
  }

  async start(options: BackendStartOptions): Promise<void> {
    if (this.startPromise) return this.startPromise
    this.startPromise = this.doStart(options).finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private async doStart(options: BackendStartOptions): Promise<void> {
    if (this.running) return
    const { plan, host, port } = options
    const managed = Boolean(options.managedToken)
    this.servingPort = managed ? null : port

    // Refuse to adopt a foreign listener on a fixed port (non-managed mode).
    if (!managed && (await this.probeHealth(host, port, 800))) {
      throw new Error(`backend_port_in_use: ${host}:${port}`)
    }

    mkdirSync(join(options.logFilePath, '..'), { recursive: true })
    const logFd = openSync(options.logFilePath, 'a', 0o600)
    let logClosed = false
    const appendLog = (chunk: Buffer): void => {
      if (logClosed) return
      try {
        writeSync(logFd, chunk)
      } catch {
        // ignore diagnostic loss
      }
    }
    const closeLog = (): void => {
      if (logClosed) return
      logClosed = true
      try {
        closeSync(logFd)
      } catch {
        // already closed
      }
    }
    const args = [
      '-B', '-m', 'skydive_agent.cli', 'serve', '--config', plan.configPath,
      '--host', host, '--port', managed ? '0' : String(port),
    ]
    if (managed) args.push('--managed')
    const env: NodeJS.ProcessEnv = { ...options.env }
    if (options.managedToken) env.SKYDIVE_MANAGED_TOKEN = options.managedToken
    const child = spawn(plan.pythonExecutable, args, {
      cwd: plan.workingDirectory,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.emit('spawned', child.pid ?? null)
    let stdoutBuffer = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      this.emit('log', text)
      if (managed) {
        stdoutBuffer += text
        for (;;) {
          const newline = stdoutBuffer.indexOf('\n')
          if (newline < 0) break
          const line = stdoutBuffer.slice(0, newline).trim()
          stdoutBuffer = stdoutBuffer.slice(newline + 1)
          const ready = parseManagedReadyLine(line)
          if (ready) this.servingPort = ready.port
        }
      }
      appendLog(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      this.emit('log', chunk.toString())
      appendLog(chunk)
    })
    child.on('exit', (code, signal) => {
      closeLog()
      if (this.child === child) {
        this.child = null
        this.servingPort = null
      }
      this.emit('exit', { code, signal })
    })
    child.on('error', (error) => {
      closeLog()
      if (this.child === child && !child.pid) {
        this.child = null
        this.servingPort = null
      }
      this.emit('error', error)
    })
    this.child = child

    const deadline = Date.now() + (options.healthTimeoutMs ?? 35_000)
    while (Date.now() < deadline) {
      if (!this.running) {
        this.stopOwned()
        throw new Error('backend_exited_during_startup')
      }
      const activePort = managed ? this.servingPort : port
      if (
        activePort !== null &&
        (await this.probeHealth(host, activePort, 1200, options.managedToken))
      ) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    this.stopOwned()
    throw new Error('backend_health_timeout')
  }

  /** Stops only a child this supervisor spawned. Never signals foreign PIDs. */
  stopOwned(): void {
    const child = this.child
    if (!child) return
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        // already gone
      }
    }
    this.child = null
    this.servingPort = null
  }
}
