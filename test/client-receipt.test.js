import test from 'node:test'
import assert from 'node:assert/strict'
import { evidence, failedReceipt, outcome, windowTask, withinBudget, localConsent, timeline } from '../src/client/receipt.js'
import { createDesktop } from '../src/client/controller.js'
import { metrics } from '../src/run.js'

const request = { app: 'Writer', goal: 'Edit the report and verify it' }
test('display only real input acknowledgements and preserve a common time origin', () => {
  const trace = { firstToolMs: 231, firstReadMs: 330, firstAckMs: 412, totalMs: 1620 }
  assert.equal(timeline(undefined, 1), '')
  assert.doesNotMatch(timeline(trace, 0), /输入/)
  assert.match(timeline(trace, 1), /调工具 0.23s .*读窗口 0.33s .*首个输入回执 0.41s .*总计 1.62s/)
})
test('only the active standalone computer task grants private DSH requests', () => {
  const agent = {}
  for (const id of ['cua-app-access', 'cua-flow-action']) {
    const q = { id, intent: { kind: 'approval' } }
    const req = { agent, questions: [q] }
    for (const kind of ['task', 'window']) {
      const job = { agent, kind }
      assert.equal(localConsent(job, req, true), 'allow')
      assert.equal(localConsent(job, req, false), 'ask')
      assert.equal(localConsent({ ...job, stopped: true }, req, true), 'deny')
      assert.throws(() => localConsent(job, { ...req, agent: {} }, true))
      assert.throws(() => localConsent(job, { agent, questions: [q, q] }, true))
      assert.throws(() => localConsent(job, { agent, questions: [{ ...q, id: 'unrelated' }] }, true))
    }
    assert.equal(localConsent({ agent, kind: 'search' }, req, true), 'deny')
  }
})

test('a post-input error retains only the plugin counter and never allows a replay', async () => {
  const failure = failedReceipt(new Error('Window changed. (3 acknowledged inputs. Inspect before retrying.)'))
  const log = evidence()
  log.add(await windowTask(request, async () => failure, () => assert.fail('unexpected retry'), AbortSignal.timeout(2000)))
  assert.equal(outcome(log.summary), 'unverified')
  assert.equal(log.summary.inputs, 3)
  assert.equal(failedReceipt(new Error('3 acknowledged inputs')).metrics.dispatched, 0)
  assert.equal(failedReceipt(undefined).metrics.dispatched, 0)
})
test('bounded extra calls require input and a partial run is never matched', () => {
  const receipt = evidence()
  receipt.add({ status: 'observed', metrics: { reads: 30 } })
  assert.equal(withinBudget(12, receipt.summary), true)
  assert.equal(withinBudget(13, receipt.summary), false)
  receipt.add({ status: 'matched', metrics: { dispatched: 3 } })
  assert.equal(withinBudget(24, receipt.summary), true)
  assert.equal(withinBudget(25, receipt.summary), false)
  for (const stopped of ['deadline', 'budget']) {
    assert.equal(outcome({ ...receipt.summary, stopped }), 'unverified')
  }
})
const window = { title: 'Report.odt', windowId: 'w2', isOnScreen: true }
const first = {
  status: 'select-window', metrics: { dispatched: 0 },
  windows: [{ title: 'Popup', windowId: 'w1', isOnScreen: true }, { ...window, isOnScreen: false }, window],
}

test('only a current selection with zero prior inputs can restart the task', async () => {
  const calls = []
  const result = await windowTask(request, async args => {
    calls.push(args)
    if (calls.length === 1) return first
    if (args.op === 'windows') return { windows: [window] }
    return { status: 'matched' }
  }, async (_, titles) => {
    assert.deepEqual(titles, ['Popup  ·  #w1', 'Report.odt  ·  #w2'])
    return 1
  }, new AbortController().signal)
  assert.equal(result.status, 'matched')
  assert.deepEqual(calls, [
    { ...request, op: 'task', mode: 'background' },
    { app: request.app, op: 'windows' },
    { ...request, op: 'task', mode: 'background', windowId: 'w2' },
  ])
})

test('cancellation, a changed title or missing acknowledgement never authorizes replay', async () => {
  for (const [metrics, choice] of [[{ dispatched: 1 }, 1], [undefined, 1], [first.metrics, false],
    [first.metrics, true], [first.metrics, 2], [first.metrics, 1]]) {
    let tasks = 0
    const result = await windowTask(request, async args => {
      if (args.op === 'windows') return { windows: [{ ...window, title: 'Other file' }] }
      tasks++
      return { ...first, metrics }
    }, async () => choice, new AbortController().signal)
    assert.equal(tasks, 1)
    assert.equal(result.status, 'select-window')
  }
})

test('no prose or successful observation can stand in for dispatched input', async () => {
  const receipt = evidence()
  const events = []
  const ctl = new AbortController()
  const client = createDesktop(e => events.push(e), ctl.signal, {
    start: async () => ({ run: async () => ({ summary: receipt.summary, answer: '已完成' }) }),
    open: async () => assert.fail('unexpected launch'),
  })
  async function check(status, count) {
    const stats = metrics()
    const output = await client.run({ kind: 'task', transcript: 'edit' }, ctl.signal, stats)
    assert.equal(output.status, status)
    assert.equal(stats.dispatched, count)
    assert.ok(!output.tree.includes('已完成'))
  }
  await check('no-call', 0)
  receipt.add(first)
  await check('select-window', 0)
  receipt.add({ status: 'observed', metrics: { reads: 2, dispatched: 0 } })
  await check('observed', 0)
  receipt.add({ status: 'dispatched', metrics: { dispatched: 3 } })
  await check('dispatched', 3)
  receipt.add(undefined, true)
  receipt.add({ status: 'observed' })
  await check('unverified', 3)
  assert.equal(outcome(receipt.summary), 'unverified')
  ctl.abort()
})
