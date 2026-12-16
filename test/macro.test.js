import test from 'node:test'
import assert from 'node:assert/strict'
import { run, validate } from '../src/run.js'
import { fixture, output, finish } from './fixture.js'

const base = { op: 'macro', app: 'Fixture', mode: 'background' }

test('macro validates its steps and rejects extra fields', () => {
  for (const steps of [undefined, [], new Array(13).fill({ do: 'wait 1' }), [{ do: 'wait 1', nope: 1 }],
    [{ do: '' }], [{ do: 'refresh' }], [{}], [{ do: 'wait 1', timeoutMs: 0 }], [{ do: 'wait 1' }, { do: 'wait 1', id: 'step-1' }]]) {
    assert.throws(() => validate({ ...base, steps }))
  }
  assert.doesNotThrow(() => validate({ ...base, steps: [{ do: 'wait 1' }] }))
  assert.throws(() => validate({ ...base, steps: [{ do: 'wait 1' }], until: 'x' }))
})

test('macro runs sequential steps and waits for each when condition', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "Increment"\n- [3] AXTextField focused\nCount 0'
  const call = d.call
  d.call = async (method, params, signal) => {
    if (method === 'invoke' && params.elementId === '1') {
      await call(method, params, signal)
      if (!d.tree.includes('"Next"')) d.tree += '\n- [4] AXButton "Next"'
      return { dispatched: true }
    }
    if (method === 'invoke' && params.elementId === '4') {
      await call(method, params, signal)
      d.tree += '\nFinished'
      return { dispatched: true }
    }
    return call(method, params, signal)
  }
  const result = await run({ ...base, windowId: 'main', timeoutMs: 5, steps: [
    { id: 'first', do: 'invoke 1', expect: 'Count 1' },
    { id: 'second', when: 'Next', do: 'invoke 4', expect: 'Finished' },
  ] }, d, new AbortController().signal)
  assert.equal(result.status, 'matched')
  assert.equal(result.completed, 2)
  assert.deepEqual(result.macroSteps.map(step => step.id), ['first', 'second', 'second'])
  assert.equal(d.calls.filter(call => call.method === 'invoke').length, 2)
  assert.match(result.tree, /Finished/)
})

test('macro stops without input when its when condition times out', async () => {
  const d = fixture()
  const result = await run({ ...base, windowId: 'main', timeoutMs: 1, steps: [
    { when: 'This text never appears', do: 'invoke 1', expect: 'Count 1' },
  ] }, d, new AbortController().signal)
  assert.equal(result.status, 'timeout')
  assert.equal(result.completed, 0)
  assert.equal(d.calls.some(call => call.method === 'invoke'), false)
})

test('macro defaults to preview and never sends input without background', async () => {
  const d = fixture()
  const result = await run({ ...base, mode: undefined, windowId: 'main', timeoutMs: 2,
    steps: [{ do: 'invoke 1' }] }, d, new AbortController().signal)
  assert.equal(result.status, 'preview')
  assert.equal(result.completed, 0)
  assert.equal(result.steps[0].commands, 1)
  assert.equal(d.calls.some(call => call.method === 'invoke'), false)
})

test('macro returns the failed step without running the next one', async () => {
  const d = fixture()
  const result = await run({ ...base, windowId: 'main', timeoutMs: 1, steps: [
    { id: 'bad', do: 'invoke 2', expect: 'Impossible receipt' },
    { id: 'later', do: 'invoke 1' },
  ] }, d, new AbortController().signal)
  assert.notEqual(result.status, 'matched')
  assert.equal(result.completed, 0)
  assert.equal(d.calls.filter(call => call.method === 'invoke').length, 1)
  assert.equal(result.macroSteps.some(step => step.id === 'later'), false)
})

test('macro falls back to the task planner after a timeout when a goal is given', async () => {
  const d = fixture()
  let seen
  d.plan = async function* (request) {
    seen = request
    yield output('invoke 1\n')
    yield finish
  }
  const result = await run({ ...base, windowId: 'main', timeoutMs: 1, goal: '把计数加一', steps: [
    { id: 'missing', when: 'Never appears', do: 'invoke 1' },
  ] }, d, new AbortController().signal)
  assert.equal(result.fallback, 'task')
  assert.match(seen.goal, /把计数加一/)
  assert.match(seen.goal, /还没有已核验的步骤/)
  assert.ok(d.calls.some(call => call.method === 'invoke'))
})

test('pulse gates AX observations on screenshot hash changes', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "Increment"\nCount 0'
  const call = d.call
  let shots = 0
  d.call = async (method, params, signal) => {
    if (method === 'screenshot') {
      shots++
      return { type: 'image', attachment: { attachmentId: 'shot:' + d.tree } }
    }
    return call(method, params, signal)
  }
  setTimeout(() => { d.tree += '\n- [9] AXStaticText "Ready"' }, 20)
  const result = await run({ ...base, windowId: 'main', pulse: true, timeoutMs: 500, steps: [
    { when: 'Ready', do: 'invoke 1' },
  ] }, d, new AbortController().signal)
  assert.equal(result.status, 'matched')
  assert.ok(shots >= 2)
  assert.equal(d.calls.filter(call => call.method === 'invoke').length, 1)
})

test('pulse is only accepted on macro and must be boolean', () => {
  assert.doesNotThrow(() => validate({ ...base, steps: [{ do: 'wait 1' }], pulse: true }))
  assert.throws(() => validate({ ...base, steps: [{ do: 'wait 1' }], pulse: 1 }))
  assert.throws(() => validate({ op: 'act', app: 'Fixture', plan: 'wait 1', pulse: true }))
})
