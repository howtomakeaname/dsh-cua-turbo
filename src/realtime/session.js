import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { buildPanel } from '../voice/build.js'
import { validateVoice } from '../voice/session.js'
import { report } from '../run.js'
import { createActions, instructions, validNavigationButton } from './actions.js'
import { apiKey, createSession, connectSeed } from './seed.js'

const asr = 'conversation.item.input_audio_transcription.'
const labels = {
  inspect: '正在查看窗口', wait: '等待界面变化', apply: '正在核对控件', navigate: '正在导航',
  matched: '已看到预期结果', preview: '仅预览，未执行', observed: '已查看', dispatched: '已操作，等待验证',
  timeout: '等待超时，请检查目标窗口', 'failed-check-window': '操作未完成，请检查窗口',
}
const caption = e => String(e.text ?? e.delta ?? e.transcript ?? e.content ?? '').slice(-400)
const stopWords = /^(停|停止|停下|停一下|别动|暂停|取消|stop|pause)[。！!，,.\s]*$/i

export function validateRealtime(args) {
  if (args?.op !== 'realtime') throw new Error('Expected realtime')
  validateVoice({ ...args, op: 'voice' })
}

// Only the local Start message may pre-authorize a navigation button.
// All other changes require a complete model call or final correction.
export function conversation({ target, driver, signal, stats, send, notify, fail, earlyButton }) {
  let playing = false, paused = false, answer = '', user = ''
  const pending = new Set()
  function track(job) {
    pending.add(job)
    job.catch(fail).finally(() => pending.delete(job))
  }
  const actions = createActions({ target, signal, stats, send, earlyButton,
    execute: (args, signal, current) => driver.execute(args, signal, current),
    feedback: state => notify({ status: labels[state] ?? '请核对窗口状态' }),
  })
  function takeover(value) {
    if (paused === value || signal.aborted) return
    paused = value
    if (playing) send({ type: 'response.cancel' })
    playing = false
    actions.pause(value)
    notify({ flush: 'yes', paused: value ? 'yes' : 'no' })
  }
  function receive(event) {
    if (signal.aborted) return
    switch (event.type) {
      case asr + 'started':
        user = ''
        actions.speech()
        break
      case 'input_audio_buffer.committed':
        actions.committed()
        break
      case asr + 'delta':
      case asr + 'completed':
        user = caption(event) || user
        notify({ user })
        if (stopWords.test(user.trim())) takeover(true)
        if (event.type.endsWith('delta')) {
          const navigation = actions.earlyNavigation(event.text ?? event.delta ?? event.transcript)
          if (navigation) track(navigation)
        }
        if (event.type.endsWith('completed')) {
          actions.committed()
          const final = event.transcript ?? event.text
          const correction = typeof final === 'string' && actions.correction(final)
          if (correction) {
            playing = false
            notify({ flush: 'yes', answer: '按改口后的完整指令核对按钮' })
            track(correction)
          }
        }
        break
      case 'response.created':
        playing = !paused
        answer = ''
        break
      case 'response.canceled':
        playing = false
        actions.interrupt()
        notify({ flush: 'yes', status: '已打断，正在聆听' })
        break
      case 'response.done':
        playing = false
        break
      case 'response.output_text.delta':
        if (playing) notify({ answer: answer = (answer + caption(event)).slice(-400) })
        break
      case 'response.output_audio.delta': {
        const data = event.audio ?? event.delta
        if (playing && typeof data === 'string') notify({ play: data })
        break
      }
      case 'response.function_call_arguments.done': {
        track(actions.accept(Array.isArray(event.items) ? event.items : [event.items]))
        break
      }
    }
  }
  return {
    initial: createSession(instructions, actions.definitions()), receive, takeover, turns: actions.turns,
    settle: () => Promise.allSettled([...pending]),
  }
}

async function openPanel(signal) {
  const binary = await buildPanel(signal, undefined, true)
  signal.throwIfAborted()
  return spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'] })
}

// The host opens a single panel. Nothing is captured, sent or billed before
// the local Start event. An EOF, error, or host stop tears down all producers.
export async function realtimeSession(args, driver, signal, stats,
  { open = openPanel, lookup = apiKey, connect = connectSeed } = {}) {
  validateRealtime(args)
  const start = performance.now()
  const target = { app: args.app, windowId: args.windowId, mode: args.mode ?? 'preview' }
  const child = await open(signal)
  const local = new AbortController()
  const combined = AbortSignal.any([signal, local.signal])
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let client, loop, failure, timer, encoding, capture, started = false, ready = false, finished = false
  let images = 0, audioPackets = 0
  function close() {
    clearTimeout(timer)
    clearTimeout(encoding)
    client?.close()
    if (!child.killed) child.kill()
    lines.close()
  }
  function fail(error) {
    if (combined.aborted || finished) return
    failure = error
    local.abort(error)
  }
  function notify(info) {
    if (combined.aborted) return
    if (child.stdin.writableLength > 4000000) return fail(new Error('Realtime panel stalled'))
    child.stdin.write(JSON.stringify(info) + '\n')
  }
  async function frame() {
    const shot = await driver.capture(target, combined)
    combined.throwIfAborted()
    if (!shot?.data?.length || shot.data.length > 6000000) throw new Error('Invalid window image')
    encoding = setTimeout(() => fail(new Error('Window encoding timed out')), 4000)
    notify({ encode: Buffer.from(shot.data).toString('base64') })
  }
  function schedule(delay) {
    timer = setTimeout(() => {
      capture = frame().catch(() => fail(new Error('Window capture failed or protected. Sharing stopped.')))
    }, delay)
  }
  async function begin(earlyButton) {
    if (earlyButton && (target.mode !== 'background' || !validNavigationButton(earlyButton))) {
      throw new Error('Choose a single navigation button or leave the early action blank')
    }
    const key = await lookup()
    const selected = await driver.selectWindow(target, combined, stats)
    combined.throwIfAborted()
    const b = selected.bounds
    if (b && [b.x, b.y, b.width, b.height].every(Number.isFinite)) {
      notify({ bounds: '{{' + b.x + ',' + b.y + '},{' + b.width + ',' + b.height + '}}' })
    }
    loop = conversation({ target, driver, signal: combined, stats, notify, fail, earlyButton, send: e => client.send(e) })
    client = connect({ key, initial: loop.initial, signal: combined, onFailure: fail, onEvent(event) {
      if (combined.aborted) return
      if (event.type === 'session.created') {
        ready = true
        notify({ ready: 'yes' })
        schedule(0)
      } else loop.receive(event)
    } })
  }
  combined.addEventListener('abort', close, { once: true })
  child.once('error', fail)
  child.stdin.on('error', () => fail(new Error('Realtime panel pipe closed')))
  let setup
  try {
    combined.throwIfAborted()
    notify(target)
    for await (const line of lines) {
      if (combined.aborted) break
      if (line.length > 1000000) throw new Error('Invalid panel message')
      let msg
      try { msg = JSON.parse(line) } catch { throw new Error('Malformed panel message') }
      if (msg.event === 'finish') { finished = true; break }
      if (msg.event === 'start' && !started) {
        started = true
        setup = begin(msg.earlyButton).catch(fail)
        continue
      }
      if (!ready) throw new Error('Realtime session is not ready')
      if (msg.event === 'pcm') {
        client.audio(msg.data)
        audioPackets++
      } else if (msg.event === 'jpeg' && encoding) {
        clearTimeout(encoding)
        encoding = undefined
        if (client.image(msg.data)) images++
        schedule(510)
      } else if (msg.event === 'pause' || msg.event === 'resume') {
        loop.takeover(msg.event === 'pause')
      } else throw new Error('Realtime media stopped. Check the microphone and window.')
    }
    if (failure) throw failure
    signal.throwIfAborted()
    if (!finished) throw new Error('Realtime panel disconnected')
  } finally {
    local.abort()
    combined.removeEventListener('abort', close)
    await Promise.allSettled([setup, capture, loop?.settle()])
    stats.totalMs = performance.now() - start
  }
  return { status: 'closed', images, audioPackets, turns: loop?.turns ?? [], metrics: report(stats) }
}
