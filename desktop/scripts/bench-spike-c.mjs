#!/usr/bin/env node
// Spike C process-tree sampler for the A/B/C/D groups.
//
// Usage (from the repo root):
//   node desktop/scripts/bench-spike-c.mjs --group C --duration 60 --interval 2 --warmup 3
//   node desktop/scripts/bench-spike-c.mjs --group D --duration 60 --interval 2 --warmup 5
//   node desktop/scripts/bench-spike-c.mjs --group A --attach <pid> --duration 60
//
// Writes bench-<group>.csv and bench-<group>.md under desktop/dist-spike/bench.
// RSS comes from `ps -o rss`; PhysFootprint from `footprint -p <pid>`.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const desktopDir = path.join(repoRoot, 'desktop')
const spikeApp = path.join(
  desktopDir,
  'dist-spike/MiniSkydiveSpikeA1.app/Contents/MacOS/MiniSkydiveSpike',
)
const legacyApp = path.join(repoRoot, 'app/build/MiniSkydive.app/Contents/MacOS/MiniSkydive')

export function summarize(values) {
  if (values.length === 0) {
    return { n: 0, mean: null, median: null, p95: null, min: null, max: null }
  }
  const sorted = [...values].sort((a, b) => a - b)
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const median =
    sorted.length % 2 === 1
      ? sorted[(sorted.length - 1) / 2]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
  const p95Index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1))
  return {
    n: values.length,
    mean,
    median,
    p95: sorted[p95Index],
    min: sorted[0],
    max: sorted[sorted.length - 1],
  }
}

export function parsePsOutput(text) {
  const rows = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(line)
    if (!match) continue
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssKb: Number(match[3]),
      cpuPercent: Number(match[4]),
      comm: match[5].trim(),
    })
  }
  return rows
}

export function buildProcessTree(rows, rootPid) {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const children = new Map()
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, [])
    children.get(row.ppid).push(row.pid)
  }
  const result = []
  const stack = [rootPid]
  const seen = new Set()
  while (stack.length > 0) {
    const pid = stack.pop()
    if (seen.has(pid)) continue
    seen.add(pid)
    const row = byPid.get(pid)
    if (row) result.push(row)
    for (const child of children.get(pid) ?? []) stack.push(child)
  }
  return result
}

export function classifyRole(row, mainPid) {
  if (row.pid === mainPid) return 'Main'
  const comm = row.comm
  if (comm.includes('MiniSkydiveHelper')) return 'Helper'
  if (comm.includes('(Renderer)') || comm.includes('--type=renderer')) return 'Renderer'
  if (comm.includes('(GPU)') || comm.includes('--type=gpu-process')) return 'GPU'
  if (comm.includes('(Plugin)') || comm.includes('--type=utility')) return 'Utility'
  if (comm.includes('Electron Helper')) return 'Utility'
  if (/python/i.test(comm)) return 'Python'
  return 'Other'
}

/** `footprint -p <pid>` prints e.g. "bash [123]: 64-bit  Footprint: 1376 KB (...)" */
export function parseFootprintBytes(text) {
  const match = /Footprint:\s*([\d.]+)\s*(bytes|KB|MB|GB)/i.exec(text)
  if (!match) return null
  const value = Number(match[1])
  const unit = match[2].toLowerCase()
  if (unit === 'bytes') return value
  if (unit === 'kb') return value * 1024
  if (unit === 'mb') return value * 1024 * 1024
  if (unit === 'gb') return value * 1024 * 1024 * 1024
  return null
}

function parseArgs(argv) {
  const options = {
    group: 'C',
    duration: 30,
    interval: 2,
    warmup: 0,
    out: path.join(desktopDir, 'dist-spike/bench'),
    attach: null,
  }
  for (const arg of argv) {
    if (arg.startsWith('--group=')) options.group = arg.slice('--group='.length).toUpperCase()
    else if (arg.startsWith('--duration=')) options.duration = Number(arg.slice('--duration='.length))
    else if (arg.startsWith('--interval=')) options.interval = Number(arg.slice('--interval='.length))
    else if (arg.startsWith('--warmup=')) options.warmup = Number(arg.slice('--warmup='.length))
    else if (arg.startsWith('--out=')) options.out = arg.slice('--out='.length)
    else if (arg.startsWith('--attach=')) options.attach = Number(arg.slice('--attach='.length))
  }
  return options
}

function launchForGroup(group) {
  if (group === 'A') {
    return { command: legacyApp, args: [] }
  }
  const args = ['--companion=none']
  if (group === 'C') args[0] = '--companion=electron'
  if (group === 'D') args.push('--companion=swift', '--destroy-workbench-after-ms=1500')
  return { command: spikeApp, args }
}

function cleanEnv() {
  const env = { ...process.env, MINISKYDIVE_SPIKE_BENCH: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    const timer = setTimeout(resolve, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function fmt(value, digits = 1) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return value.toFixed(digits)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!['A', 'B', 'C', 'D'].includes(options.group)) {
    throw new Error(`--group must be A, B, C, or D (got ${options.group})`)
  }
  mkdirSync(options.out, { recursive: true })

  let rootPid = options.attach
  let child = null
  let readyMs = null
  const t0 = Date.now()

  if (!rootPid) {
    const launch = launchForGroup(options.group)
    if (!existsSync(launch.command)) {
      throw new Error(`app executable not found: ${launch.command}`)
    }
    child = spawn(launch.command, launch.args, {
      env: cleanEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    rootPid = child.pid
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.includes('[spike-bench] ready')) {
          readyMs = Date.now() - t0
        }
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  }

  if (options.warmup > 0) await sleep(options.warmup * 1000)

  const samples = []
  const deadline = Date.now() + options.duration * 1000
  let sampleRound = 0
  while (Date.now() < deadline) {
    sampleRound += 1
    let psText = ''
    try {
      // `args` (not `comm`) is used so Electron service flags such as
      // --type=gpu-process / --type=renderer classify correctly.
      psText = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,args='], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      })
    } catch (error) {
      process.stderr.write(`ps failed: ${error.message}\n`)
    }
    const tree = buildProcessTree(parsePsOutput(psText), rootPid)
    for (const row of tree) {
      let physMb = null
      try {
        const footprint = execFileSync('footprint', ['-p', String(row.pid)], {
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        const bytes = parseFootprintBytes(footprint)
        if (bytes !== null) physMb = bytes / (1024 * 1024)
      } catch {
        // footprint can fail for short-lived processes
      }
      samples.push({
        round: sampleRound,
        timestamp: Date.now(),
        elapsedS: (Date.now() - t0) / 1000,
        group: options.group,
        role: classifyRole(row, rootPid),
        pid: row.pid,
        rssMb: row.rssKb / 1024,
        physFootprintMb: physMb,
        cpuPercent: row.cpuPercent,
      })
    }
    await sleep(options.interval * 1000)
  }

  const csvHeader = 'round,timestamp,elapsed_s,group,role,pid,rss_mb,phys_footprint_mb,cpu_percent'
  const csvRows = samples.map((s) =>
    [
      s.round,
      s.timestamp,
      s.elapsedS.toFixed(2),
      s.group,
      s.role,
      s.pid,
      s.rssMb.toFixed(1),
      s.physFootprintMb === null ? '' : s.physFootprintMb.toFixed(1),
      s.cpuPercent.toFixed(1),
    ].join(','),
  )
  const csvPath = path.join(options.out, `bench-${options.group}.csv`)
  writeFileSync(csvPath, [csvHeader, ...csvRows].join('\n') + '\n', 'utf8')

  const roles = ['Main', 'Renderer', 'GPU', 'Utility', 'Helper', 'Python', 'Other']
  const lines = []
  lines.push(`# Spike C bench — group ${options.group}`)
  lines.push('')
  lines.push(`- Date: ${new Date(t0).toISOString()}`)
  lines.push(`- Duration: ${options.duration}s, sample interval: ${options.interval}s, warmup: ${options.warmup}s`)
  lines.push(`- Root PID: ${rootPid}${options.attach ? ' (attached)' : ''}`)
  lines.push(`- Cold start ready: ${readyMs === null ? '— (no ready marker / attached)' : `${readyMs} ms`}`)
  lines.push(`- Samples: ${samples.length}`)
  lines.push('')
  lines.push('| Role | Samples | RSS mean MB | RSS median MB | RSS p95 MB | PhysFootprint mean MB | CPU mean % | CPU p95 % |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|')
  for (const role of roles) {
    const subset = samples.filter((sample) => sample.role === role)
    if (subset.length === 0) continue
    const rss = summarize(subset.map((s) => s.rssMb))
    const phys = summarize(subset.map((s) => s.physFootprintMb).filter((v) => v !== null))
    const cpu = summarize(subset.map((s) => s.cpuPercent))
    lines.push(
      `| ${role} | ${subset.length} | ${fmt(rss.mean)} | ${fmt(rss.median)} | ${fmt(rss.p95)} | ${fmt(phys.mean)} | ${fmt(cpu.mean)} | ${fmt(cpu.p95)} |`,
    )
  }
  lines.push('')
  const sampleStamps = [...new Set(samples.map((sample) => sample.round))]
  const perStampTotals = sampleStamps.map((round) => {
    const subset = samples.filter((sample) => sample.round === round)
    return {
      rss: subset.reduce((sum, sample) => sum + sample.rssMb, 0),
      phys: subset.reduce((sum, sample) => sum + (sample.physFootprintMb ?? 0), 0),
      cpu: subset.reduce((sum, sample) => sum + sample.cpuPercent, 0),
    }
  })
  const totalRss = summarize(perStampTotals.map((row) => row.rss))
  const totalPhys = summarize(perStampTotals.map((row) => row.phys))
  const totalCpu = summarize(perStampTotals.map((row) => row.cpu))
  lines.push('| Total (sum per sample) | samples | RSS mean MB | — | — | PhysFootprint mean MB | CPU mean % | — |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|')
  lines.push(
    `| Total | ${sampleStamps.length} | ${fmt(totalRss.mean)} | — | — | ${fmt(totalPhys.mean)} | ${fmt(totalCpu.mean)} | — |`,
  )
  lines.push('')
  lines.push('Notes:')
  lines.push('- RSS is `ps -o rss` (KiB → MiB); PhysFootprint is parsed from `footprint -p <pid>`.')
  lines.push('- Group A must be launched separately (legacy MiniSkydive.app) and sampled via `--attach <pid>`.')
  lines.push('- Group B/C/D use the packaged Spike A app; D destroys the workbench after ~1.5 s.')
  lines.push('- Python appears only when a Python process is a descendant of the root PID.')
  const markdownPath = path.join(options.out, `bench-${options.group}.md`)
  writeFileSync(markdownPath, lines.join('\n') + '\n', 'utf8')

  process.stdout.write(`CSV: ${csvPath}\nMarkdown: ${markdownPath}\n`)
  process.stdout.write(`${lines.slice(8, 16).join('\n')}\n`)

  if (child) {
    child.kill('SIGTERM')
    await waitForExit(child, 3000)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
