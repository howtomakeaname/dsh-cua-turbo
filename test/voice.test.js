import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { voiceSession, validateVoice } from '../src/voice/session.js'
import { metrics, run } from '../src/run.js'
import { fixture, finish, output } from './fixture.js'

const args = { op: 'voice', app: 'Demo', windowId: 'main', mode: 'background' }
const send = (child, event, goal = '', until = '') => child.stdout.write(JSON.stringify({ event, goal, until }) + '\n')

async function panel(driver = fixture(), target = args) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), killed: false,
    kill() { this.killed = true; this.stdout.end() },
  })
  const controller = new AbortController()
  driver.execute = (task, signal, stats) => run(task, driver, signal, stats)
  const response = voiceSession(target, driver, controller.signal, metrics(), async () => child)
  const [setup] = await once(child.stdin, 'data')
  assert.deepEqual(JSON.parse(setup), { app: 'Demo', windowId: 'main', mode: target.mode ?? 'preview' })
  send(child, 'ready')
  return { child, response, driver, controller }
}

test('only explicit macOS window targets are allowed, never a model-supplied transcript or system input', () => {
  for (const patch of [{ windowId: '' }, { app: 'a\nb' }, { goal: 'click' }, { until: 'Done' }, { mode: 'drive' },
    { vision: true }, { app: '\u202eDemo' }, { rounds: 1 }]) {
    assert.throws(() => validateVoice({ ...args, ...patch }))
  }
})

test('six reviewed instructions share one window, receipts stay in the tool and feedback contains no content', async () => {
  const { child, response, driver } = await panel()
  for (let i = 1; i <= 6; i++) {
    send(child, 'confirm', '点击“Increment”', 'Count ' + i)
    const [feedback] = await once(child.stdin, 'data')
    assert.match(JSON.parse(feedback).result, /匹配/)
    assert.doesNotMatch(feedback.toString(), /Count|Increment/)
  }
  send(child, 'finish')
  const result = await response
  assert.equal(result.turns.length, 6)
  assert.equal(result.status, 'matched')
  assert.equal(result.metrics.dispatched, 6)
  assert.equal(child.killed, true)
  assert.equal(driver.calls.filter(c => c.method === 'invoke' && c.params.appHandle && c.params.elementId).length, 6)
  assert.equal(driver.calls.filter(c => c.method === 'invoke' && c.params.windowId !== undefined).length, 0)
})

test('no recognition draft, confirmation replay or permission denial can cause input', async () => {
  for (const event of ['partial', 'confirm', 'denial']) {
    const { child, response, driver } = await panel()
    const rejected = assert.rejects(response, /Unexpected voice|Approval denied/)
    if (event === 'denial') {
      driver.approve = async () => false
      send(child, 'confirm', 'increase')
    } else {
      send(child, event, '点击“Increment”')
      if (event === 'confirm') send(child, event, '点击“Increment”')
    }
    await rejected
    assert.ok(!driver.calls.some(c => c.method === 'invoke'))
    assert.equal(child.killed, true)
  }
})

test('a panel stop, DSH cancellation or broken pipe aborts a live planner without waiting for more output', async () => {
  for (const event of ['stop', 'abort', 'eof']) {
    const { child, response, driver, controller } = await panel()
    const { promise, resolve } = Promise.withResolvers()
    driver.plan = async function* (_, signal) {
      resolve()
      await once(signal, 'abort')
      signal.throwIfAborted()
    }
    const rejected = assert.rejects(response, /stopped|aborted/i)
    send(child, 'confirm', 'increase')
    await promise
    if (event === 'stop') send(child, 'stop')
    if (event === 'abort') controller.abort()
    if (event === 'eof') child.stdout.end()
    await rejected
    assert.ok(!driver.calls.some(c => c.method === 'invoke'))
    assert.equal(child.killed, true)
  }
})

test('preview is the default and never performs input', async () => {
  const { child, response } = await panel(fixture(), { ...args, mode: undefined })
  send(child, 'confirm', '点击“Increment”')
  await once(child.stdin, 'data')
  send(child, 'finish')
  const result = await response
  assert.equal(result.status, 'preview')
  assert.equal(result.metrics.dispatched, 0)
})

test('a confirmation without a receipt still runs a bounded multi-round task', async () => {
  const { child, response, driver } = await panel()
  const tasks = []
  const execute = driver.execute
  driver.execute = (task, signal, stats) => { tasks.push(task); return execute(task, signal, stats) }
  let planned = 0
  driver.plan = async function* () {
    planned++
    yield output(planned === 1 ? 'find Increment\nrefresh\n' : 'find Increment\ndone\n')
    yield finish
  }
  send(child, 'confirm', 'increase twice', '')
  await once(child.stdin, 'data')
  send(child, 'finish')
  const result = await response
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].rounds, 4)
  assert.ok(!('until' in tasks[0]))
  assert.equal(planned, 2)
  assert.equal(result.turns[0].rounds, 2)
  assert.equal(result.turns[0].dispatched, 2)
})
