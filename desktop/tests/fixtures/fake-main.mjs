// Simulates the Electron Main process's helper boundary for the orphan test.
import { spawn } from 'node:child_process'

const helperPath = process.argv[2]
if (!helperPath) {
  process.stderr.write('usage: fake-main.mjs <helperPath>\n')
  process.exit(2)
}

const helper = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
let buffer = ''
helper.stdout.setEncoding('utf8')
helper.stdout.on('data', (chunk) => {
  buffer += chunk
  let newline
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    try {
      const message = JSON.parse(line)
      if (message.kind === 'event' && message.name === 'ready') {
        process.stdout.write(
          `${JSON.stringify({
            ready: true,
            helperPid: message.data.helperPid,
            mainPid: process.pid,
          })}\n`,
        )
      }
    } catch {
      // ignore malformed helper output in the fake Main
    }
  }
})
helper.stderr.on('data', () => {})

setInterval(() => {}, 1 << 30)
