// Local entry points. DSH tools cannot opt into standalone capabilities.
import { EventEmitter } from 'node:events'
import { realtimeSession } from './session.js'
import { createDesktop } from '../client/controller.js'
import { metrics } from '../run.js'

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
process.once('SIGTERM', () => stop.abort())
const embedded = process.argv.includes('--embedded')
function attachedPanel() {
  return Object.assign(new EventEmitter(), {
    stdout: process.stdin, stdin: process.stdout,
    kill() { process.stdin.pause() },
  })
}
try {
  await realtimeSession({ op: 'realtime', app: 'SkyDive', windowId: 'screen' },
    null, stop.signal, metrics(), {
      standalone: true, createClient: createDesktop, open: embedded ? attachedPanel : undefined,
    })
} catch (error) {
  if (!stop.signal.aborted) {
    console.error('实时会话已停止。' + error.message)
    process.exitCode = 1
  }
}
