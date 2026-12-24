import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Preview-only, isolated directories. Nothing here reads or writes the old
 * `Skydive-Agent` support directory (except an explicit, read-only credential
 * import in credentials.ts).
 */
export interface PreviewPaths {
  supportDir: string
  logDir: string
  credentialsFile: string
  configFile: string
  runsDir: string
  memoryDir: string
  port: number
}

export const DEFAULT_DESKTOP_PORT = 8791
export const PREVIEW_SUPPORT_DIRNAME = 'MiniSkydive Preview'
export const PREVIEW_LOG_DIRNAME = 'MiniSkydive Preview'

export function parsePort(value: string | undefined, fallback = DEFAULT_DESKTOP_PORT): number {
  if (value === undefined || value.trim() === '') return fallback
  if (!/^\d+$/.test(value.trim())) return fallback
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback
  return port
}

export function resolvePreviewPaths(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): PreviewPaths {
  const supportDir =
    env.SKYDIVE_DESKTOP_SUPPORT_DIR?.trim() ||
    join(home, 'Library', 'Application Support', PREVIEW_SUPPORT_DIRNAME)
  const logDir =
    env.SKYDIVE_DESKTOP_LOG_DIR?.trim() ||
    join(home, 'Library', 'Logs', PREVIEW_LOG_DIRNAME)
  return {
    supportDir,
    logDir,
    credentialsFile: join(supportDir, 'credentials.json'),
    configFile: join(supportDir, 'config.toml'),
    runsDir: join(supportDir, 'runs'),
    memoryDir: join(supportDir, 'memory'),
    port: parsePort(env.SKYDIVE_DESKTOP_PORT),
  }
}

/** Backend-local environment: explicit directories, no inheritance of dev env. */
export function backendEnvironment(
  paths: PreviewPaths,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  env.SKYDIVE_SUPPORT_DIR = paths.supportDir
  env.SKYDIVE_LOG_DIR = paths.logDir
  env.SKYDIVE_CONFIG_PATH = paths.configFile
  env.SKYDIVE_RUNS_DIR = paths.runsDir
  env.SKYDIVE_MEMORY_DIR = paths.memoryDir
  env.PYTHONUNBUFFERED = '1'
  env.PYTHONDONTWRITEBYTECODE = '1'
  env.PYTHONUTF8 = '1'
  env.PYTHONIOENCODING = 'utf-8'
  return env
}
