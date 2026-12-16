// Loaded by latency.sh in an empty workspace. This compares two pacing
// policies on the same DSH driver. No microphone or desktop capture.
import { randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createDriver } from '../../src/dsh.js'
import { windowDriver } from '../../src/realtime/window.js'
import { conversation } from '../../src/realtime/session.js'
import { apiKey, connectSeed } from '../../src/realtime/seed.js'
import { metrics } from '../../src/run.js'

export const name = 'client-input-latency'
export const inject = ['agents', 'tools', 'agentDefaultModel']
const lab = new URL('../../.local/seed-realtime-lab/', import.meta.url)

export function apply(ctx) {
  setTimeout(() => main(ctx).then(() => process.exit(0), err => {
    console.error(err.message.slice(0, 200))
    process.exit(1)
  }), 650)
}

async function main(ctx) {
  const root = process.cwd()
  if (!root.endsWith('/workspace') || !root.startsWith('/private/tmp/skydive-voice.')) throw new Error('Use latency.sh')
  const fixture = join(root, 'RealtimeBench.app')
  execFileSync('/usr/bin/ditto', [new URL('RealtimeBench.app', lab).pathname, fixture])
  const child = spawn(join(fixture, 'Contents/MacOS/RealtimeBench'), [], { stdio: 'ignore' })
  const pid = String(child.pid)
  const log = join(root, 'input-' + pid + '.log')
  let owner
  try {
    const signal = AbortSignal.timeout(120000)
    owner = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: root },
      agentOptions: { ...ctx.agentDefaultModel.currentSelection(), reasoningEffort: 'off', maxTokens: 2048 } })
    const { agent } = owner
    const alive = () => child.exitCode == null && !child.signalCode
    for (let i = 0; i < 80 && alive(); i++) {
      if (await readFile(log, 'utf8').then(x => x.includes('ready')).catch(() => false)) break
      await delay(100)
    }
    if (!(await readFile(log, 'utf8')).includes('ready')) throw new Error('No fixture')
    ctx.on('user-questions/request', async (req, next) => {
      if (req.agent !== agent || req.questions.length !== 1) return next()
      const [q] = req.questions
      if (q.id !== 'cua-app-access' || !alive() ||
          !['RealtimeBench', 'FlowBench', pid, fixture].includes(q.intent?.subject?.name)) throw new Error('Outside fixture')
      return { answers: [{ id: q.id, selected: [q.intent.approve] }] }
    }, { global: true })
    const retained = new Map()
    const base = createDriver(ctx, { agent, deferContext() {} }, undefined, retained)
    await delay(500)
    const target = await base.connect({ op: 'windows', app: fixture }, signal, metrics())
    const visible = target.windows.filter(w => w.isOnScreen && w.title === 'SkyDive Realtime Lab')
    if (!alive() || visible.length !== 1 || !target.appHandle) throw new Error('Expected one test window')
    retained.set(pid, target.appHandle)
    const { windowId, bounds } = visible[0]
    const driver = windowDriver({ ...base, approve: async d => alive() && d.mode === 'background' &&
      d.app === pid && d.windowId === windowId && ['click', 'submit'].includes(d.step?.op) },
    (ref, s) => ctx.get('attachments').readImage(ref, s))
    const ref = { app: pid, windowId, mode: 'background' }
    await driver.selectWindow(ref, signal, metrics())
    const snap = await driver.capture(ref, signal)
    const raw = join(root, 'button-image'), jpg = raw + '.jpg'
    await writeFile(raw, snap.data)
    execFileSync('/usr/bin/sips', ['-Z', '1280', '-s', 'format', 'jpeg', raw, '--out', jpg])
    const image = (await readFile(jpg)).toString('base64')
    const audio = await readFile(new URL('audio/tap.pcm', lab))
    const key = await apiKey()
    for (const hold of [0, 650, 650, 0, 650, 0, 0, 650]) {
      const reset = await driver.execute({ ...ref, op: 'act', plan: 'submit 重置' }, signal, metrics())
      if (!reset.tree?.includes('请选择操作')) throw new Error('Reset failed')
      const result = await trial({ hold, signal, bounds, driver, key, pid, image, audio, log })
      console.log('TIMING', JSON.stringify(result))
    }
  } finally {
    child.kill()
    await owner?.dispose()
  }
}

async function trial({ hold, signal, bounds, driver, key, pid, image, audio, log }) {
  const local = new AbortController()
  const trial = AbortSignal.any([signal, local.signal])
  const data = { hold, audio: Math.ceil(audio.length / 32) }
  const { x: left, y: top, width, height } = bounds
  let ready, start, client
  const now = () => Date.now() - start
  const screen = { enabled: true, task: async () => ({ status: 'blocked' }),
    async click({ x, y }, s, stats) {
      data.xy = [x, y]
      if (!(x >= 35 && x <= 249 && y >= 393 && y <= 625)) return { status: 'blocked' }
      if (hold) await delay(hold, undefined, { signal: s })
      const hit = { pid, left, top, width, height, px: left + x * width / 1000, py: top + y * height / 1000 }
      data.dispatch = now()
      const r = await driver.clickWindow(Object.fromEntries(Object.entries(hit).map(([k, v]) => [k, String(v)])), s, stats)
      data.receipt = now()
      return r
    } }
  const speech = conversation({ screen, stats: metrics(), signal: trial, send: e => client.send(e),
    notify() {}, fail: e => local.abort(e) })
  client = connectSeed({ key, signal: trial, initial: speech.initial, onFailure: e => local.abort(e), onEvent(e) {
    if (e.type === 'session.created') ready = true
    if (e.type.endsWith('arguments.done')) data.tool ??= now()
    if (e.type.endsWith('transcription.completed')) data.final = now()
    speech.receive(e)
  } })
  try {
    while (!ready && !trial.aborted) await delay(20)
    start = Date.now() + 500
    for (let i = -25; i <= 300; i++) {
      if (data.receipt && now() - data.receipt > 350) break
      const remaining = i * 20 - now()
      if (remaining > 0) await delay(remaining)
      trial.throwIfAborted()
      const chunk = Buffer.alloc(640)
      if (i >= 0 && i * 640 < audio.length) audio.copy(chunk, 0, i * 640, i * 640 + 640)
      client.audio(chunk.toString('base64'))
      if (i % 27 === 0) client.image(image)
    }
    const lines = (await readFile(log, 'utf8')).split('\n').filter(row => +row.split(' ')[0] >= start)
    data.events = lines.map(row => [+row.split(' ')[0] - start, row.split(' ')[1]])
    data.status = speech.turns.map(t => t.status)
    return data
  } finally {
    local.abort()
    client.close()
    await speech.settle()
  }
}
