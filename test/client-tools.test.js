import test from 'node:test'
import assert from 'node:assert/strict'
import { createActions } from '../src/realtime/actions.js'
import { metrics } from '../src/run.js'

function setup(enabled = true) {
  const jobs = [], responses = []
  const actions = createActions({
    stats: metrics(), signal: new AbortController().signal, feedback() {},
    screen: { enabled, task: async (task, signal) => {
      jobs.push({ task, signal })
      return { status: task.kind === 'open' ? 'dispatched' : 'prepared' }
    } },
    send: e => responses.push(e),
  })
  let id = 0
  const call = (name, args = {}, rev = 1) => actions.accept([{
    name: name + '_' + rev, call_id: String(++id), arguments: JSON.stringify(args),
  }])
  return { jobs, actions, call, responses }
}

test('client requires opt-in and a final utterance, never a model-generated goal', async () => {
  assert.deepEqual(setup(false).actions.definitions(), [])
  const { jobs, actions, call } = setup()
  await call('computer_use')
  actions.speech()
  const done = call('computer_use', { goal: 'other', mode: 'drive' })
  actions.committed()
  assert.equal(jobs.length, 0)
  actions.committed('请把表格里的数字加起来')
  await done
  assert.deepEqual(jobs[0].task, { op: 'computer_use', kind: 'task', transcript: '请把表格里的数字加起来', opened: undefined })
  await call('computer_use')
  assert.equal(jobs.length, 1)
})

test('launch can continue to search or a complete task without another voice turn', async () => {
  const { jobs, actions, call } = setup()
  actions.speech()
  actions.committed('Could you bring up Safari and find the transit map?')
  await call('open_app', { app: 'Safari' })
  await call('open_app', { app: 'Safari' })
  await call('web_search', { query: 'transit map' })
  await call('web_search', { query: 'transit map' })
  assert.deepEqual(jobs.map(j => j.task.kind), ['open', 'search'])
  assert.equal(jobs[1].task.opened, 'Safari')
})

test('cancel queued tools on barge-in and never forward a URL, extra parameter or path as an app', async () => {
  const { jobs, actions, call } = setup()
  actions.speech()
  const pending = call('open_app', { app: 'Calculator' })
  actions.speech()
  await pending
  actions.committed('这段说的是什么意思')
  await call('computer_use')
  await call('open_app', { app: '../system' }, 2)
  await call('open_app', { app: 'file:///bin/sh' }, 2)
  await call('web_search', { query: 'q', url: 'https://example.com' }, 2)
  assert.deepEqual(jobs, [])
})
