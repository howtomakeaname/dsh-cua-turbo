import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { metrics } from '../src/run.js'
import { conversation } from '../src/realtime/session.js'
import { createDesktop } from '../src/client/controller.js'

function session() {
  const updates = [], calls = [], responses = []
  const stop = new AbortController()
  const notify = e => updates.push(e)
  const done = Promise.withResolvers()
  const desk = createDesktop(notify, stop.signal, {
    async open() { calls.push('open') },
    start: async () => ({ run(kind, text) { calls.push({ kind, text }); return done.promise } }),
  })
  const live = conversation({ signal: stop.signal, stats: metrics(), notify,
    screen: { enabled: true, task: desk.run, click: async () => calls.push('click') },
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
  function speak() {
    live.receive({ type: 'response.created' })
    live.receive({ type: 'response.output_audio.delta', audio: 'sample' })
    live.receive({ type: 'response.output_text.delta', delta: '操作完成' })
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
  p.speak()
  assert.ok(p.updates.some(e => e.play))
  assert.ok(p.updates.at(-1).status.includes('未调用电脑工具'))
  p.stop.abort()
})
