import type { CompanionHostChoice } from '../shared/types'

export interface SpikeArgs {
  companion: CompanionHostChoice
  destroyWorkbenchAfterMs: number | null
}

/**
 * Parse the Spike B/C command line switch:
 *   --companion=swift | --companion=electron | --companion=none
 * Defaults to "none" (the B-group baseline without a companion).
 */
export function parseSpikeArgs(argv: readonly string[], defaultHost: CompanionHostChoice = 'none'): SpikeArgs {
  let companion = defaultHost
  let destroyWorkbenchAfterMs: number | null = null
  for (const arg of argv) {
    if (arg.startsWith('--companion=')) {
      const value = arg.slice('--companion='.length)
      if (value !== 'swift' && value !== 'electron' && value !== 'none') {
        throw new Error(`Invalid --companion value: ${value}`)
      }
      companion = value
    } else if (arg.startsWith('--destroy-workbench-after-ms=')) {
      const value = Number(arg.slice('--destroy-workbench-after-ms='.length))
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`Invalid --destroy-workbench-after-ms value: ${arg}`)
      }
      destroyWorkbenchAfterMs = value
    }
  }
  return { companion, destroyWorkbenchAfterMs }
}
