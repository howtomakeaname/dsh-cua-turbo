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
const mock = { id: 'mock', label: '测试服务', voices: [{ id: 'soft', label: '轻柔' }, { id: 'clear', label: '清晰' }] }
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
    open: async () => child,
    provider: {
      ...mock, lookup: async () => { keys++; return 'private' },
      connect({ onEvent, onFailure }) {
        rx = onEvent
        fail = onFailure
        queueMicrotask(() => rx({ type: 'session.created' }))
        return { close() { closed = true }, send: msg => wire.push(msg), image: () => true, audio() {} }
      },
    },
  })
  await once(child.stdin, 'data')
  assert.deepEqual(d.calls, [])
  assert.equal(keys, 0)
  const receive = (type, args = {}) => rx({ type, ...args })
  async function begin() { packet(child, 'start'); await once(child.stdin, 'data') }
  const click = (id, rev = 1) => receive('tools.call',
    { items: [{ name: 'apply_' + rev, call_id: id, arguments: '{"button":"Increment"}' }] })
  return { d, child, ui, reads, wire, result, controller, receive, begin, click,
    fail: () => fail(new Error('connection lost')), get closed() { return closed } }
}
const heard = 'speech.started'

test('only a selected window, no prefill, credentials, remote URL or drive from tool input', () => {
  validateRealtime(target)
  for (const patch of [{ windowId: '' }, { earlyButton: '打开设置' }, { apiKey: 'x' }, { url: 'https://example.com' }, { mode: 'drive' }, { goal: 'go' }, { provider: 'custom' }, { endpoint: 'ws://127.0.0.1:8080' }]) {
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
  p.receive('speech.committed')
  p.receive('speech.delta', { delta: 'private' })
  p.receive('response.text.delta', { delta: 'find Increment\n' })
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
  p.receive('speech.committed')
  p.receive('response.created')
  p.receive('response.audio.delta', { audio: 'first' })
  p.receive('response.canceled')
  p.receive('response.audio.delta', { audio: 'late' })
  p.receive('speech.completed', { transcript: '停止。' })
  p.click('x', 3)
  packet(p.child, 'resume')
  await delay(10)
  p.receive(heard)
  p.receive('speech.committed')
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
  p.receive('speech.committed')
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
  const asr = 'speech.'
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

test('display sharing is local to the panel and preview cannot grant clicks', async () => {
  assert.throws(() => validateRealtime({ ...target, video: 'display' }))
  const p = await panel()
  p.child.stdout.write('{"event":"start","video":"display","clicks":"no"}\n')
  await once(p.child.stdin, 'data')
  await once(p.child.stdin, 'data')
  assert.equal(p.ui.at(-1).display, 'next')
  assert.equal(p.d.calls.some(c => c.method === 'screenshot'), false)
  packet(p.child, 'jpeg', '/9j/')
  packet(p.child, 'finish')
  assert.equal((await p.result).video, 'display')
  const q = await panel({ ...target, mode: 'preview' })
  const denied = assert.rejects(q.result, /Invalid sharing mode/)
  q.child.stdout.write('{"event":"start","video":"display","clicks":"yes"}\n')
  await denied
})

test('standalone scope changes revoke old sessions and pending work, keeping the original capture', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.stdout.end() },
  })
  const emit = m => child.stdout.write(JSON.stringify(m) + '\n')
  const connections = [], jobs = [], ui = []
  child.stdin.on('data', chunk => ui.push(JSON.parse(chunk)))
  const result = realtimeSession({ ...target, mode: 'preview' }, null, AbortSignal.timeout(4000), metrics(), {
    standalone: true, open: async () => child,
    createClient: () => ({ handle() { return false }, async run(args, signal) {
      jobs.push({ args, signal })
      await once(signal, 'abort')
      return { status: 'interrupted' }
    } }),
    provider: {
      ...mock,
      connect(options) {
        connections.push(options)
        queueMicrotask(() => options.onEvent({ type: 'session.created' }))
        return { close() {}, send() {} }
      },
    },
  })
  await once(child.stdin, 'data')
  emit({ event: 'start', video: 'display', clicks: 'no' })
  await once(child.stdin, 'data')
  assert.deepEqual(connections[0].initial.session.tools, [])
  emit({ event: 'scope', mode: 'global' })
  await delay(5)
  const request = ({ onEvent }) => {
    onEvent({ type: heard })
    onEvent({ type: 'speech.completed', transcript: '跨应用任务' })
    onEvent({ type: 'tools.call',
      items: [{ name: 'computer_use_1', call_id: 'job', arguments: '{"app":"Safari"}' }] })
  }
  request(connections[1])
  await delay(5)
  assert.equal(jobs[0].args.kind, 'task')
  emit({ event: 'scope', mode: 'off' })
  await delay(5)
  assert.ok(jobs[0].signal.aborted)
  assert.deepEqual(connections[2].initial.session.tools, [])
  request(connections[1])
  connections[1].onFailure(new Error('late error'))
  request(connections[2])
  await delay(5)
  assert.equal(jobs.length, 1)
  assert.equal(ui.filter(m => m.ready).length, 1)
  emit({ event: 'finish' })
  await result
})

test('standalone visual clicks require consent, a current frame and a model call without waiting for captions', async () => {
  for (const clicks of ['yes', 'no']) {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(),
      kill() { this.killed = true; this.stdout.end() },
    })
    const ui = []
    let rx, tools, speaker
    child.stdin.on('data', chunk => ui.push(JSON.parse(chunk)))
    const result = realtimeSession({ ...target, mode: 'preview' }, null, AbortSignal.timeout(4000), metrics(), {
      standalone: true, open: async () => child,
      provider: {
        ...mock,
        connect({ onEvent, initial }) {
          rx = onEvent
          tools = initial.session.tools
          speaker = initial.session.voice
          queueMicrotask(() => rx({ type: 'session.created' }))
          return { close() {}, send() {}, image: () => true }
        },
      },
    })
    await once(child.stdin, 'data')
    const emit = e => child.stdout.write(JSON.stringify(e) + '\n')
    const options = JSON.parse(ui[0].voices)
    assert.equal(ui[0].provider, mock.label)
    assert.deepEqual(options, mock.voices)
    const voice = options.find(option => option.label === '清晰').id
    emit({ event: 'start', video: 'display', clicks, voice })
    await once(child.stdin, 'data')
    await once(child.stdin, 'data')
    assert.deepEqual(tools.map(t => t.name), clicks === 'yes' ? ['click_1'] : [])
    assert.equal(speaker, 'clear')
    const click = (call_id, turn, x = 50) => rx({ type: 'tools.call',
      items: [{ call_id, name: 'click_' + turn, arguments: JSON.stringify({ label: '目录', x, y: 330 }) }] })
    const speech = () => rx({ type: heard })
    const final = transcript => rx({ type: 'speech.completed', transcript })
    const points = () => ui.filter(row => row.point)
    speech()
    final('点击目录')
    click('stale', 1)
    await delay(5)
    assert.deepEqual(points(), [])
    packet(child, 'jpeg', '/9j/')
    await delay(5)
    assert.deepEqual(ui.filter(e => e.sentFrames), [{ sentFrames: '1' }])
    speech()
    final('不要点击目录')
    click('negative', 2)
    await delay(5)
    speech()
    click('invalid', 3, -2)
    assert.deepEqual(points(), [])
    rx({ type: 'tools.call',
      items: [{ name: 'click_3', call_id: 'pair', arguments: JSON.stringify({ label: '目录', x: '50 330' }) }] })
    await delay(5)
    if (clicks === 'yes') {
      const [request] = points()
      assert.equal(request.x, '50')
      emit({ event: 'point', id: request.point, status: 'dispatched' })
      await delay(5)
      click('duplicate', 3)
      await delay(5)
      assert.equal(points().length, 1)
      speech()
      final('回上一页吧')
      click('aborted', 4)
      await delay(5)
      rx({ type: 'response.canceled' })
      assert.equal(ui.find(row => row.cancelPoint).cancelPoint, points()[1].point)
      await delay(0)
      speech()
      final('点一下目录')
      click('permission', 5)
      await delay(5)
      emit({ event: 'point', id: points()[2].point, status: 'needs-accessibility' })
      await delay(5)
      assert.match(ui.at(-1).status, /辅助功能/)
    } else assert.deepEqual(points(), [])
    packet(child, 'finish')
    assert.equal((await result).metrics.dispatched, clicks === 'yes' ? 1 : 0)
  }
})

test('hosted screen clicks require DSH approval and one exact on-screen window', async () => {
  const d = fixture(), signal = AbortSignal.timeout(2000)
  const bounds = { x: -800, y: 20, width: 600, height: 420 }
  d.windows[1].bounds = bounds
  d.connect = async args => {
    assert.equal(args.app, '813')
    return { windows: d.windows, appHandle: 'app' }
  }
  const driver = windowDriver(d)
  const hit = { pid: '813', left: '-800', top: '20', width: '600', height: '420', px: '-500', py: '125' }
  const attempt = (params = hit) => driver.clickWindow(params, signal, metrics())
  await assert.rejects(attempt({ ...hit, px: '700' }), /geometry/)
  d.windows.push({ ...d.windows[1], windowId: 'copy' })
  await assert.rejects(attempt(), /Ambiguous/)
  d.windows.pop()
  const approve = d.approve
  d.approve = async () => false
  await assert.rejects(attempt(), /denied/)
  d.approve = async () => { d.windows[1].bounds = { ...bounds, x: -730 }; return true }
  await assert.rejects(attempt(), /changed/)
  d.windows[1].bounds = bounds
  assert.equal(d.calls.filter(c => c.method === 'click').length, 0)
  d.approve = approve
  assert.equal((await attempt()).status, 'dispatched')
  assert.equal(d.approvals.length, 1)
  assert.deepEqual(d.calls.find(c => c.method === 'click').params,
    { appHandle: 'app', windowId: 'main', x: 500, y: 250, relative: true })
})

test('an unconfigured standalone panel can finish or type but cannot start sharing', async () => {
  for (const event of ['finish', 'start']) {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.stdout.end() },
    })
    const ui = []
    child.stdin.on('data', chunk => {
      ui.push(JSON.parse(chunk))
      packet(child, event)
    })
    const result = realtimeSession(target, null, AbortSignal.timeout(2000), metrics(), {
      standalone: true, open: async () => child, provider: null,
    })
    if (event === 'finish') assert.equal((await result).images, 0)
    else await assert.rejects(result, /No realtime provider/)
    assert.equal(ui.length, 1)
    assert.equal(ui[0].providerID, undefined)
  }
})
