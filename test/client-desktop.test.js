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
    return await approve(text) ? 'result' : 'no'
  })
  client.handle({ event: 'task', text: '整理表格' })
  await tick()
  const id = updates.find(e => e.approval).approval
  assert.ok(client.handle({ event: 'approval', id, allow: 'yes' }))
  await tick()
  assert.ok(updates.some(e => e.result === 'result'))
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
