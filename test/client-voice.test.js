import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { metrics } from '../src/run.js'
import { conversation } from '../src/realtime/session.js'
import { createDesktop } from '../src/client/controller.js'

function session(options = {}) {
  const updates = [], calls = [], responses = []
  const stop = new AbortController()
  const notify = e => updates.push(e)
  const done = Promise.withResolvers()
  const desk = createDesktop(notify, stop.signal, {
    async open() { calls.push('open') },
    start: async () => ({ run(kind, text) { calls.push({ kind, text }); return done.promise } }),
  })
  const live = conversation({ signal: stop.signal, stats: metrics(), notify,
    screen: { enabled: true, task: desk.run, click: async () => ({ status: 'blocked' }), ...options },
    send: e => responses.push(e), fail: e => assert.fail(e) })
  function hear(kind, transcript) {
    live.receive({ type: 'conversation.item.input_audio_transcription.' + kind, transcript })
  }
  let id = 0
  function tool(name, params = {}) {
    live.receive({ type: 'response.function_call_arguments.done', items: [{
      name: name + '_1', call_id: String(++id), arguments: JSON.stringify(params),
    }] })
  }
  function speak(delta = '操作完成') {
    live.receive({ type: 'response.created' })
    live.receive({ type: 'response.output_audio.delta', audio: 'sample' })
    live.receive({ type: 'response.output_text.delta', delta })
    live.receive({ type: 'response.done' })
  }
  hear('started')
  return { calls, desk, updates, responses, live, hear, tool, done, speak, stop }
}

test('a constraint blocks shortcuts and requires local review of the entire transcript', async () => {
  for (const allow of ['yes', 'no']) {
    const p = session()
    const text = '读一下这份文件，别打开网址，把统计结果填到表格里'
    p.hear('delta', '读一下这份文件，别打开')
    p.tool('open_app', { app: 'Safari' })
    p.tool('click', { label: 'Link', point: '100 100' })
    p.tool('computer_use')
    p.hear('completed', text)
    await tick()
    assert.deepEqual(p.calls, [])
    const review = p.updates.find(e => e.approval)
    assert.ok(review.detail.endsWith(text))
    p.desk.handle({ event: 'approval', id: review.approval, allow })
    p.done.resolve({ summary: { calls: 1, inputs: 2, status: 'dispatched' } })
    await p.live.settle()
    assert.deepEqual(p.calls, allow === 'yes' ? [{ kind: 'task', text }] : [])
    p.stop.abort()
  }
})

test('a full cancellation after a constraint still revokes the task without prompting', async () => {
  const p = session()
  p.hear('delta', '别打开')
  p.tool('computer_use')
  p.hear('completed', '别打开，算了，取消操作')
  await p.live.settle()
  assert.deepEqual(p.calls, [])
  assert.ok(!p.updates.some(e => e.approval))
  p.stop.abort()
})

test('unverified desktop replies cannot play inferred completion, normal conversation resumes', async () => {
  const p = session()
  p.hear('completed', '帮我编辑文件')
  p.tool('computer_use')
  await tick()
  p.speak()
  p.done.resolve({ summary: { calls: 17, inputs: 7, stopped: 'budget', status: 'observed' } })
  await p.live.settle()
  p.speak()
  assert.ok(!p.updates.some(e => e.play || e.answer === '操作完成'))
  assert.ok(p.updates.some(e => e.result?.includes('输入 7 次，已到调用上限')))
  p.hear('started')
  p.hear('completed', '这是什么')
  p.speak('这是一个文档窗口。')
  assert.ok(p.updates.some(e => e.play))
  assert.ok(p.updates.at(-1).status.includes('未调用电脑工具'))
  p.stop.abort()
})

test('a spoken tool claim without a call never reaches the caption or speaker', async () => {
  for (const text of ['我已调用工具', '操作完成', 'I called the Computer Use tool', '已经打开飞书', '']) {
    const p = session()
    p.hear('completed', '把浏览器切到飞书')
    p.speak(text)
    assert.ok(!p.updates.some(e => e.play || (text && e.answer === text)))
    assert.match(p.updates.at(-1).status, /未调用电脑工具/)
    assert.deepEqual(p.calls, [])
    p.stop.abort()
  }
})

test('audio arriving before a late tool stays silent, even for app launches and clicks', async () => {
  for (const [name, args] of [['open_app', { app: 'Chrome' }], ['click', { label: 'Help', point: '1 2' }], ['computer_use', {}]]) {
    const p = session()
    p.hear('completed', '帮我切换一下')
    p.live.receive({ type: 'response.created' })
    p.live.receive({ type: 'response.output_audio.delta', audio: 'hold' })
    p.live.receive({ type: 'response.output_text.delta', delta: '这就来' })
    p.tool(name, args)
    p.done.resolve({ summary: { calls: 1, inputs: 1, status: 'matched' } })
    await p.live.settle()
    p.speak('这就来')
    assert.ok(!p.updates.some(e => e.play || e.answer === '这就来'))
    assert.ok(p.updates.some(e => e.activity === 'Seed 工具请求 · ' + name))
    p.stop.abort()
  }
})

test('ordinary speech streams after final text and user transcript, before audio ends', () => {
  const p = session()
  p.live.receive({ type: 'response.created' })
  p.live.receive({ type: 'response.output_audio.delta', audio: 'first' })
  p.live.receive({ type: 'response.output_text.done', text: '这是一个文档窗口。' })
  assert.ok(!p.updates.some(e => e.play))
  p.hear('completed', '这是什么？')
  p.live.receive({ type: 'response.output_audio.delta', audio: 'second' })
  assert.deepEqual(p.updates.filter(e => e.play).map(e => e.play), ['first', 'second'])
  p.stop.abort()
})

test('interrupted, inconsistent, or oversized desktop replies are discarded', () => {
  for (const reason of ['takeover', 'cancel', 'overflow', 'mismatch', 'newTurn']) {
    const p = session({ enabled: false })
    p.hear('completed', '这是什么')
    p.live.receive({ type: 'response.created' })
    p.live.receive({ type: 'response.output_audio.delta', audio: 'pending' })
    p.live.receive({ type: 'response.output_text.delta', delta: '文档' })
    if (reason === 'takeover') p.live.takeover(true)
    if (reason === 'cancel') p.live.receive({ type: 'response.canceled' })
    if (reason === 'overflow') p.live.receive({ type: 'response.output_audio.delta', audio: 'a'.repeat(705000) })
    if (reason === 'mismatch') p.live.receive({ type: 'response.output_text.done', text: '已打开' })
    if (reason === 'newTurn') p.hear('started')
    p.live.receive({ type: 'response.done' })
    assert.ok(!p.updates.some(e => e.play), reason)
    p.stop.abort()
  }
})
