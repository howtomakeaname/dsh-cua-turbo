import { childEnvironment } from '../environment.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { metrics, report, validate } from '../run.js'
import { buildPanel } from './build.js'

export function validateVoice(args) {
  if (args.op !== 'voice' || !args.windowId || !['preview', 'background'].includes(args.mode ?? 'preview') ||
      Object.keys(args).some(k => !['op', 'app', 'windowId', 'mode'].includes(k))) {
    throw new Error('Voice requires a specific window, app and preview or background mode only')
  }
  validate({ ...args, op: 'observe' })
  if ([args.app, args.windowId].some(s => s.length > 128 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s))) {
    throw new Error('Invalid voice panel target')
  }
}

async function openPanel(signal) {
  const binary = await buildPanel(signal)
  signal.throwIfAborted()
  return spawn(binary, [], { env: childEnvironment(), stdio: ['pipe', 'pipe', 'ignore'] })
}

const feedback = {
  matched: '已匹配验收文字，请核对结果。',
  preview: '仅预览，未执行操作。',
  dispatched: '操作已派发，尚未确认结果。',
  'value-mismatch': '回读值不符，已停止后续操作。',
  'repeat-blocked': '已阻止重复操作。',
  'no-progress': '窗口没有进展。',
  reobserve: '需要重新观察窗口。',
}

// One DSH tool invocation owns one window. The only input from the panel is
// reviewed text or cancellation. Never enqueue another command while busy.
export async function voiceSession(args, driver, signal, stats, open = openPanel) {
  validateVoice(args)
  const started = performance.now()
  const local = new AbortController()
  const combined = AbortSignal.any([signal, local.signal])
  const child = await open(combined)
  const { app, windowId, mode = 'preview' } = args
  const turns = []
  let active, ready = false, ended = false, last
  const stop = () => local.abort(new Error('Voice panel stopped. Inspect the window before resuming.'))
  const cancel = () => { if (!child.killed) child.kill() }
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  combined.addEventListener('abort', cancel, { once: true })
  child.once('error', stop)
  child.stdin.on('error', stop)
  const write = packet => child.stdin.write(JSON.stringify(packet) + '\n')
  async function execute(goal, until) {
    const task = { op: 'task', app, windowId, mode, goal, rounds: 4,
      ...(until ? { until } : {}) }
    validate(task)
    const current = metrics()
    const offset = performance.now() - started
    try {
      last = await driver.execute(task, combined, current)
      combined.throwIfAborted()
      turns.push({ status: last.status, ...report(current) })
    } finally {
      for (const [key, value] of Object.entries(current)) {
        if (key === 'firstInputMs') {
          if (value !== null) stats.firstInputMs ??= offset + value
        } else if (key !== 'totalMs') stats[key] = (stats[key] ?? 0) + value
      }
    }
    active = undefined
    write({ result: feedback[last.status] ?? '未验证结果，请先检查窗口。' })
  }

  try {
    combined.throwIfAborted()
    write({ app, windowId, mode })
    for await (const line of lines) {
      combined.throwIfAborted()
      if (line.length > 30000) throw new Error('Invalid voice panel message')
      const packet = JSON.parse(line)
      if (!ready && packet.event === 'ready') {
        ready = true
        continue
      }
      if (ready && packet.event === 'finish' && !active) {
        ended = true
        break
      }
      if (packet.event === 'stop') { stop(); break }
      if (!ready || active || packet.event !== 'confirm' || turns.length >= 6 ||
          typeof packet.goal !== 'string' || typeof packet.until !== 'string') {
        throw new Error('Unexpected voice panel event')
      }
      active = execute(packet.goal, packet.until)
      active.catch(error => local.abort(error))
    }
    if (!ended && !combined.aborted) stop()
    combined.throwIfAborted()
    stats.totalMs = performance.now() - started
    return { status: 'closed', ...last, turns, metrics: report(stats) }
  } finally {
    if (!ended) stop()
    combined.removeEventListener('abort', cancel)
    cancel()
    lines.close()
    await active?.catch(() => {})
  }
}
