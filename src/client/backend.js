import { childEnvironment } from '../environment.js'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const cli = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const modulePath = name => fileURLToPath(new URL(name, import.meta.url))

// A private DSH home keeps permissions, history and locks separate from
// Desktop. Only reference the installed credentials file, never copy it.
function config(worker) {
  return [
    { id: 'headless-runner', disabled: true },
    { id: 'credentials', disabled: false, config: { path: join(homedir(), '.dsh', '.credentials.yaml'), watch: false } },
    { id: 'llm-deepseek', config: { reasoningEffort: 'off' } },
    { insert: [
      { id: 'computer-use', name: '@deepseek-ai/dsh-computer-use' },
      { id: 'cua-macos', name: '@deepseek-ai/dsh-cua-macos' },
      // Keep native window and click feedback without waiting for cursor travel.
      { id: 'ui-cua', name: '@deepseek-ai/dsh-cua',
        config: { enabled: true, blockSystemInput: true, blockAnimations: true } },
      { id: 'cua-animations', name: '@deepseek-ai/dsh-cua-animations' },
      { id: 'cua-flow', name: modulePath('../plugin.js') },
      { id: 'client-worker', name: fileURLToPath(worker) },
    ] },
  ]
}

export async function startBackend(signal, worker = new URL('./worker.js', import.meta.url), standalone = false) {
  const dir = await mkdtemp(join(tmpdir(), 'skydive-'))
  const cwd = join(dir, 'workspace'), patch = join(dir, 'client.yml')
  let child, closed = false
  const pending = new Map()
  const ready = Promise.withResolvers()
  const close = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    const error = new Error('DSH unavailable')
    ready.reject(error)
    for (const job of pending.values()) job.reject(error)
    pending.clear()
    child?.stdin.end()
    if (child?.pid && child.exitCode == null && !child.signalCode) {
      const timer = setTimeout(() => child.kill(), 1200)
      child.once('exit', () => clearTimeout(timer))
    }
  }
  try {
    await mkdir(cwd)
    await writeFile(patch, JSON.stringify(config(worker)), { mode: 0o600 })
    signal.throwIfAborted()
    const env = { ...childEnvironment(), DSH_HOME: join(dir, 'home'), DSH_PERMISSION_MODE: 'read-only' }
    env.DSH_SKYDIVE_STANDALONE = standalone ? '1' : '0'
    child = spawn(cli, ['headless', '--patch', patch, 'SkyDive'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  child.once('close', () => {
    close()
    rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  })
  child.on('error', close)
  child.stdin.on('error', close)
  signal.addEventListener('abort', close, { once: true })
  const write = packet => {
    if (!closed) child.stdin.write(JSON.stringify(packet) + '\n')
  }
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.startsWith('SKYDIVE ')) return
    let msg
    try { msg = JSON.parse(line.slice(8)) } catch { return close() }
    if (msg.ready) return ready.resolve()
    const job = pending.get(msg.id)
    if (!job) return
    if (msg.question) {
      job.approve(msg.question, msg.choices).then(answer => {
        if (pending.has(msg.id)) write({ id: msg.id, token: msg.token, allow: answer === true,
          choice: Number.isInteger(answer) ? answer : undefined })
      }).catch(() => close())
    } else if (msg.progress) job.progress(msg.progress)
    else if (msg.error) job.reject(new Error('DSH task failed'))
    else job.resolve(msg.value)
  })
  const startup = setTimeout(close, 15000)
  try { await ready.promise } finally { clearTimeout(startup) }
  return {
    close,
    async run(kind, text, signal, approve = async () => false, progress = () => {}) {
      signal.throwIfAborted()
      if (closed) throw new Error('DSH unavailable')
      const id = randomUUID(), job = Promise.withResolvers()
      pending.set(id, { ...job, approve, progress })
      write({ id, kind, text })
      const cancel = () => {
        write({ id, cancel: true })
        job.reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, { once: true })
      try { return await job.promise } finally {
        signal.removeEventListener('abort', cancel)
        pending.delete(id)
      }
    },
  }
}
