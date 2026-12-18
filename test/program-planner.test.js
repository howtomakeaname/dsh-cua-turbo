import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../src/plugin.js'
import { connectFlow } from '../src/ptc.js'
import { fixture, finish, output } from './fixture.js'

const task = { op: 'task', app: 'Fixture', goal: 'Increment the counter once' }
function program(stream) {
  const d = fixture(), requests = [], events = {}, bindings = {}, disposers = []
  const agent = { model: { current: () => ({ provider: 'local', model: 'selected' }) }, session: { id: 'isolated' } }
  const controller = new AbortController()
  const exec = { agent, parent: { token: {} }, signal: controller.signal }
  const ctx = {
    on(event, fn) { events[event] = fn },
    inject() {},
    effect(setup) { disposers.push(setup()) },
    get(key) {
      if (key === 'userQuestions') return bindings.userQuestions
      if (key === 'llm') return { stream(options) { requests.push(options); return stream(options) } }
    },
    tools: {
      get: name => name === 'run_code' ? {} : undefined,
      register(entry) { bindings[entry.name] = entry },
    },
  }
  apply(ctx)
  const invoke = (args, params = exec) => bindings.cua_flow.execute(args, params)
  const tools = { cua: ({ method, params }) => d.call(method, params, exec.signal), cua_flow: invoke }
  return { d, tools, events, invoke, exec, controller, requests, bindings, flow: connectFlow(() => tools) }
}

test('Deep PTC previews use the selected host stream, including fragmented lines and a final tail', async () => {
  const p = program(async function* () {
    yield output('find In')
    yield output('crement\ndone')
    yield finish
  })
  const value = await p.flow(task)
  assert.equal(value.status, 'preview')
  assert.equal(value.stopReason, 'done')
  assert.equal(value.stepCount, 1)
  assert.deepEqual(value.trace.map(step => step.op), ['find'])
  assert.equal(value.metrics.dispatched, 0)
  assert.equal(p.requests.length, 1)
  assert.equal(p.requests[0].model, 'selected')
  assert.equal(p.requests[0].sessionId, 'isolated')
  assert.equal(p.requests[0].signal.aborted, true)
  assert.equal((await p.flow({ op: 'history' })).runs.length, 1)
})

test('Deep PTC passes the Windows UIA platform through to the host planner', async () => {
  const p = program(async function* () { yield output('done\n'); yield finish })
  p.d.caps.platform = 'windows'
  p.d.tree = '- [7/400/-2] Button "Increment" patterns=["Invoke"]'
  assert.equal((await p.flow(task)).status, 'preview')
  assert.match(p.requests[0].system, /Windows UI Automation/)
  assert.doesNotMatch(p.requests[0].system, /cmd\+|replace-lines/)
})

test('empty plans explain zero steps even without the standard DSH output renderer', async () => {
  const p = program(async function* () { yield output('done\n'); yield finish })
  const value = await p.flow(task)
  assert.equal(value.stepCount, 0)
  assert.equal(value.metrics.dispatched, 0)
  assert.match(value.guidance, /zero planned steps/)
  assert.doesNotMatch(value.guidance, /Fixture|Increment/)
  assert.match((await p.invoke({ op: 'status' })).instruction, /stepCount/)
})

test('no live planning before approval and no wait for the rest of a verified plan', async () => {
  let continued = false
  const p = program(async function* () {
    yield output('find Increment\n')
    continued = true
    yield output('find Send\n')
    yield finish
  })
  const live = { ...task, mode: 'background', until: 'Count 1' }
  await assert.rejects(p.flow(live), /denied/)
  assert.equal(p.requests.length, 0)
  p.events['agent/turn-stopping']({ agent: p.exec.agent })
  p.bindings.userQuestions = { ask: async ({ questions: [q] }) => ({ answers: [{ id: q.id, selected: [q.intent.approve] }] }) }
  assert.equal((await p.flow(live)).status, 'matched')
  assert.equal(continued, false)
  assert.equal(p.requests[0].signal.aborted, true)
  assert.equal(p.d.calls.filter(c => c.method === 'invoke').length, 1)
})

test('a DSH cancellation stops a pending planner without sending an input', async () => {
  const ready = Promise.withResolvers()
  const p = program(async function* ({ signal }) {
    ready.resolve()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    yield output('find Increment\n')
  })
  const rejected = assert.rejects(p.flow(task), /abort/i)
  await ready.promise
  p.controller.abort()
  await rejected
  assert.equal(p.requests[0].signal.aborted, true)
  assert.ok(!p.d.calls.some(c => c.method === 'invoke'))
})

test('program continuations are bound to their parent and cannot outlive run_code', async () => {
  const p = program(async function* () { yield output('find Increment\n'); yield finish })
  const op = 'ptc_plan'
  const input = { op, plan: JSON.stringify({ goal: task.goal, previous: [],
    observation: { frame: 'a'.repeat(24), tree: 'Fixture' } }) }
  await assert.rejects(p.invoke(input, { ...p.exec, parent: undefined }), /inside/)
  await assert.rejects(p.invoke({ ...input, plan: '{"goal":"oops"}' }), /bounded/)
  await p.events['tools/execute']({ name: 'run_code', agent: p.exec.agent, token: p.exec.parent.token }, async () => {
    const { cursor } = await p.invoke(input)
    for (const params of [{ parent: { token: {} } }, { agent: {} }]) {
      await assert.rejects(p.invoke({ op, frame: cursor }, { ...p.exec, ...params }), /Expired/)
    }
    assert.ok(!p.requests[0].signal.aborted)
  })
  assert.ok(p.requests[0].signal.aborted)
})

function capture(p, content, extra = {}) {
  p.events['tools/result']({ ...p.exec, name: 'cua', arguments: { method: 'screenshot' } }, { content, ...extra })
}

test('PTC delivers only the finalized screenshot to the current model and never serializes paths', async () => {
  const p = program(async function* () { yield output('done\n'); yield finish })
  const original = p.tools.cua
  const image = { type: 'image', attachment: { attachmentId: 'approved' } }
  p.tools.cua = args => {
    if (args.method !== 'screenshot') return original(args)
    capture(p, [image])
    return { attachmentId: 'approved', path: '/private/file', toJSON() { throw Error('path exposed') } }
  }
  let payload
  p.tools.cua_flow = args => { payload = args; return p.invoke(args) }
  const value = await p.flow({ ...task, vision: true })
  assert.equal(value.metrics.dispatched, 0)
  assert.deepEqual(p.requests[0].messages[0].content.map(b => b.type), ['text', 'image'])
  assert.equal(p.requests[0].messages[0].content[1], image)
  assert.doesNotMatch(payload.plan, /private/)
  await assert.rejects(p.invoke(payload), /matching DSH screenshot/)
})

test('a planner cannot attach a forged, removed, stale or other program screenshot', async () => {
  const p = program(async function* () { throw Error('unexpected model request') })
  const image = { type: 'image', attachment: { attachmentId: 'approved' } }
  const req = { goal: task.goal, previous: [], screenshotId: 'approved',
    observation: { frame: 'a'.repeat(24), tree: '' } }
  const call = (args = req, exec) => p.invoke({ op: 'ptc_plan', plan: JSON.stringify(args) }, exec)
  await assert.rejects(call({ ...req, observation: { ...req.observation, image } }), /bounded/)
  capture(p, [image])
  await assert.rejects(call({ ...req, screenshotId: 'other' }), /matching/)
  await assert.rejects(call(req, { ...p.exec, parent: { token: {} } }), /matching/)
  await assert.rejects(call(req, { ...p.exec, agent: {} }), /matching/)
  capture(p, [])
  await assert.rejects(call(), /matching/)
  capture(p, [image], { isError: true })
  await assert.rejects(call(), /matching/)
  await p.events['tools/execute']({ agent: p.exec.agent, name: 'run_code', token: p.exec.parent.token },
    async () => capture(p, [image]))
  await assert.rejects(call(), /matching/)
  assert.equal(p.requests.length, 0)
})

test('a model can request one extra visual round for a layout hidden behind accessible controls', async () => {
  const p = program(async function* ({ messages }) {
    yield output(messages[0].content.length === 1 ? 'request-image\n' : 'click 150 220\ndone\n')
    yield finish
  })
  p.d.caps.methods.push('screenshot')
  const native = p.tools.cua
  p.tools.cua = async args => {
    const value = await native(args)
    if (args.method === 'screenshot') capture(p, [value])
    return value
  }
  const result = await p.flow(task)
  assert.deepEqual(p.requests.map(r => r.messages[0].content.length), [1, 2])
  assert.equal(result.metrics.autoScreenshots, 1)
  assert.equal(result.metrics.dispatched, 0)
  assert.equal(result.trace[0].preview.x, 150)
  assert.equal(result.metrics.rounds, 2)
  for (const args of [{ vision: false }, { query: 'Increment' }, { rounds: 1 }]) {
    await assert.rejects(p.flow({ ...task, ...args }), /planning failed/)
  }
  assert.equal(p.d.calls.filter(c => c.method === 'screenshot').length, 1)
})

test('host returns a diagnostic class without leaking malformed model output', async () => {
  const p = program(async function* () { yield output('bogus SensitiveText\n'); yield finish })
  await assert.rejects(p.flow(task), e => /invalid-command/.test(e.message) && !e.message.includes('SensitiveText'))
  assert.equal(p.d.calls.filter(c => c.method === 'invoke').length, 0)
})
