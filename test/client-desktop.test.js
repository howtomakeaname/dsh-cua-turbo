import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { createDesktop, draft } from '../src/client/controller.js'
import { metrics } from '../src/run.js'

function fixture(run, open) {
  const ctl = new AbortController(), updates = []
  const client = createDesktop(e => updates.push(e), ctl.signal, { start: async () => ({ run }), open })
  return { ctl, updates, client }
}

test('search and OS request overlap, links are local only, dispatch has its own clock', async () => {
  const opened = Promise.withResolvers(), searched = Promise.withResolvers()
  const order = []
  const { client, ctl, updates } = fixture(async (kind, query) => {
    order.push(kind, query)
    await opened.promise
    return [{ title: 'Sample', url: 'https://example.org/a' }]
  }, async (app, query) => {
    order.push(app, query)
    await searched.promise
  })
  const stats = metrics()
  const result = client.run({ kind: 'search', app: 'Safari', query: 'stars' }, ctl.signal, stats)
  await tick()
  assert.deepEqual(order, ['Safari', 'stars', 'search', 'stars'])
  searched.resolve()
  opened.resolve()
  const receipt = await result
  assert.equal(receipt.status, 'prepared')
  assert.ok(!JSON.stringify(receipt).includes('example.org'))
  assert.equal(stats.dispatched, 1)
  assert.ok(stats.firstInputMs >= 0)
  assert.ok(updates.some(e => e.result?.includes('https://example.org/a')))
  ctl.abort()
})

test('voice takeover revokes approval and prevents stale results from replacing the next task', async () => {
  let accepted
  const { client, ctl, updates } = fixture(async (_, text, signal, approve) => {
    accepted = await approve('Approve ' + text)
    return 'stale'
  })
  const voice = new AbortController()
  const result = client.run({ kind: 'task', transcript: 'edit' }, voice.signal, metrics())
  await tick()
  const id = updates.find(e => e.approval).approval
  client.handle({ event: 'approval', id: 'wrong', allow: 'yes' })
  voice.abort()
  client.handle({ event: 'approval', id, allow: 'yes' })
  assert.equal((await result).status, 'interrupted')
  assert.equal(accepted, false)
  assert.ok(!updates.some(e => e.result === 'stale'))
  ctl.abort()
})

test('typing uses the same worker and requires no voice session', async () => {
  const { client, updates, ctl } = fixture(async (_, text, signal, approve) => {
    return { answer: await approve(text) ? 'result' : 'no' }
  })
  client.handle({ event: 'task', text: '整理表格' })
  await tick()
  const id = updates.find(e => e.approval).approval
  assert.ok(client.handle({ event: 'approval', id, allow: 'yes' }))
  await tick()
  assert.ok(updates.some(e => e.result?.endsWith('result') && e.task === 'DSH 没有调用电脑工具'))
  assert.ok(updates.some(e => e.activity === 'DSH 窗口回执 0 次，输入 0 次'))
  ctl.abort()
})

test('desktop progress counts native receipts separately from model requests', async () => {
  const { client, updates, ctl } = fixture(async (_, text, signal, approve, progress) => {
    progress('DSH 已请求工具 · 等待回执')
    progress('DSH 回执 1 次 · 输入 0 次')
    return { summary: { calls: 2, inputs: 1, status: 'dispatched' } }
  })
  await client.run({ kind: 'task', transcript: '查找标题' }, ctl.signal, metrics())
  assert.deepEqual(updates.filter(e => e.activity).map(e => e.activity), [
    '等待 DSH 调用电脑工具', 'DSH 回执 1 次 · 输入 0 次', 'DSH 窗口回执 2 次，输入 1 次',
  ])
  ctl.abort()
})

test('draft filters credentialed links, unsafe schemes and duplicate addresses', () => {
  const result = draft(['file:///private/test', 'https://user@site.example', 'https://site.example',
    'https://site.example/', 'javascript:1', 'http://site.example'].map(url => ({ title: 'test', url })))
  assert.equal(result, 'test\nhttps://site.example/')
})

test('stop cancels online work without attempting a second action', async () => {
  let runs = 0
  const { client, ctl } = fixture(async (_, text, signal) => {
    runs++
    await once(signal, 'abort')
    signal.throwIfAborted()
  })
  const result = client.run({ kind: 'task', transcript: 'look up' }, ctl.signal, metrics())
  await tick()
  client.handle({ event: 'cancel' })
  assert.equal((await result).status, 'interrupted')
  assert.equal(runs, 1)
  ctl.abort()
})

test('hosted window and public search tasks keep the original DSH connection', async () => {
  const { hostedClient } = await import('../src/client/hosted.js')
  const calls = [], agent = {}, stop = new AbortController()
  const ctx = { tools: {
    get: name => name === 'web_search',
    async execute(request) {
      assert.equal(request.agent, agent)
      calls.push(request.calls[0].name)
      return { results: [{ result: { value: { sources: [{ title: 'A', url: 'https://example.org' }] } } }] }
    },
  } }
  const base = {
    async execute(args) { calls.push(args); return { status: 'matched', metrics: { dispatched: 2 } } },
    async connect(args) { calls.push(args); return { appHandle: '1', windows: [] } },
  }
  const client = hostedClient(ctx, { agent }, base, {
    start: () => assert.fail('unexpected extra worker'), launch: async () => calls.push('launch'),
  })(() => {}, stop.signal)
  const submit = args => client.run(args, stop.signal, metrics())
  assert.equal((await submit({ kind: 'window', app: 'Example', transcript: '填入时间' })).status, 'matched')
  assert.equal((await submit({ kind: 'search', query: 'weather', app: 'Safari' })).status, 'prepared')
  assert.deepEqual(calls[0], { op: 'task', app: 'Example', goal: '填入时间', mode: 'background' })
  assert.deepEqual(calls[1], { op: 'windows', app: 'Safari' })
  assert.deepEqual(calls.slice(2).sort(), ['launch', 'web_search'])
  stop.abort()
})

test('an explicit article count survives a tool call that only contains the topic', async () => {
  const sources = Array.from({ length: 6 }, (_, i) => ({ title: 'title', url: 'https://example.com/' + i }))
  const { client, ctl, updates } = fixture(async () => sources)
  for (const [transcript, count] of [
    ['有关极光的科普文章，帮忙找两篇吧', 2], ['请搜一下二次元资源', 3],
    ['Please find four links for me', 4], ['帮我找 1 条关于 2026 年的新闻', 1],
  ]) {
    await client.run({ kind: 'search', query: 'topic', transcript }, ctl.signal, metrics())
    const links = updates.filter(e => e.result).at(-1).result.match(/https:/g)
    assert.equal(links.length, count)
  }
  ctl.abort()
})
