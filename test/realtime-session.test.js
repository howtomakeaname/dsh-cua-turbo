import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { metrics } from '../src/run.js'
import { windowDriver } from '../src/realtime/window.js'
import { realtimeSession, validateRealtime } from '../src/realtime/session.js'
import { fixture } from './fixture.js'

const target = { op: 'realtime', app: 'Fixture', windowId: 'main', mode: 'background' }
const packet = (child, event, data) => child.stdout.write(JSON.stringify({ event, data }) + '\n')
async function panel(args = target) {
  const controller = new AbortController()
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(),
    kill() { this.killed = true; this.stdout.end() },
  })
  const d = fixture(), ui = [], wire = [], reads = []
  const driver = windowDriver(d, async ref => { reads.push(ref); return { data: Buffer.from('hello') } })
  let rx, fail, keys = 0, closed = false
  child.stdin.on('data', chunk => ui.push(JSON.parse(chunk)))
  const result = realtimeSession(args, driver, controller.signal, metrics(), {
    open: async () => child, lookup: async () => { keys++; return 'private' },
    connect({ onEvent, onFailure }) {
      rx = onEvent
      fail = onFailure
      queueMicrotask(() => rx({ type: 'session.created' }))
      return { close() { closed = true }, send: msg => wire.push(msg), image: () => true, audio() {} }
    },
  })
  await once(child.stdin, 'data')
  assert.deepEqual(d.calls, [])
  assert.equal(keys, 0)
  const receive = (type, args = {}) => rx({ type, ...args })
  async function begin() { packet(child, 'start'); await once(child.stdin, 'data') }
  const click = (id, rev = 1) => receive('response.function_call_arguments.done',
    { items: [{ name: 'apply_' + rev, call_id: id, arguments: '{"button":"Increment"}' }] })
  return { d, child, ui, reads, wire, result, controller, receive, begin, click,
    fail: () => fail(new Error('connection lost')), get closed() { return closed } }
}
const heard = 'conversation.item.input_audio_transcription.started'

test('only a selected window, no prefill, credentials, remote URL or drive from tool input', () => {
  validateRealtime(target)
  for (const patch of [{ windowId: '' }, { earlyButton: '打开设置' }, { apiKey: 'x' }, { url: 'https://example.com' }, { mode: 'drive' }, { goal: 'go' }]) {
    assert.throws(() => validateRealtime({ ...target, ...patch }))
  }
})

test('consent precedes connection, capture is window-bound, no raw audio or transcript in result', async () => {
  const p = await panel()
  await p.begin()
  await once(p.child.stdin, 'data')
  assert.equal(p.ui.at(-1).encode, Buffer.from('hello').toString('base64'))
  packet(p.child, 'jpeg', '/9j/')
  packet(p.child, 'pcm', Buffer.alloc(640).toString('base64'))
  p.receive(heard)
  p.receive('input_audio_buffer.committed')
  p.receive('conversation.item.input_audio_transcription.delta', { delta: 'private' })
  p.receive('response.output_text.delta', { delta: 'find Increment\n' })
  assert.equal(p.d.calls.some(c => c.method === 'invoke'), false)
  p.click('one')
  await delay(15)
  packet(p.child, 'finish')
  const r = await p.result
  assert.equal(p.closed, true)
  assert.equal(r.images, 1)
  assert.equal(r.audioPackets, 1)
  assert.equal(r.metrics.dispatched, 1)
  assert.ok(!JSON.stringify(r).includes('private'))
  assert.ok(p.d.calls.filter(c => c.method === 'screenshot').every(c => c.params.windowId === 'main'))
})

test('barge-in clears playback, stop latches; a late call cannot act after resume', async () => {
  const p = await panel()
  await p.begin()
  p.receive(heard)
  p.receive('input_audio_buffer.committed')
  p.receive('response.created')
  p.receive('response.output_audio.delta', { audio: 'first' })
  p.receive('response.canceled')
  p.receive('response.output_audio.delta', { audio: 'late' })
  p.receive('conversation.item.input_audio_transcription.completed', { transcript: '停止。' })
  p.click('x', 3)
  packet(p.child, 'resume')
  await delay(10)
  p.receive(heard)
  p.receive('input_audio_buffer.committed')
  p.click('y', 1)
  await delay(5)
  p.click('z', 4)
  await delay(10)
  packet(p.child, 'finish')
  assert.equal((await p.result).metrics.dispatched, 1)
  assert.ok(p.ui.some(e => e.flush))
  assert.deepEqual(p.ui.filter(e => e.play).map(e => e.play), ['first'])
})

test('failed setup, host stop and disconnected socket tear down the panel', async () => {
  const a = await panel()
  a.d.tree = '- [1] AXSecureTextField focused "password"'
  const failed = assert.rejects(a.result, /Protected/)
  packet(a.child, 'start')
  await failed
  assert.equal(a.child.killed, true)
  assert.equal(a.reads.length, 0)
  for (const host of [true, false]) {
    const p = await panel()
    await p.begin()
    const error = assert.rejects(p.result, /aborted|connection lost/i)
    if (host) p.controller.abort()
    else p.fail()
    await error
    assert.equal(p.child.killed, true)
    assert.ok(p.closed)
  }
})

test('preview never sends input; denied/hidden windows never produce frames', async () => {
  const p = await panel({ ...target, mode: 'preview' })
  await p.begin()
  p.receive(heard)
  p.receive('input_audio_buffer.committed')
  p.click('one')
  await delay(5)
  packet(p.child, 'finish')
  assert.equal((await p.result).metrics.dispatched, 0)
  const h = await panel()
  h.d.windows[1].isOnScreen = false
  const failure = assert.rejects(h.result, /visible window/)
  packet(h.child, 'start')
  await failure
  assert.equal(h.reads.length, 0)
})

test('a disabled control cannot satisfy a wait while the page is loading', async () => {
  const d = fixture()
  d.tree = '- AXButton disabled "Continue"\n  - [2] AXButton disabled "Continue"'
  const driver = windowDriver(d)
  const signal = AbortSignal.timeout(2000)
  await driver.selectWindow(target, signal, metrics())
  const watch = { ...target, op: 'watch', until: 'Continue', timeoutMs: 50 }
  assert.equal((await driver.execute(watch, signal, metrics())).status, 'timeout')
  d.tree = '- [1] AXButton "Continue"'
  assert.equal((await driver.execute(watch, signal, metrics())).status, 'matched')
})

test('only the panel can arm a local shortcut, and only in background mode', async () => {
  const preview = await panel({ ...target, mode: 'preview' })
  const denied = assert.rejects(preview.result, /navigation button/)
  const start = p => p.child.stdout.write(JSON.stringify({ event: 'start', earlyButton: '打开详情' }) + '\n')
  start(preview)
  await denied
  assert.equal(preview.d.calls.length, 0)
  const p = await panel()
  p.d.tree = '- [1] AXButton "打开详情"'
  start(p)
  await once(p.child.stdin, 'data')
  p.receive(heard)
  const asr = 'conversation.item.input_audio_transcription.'
  p.receive(asr + 'delta', { delta: '现在点击打开详情，然后' })
  p.receive(asr + 'delta', { delta: '现在点击打开详情，然后告诉我' })
  await delay(10)
  assert.equal(p.d.calls.filter(c => c.method === 'invoke').length, 1)
  p.receive(asr + 'completed', { transcript: '现在点击打开详情，然后告诉我结果。' })
  packet(p.child, 'finish')
  const result = await p.result
  assert.equal(result.turns[0].source, 'local-navigation')
  assert.ok(!JSON.stringify(result).includes('打开详情'))
})
